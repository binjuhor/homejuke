//! Saved playlists, which MPD keeps. Without a data folder, myMPD still renames and deletes the smart ones.

use crate::{
    App,
    api::{Outcome, Params, Problem, Reply},
    ask_mympd,
    library::total,
    mpd::{self, Command, Error},
    names, smart, song,
    store::Kind,
};
use serde_json::{Value, json};

/// The most that myMPD lists at once.
const MOST: i64 = 2000;

const UPDATED: Reply = Reply::Done("playlist", "Playlist updated");
const OK: Reply = Reply::Done("playlist", "ok");
const RENAMED: Reply = Reply::Done("playlist", "Successfully renamed playlist");

/// These methods give MPD's reason without the technical part.
fn plainly(error: Error) -> Problem {
    match error {
        Error::Refused { message, .. } => Problem::new("playlist", &message),
        offline => offline.into(),
    }
}

/// A name for a playlist. MPD uses it as the name of a file.
pub fn check_name<'a>(params: &'a Params<'_>, param: &str) -> Result<&'a str, Problem> {
    let name = params.text(param)?;
    if name.is_empty() || name.contains(['/', '\n', '\r', '\0']) {
        return Err(Problem::invalid(param));
    }
    Ok(name)
}

/// The smart playlists. None if myMPD keeps them and doesn't answer.
async fn smart(app: &App) -> Option<Vec<Value>> {
    if let Some(automatic) = &app.automatic {
        let saved = app
            .library
            .mpd
            .one(Command::new("listplaylists"))
            .await
            .ok()?;
        return smart::list(automatic, &mpd::split(&saved, "playlist")).ok();
    }
    let call = json!({
        "jsonrpc": "2.0", "id": 0, "method": "MYMPD_API_PLAYLIST_LIST",
        "params": {
            "offset": 0, "limit": MOST, "searchstr": "", "type": 2,
            "sort": "Name", "sortdesc": false, "fields": [],
        },
    });
    match ask_mympd(app, &call).await {
        Ok(reply) => reply["result"]["data"].as_array().cloned(),
        Err(problem) => {
            eprintln!("myMPD did not list its smart playlists: {problem}");
            None
        }
    }
}

/// Whether one of the playlists is smart, or may be.
async fn any_smart(app: &App, names: &[&str]) -> bool {
    smart(app).await.is_none_or(|smart| {
        smart
            .iter()
            .any(|entry| names.iter().any(|name| entry["uri"] == *name))
    })
}

pub async fn run(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    match method {
        "PLAYLIST_LIST" => list(app, params).await,
        "PLAYLIST_CONTENT_LIST" => content(app, params).await,
        "PLAYLIST_CONTENT_APPEND_URIS" => append(app, params).await,
        "PLAYLIST_CONTENT_RM_POSITIONS" => remove_songs(app, params).await,
        "PLAYLIST_RENAME" => rename(app, params).await,
        "PLAYLIST_RM" => remove(app, params).await,
        _ => Ok(Reply::AskMympd),
    }
}

async fn list(app: &App, params: &Params<'_>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let descending = params.flag("sortdesc")?;
    // Only classic myMPD searches, sorts by time or asks for one kind.
    let everything = params.text("searchstr")?.is_empty() && params.number("type", 0, 2)? == 0;
    if !everything || params.text("sort")? != "Name" {
        return Ok(Reply::AskMympd);
    }
    let Some(mut entries) = smart(app).await else {
        return Ok(Reply::AskMympd);
    };
    let saved = app.library.mpd.one(Command::new("listplaylists")).await?;
    let smart_count = entries.len();
    for playlist in mpd::split(&saved, "playlist") {
        let name = playlist[0].1.as_str();
        if entries[..smart_count]
            .iter()
            .any(|entry| entry["uri"] == name)
        {
            continue;
        }
        entries.push(json!({
            "Type": "plist",
            "uri": name,
            "Name": name,
            "Last-Modified": song::timestamp(mpd::get(&playlist, "Last-Modified")),
            "smartplsOnly": false,
        }));
    }
    entries.sort_by_cached_key(|entry| {
        let name = entry["Name"].as_str().unwrap_or_default();
        (name.to_lowercase(), name.to_string())
    });
    if descending {
        entries.reverse();
    }
    let count = entries.len();
    let page: Vec<Value> = entries
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .collect();
    Ok(Reply::Data(json!({
        "searchstr": "",
        "totalEntities": count,
        "returnedEntities": page.len(),
        "offset": offset,
        "limit": limit,
        "pics": false,
        "data": page,
    })))
}

