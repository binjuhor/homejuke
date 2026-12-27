//! Music that plays by itself: the jukebox, starting to play new songs, and presets of options.

use crate::{
    App,
    api::{OK, Outcome, Params, Problem, Reply, mpd_options},
    filter::{Filter, looks_right},
    mpd::{self, Command, Error, Pairs},
    names,
    radio::{self, Directory},
    song,
    store::{Kind, Store},
    triggers,
};
use serde_json::{Map, Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{sync::Mutex, time::sleep};

/// How much the jukebox plans ahead. With less, the same few would play over and over.
const PLANNED_SONGS: usize = 20;
const PLANNED_ALBUMS: usize = 25;
/// Songs to read at once.
const PART: usize = 1000;
const RETRY: Duration = Duration::from_secs(5);
const GAVE_UP: &str = "Filling jukebox queue failed";
const MAX_SECONDS: i64 = i32::MAX as i64;
/// Tags that MPD can tell apart, as far as the jukebox is concerned.
const TAGS: [&str; 19] = [
    "Album",
    "AlbumArtist",
    "Artist",
    "Composer",
    "Conductor",
    "Date",
    "Disc",
    "Ensemble",
    "Genre",
    "Grouping",
    "Label",
    "Location",
    "Mood",
    "Movement",
    "OriginalDate",
    "Performer",
    "Title",
    "Track",
    "Work",
];

/// A song, or the first song of an album.
#[derive(Clone, Debug, PartialEq)]
struct Planned {
    album: Option<String>,
    song: Pairs,
    /// No two of these are planned at the same time.
    unique: String,
}

pub struct Automatic {
    pub folder: PathBuf,
    pub store: Store,
    pub directory: Arc<Directory>,
    /// Held while smart playlists are filled.
    pub filling: Mutex<()>,
    plan: Mutex<Vec<Planned>>,
}

pub fn defaults() -> Map<String, Value> {
    let options = json!({
        "autoPlay": false, "jukeboxMode": "off", "jukeboxPlaylist": "Database", "jukeboxQueueLength": 1,
        "jukeboxUniqTag": "Artist", "jukeboxLastPlayed": 24, "jukeboxIgnoreHated": false,
        "jukeboxAutostart": false, "jukeboxFilterInclude": "", "jukeboxFilterExclude": "",
        "jukeboxMinSongDuration": 0, "jukeboxMaxSongDuration": 0,
    });
    options.as_object().cloned().unwrap_or_default()
}

/// Checks the options that this server keeps itself, and returns those among the given ones.
fn check_options(params: &Params<'_>) -> Result<Vec<(String, Value)>, Problem> {
    let mut checked = Vec::new();
    for (name, value) in params.all() {
        if !defaults().contains_key(name) {
            continue;
        }
        let range = |min: i64, max: i64, message: &str| match value.as_i64() {
            Some(number) if (min..=max).contains(&number) => Ok(()),
            _ => Err(Problem::param(name, message)),
        };
        match name.as_str() {
            "jukeboxMode" => {
                if !["off", "song", "album", "script"].contains(&params.text(name)?) {
                    return Err(Problem::param(name, "Invalid jukebox mode"));
                }
            }
            "jukeboxPlaylist" => {
                params.text(name)?;
            }
            "jukeboxUniqTag" => {
                if !TAGS.contains(&params.text(name)?) {
                    return Err(Problem::param(name, "Must be a valid tag name"));
                }
            }
            "jukeboxFilterInclude" | "jukeboxFilterExclude" => {
                if !looks_right(params.text(name)?) {
                    return Err(Problem::param(name, "Invalid MPD search expression"));
                }
            }
            "jukeboxQueueLength" => range(1, 999, "Must be a number between 1 and 999")?,
            "jukeboxLastPlayed" => range(0, 5000, "Must be a number between 0 and 5000")?,
            "jukeboxMinSongDuration" | "jukeboxMaxSongDuration" => {
                range(0, MAX_SECONDS, "Invalid value")?
            }
            _ => {
                params.flag(name)?;
            }
        }
        checked.push((name.clone(), value.clone()));
    }
    Ok(checked)
}

/// The filter for songs that the jukebox may choose.
fn wanted(include: &str, exclude: &str) -> String {
    let include = if include.is_empty() {
        "(modified-since '0')"
    } else {
        include
    };
    match exclude {
        "" => include.to_string(),
        _ => format!("({include} AND (!{exclude}))"),
    }
}

impl Automatic {
    pub fn open(folder: &Path) -> Result<Self, rusqlite::Error> {
        Ok(Automatic {
            folder: folder.to_path_buf(),
            store: Store::open(folder)?,
            directory: Arc::new(Directory::new(folder)),
            filling: Mutex::default(),
            plan: Mutex::default(),
        })
    }

    pub fn options(&self) -> Result<Map<String, Value>, Problem> {
        let mut options = defaults();
        options.extend(self.store.all(Kind::Option)?);
        Ok(options)
    }

    fn save_options(&self, options: &[(String, Value)]) -> Result<(), Problem> {
        let entries: Vec<_> = options
            .iter()
            .map(|(name, value)| (name.as_str(), value))
            .collect();
        Ok(self.store.set(Kind::Option, &entries)?)
    }

    /// What is known about the radio station with this stream.
    pub fn station(&self, uri: &str) -> Option<Value> {
        radio::station(&self.store, &self.directory, uri)
    }

    /// Whether a station has this picture.
    pub fn has_picture(&self, address: &str) -> bool {
        radio::has_picture(&self.store, &self.directory, address)
    }

    pub fn presets(&self) -> Result<Vec<String>, Problem> {
        let presets = self.store.all(Kind::Preset)?;
        Ok(presets.into_iter().map(|(name, _)| name).collect())
    }
}

/// Everything the jukebox may choose from that is not in the queue, planned or left out by an option.
async fn candidates(
    app: &App,
    options: &Map<String, Value>,
    taken: &HashSet<String>,
) -> Result<Vec<Planned>, Error> {
    let mpd = &app.library.mpd;
    let text = |name: &str| options[name].as_str().unwrap_or_default();
    let number = |name: &str| options[name].as_i64().unwrap_or(0);
    let by_album = text("jukeboxMode") == "album";
    let (playlist, tag) = (text("jukeboxPlaylist"), text("jukeboxUniqTag"));
    let filter = wanted(text("jukeboxFilterInclude"), text("jukeboxFilterExclude"));
    let (shortest, longest) = (
        number("jukeboxMinSongDuration"),
        number("jukeboxMaxSongDuration"),
    );

    let mut left_out = HashSet::new();
    let mut conditions = Vec::new();
    let hours = number("jukeboxLastPlayed");
    if hours > 0 {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_secs() as i64);
        conditions.push(("lastPlayed", "gt", now - hours * 3600));
    }
    if options["jukeboxIgnoreHated"] == true {
        conditions.push(("like", "eq", 0));
    }
    for (name, operator, value) in conditions {
        let command = Command::new("sticker").arg("find").arg("song").arg("");
        match mpd.one(command.arg(name).arg(operator).arg(value)).await {
            Ok(found) => left_out.extend(
                found
                    .into_iter()
                    .filter(|(name, _)| name == "file")
                    .map(|(_, uri)| uri),
            ),
            // MPD keeps no stickers.
            Err(Error::Refused { .. }) => {}
            Err(offline) => return Err(offline),
        }
    }

    let mut found = Vec::new();
    let mut known = HashSet::new();
    for start in (0..).step_by(PART) {
        let command = match playlist {
            "Database" => Command::new("search")
                .arg(&filter)
                .arg("window")
                .arg(format!("{start}:{}", start + PART)),
            // MPD gives all of these at once.
            _ => Command::new("searchplaylist").arg(playlist).arg(&filter),
        };
        let songs = mpd::split(&mpd.one(command).await?, "file");
        let count = songs.len();
        for song in songs {
            let duration = song::duration(&song);
            let fits = by_album || (duration >= shortest && (longest == 0 || duration <= longest));
            if !fits || song::is_stream(song::uri(&song)) || left_out.contains(song::uri(&song)) {
                continue;
            }
            let album = by_album.then(|| song::album_id(&song));
            if album.as_deref() == Some("")
                || !known.insert(album.clone().unwrap_or_else(|| song::uri(&song).into()))
            {
                continue;
            }
            let unique = unique_value(&song, tag);
            if !taken.contains(&unique) {
                found.push(Planned {
                    album,
                    song,
                    unique,
                });
            }
        }
        if count < PART || playlist != "Database" {
            break;
        }
    }
    Ok(found)
}

