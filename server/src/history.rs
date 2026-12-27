//! What was played. While myMPD is there, it keeps this itself, or everything would count twice.

use crate::{
    App,
    api::{Outcome, Params, Problem, Reply},
    filter::Filter,
    mpd::{self, Command, Error, Pairs},
    names,
    settings::Settings,
    song,
};
use serde_json::{Value, json};

pub const LIST: &str = "last played";

/// Adds one to a number that MPD keeps with a song, and saves when that was.
async fn count(app: &App, uri: &str, number: &str, time: &str, when: i64) -> Result<(), Error> {
    let stickers = app.library.stickers("song", uri).await?;
    let before = stickers
        .unwrap_or_default()
        .into_iter()
        .find_map(|(_, text)| {
            let (name, value) = text.split_once('=')?;
            (name == number).then(|| value.parse::<i64>().ok())?
        });
    let set = |name: &str, value: i64| {
        let command = Command::new("sticker").arg("set").arg("song").arg(uri);
        command.arg(name).arg(value)
    };
    let commands = [set(number, before.unwrap_or(0) + 1), set(time, when)];
    match app.library.mpd.run(&commands).await {
        // Streams have no place for this, and MPD can be set up without any.
        Ok(_) | Err(Error::Refused { .. }) => Ok(()),
        Err(offline) => Err(offline),
    }
}

/// Remembers that somebody listened to a song for long enough.
pub async fn played(app: &App, uri: &str, now: i64) {
    let Some(automatic) = app.standalone() else {
        return;
    };
    let started = app.player.started_at();
    if let Err(error) = count(app, uri, "playCount", "lastPlayed", started).await {
        eprintln!("Could not count a song: {error}");
    }
    let most = Settings::of(app).number("lastPlayedCount") as usize;
    let saved = automatic.store.change_list(LIST, |songs| {
        songs.insert(0, json!({ "uri": uri, "LastPlayed": now }));
        songs.truncate(most);
        Ok(())
    });
    match saved {
        Ok(()) => app.player.announce("update_last_played", json!({})),
        Err(problem) => eprintln!("Could not save what was played: {problem:?}"),
    }
}

pub async fn skipped(app: &App, uri: &str, now: i64) {
    if app.standalone().is_some()
        && let Err(error) = count(app, uri, "skipCount", "lastSkipped", now).await
    {
        eprintln!("Could not count a song: {error}");
    }
}

/// The song in the library, or only its address if it isn't there any more.
async fn look_up(app: &App, uri: &str) -> Result<Pairs, Error> {
    let nothing = || vec![("file".to_string(), uri.to_string())];
    if song::is_stream(uri) {
        return Ok(nothing());
    }
    match app.library.mpd.one(Command::new("lsinfo").arg(uri)).await {
        Ok(found) => {
            let mut songs = mpd::split(&found, "file").into_iter();
            Ok(songs
                .find(|song| song::uri(song) == uri)
                .unwrap_or_else(nothing))
        }
        Err(Error::Refused { .. }) => Ok(nothing()),
        Err(offline) => Err(offline),
    }
}

/// LAST_PLAYED_LIST, the newest first.
pub async fn list(app: &App, params: &Params<'_>) -> Outcome {
    let Some(automatic) = app.standalone() else {
        return Ok(Reply::AskMympd);
    };
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let fields = params.texts("fields")?;
    let expression = params.expression()?;
    let filter = Filter::read(expression).ok_or_else(|| Problem::invalid("expression"))?;
    let mut played = automatic.store.list(LIST)?;
    let mut total = played.len();
    let (skip, take) = (offset as usize, limit as usize);
    // Without a filter, only the songs of this page have to be looked up.
    if expression.is_empty() {
        played = played.into_iter().skip(skip).take(take).collect();
    }
    let mut data = Vec::new();
    for (entry, position) in played.iter().zip(0..) {
        let uri = entry["uri"].as_str().unwrap_or_default();
        let found = look_up(app, uri).await?;
        if !filter.matches(&found) {
            continue;
        }
        let mut item = song::in_list(&found, &fields);
        if let Some(name) = automatic.station(uri).map(|it| it["Name"].clone()) {
            item.insert("Title".into(), name);
        }
        names::show(app, &mut item);
        let position = if expression.is_empty() {
            offset + position
        } else {
            position
        };
        item.insert("Pos".into(), json!(position));
        item.insert("LastPlayed".into(), entry["LastPlayed"].clone());
        data.push(Value::Object(item));
    }
    if !expression.is_empty() {
        total = data.len();
        data = data.into_iter().skip(skip).take(take).collect();
    }
    Ok(Reply::Data(json!({
        "returnedEntities": data.len(),
        "data": data,
        "totalEntities": total,
        "offset": offset,
        "limit": limit,
    })))
}
