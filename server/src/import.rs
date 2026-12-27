//! Copies what myMPD has saved into the data of this server: "homejuke-server import <folder>".
//! Only reads myMPD's folder. Ratings, play counts and playlists are in MPD and stay there.

use crate::{
    history, home, settings,
    store::{Kind, Store},
    timers, triggers,
};
use serde_json::{Map, Value, json};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

type Entry = (Kind, String, Value);

/// What gets replaced. How to reach MPD is up to the setup of this server.
const KINDS: [Kind; 7] = [
    Kind::Option,
    Kind::Preset,
    Kind::SmartPlaylist,
    Kind::Station,
    Kind::Variable,
    Kind::List,
    Kind::Setting,
];

/// myMPD's files for options, and what they are called here.
const OPTIONS: [(&str, &str); 11] = [
    ("auto_play", "autoPlay"),
    ("jukebox_playlist", "jukeboxPlaylist"),
    ("jukebox_queue_length", "jukeboxQueueLength"),
    ("jukebox_uniq_tag", "jukeboxUniqTag"),
    ("jukebox_last_played", "jukeboxLastPlayed"),
    ("jukebox_ignore_hated", "jukeboxIgnoreHated"),
    ("jukebox_autostart", "jukeboxAutostart"),
    ("jukebox_filter_include", "jukeboxFilterInclude"),
    ("jukebox_filter_exclude", "jukeboxFilterExclude"),
    ("jukebox_min_song_duration", "jukeboxMinSongDuration"),
    ("jukebox_max_song_duration", "jukeboxMaxSongDuration"),
];
/// In the order of the numbers that myMPD saves.
const JUKEBOX_MODES: [&str; 4] = ["off", "song", "album", "script"];

const SETTINGS: [(&str, &str); 16] = [
    ("volume_min", "volumeMin"),
    ("volume_max", "volumeMax"),
    ("volume_step", "volumeStep"),
    ("last_played_count", "lastPlayedCount"),
    ("tag_list", "tagList"),
    ("image_names_sm", "imageNamesSm"),
    ("image_names_md", "imageNamesMd"),
    ("image_names_lg", "imageNamesLg"),
    ("booklet_name", "bookletName"),
    ("lyrics_uslt_ext", "lyricsUsltExt"),
    ("lyrics_sylt_ext", "lyricsSyltExt"),
    ("lyrics_vorbis_uslt", "lyricsVorbisUslt"),
    ("lyrics_vorbis_sylt", "lyricsVorbisSylt"),
    ("smartpls", "smartpls"),
    ("smartpls_interval", "smartplsInterval"),
    ("smartpls_prefix", "smartplsPrefix"),
];
const TAGS_FOR_LISTS: (&str, &str) = ("smartpls_generate_tag_list", "smartplsGenerateTagList");

fn because<E: std::fmt::Display>(path: &Path) -> impl Fn(E) -> String {
    move |error| format!("{}: {error}", path.display())
}

/// None if there is no such file, since myMPD only writes some of them when they are needed.
fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(path) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(because(path)(error)),
    }
}

fn text(path: &Path) -> Result<Option<String>, String> {
    let content = read(path)?.map(String::from_utf8);
    content.transpose().map_err(because(path))
}

/// Files with one JSON object in each line.
fn lines(path: &Path) -> Result<Vec<Value>, String> {
    let content = text(path)?.unwrap_or_default();
    let lines = content.lines().filter(|line| !line.trim().is_empty());
    lines
        .map(|line| serde_json::from_str(line).map_err(because(path)))
        .collect()
}

/// Lists that myMPD saves in the MessagePack format.
fn packed(path: &Path) -> Result<Vec<Value>, String> {
    match read(path)? {
        Some(content) if !content.is_empty() => {
            rmp_serde::from_slice(&content).map_err(because(path))
        }
        _ => Ok(Vec::new()),
    }
}