/// Songs without the tag only have themselves in common.
fn unique_value(song: &Pairs, tag: &str) -> String {
    let values = song::values(song, tag);
    match values.is_empty() {
        true => format!("file {}", song::uri(song)),
        false => format!("{tag} {}", values.join(", ").to_lowercase()),
    }
}

/// Adds random entries until there are enough, or no more to choose from.
fn plan_ahead(plan: &mut Vec<Planned>, mut from: Vec<Planned>, enough: usize) {
    fastrand::shuffle(&mut from);
    let mut taken: HashSet<String> = plan.iter().map(|entry| entry.unique.clone()).collect();
    for entry in from {
        if plan.len() >= enough {
            break;
        }
        if taken.insert(entry.unique.clone()) {
            plan.push(entry);
        }
    }
}

/// How many songs or albums the queue still needs. None if the jukebox has to keep out of it.
fn missing(status: &Pairs, wanted: i64) -> Option<usize> {
    let length = mpd::number(status, "playlistlength").unwrap_or(0);
    if length == 0 {
        return Some(wanted.max(0) as usize);
    }
    // Somebody stopped the player, so nothing should change by itself.
    let playing = mpd::get(status, "state") != Some("stop");
    let current = mpd::number(status, "song").filter(|_| playing)?;
    Some((wanted - (length - current)).max(0) as usize)
}