async fn content(app: &App, params: &Params<'_>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let name = check_name(params, "plist")?;
    let fields = params.texts("fields")?;
    let in_order = params.text("sort")? == "Pos" && !params.flag("sortdesc")?;
    // Only classic myMPD searches and sorts here.
    if !params.expression()?.is_empty() || !in_order {
        return Ok(Reply::AskMympd);
    }
    let command = Command::new("listplaylistinfo")
        .arg(name)
        .arg(format!("{offset}:{}", offset + limit));
    let songs = mpd::split(&app.library.mpd.one(command).await?, "file");
    // Radio stations, which myMPD may know more about.
    if app.automatic.is_none() && songs.iter().any(|song| song::is_stream(song::uri(song))) {
        return Ok(Reply::AskMympd);
    }
    let Some(smart) = smart(app).await else {
        return Ok(Reply::AskMympd);
    };
    let data: Vec<Value> = songs
        .iter()
        .zip(offset..)
        .map(|(song, position)| {
            let mut song = song::in_list(song, &fields);
            song.insert("Pos".into(), json!(position));
            names::show(app, &mut song);
            Value::Object(song)
        })
        .collect();
    let total = total(offset, limit, songs.len());
    let time: i64 = songs.iter().map(song::duration).sum();
    let mut result = json!({
        "data": data,
        "totalEntities": total,
        "totalTime": if total < 0 { 0 } else { time },
        "returnedEntities": songs.len(),
        "offset": offset,
        "limit": limit,
        "expression": "",
        "plist": name,
        "smartpls": smart.iter().any(|entry| entry["uri"] == name),
        "pics": false,
    });
    let stickers = app.library.stickers("playlist", name).await?;
    if let Some(result) = result.as_object_mut() {
        song::add_collection_stickers(result, &stickers.unwrap_or_default());
    }
    Ok(Reply::Data(result))
}

async fn append(app: &App, params: &Params<'_>) -> Outcome {
    let name = check_name(params, "plist")?;
    let uris = params.texts("uris")?;
    if uris.is_empty() {
        return Err(Problem::new("playlist", "No uris provided"));
    }
    // Addresses of radio favourites and the like, which only myMPD can look up.
    if uris.iter().any(|uri| uri.starts_with("mympd://")) {
        return Ok(Reply::AskMympd);
    }
    let commands: Vec<_> = uris
        .iter()
        .map(|uri| Command::new("playlistadd").arg(name).arg(uri))
        .collect();
    app.library.mpd.run(&commands).await.map_err(plainly)?;
    Ok(UPDATED)
}

async fn remove_songs(app: &App, params: &Params<'_>) -> Outcome {
    let name = check_name(params, "plist")?;
    let mut positions = params.list("positions", |item| item.as_i64().filter(|it| *it >= 0))?;
    if positions.is_empty() {
        return Err(Problem::new("playlist", "No song positions provided"));
    }
    // From the end, since every removal moves the songs after it.
    positions.sort_unstable_by(|a, b| b.cmp(a));
    positions.dedup();
    let commands: Vec<_> = positions
        .iter()
        .map(|position| Command::new("playlistdelete").arg(name).arg(position))
        .collect();
    app.library.mpd.run(&commands).await.map_err(plainly)?;
    Ok(OK)
}

async fn rename(app: &App, params: &Params<'_>) -> Outcome {
    let (from, to) = (check_name(params, "plist")?, check_name(params, "newName")?);
    if from == to {
        return Err(Problem::new("playlist", "Name does not change"));
    }
    let command = Command::new("rename").arg(from).arg(to);
    if let Some(automatic) = &app.automatic {
        if automatic.store.get(Kind::SmartPlaylist, to)?.is_some() {
            return Err(Problem::new("playlist", "Playlist exists already"));
        }
        let rule = automatic.store.get(Kind::SmartPlaylist, from)?;
        match app.library.mpd.one(command).await {
            // It has a rule, but no songs yet.
            Err(Error::Refused { message, .. })
                if rule.is_some() && message == "No such playlist" => {}
            result => {
                result?;
            }
        }
        if let Some(rule) = rule {
            let store = &automatic.store;
            store.replace(Kind::SmartPlaylist, Some(from), &[(to, &rule)])?;
        }
        return Ok(RENAMED);
    }
    if any_smart(app, &[from, to]).await {
        return Ok(Reply::AskMympd);
    }
    app.library.mpd.one(command).await?;
    Ok(RENAMED)
}

async fn remove(app: &App, params: &Params<'_>) -> Outcome {
    let names = params.texts("plists")?;
    if names.is_empty() {
        return Err(Problem::new("playlist", "No playlists provided"));
    }
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    if app.automatic.is_none() && any_smart(app, &names).await {
        return Ok(Reply::AskMympd);
    }
    for name in names {
        if let Some(automatic) = &app.automatic {
            automatic.store.remove(Kind::SmartPlaylist, name)?;
        }
        match app.library.mpd.one(Command::new("rm").arg(name)).await {
            // Already gone, perhaps deleted on another device.
            Err(Error::Refused { message, .. }) if message == "No such playlist" => {}
            result => {
                result.map_err(plainly)?;
            }
        }
    }
    Ok(OK)
}