/// A value from a file of its own, in the type that this server uses.
fn typed(like: &Value, text: &str) -> Option<Value> {
    let text = text.trim_end_matches(['\n', '\r']);
    Some(match like {
        Value::Bool(_) => json!(text.parse::<bool>().ok()?),
        Value::Number(_) => json!(text.parse::<i64>().ok()?),
        _ => json!(text),
    })
}

fn values(
    folder: &Path,
    names: &[(&str, &str)],
    kind: Kind,
    known: &Map<String, Value>,
    check: impl Fn(&str, &Value) -> bool,
    entries: &mut Vec<Entry>,
) -> Result<(), String> {
    for (file, name) in names {
        let Some(text) = text(&folder.join(file))? else {
            continue;
        };
        match typed(&known[*name], &text).filter(|value| check(name, value)) {
            Some(value) => entries.push((kind, name.to_string(), value)),
            None => eprintln!("Left out {file}, since its value makes no sense here."),
        }
    }
    Ok(())
}

/// Takes the name out of an entry.
fn named(mut entry: Value, name: &str) -> Option<(String, Value)> {
    let name = entry.as_object_mut()?.shift_remove(name)?;
    Some((name.as_str()?.to_string(), entry))
}

/// Players other than the main one don't exist here.
fn is_here(entry: &Value) -> bool {
    let partition = entry["partition"].as_str().unwrap_or("default");
    ["default", "!all!"].contains(&partition)
}

/// myMPD keeps a list of streams for a station. The first one is played.
fn station(mut station: Value) -> Option<(String, Value)> {
    let name = station["Name"].as_str()?.to_string();
    let fields = station.as_object_mut()?;
    if let Some(Value::Array(streams)) = fields.shift_remove("Streams") {
        let stream = streams.first()?;
        fields.insert("StreamUri".into(), stream["Uri"].clone());
        fields.insert("Codec".into(), stream["Codec"].clone());
        fields.insert("Bitrate".into(), stream["Bitrate"].clone());
    }
    fields.insert("alternativeStreams".into(), json!({}));
    fields.insert("Type".into(), json!("favorite"));
    station["StreamUri"].is_string().then_some((name, station))
}

/// Everything that goes into the database.
fn collect(mympd: &Path, now: i64) -> Result<Vec<Entry>, String> {
    let (state, main) = (mympd.join("state"), mympd.join("state/default"));
    let mut entries = Vec::new();

    let options = crate::automatic::defaults();
    let fine = |_: &str, _: &Value| true;
    values(&main, &OPTIONS, Kind::Option, &options, fine, &mut entries)?;
    if let Some(mode) = text(&main.join("jukebox_mode"))? {
        let mode = mode.trim().parse::<usize>().ok();
        let mode = mode.and_then(|mode| JUKEBOX_MODES.get(mode));
        let mode = json!(mode.unwrap_or(&"off"));
        entries.push((Kind::Option, "jukeboxMode".into(), mode));
    }
    let known = settings::defaults();
    let names: Vec<_> = SETTINGS.iter().chain([&TAGS_FOR_LISTS]).copied().collect();
    let kind = Kind::Setting;
    values(&state, &names, kind, &known, settings::fits, &mut entries)?;

    for preset in lines(&main.join("preset_list"))? {
        entries.extend(named(preset, "name").map(|(name, it)| (Kind::Preset, name, it)));
    }
    for variable in lines(&state.join("scriptvars_list"))? {
        if let (Some(key), value @ Value::String(_)) =
            (variable["key"].as_str(), &variable["value"])
        {
            entries.push((Kind::Variable, key.to_string(), value.clone()));
        }
    }
    for entry in packed(&mympd.join("tags/webradio_favorites.mpack"))? {
        entries.extend(station(entry).map(|(name, it)| (Kind::Station, name, it)));
    }
    let rules = mympd.join("smartpls");
    if rules.is_dir() {
        for file in fs::read_dir(&rules).map_err(because(&rules))? {
            let file = file.map_err(because(&rules))?;
            let name = file.file_name().to_string_lossy().into_owned();
            for rule in lines(&file.path())? {
                entries.push((Kind::SmartPlaylist, name.clone(), rule));
            }
        }
    }

    let mut timers = lines(&state.join("timer_list"))?;
    timers.retain(is_here);
    for timer in &mut timers {
        if let Some(timer) = timer.as_object_mut() {
            timer.shift_remove("partition");
            timer.insert("since".into(), json!(now));
        }
    }
    let mut events = lines(&state.join("trigger_list"))?;
    events.retain(is_here);
    for (name, list) in [
        (home::LIST, lines(&state.join("home_list"))?),
        (timers::LIST, timers),
        (triggers::LIST, events),
        (
            history::LIST,
            packed(&main.join("last_played_list.mpack"))?
                .into_iter()
                .map(|song| json!({ "uri": song["uri"], "LastPlayed": song["Last-Played"] }))
                .collect(),
        ),
    ] {
        entries.push((Kind::List, name.into(), Value::Array(list)));
    }
    Ok(entries)
}