enum Trouble {
    /// There is not enough music that fits.
    GaveUp,
    Offline(Error),
}

impl From<Error> for Trouble {
    fn from(error: Error) -> Self {
        match error {
            // Such as a filter that MPD doesn't understand, or a playlist that is gone.
            Error::Refused { command, message } => {
                eprintln!("The jukebox stops, since MPD refused {command}: {message}");
                Trouble::GaveUp
            }
            offline => Trouble::Offline(offline),
        }
    }
}

/// Tops up the queue from the plan, and the plan from the library.
async fn fill_queue(
    app: &App,
    automatic: &Automatic,
    options: &Map<String, Value>,
) -> Result<(), Trouble> {
    let mut plan = automatic.plan.lock().await;
    let status = app.player.status().await?;
    let wanted = options["jukeboxQueueLength"].as_i64().unwrap_or(1);
    let Some(need) = missing(&status, wanted) else {
        return Ok(());
    };
    if options["jukeboxMode"] == "script" {
        // The script adds songs to the queue itself, and may plan more of them here.
        if need > 0 {
            let details = json!({ "addToQueue": need.to_string() });
            triggers::fire(app, triggers::JUKEBOX, &details);
        }
        return Ok(());
    }
    let mut changed = need > 0;
    let by_album = options["jukeboxMode"] == "album";
    let enough = if by_album {
        PLANNED_ALBUMS
    } else {
        PLANNED_SONGS
    };
    // Reading the whole library for each new song would keep a small computer busy.
    if plan.len() < need + enough / 2 {
        let queue = mpd::split(
            &app.player.mpd.one(Command::new("playlistinfo")).await?,
            "file",
        );
        let tag = options["jukeboxUniqTag"].as_str().unwrap_or_default();
        let taken = queue.iter().map(|song| unique_value(song, tag)).collect();
        let is_new = plan.is_empty();
        changed = true;
        let from = candidates(app, options, &taken).await?;
        plan_ahead(&mut plan, from, need + enough);
        if plan.len() < if is_new { enough } else { need } {
            return Err(Trouble::GaveUp);
        }
    }
    let mut commands = Vec::new();
    for entry in plan.drain(..need) {
        let uris = match &entry.album {
            None => vec![song::uri(&entry.song).to_string()],
            Some(id) => app.library.album_uris(id, None).await.unwrap_or_default(),
        };
        commands.extend(uris.iter().map(|uri| Command::new("add").arg(uri)));
    }
    let was_empty = mpd::number(&status, "playlistlength").unwrap_or(0) == 0;
    if was_empty && !commands.is_empty() {
        commands.push(Command::new("play"));
    }
    if !commands.is_empty() {
        app.player.mpd.run(&commands).await?;
    }
    drop(plan);
    if changed {
        app.player.announce("update_jukebox", json!({}));
    }
    Ok(())
}

async fn check_jukebox(app: &App, automatic: &Automatic) -> Result<(), Error> {
    let Ok(options) = automatic.options() else {
        return Ok(());
    };
    if options["jukeboxMode"] == "off" {
        return Ok(());
    }
    match fill_queue(app, automatic, &options).await {
        Ok(()) => {
            app.player.set_jukebox_error("");
            Ok(())
        }
        Err(Trouble::Offline(error)) => Err(error),
        Err(Trouble::GaveUp) => {
            let off = [("jukeboxMode".to_string(), json!("off"))];
            if automatic.save_options(&off).is_ok() {
                automatic.plan.lock().await.clear();
                app.player.set_jukebox_error(GAVE_UP);
                app.player.announce("update_options", json!({}));
                app.player.announce("update_jukebox", json!({}));
            }
            app.player.announce_state("update_state").await
        }
    }
}

