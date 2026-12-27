//! Titles and artists that people give to songs. Those of files are kept inside the file. Songs from links
//! have no file, so their names are kept here.

use crate::{
    App,
    api::{Outcome, Params, Problem, Reply},
    mpd::{self, Command, Error},
    scripts, song,
    store::Kind,
    youtube,
};
use axum::body::{Body, to_bytes};
use serde_json::{Map, Value, json};
use std::time::Duration;
use tokio::time::{sleep, timeout};

const MAX_NAME: usize = 500;
/// As in the scripts that add songs by link.
const NCT_STREAM: &str = "http://nct-proxy:5000/stream?url=";
/// How often and how many times to look whether MPD has read the changed file.
const CHECK_EVERY: Duration = Duration::from_millis(100);
const CHECKS: usize = 80;
const HELPER_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_REPLY: usize = 64 * 1024;

/// Whether this is a song from a link, and not a radio station.
pub fn is_from_link(uri: &str) -> bool {
    uri.starts_with(NCT_STREAM) || youtube::video(uri).is_some()
}

/// Puts the name that people gave to a song from a link into its description.
pub fn show(app: &App, song: &mut Map<String, Value>) {
    let uri = song.get("uri").and_then(Value::as_str).unwrap_or_default();
    if !is_from_link(uri) {
        return;
    }
    let Some(automatic) = &app.automatic else {
        return;
    };
    match automatic.store.get(Kind::SongName, uri) {
        Ok(Some(Value::Object(name))) => {
            for (tag, value) in name {
                // Only what was asked for.
                if song.contains_key(&tag) {
                    song.insert(tag, value);
                }
            }
        }
        Ok(_) => {}
        Err(error) => eprintln!("Cannot read the name of a song: {error}"),
    }
}

/// Title and artist of a song from a link: those that people gave it, or else the original ones.
pub async fn of_link(app: &App, uri: &str) -> Option<(String, String)> {
    let mut song = Map::from_iter([
        ("uri".to_string(), json!(uri)),
        ("Title".to_string(), json!("")),
        ("Artist".to_string(), json!([])),
    ]);
    show(app, &mut song);
    let title = song["Title"].as_str().unwrap_or_default();
    if !title.is_empty() {
        let artist = song["Artist"][0].as_str().unwrap_or_default();
        return Some((title.to_string(), artist.to_string()));
    }
    let address = uri.replacen("/stream?", "/info?", 1).parse().ok()?;
    let ask = async {
        let reply = app.http.get(address).await.ok()?;
        to_bytes(Body::new(reply.into_body()), MAX_REPLY).await.ok()
    };
    let reply = timeout(HELPER_TIMEOUT, ask).await.ok()??;
    let info: Value = serde_json::from_slice(&reply).ok()?;
    let text = |name: &str| info[name].as_str().unwrap_or_default().to_string();
    Some((text("title"), text("artist")))
}

fn name<'a>(params: &'a Params<'_>, field: &str) -> Result<&'a str, Problem> {
    let text = params.text(field)?.trim();
    if text.chars().count() > MAX_NAME || text.contains(char::is_control) {
        return Err(Problem::invalid(field));
    }
    Ok(text)
}

/// SONG_RENAME
pub async fn rename(app: &App, params: &Params<'_>) -> Outcome {
    let Some(automatic) = app.standalone() else {
        return Ok(Reply::AskMympd);
    };
    let uri = params.filled("uri")?;
    let (title, artist) = (name(params, "title")?, name(params, "artist")?);
    if is_from_link(uri) {
        if title.is_empty() {
            automatic.store.remove(Kind::SongName, uri)?;
        } else {
            let artists: Vec<_> = Some(artist)
                .filter(|it| !it.is_empty())
                .into_iter()
                .collect();
            let name = json!({ "Title": title, "Artist": artists });
            automatic.store.set(Kind::SongName, &[(uri, &name)])?;
        }
    } else if song::is_stream(uri) {
        return Err(Problem::invalid("uri"));
    } else {
        if title.is_empty() {
            return Err(Problem::invalid("title"));
        }
        change_file(app, uri, title, artist).await?;
    }
    // Lists on all devices show the old name.
    app.player.announce("update_names", json!({}));
    Ok(Reply::Done("database", "ok"))
}

async fn change_file(app: &App, uri: &str, title: &str, artist: &str) -> Result<(), Problem> {
    let mpd = &app.library.mpd;
    let found = mpd::split(&mpd.one(Command::new("lsinfo").arg(uri)).await?, "file");
    let known = found.iter().find(|song| song::uri(song) == uri);
    let known = known.ok_or_else(|| Problem::new("mpd", "No such song"))?;
    // Only what is different, since a song can have several artists, which look like one here.
    let mut change = json!({ "uri": uri });
    if song::tag(known, "Title") != title {
        change["title"] = json!(title);
    }
    if song::values(known, "Artist").join(", ") != artist {
        change["artist"] = json!(artist);
    }
    if change.as_object().is_some_and(|change| change.len() == 1) {
        return Ok(());
    }
    scripts::change_tags(app, &change).await?;
    // Unlike "update", this also notices a second change within the same second.
    read_again(app, "rescan", uri).await?;
    Ok(())
}

/// Lets MPD read a file that is new or has changed, and waits until it has.
pub async fn read_again(app: &App, command: &'static str, uri: &str) -> Result<(), Error> {
    let started = app.library.mpd.one(Command::new(command).arg(uri)).await?;
    let job = mpd::number(&started, "updating_db").unwrap_or(0);
    wait_for(app, job).await
}

/// Waits until MPD has read the file, but not forever: it may be busy with the whole library.
async fn wait_for(app: &App, job: i64) -> Result<(), Error> {
    for _ in 0..CHECKS {
        let current = mpd::number(&app.player.status().await?, "updating_db");
        if current.is_none_or(|current| current > job) {
            break;
        }
        sleep(CHECK_EVERY).await;
    }
    Ok(())
}