/// Copies files, but not folders in it. Returns how many.
fn copy_files(from: &Path, to: &Path) -> Result<usize, String> {
    if !from.is_dir() {
        return Ok(0);
    }
    fs::create_dir_all(to).map_err(because(to))?;
    let mut count = 0;
    for file in fs::read_dir(from).map_err(because(from))? {
        let path = file.map_err(because(from))?.path();
        if let (true, Some(name)) = (path.is_file(), path.file_name()) {
            fs::copy(&path, to.join(name)).map_err(because(&path))?;
            count += 1;
        }
    }
    Ok(count)
}

fn has_files(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|mut files| files.next().is_some())
}

pub fn run(mympd: &Path, data: &Path, replace: bool) -> Result<(), String> {
    if !mympd.join("state").is_dir() {
        return Err(format!(
            "{} is not the data folder of myMPD.",
            mympd.display()
        ));
    }
    let store = Store::open(data).map_err(because(data))?;
    let scripts = data.join("scripts");
    let used = store.is_used().map_err(because(data))? || has_files(&scripts);
    if used && !replace {
        return Err(
            "HomeJuke already has data of its own. Add --replace to replace it. \
             A copy of it is kept."
                .into(),
        );
    }
    let time = SystemTime::now().duration_since(UNIX_EPOCH);
    let now = time.map_or(0, |time| time.as_secs() as i64);
    // Before anything is changed, so that unreadable files stop the import in time.
    let entries = collect(mympd, now)?;
    if used {
        let backup: PathBuf = data.join(format!("before-import-{now}"));
        fs::create_dir_all(&backup).map_err(because(&backup))?;
        store.copy_to(&backup).map_err(because(&backup))?;
        copy_files(&scripts, &backup.join("scripts"))?;
        println!("The data from before is in {}.", backup.display());
    }
    let mut count = copy_files(&mympd.join("scripts"), &scripts)?;
    println!("Scripts: {count}");
    count = 0;
    for folder in ["pics", "pics/thumbs", "pics/backgrounds"] {
        count += copy_files(&mympd.join(folder), &data.join(folder))?;
    }
    println!("Pictures: {count}");
    store.replace_all(&KINDS, &entries).map_err(because(data))?;
    for (kind, what) in [
        (Kind::SmartPlaylist, "Smart playlists"),
        (Kind::Station, "Radio favourites"),
        (Kind::Preset, "Presets"),
        (Kind::Variable, "Variables of scripts"),
        (Kind::Option, "Jukebox options"),
        (Kind::Setting, "Settings"),
    ] {
        let count = entries.iter().filter(|(it, ..)| *it == kind).count();
        println!("{what}: {count}");
    }
    for (kind, name, list) in &entries {
        if let (Kind::List, Value::Array(list)) = (kind, list) {
            println!("Entries in \"{name}\": {}", list.len());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_everything_and_changes_nothing_else() {
        let root = std::env::temp_dir().join(format!("homejuke-import-{}", std::process::id()));
        let (mympd, data) = (root.join("mympd"), root.join("data"));
        for folder in ["state/default", "scripts", "smartpls", "tags"] {
            fs::create_dir_all(mympd.join(folder)).unwrap();
        }
        fs::create_dir_all(&data).unwrap();
        let stations = json!([{
            "Name": "R", "Image": "", "Genres": ["Pop"],
            "Streams": [{ "Uri": "http://r/a", "Codec": "MP3", "Bitrate": 128 }],
        }]);
        let played = json!([{ "Last-Played": 1_798_357_355, "uri": "a.mp3" }]);
        let packed = |value: &Value| rmp_serde::to_vec(value).unwrap();
        for (file, content) in [
            ("state/default/jukebox_mode", b"2".to_vec()),
            ("state/default/jukebox_last_played", b"12".to_vec()),
            ("state/default/preset_list", b"{\"name\": \"Night\", \"random\": true}\n".to_vec()),
            ("state/volume_step", b"7".to_vec()),
            ("state/volume_max", b"700".to_vec()),
            ("state/scriptvars_list", b"{\"key\":\"k\",\"value\":\"a \\\"b\\\"\"}\n".to_vec()),
            ("state/timer_list", b"{\"partition\":\"default\",\"timerid\":101}\n{\"partition\":\"x\",\"timerid\":102}\n".to_vec()),
            ("state/home_list", b"{\"type\":\"icon\"}\n{\"type\":\"widget_iframe\"}\n".to_vec()),
            ("smartpls/Best", b"{\"type\":\"newest\",\"timerange\":60}".to_vec()),
            ("tags/webradio_favorites.mpack", packed(&stations)),
            ("state/default/last_played_list.mpack", packed(&played)),
            ("scripts/A b.lua", b"return 1".to_vec()),
        ] {
            fs::write(mympd.join(file), content).unwrap();
        }
        run(&mympd, &data, false).unwrap();
        let store = Store::open(&data).unwrap();
        let get = |kind, name: &str| store.get(kind, name).unwrap().unwrap_or(Value::Null);
        assert_eq!(get(Kind::Option, "jukeboxMode"), "album");
        assert_eq!(get(Kind::Option, "jukeboxLastPlayed"), 12);
        assert_eq!(get(Kind::Preset, "Night"), json!({ "random": true }));
        assert_eq!(get(Kind::Setting, "volumeStep"), 7);
        assert_eq!(get(Kind::Setting, "volumeMax"), Value::Null);
        assert_eq!(get(Kind::Variable, "k"), "a \"b\"");
        assert_eq!(get(Kind::SmartPlaylist, "Best")["timerange"], 60);
        assert_eq!(get(Kind::Station, "R")["StreamUri"], "http://r/a");
        assert_eq!(store.list(timers::LIST).unwrap().len(), 1);
        assert_eq!(store.list(home::LIST).unwrap()[1]["type"], "widget_iframe");
        let songs = store.list(history::LIST).unwrap();
        assert_eq!(
            songs,
            [json!({ "uri": "a.mp3", "LastPlayed": 1_798_357_355 })]
        );
        assert!(data.join("scripts/A b.lua").is_file());

        // A second time would throw away what has changed since.
        store
            .set(Kind::Setting, &[("volumeStep", &json!(9))])
            .unwrap();
        assert!(run(&mympd, &data, false).is_err());
        assert_eq!(get(Kind::Setting, "volumeStep"), 9);
        fs::write(mympd.join("state/trigger_list"), "{broken").unwrap();
        assert!(run(&mympd, &data, true).is_err());
        assert_eq!(get(Kind::Setting, "volumeStep"), 9);
        fs::write(mympd.join("state/trigger_list"), "").unwrap();
        run(&mympd, &data, true).unwrap();
        assert_eq!(get(Kind::Setting, "volumeStep"), 7);
        let mut files = fs::read_dir(&data).unwrap().map(|it| it.unwrap().path());
        let backup = files.find(|it| it.is_dir() && it.to_string_lossy().contains("before-import"));
        let before = Store::open(&backup.unwrap()).unwrap();
        assert_eq!(
            before.get(Kind::Setting, "volumeStep").unwrap(),
            Some(json!(9))
        );
        fs::remove_dir_all(root).unwrap();
    }
}