/// Reacts to changes of the player for as long as the server runs.
pub async fn follow(app: App, automatic: Arc<Automatic>) {
    let mut length = None;
    let mut started = false;
    loop {
        let result = async {
            let status = app.player.status().await?;
            let options = automatic.options().unwrap_or_else(|_| defaults());
            let stopped = mpd::get(&status, "state") == Some("stop");
            let now = mpd::number(&status, "playlistlength").unwrap_or(0);
            let was_added =
                length.is_some_and(|before| now > before) && options["autoPlay"] == true;
            let mut may_fill = true;
            if !started {
                let autostart =
                    options["jukeboxMode"] != "off" && options["jukeboxAutostart"] == true;
                may_fill = autostart || !stopped;
                if autostart && stopped && now > 0 {
                    app.player.mpd.one(Command::new("play")).await?;
                }
                started = true;
            }
            length = Some(now);
            if was_added && stopped {
                app.player.mpd.one(Command::new("play")).await?;
            }
            if may_fill {
                check_jukebox(&app, &automatic).await?;
            }
            Ok::<(), Error>(())
        };
        match result.await {
            Ok(()) => app.player.changed.notified().await,
            Err(error) => {
                eprintln!("The jukebox has to wait: {error}");
                sleep(RETRY).await;
            }
        }
    }
}

/// Sets options of MPD and of this server, and saves them as a preset if there is a name.
pub async fn set_options(app: &App, automatic: &Automatic, params: &Params<'_>) -> Outcome {
    let ours = check_options(params)?;
    let commands = mpd_options(params)?;
    let name = params
        .all()
        .find(|(name, _)| *name == "name")
        .and_then(|(_, value)| value.as_str());
    if let Some(name) = name.filter(|name| !name.is_empty()) {
        let options: Map<String, Value> = params
            .all()
            .filter(|(key, _)| *key != "name")
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        automatic
            .store
            .set(Kind::Preset, &[(name, &Value::Object(options))])?;
    }
    if !commands.is_empty() {
        app.player.mpd.run(&commands).await?;
    }
    if !ours.is_empty() {
        automatic.save_options(&ours)?;
        if ours.iter().any(|(name, _)| name.starts_with("jukebox")) {
            // Made with the options from before.
            automatic.plan.lock().await.clear();
            app.player.set_jukebox_error("");
            app.player.announce("update_jukebox", json!({}));
        }
        app.player.announce("update_options", json!({}));
        app.player.changed.notify_one();
    }
    Ok(OK)
}

pub async fn preset(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(automatic) = &app.automatic else {
        return Ok(Reply::AskMympd);
    };
    match method {
        "PRESET_APPLY" => {
            let preset = automatic.store.get(Kind::Preset, params.text("name")?)?;
            let preset = preset.ok_or_else(|| Problem::new("mpd", "Could not load preset"))?;
            set_options(app, automatic, &Params::new(&preset)).await?;
            Ok(Reply::Done("mpd", "Preset loaded successfully"))
        }
        "PRESET_RM" => match automatic.store.remove(Kind::Preset, params.text("name")?)? {
            true => Ok(OK),
            false => Err(Problem::new("mpd", "Could not delete preset")),
        },
        _ => Ok(Reply::AskMympd),
    }
}

