//! Playlists that fill themselves by a rule. The songs are saved as a normal playlist in MPD.

use crate::{
    App,
    api::{Outcome, Params, Problem, Reply},
    ask_mympd,
    automatic::Automatic,
    filter::{looks_right, quote},
    library::Library,
    mpd::{self, Command, Error, Pairs},
    playlists::check_name,
    settings, song,
    store::Kind,
    triggers,
};
use serde_json::{Value, json};
use std::{collections::HashSet, sync::Arc, time::Duration};
use tokio::time::{Instant, sleep};

/// Songs to add in one go.
const PART: usize = 500;
const CHECK_EVERY: Duration = Duration::from_secs(60);
const OPERATORS: [&str; 8] = ["=", "<", ">", "eq", "lt", "gt", "contains", "starts_with"];
const STICKER_SORTS: [&str; 4] = ["", "uri", "value", "value_int"];

/// Settings of smart playlists, which myMPD keeps if it is there.
struct Settings {
    interval: u64,
    prefix: String,
    /// For each value of these tags, a playlist is made.
    tags: Vec<String>,
}

async fn settings(app: &App) -> Option<Settings> {
    if app.standalone().is_some() {
        let settings = settings::Settings::of(app);
        let interval = settings.number("smartplsInterval") as u64;
        return Some(Settings {
            interval: if settings.flag("smartpls") {
                interval
            } else {
                0
            },
            prefix: settings.text("smartplsPrefix").to_string(),
            tags: settings.list("smartplsGenerateTagList"),
        });
    }
    let call =
        json!({ "jsonrpc": "2.0", "id": 0, "method": "MYMPD_API_SETTINGS_GET", "params": {} });
    let reply = ask_mympd(app, &call).await.ok()?;
    let settings = &reply["result"];
    let enabled = settings["smartpls"].as_bool()?;
    let tags = settings["smartplsGenerateTagList"].as_array();
    Some(Settings {
        interval: settings["smartplsInterval"]
            .as_u64()
            .filter(|_| enabled)
            .unwrap_or(0),
        prefix: settings["smartplsPrefix"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        tags: tags
            .into_iter()
            .flatten()
            .filter_map(|tag| tag.as_str().map(String::from))
            .collect(),
    })
}

fn direction(descending: bool) -> &'static str {
    if descending { "-" } else { "" }
}

/// The songs that follow a rule now.
async fn songs(library: &Library, rule: &Value) -> Result<Vec<String>, Error> {
    let text = |name: &str| rule[name].as_str().unwrap_or_default();
    let descending = rule["sortdesc"].as_bool().unwrap_or(false);
    let (sort, most) = (
        text("sort"),
        rule["maxentries"].as_u64().unwrap_or(0) as usize,
    );
    let shuffle = sort == "shuffle";
    let mut command = match text("type") {
        "sticker" => {
            let command = Command::new("sticker").arg("find").arg("song").arg("");
            let command = command
                .arg(text("sticker"))
                .arg(text("op"))
                .arg(text("value"));
            match sort {
                "" => command,
                _ => command
                    .arg("sort")
                    .arg(format!("{}{sort}", direction(descending))),
            }
        }
        kind => {
            let expression = if kind == "newest" {
                let stats = library.mpd.one(Command::new("stats")).await?;
                let updated = mpd::number(&stats, "db_update").unwrap_or(0);
                let since = updated - rule["timerange"].as_i64().unwrap_or(0);
                format!("(added-since '{}')", since.max(0))
            } else {
                text("expression").to_string()
            };
            let command = Command::new("search").arg(expression);
            match sort {
                "" | "shuffle" => command,
                _ => command
                    .arg("sort")
                    .arg(format!("{}{sort}", direction(descending))),
            }
        }
    };
    if most > 0 && !shuffle {
        command = command.arg("window").arg(format!("0:{most}"));
    }
    let found = library.mpd.one(command).await?;
    let mut uris: Vec<String> = found
        .into_iter()
        .filter(|(name, _)| name == "file")
        .map(|(_, uri)| uri)
        .collect();
    if shuffle {
        fastrand::shuffle(&mut uris);
        if most > 0 {
            uris.truncate(most);
        }
    }
    Ok(uris)
}

fn is_missing(error: &Error) -> bool {
    matches!(error, Error::Refused { message, .. } if message == "No such playlist")
}

/// Fills the playlist again. Leaves it alone if nothing has changed.
async fn fill(library: &Library, name: &str, rule: &Value) -> Result<(), Error> {
    let uris = songs(library, rule).await?;
    let before = match library
        .mpd
        .one(Command::new("listplaylist").arg(name))
        .await
    {
        Ok(songs) => Some(songs),
        Err(error) if is_missing(&error) => None,
        Err(error) => return Err(error),
    };
    if before
        .as_ref()
        .is_some_and(|before| before.iter().map(|(_, uri)| uri).eq(&uris))
    {
        return Ok(());
    }
    if before.is_some() {
        library.mpd.one(Command::new("rm").arg(name)).await?;
    }
    for part in uris.chunks(PART) {
        let add = |uri| Command::new("playlistadd").arg(name).arg(uri);
        library
            .mpd
            .run(&part.iter().map(add).collect::<Vec<_>>())
            .await?;
    }
    Ok(())
}

/// Adds the playlists for each value of the chosen tags. Those of values that are gone stay, but are empty.
async fn make_tag_lists(
    app: &App,
    automatic: &Automatic,
    settings: &Settings,
) -> Result<(), Problem> {
    for tag in &settings.tags {
        let found = app.library.mpd.one(Command::new("list").arg(tag)).await?;
        for (_, value) in found.iter().filter(|(_, value)| !value.is_empty()) {
            let value_in_name = value.replace(['/', '\n', '\r'], "_");
            let name = format!("{}-{tag}-{value_in_name}", settings.prefix);
            if automatic.store.get(Kind::SmartPlaylist, &name)?.is_none() {
                let rule = json!({
                    "type": "search", "maxentries": 0, "expression": format!("(({tag} == {}))", quote(value)),
                    "sort": "", "sortdesc": false,
                });
                automatic
                    .store
                    .set(Kind::SmartPlaylist, &[(&name, &rule)])?;
            }
        }
    }
    Ok(())
}

async fn fill_all(app: &App, automatic: &Automatic) {
    // Two at a time would remove each other's songs.
    let _only = automatic.filling.lock().await;
    if let Some(settings) = settings(app).await
        && let Err(problem) = make_tag_lists(app, automatic, &settings).await
    {
        eprintln!("Could not make playlists for tags: {problem:?}");
    }
    for (name, rule) in automatic.store.all(Kind::SmartPlaylist).unwrap_or_default() {
        if let Err(error) = fill(&app.library, &name, &rule).await {
            eprintln!("Could not fill the smart playlist {name}: {error}");
        }
    }
}

/// Fills all smart playlists regularly, for as long as the server runs.
pub async fn keep_filled(app: App, automatic: Arc<Automatic>) {
    let mut last = Instant::now();
    loop {
        sleep(CHECK_EVERY).await;
        // Read every time, since it can be changed.
        let interval = settings(&app).await.map_or(0, |settings| settings.interval);
        if interval > 0 && last.elapsed().as_secs() >= interval {
            fill_all(&app, &automatic).await;
            last = Instant::now();
        }
    }
}

/// The smart playlists in the form of a list of playlists.
pub fn list(automatic: &Automatic, saved: &[Pairs]) -> Result<Vec<Value>, Problem> {
    let rules = automatic.store.all(Kind::SmartPlaylist)?;
    let names: HashSet<&str> = saved
        .iter()
        .map(|playlist| playlist[0].1.as_str())
        .collect();
    let modified = |name: &str| {
        let playlist = saved.iter().find(|playlist| playlist[0].1 == name);
        playlist.map_or(0, |it| song::timestamp(mpd::get(it, "Last-Modified")))
    };
    Ok(rules
        .iter()
        .map(|(name, _)| {
            json!({
                "Type": "smartpls", "uri": name, "Name": name, "Last-Modified": modified(name),
                // It has a rule, but no songs follow it.
                "smartplsOnly": !names.contains(name.as_str()),
            })
        })
        .collect())
}