pub async fn jukebox(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(automatic) = &app.automatic else {
        return Ok(Reply::AskMympd);
    };
    match method {
        "JUKEBOX_LIST" => {
            let (offset, limit) = (params.id("offset")?, params.id("limit")?);
            let fields = params.texts("fields")?;
            let filter =
                Filter::read(params.expression()?).ok_or_else(|| Problem::invalid("expression"))?;
            let plan = automatic.plan.lock().await.clone();
            let found: Vec<_> = plan
                .iter()
                .zip(0..)
                .filter(|(entry, _)| filter.matches(&entry.song))
                .collect();
            let mut data = Vec::new();
            for (entry, position) in found.iter().skip(offset as usize).take(limit as usize) {
                let mut item = match &entry.album {
                    Some(id) => match app.library.describe_album(id, &fields).await? {
                        Some(album) => album,
                        None => continue,
                    },
                    None => song::in_list(&entry.song, &fields),
                };
                item.insert("Pos".into(), json!(position));
                names::show(app, &mut item);
                data.push(Value::Object(item));
            }
            Ok(Reply::Data(json!({
                "jukeboxMode": automatic.options()?["jukeboxMode"],
                "totalEntities": found.len(),
                "offset": offset,
                "limit": limit,
                "returnedEntities": data.len(),
                "data": data,
            })))
        }
        "JUKEBOX_RM" => {
            let mut positions =
                params.list("positions", |item| item.as_u64().map(|it| it as usize))?;
            positions.sort_unstable_by(|a, b| b.cmp(a));
            positions.dedup();
            let mut plan = automatic.plan.lock().await;
            if positions.first().is_none_or(|last| *last >= plan.len()) {
                return Err(Problem::new(
                    "jukebox",
                    "Could not remove song from jukebox queue",
                ));
            }
            for position in positions {
                plan.remove(position);
            }
            drop(plan);
            app.player.announce("update_jukebox", json!({}));
            Ok(Reply::Done("jukebox", "ok"))
        }
        "JUKEBOX_LENGTH" => {
            let length = automatic.plan.lock().await.len();
            Ok(Reply::Data(json!({ "length": length })))
        }
        "JUKEBOX_APPEND_URIS" => {
            let failed = || Problem::new("jukebox", "Failure adding songs to jukebox queue");
            if automatic.options()?["jukeboxMode"] != "script" {
                return Err(failed());
            }
            let mut songs = Vec::new();
            for uri in params.texts("uris")? {
                let command = Command::new("lsinfo").arg(&uri);
                let found = app.library.mpd.one(command).await;
                let song = mpd::split(&found.map_err(|_| failed())?, "file");
                let song = song.into_iter().find(|song| song::uri(song) == uri);
                songs.push(Planned {
                    album: None,
                    song: song.ok_or_else(failed)?,
                    unique: format!("file {uri}"),
                });
            }
            automatic.plan.lock().await.extend(songs);
            app.player.announce("update_jukebox", json!({}));
            Ok(Reply::Done("jukebox", "ok"))
        }
        "JUKEBOX_CLEAR" | "JUKEBOX_RESTART" => {
            automatic.plan.lock().await.clear();
            app.player.announce("update_jukebox", json!({}));
            app.player.changed.notify_one();
            Ok(Reply::Done("jukebox", "ok"))
        }
        _ => Ok(Reply::AskMympd),
    }
}

#[cfg(test)]
pub fn in_memory() -> Automatic {
    Automatic {
        folder: PathBuf::from("/nowhere"),
        store: crate::store::in_memory(),
        directory: Arc::new(Directory::new(Path::new("/nowhere"))),
        filling: Mutex::default(),
        plan: Mutex::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(pairs: &[(&str, &str)]) -> Pairs {
        pairs
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn counts_from_the_current_song() {
        let status = |state, length, song| {
            pairs(&[("state", state), ("playlistlength", length), ("song", song)])
        };
        assert_eq!(
            missing(&pairs(&[("state", "stop"), ("playlistlength", "0")]), 3),
            Some(3)
        );
        assert_eq!(missing(&status("play", "3", "0"), 3), Some(0));
        assert_eq!(missing(&status("play", "3", "2"), 3), Some(2));
        assert_eq!(missing(&status("pause", "9", "1"), 3), Some(0));
        // A stopped player stays as it is.
        assert_eq!(missing(&status("stop", "1", "0"), 3), None);
    }

    #[test]
    fn never_plans_the_same_artist_twice() {
        let entry = |uri: &str, artist: &str| {
            let song = pairs(&[("file", uri), ("Artist", artist)]);
            Planned {
                album: None,
                unique: unique_value(&song, "Artist"),
                song,
            }
        };
        let mut plan = vec![entry("1", "Alice")];
        plan_ahead(
            &mut plan,
            vec![entry("2", "ALICE"), entry("3", "Bob"), entry("4", "Bob")],
            9,
        );
        assert_eq!(plan.len(), 2);
        // Without the tag, each song is on its own.
        let bare = |uri: &str| unique_value(&pairs(&[("file", uri)]), "Artist");
        assert_ne!(bare("5"), bare("6"));
    }

    #[test]
    fn combines_filters() {
        assert_eq!(wanted("", ""), "(modified-since '0')");
        assert_eq!(wanted("((a == 'b'))", ""), "((a == 'b'))");
        assert_eq!(
            wanted("", "((a == 'b'))"),
            "((modified-since '0') AND (!((a == 'b'))))"
        );
    }

    #[test]
    fn checks_only_its_own_options() {
        let check =
            |options: Value| check_options(&Params::new(&options)).map(|options| options.len());
        assert_eq!(
            check(json!({ "random": 7, "autoPlay": true, "jukeboxQueueLength": 5 })),
            Ok(2)
        );
        assert!(check(json!({ "jukeboxQueueLength": 0 })).is_err());
        assert!(check(json!({ "jukeboxMode": "nope" })).is_err());
        assert!(check(json!({ "jukeboxFilterInclude": "nonsense" })).is_err());
    }
}