fn read_rule(kind: &str, params: &Params<'_>) -> Result<Value, Problem> {
    let sort = params.text("sort")?;
    let mut rule = json!({ "type": kind, "maxentries": params.id("maxentries")? });
    match kind {
        "search" => {
            let expression = params.expression()?;
            if expression.is_empty() || !looks_right(expression) {
                return Err(Problem::invalid("expression"));
            }
            rule["expression"] = json!(expression);
        }
        "newest" => rule["timerange"] = json!(params.id("timerange")?),
        _ => {
            for name in ["sticker", "value", "op"] {
                rule[name] = json!(params.text(name)?);
            }
            if rule["sticker"] == "" {
                return Err(Problem::invalid("sticker"));
            }
            if !OPERATORS.contains(&params.text("op")?) {
                return Err(Problem::invalid("op"));
            }
        }
    }
    let known = match kind {
        "sticker" => STICKER_SORTS.contains(&sort),
        _ => sort
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
    };
    if !known {
        return Err(Problem::invalid("sort"));
    }
    rule["sort"] = json!(sort);
    rule["sortdesc"] = json!(params.flag("sortdesc")?);
    Ok(rule)
}

pub async fn run(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(automatic) = &app.automatic else {
        return Ok(Reply::AskMympd);
    };
    let store = &automatic.store;
    let kind = match method {
        "SMARTPLS_SEARCH_SAVE" => "search",
        "SMARTPLS_NEWEST_SAVE" => "newest",
        "SMARTPLS_STICKER_SAVE" => "sticker",
        "SMARTPLS_GET" => {
            let name = params.text("plist")?;
            let rule = store.get(Kind::SmartPlaylist, name)?;
            let rule =
                rule.ok_or_else(|| Problem::new("playlist", "Can not read smart playlist file"))?;
            let mut result = json!({ "plist": name });
            if let (Some(result), Value::Object(rule)) = (result.as_object_mut(), rule) {
                result.extend(rule);
            }
            return Ok(Reply::Data(result));
        }
        "SMARTPLS_UPDATE" => {
            let name = params.text("plist")?;
            let failed = || {
                let problem =
                    Problem::new("playlist", "Updating smart playlist %{playlist} failed");
                problem.with(json!({ "playlist": name }))
            };
            let rule = store.get(Kind::SmartPlaylist, name)?.ok_or_else(failed)?;
            let _only = automatic.filling.lock().await;
            fill(&app.library, name, &rule).await.map_err(|error| {
                eprintln!("Could not fill the smart playlist {name}: {error}");
                failed()
            })?;
            let message = "Smart playlist %{playlist} updated";
            return Ok(Reply::DoneWith(
                "playlist",
                message,
                json!({ "playlist": name }),
            ));
        }
        "SMARTPLS_UPDATE_ALL" => {
            let (app, automatic) = (app.clone(), automatic.clone());
            triggers::fire(&app, triggers::SMART_PLAYLISTS, &Value::Null);
            tokio::spawn(async move { fill_all(&app, &automatic).await });
            return Ok(Reply::Done("playlist", "Smart playlists update started"));
        }
        _ => return Ok(Reply::AskMympd),
    };
    let name = check_name(params, "plist")?;
    let rule = read_rule(kind, params)?;
    let _only = automatic.filling.lock().await;
    // First, so that a rule MPD doesn't understand is never saved.
    fill(&app.library, name, &rule).await?;
    store.set(Kind::SmartPlaylist, &[(name, &rule)])?;
    // Without songs, there is no playlist in MPD that would announce this.
    app.player.announce("update_stored_playlist", json!({}));
    Ok(Reply::Done("playlist", "Smart playlist saved successfully"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_rules() {
        let sticker = |op: &str, sort: &str| {
            let params = json!({
                "sticker": "rating", "value": "5", "op": op, "sort": sort, "sortdesc": true, "maxentries": 0,
            });
            read_rule("sticker", &Params::new(&params)).is_ok()
        };
        assert!(sticker("gt", "value_int"));
        assert!(!sticker("xx", "value_int") && !sticker("gt", "Title"));
        let search = json!({ "expression": "", "sort": "", "sortdesc": false, "maxentries": 0 });
        assert!(read_rule("search", &Params::new(&search)).is_err());
    }
}
