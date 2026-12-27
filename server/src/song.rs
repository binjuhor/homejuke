//! Songs in the form that HomeJuke and classic myMPD expect.

use crate::mpd::{self, Pairs};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};

/// Tags that can have several values, and are always sent as a list.
const LISTS: [&str; 12] = [
    "Artist",
    "ArtistSort",
    "AlbumArtist",
    "AlbumArtistSort",
    "Genre",
    "Composer",
    "ComposerSort",
    "Performer",
    "Conductor",
    "Ensemble",
    "MUSICBRAINZ_ARTISTID",
    "MUSICBRAINZ_ALBUMARTISTID",
];
/// Always part of a song, so asking for them changes nothing.
const NOT_TAGS: [&str; 9] = [
    "Duration",
    "Last-Modified",
    "Added",
    "uri",
    "Type",
    "Pos",
    "Priority",
    "id",
    "AudioFormat",
];
/// Stickers with a meaning here.
const NUMBERS: [&str; 7] = [
    "playCount",
    "skipCount",
    "lastPlayed",
    "lastSkipped",
    "elapsed",
    "rating",
    "like",
];
/// Tags of the current song, and on the page about a song.
const SHOWN: [&str; 15] = [
    "Album",
    "AlbumArtist",
    "Artist",
    "Disc",
    "Genre",
    "Name",
    "Title",
    "Track",
    "Date",
    "OriginalDate",
    "MUSICBRAINZ_ALBUMID",
    "MUSICBRAINZ_ALBUMARTISTID",
    "MUSICBRAINZ_ARTISTID",
    "MUSICBRAINZ_RELEASETRACKID",
    "MUSICBRAINZ_TRACKID",
];

pub fn uri(song: &Pairs) -> &str {
    mpd::get(song, "file").unwrap_or_default()
}

pub fn is_stream(uri: &str) -> bool {
    uri.contains("://")
}

pub fn duration(song: &Pairs) -> i64 {
    mpd::number(song, "duration")
        .or_else(|| mpd::number(song, "Time"))
        .unwrap_or(0)
}

pub fn values<'a>(song: &'a Pairs, tag: &str) -> Vec<&'a str> {
    song.iter()
        .filter(|(name, _)| name == tag)
        .map(|(_, value)| value.as_str())
        .collect()
}

pub fn tag(song: &Pairs, name: &str) -> Value {
    if LISTS.contains(&name) {
        return json!(values(song, name));
    }
    let value = mpd::get(song, name);
    if name == "Title" && value.is_none() {
        let uri = uri(song);
        let file = match is_stream(uri) {
            true => uri,
            false => uri.rsplit('/').next().unwrap_or(uri),
        };
        return json!(mpd::get(song, "Name").unwrap_or(file));
    }
    json!(value.unwrap_or_default())
}

/// Artists of the album a song is on. Without a tag for them, these are the artists of the song.
pub fn album_artists(song: &Pairs) -> Vec<&str> {
    let artists = values(song, "AlbumArtist");
    if artists.is_empty() {
        return values(song, "Artist");
    }
    artists
}

/// The same IDs as myMPD: the one from MusicBrainz, or one made of the artist, name and date of the
/// album. Empty for songs that are not on an album.
pub fn album_id(song: &Pairs) -> String {
    let Some(album) = mpd::get(song, "Album") else {
        return String::new();
    };
    if let Some(id) = mpd::get(song, "MUSICBRAINZ_ALBUMID") {
        return id.to_string();
    }
    let artists = album_artists(song);
    if artists.is_empty() {
        return String::new();
    }
    let mut text = format!("{}::{album}", artists.join("::"));
    if let Some(date) = mpd::get(song, "Date") {
        text.push_str("::");
        text.push_str(date);
    }
    let digest = Sha1::digest(text);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Reads MPD's audio formats, such as "44100:24:2", "48000:f:2" and "dsd64:2".
pub fn audio_format(text: Option<&str>) -> Value {
    let parts: Vec<&str> = text.unwrap_or_default().split(':').collect();
    let number = |index: usize| -> i64 {
        parts
            .get(index)
            .and_then(|part| part.parse().ok())
            .unwrap_or(0)
    };
    let dsd_rate = parts[0]
        .strip_prefix("dsd")
        .and_then(|rate| rate.parse::<i64>().ok());
    if let Some(rate) = dsd_rate {
        return json!({ "sampleRate": rate * 44100 / 8, "bits": 225, "channels": number(1) });
    }
    // Numbers that MPD's own library uses for formats without a bit depth.
    let bits = match parts.get(1) {
        Some(&"f") => 224,
        Some(&"dsd") => 225,
        _ => number(1),
    };
    json!({ "sampleRate": number(0), "bits": bits, "channels": number(2) })
}

/// Seconds since 1970 of a time like "2026-12-27T06:00:19Z", or 0.
pub fn timestamp(text: Option<&str>) -> i64 {
    let parts: Vec<i64> = text
        .unwrap_or_default()
        .split(['-', 'T', ':', 'Z', '.'])
        .map_while(|part| part.parse().ok())
        .collect();
    let [year, month, day, hour, minute, second, ..] = parts[..] else {
        return 0;
    };
    // Counts years from March, so that a leap day comes last.
    let year = if month <= 2 { year - 1 } else { year };
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = 365 * year + year / 4 - year / 100 + year / 400 + day_of_year - 719_468;
    days * 86_400 + hour * 3600 + minute * 60 + second
}

fn add_details(result: &mut Map<String, Value>, song: &Pairs) {
    if !is_stream(uri(song)) {
        result.insert("AlbumId".into(), json!(album_id(song)));
    }
    let time = |name| json!(timestamp(mpd::get(song, name)));
    result.insert("Duration".into(), json!(duration(song)));
    result.insert("Last-Modified".into(), time("Last-Modified"));
    result.insert("Added".into(), time("Added"));
    result.insert("uri".into(), json!(uri(song)));
}

fn kind(song: &Pairs) -> Value {
    json!(if is_stream(uri(song)) {
        "stream"
    } else {
        "song"
    })
}

/// A song in search results, folders, albums and playlists.
pub fn in_list(song: &Pairs, fields: &[String]) -> Map<String, Value> {
    let mut result = Map::new();
    result.insert("Type".into(), kind(song));
    for field in fields {
        if !NOT_TAGS.contains(&field.as_str()) {
            result.insert(field.clone(), tag(song, field));
        }
    }
    add_details(&mut result, song);
    result
}

pub fn in_queue(song: &Pairs, fields: &[String]) -> Value {
    let number = |name, missing| json!(mpd::number(song, name).unwrap_or(missing));
    let mut result = Map::new();
    result.insert("id".into(), number("Id", -1));
    result.insert("Pos".into(), number("Pos", -1));
    result.insert("Priority".into(), number("Prio", 0));
    let format = audio_format(mpd::get(song, "Format"));
    result.insert("AudioFormat".into(), format);
    for field in fields {
        if !NOT_TAGS.contains(&field.as_str()) {
            result.insert(field.clone(), tag(song, field));
        }
    }
    add_details(&mut result, song);
    result.insert("Type".into(), kind(song));
    Value::Object(result)
}

/// Ratings, play counts and the like, which MPD keeps apart from the song itself.
fn add_stickers(result: &mut Map<String, Value>, stickers: &Pairs) {
    for name in [
        "playCount",
        "skipCount",
        "lastPlayed",
        "lastSkipped",
        "elapsed",
    ] {
        result.insert(name.into(), json!(0));
    }
    add_opinion(result, stickers);
}

/// What albums and playlists have. Classic myMPD expects a song that was played last from them.
pub fn add_collection_stickers(result: &mut Map<String, Value>, stickers: &Pairs) {
    let none = json!({ "uri": "", "title": "", "pos": 0, "time": 0 });
    result.insert("lastPlayedSong".into(), none);
    add_opinion(result, stickers);
}

/// The rating, the like and all stickers without a meaning here.
fn add_opinion(result: &mut Map<String, Value>, stickers: &Pairs) {
    let mut others = Map::new();
    result.insert("rating".into(), json!(0));
    // 0 for a dislike, 1 for neither and 2 for a like.
    result.insert("like".into(), json!(1));
    let texts = stickers.iter().filter(|(key, _)| key == "sticker");
    for (name, value) in texts.filter_map(|(_, text)| text.split_once('=')) {
        // Other programs can use any name, even that of a tag.
        if NUMBERS.contains(&name) && result.contains_key(name) {
            result.insert(name.into(), json!(value.parse::<i64>().unwrap_or(0)));
        } else {
            others.insert(name.to_string(), json!(value));
        }
    }
    result.insert("sticker".into(), Value::Object(others));
}

/// Everything about a song. The stickers are missing if MPD doesn't keep any.
fn complete(song: &Pairs, stickers: Option<&Pairs>) -> Map<String, Value> {
    let mut result = Map::new();
    for name in SHOWN {
        result.insert(name.into(), tag(song, name));
    }
    add_details(&mut result, song);
    add_no_files(&mut result);
    if let Some(stickers) = stickers {
        add_stickers(&mut result, stickers);
    }
    result
}

/// Classic myMPD expects these with songs, albums and folders.
pub fn add_no_files(result: &mut Map<String, Value>) {
    for (name, value) in [
        ("bookletPath", json!("")),
        ("infoTxtPath", json!("")),
        ("images", json!([])),
        ("embeddedImageCount", json!(0)),
    ] {
        result.insert(name.into(), value);
    }
}

pub fn current(song: &Pairs, started_at: i64, stickers: Option<&Pairs>) -> Value {
    let number = |name| json!(mpd::number(song, name).unwrap_or(-1));
    let mut result = Map::new();
    result.insert("pos".into(), number("Pos"));
    result.insert("currentSongId".into(), number("Id"));
    result.extend(complete(song, stickers));
    result.insert("startTime".into(), json!(started_at));
    Value::Object(result)
}

pub fn details(song: &Pairs, stickers: Option<&Pairs>, booklet: &str) -> Value {
    let mut result = Map::new();
    let format = audio_format(mpd::get(song, "Format"));
    result.insert("AudioFormat".into(), format);
    result.extend(complete(song, stickers));
    result.insert("bookletPath".into(), json!(booklet));
    Value::Object(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(pairs: &[(&str, &str)]) -> Pairs {
        pairs
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn album_ids_match_mympd() {
        let first = song(&[
            ("file", "one.mp3"),
            ("Artist", "Alice"),
            ("Album", "Test Album"),
        ]);
        assert_eq!(album_id(&first), "f2bcddb85ec44bd518c5affb4466658a61158c0a");
        assert_eq!(album_id(&song(&[("file", "untagged.mp3")])), "");
        let mut dated = song(&[
            ("file", "b.flac"),
            ("Artist", "Finn"),
            ("AlbumArtist", "Eve"),
            ("Album", "Rich"),
            ("Date", "2003"),
        ]);
        assert_eq!(album_id(&dated), "6dbd11048b5ed29ff6a1988131367d851077a934");
        dated.push(("MUSICBRAINZ_ALBUMID".into(), "1111-2222".into()));
        assert_eq!(album_id(&dated), "1111-2222");
    }

    #[test]
    fn untitled_songs_are_named_after_their_file() {
        assert_eq!(tag(&song(&[("file", "a/b/song.mp3")]), "Title"), "song.mp3");
        let station = song(&[("file", "http://x/live"), ("Name", "Jazz FM")]);
        assert_eq!(tag(&station, "Title"), "Jazz FM");
    }

    #[test]
    fn lists_stay_lists() {
        let duet = song(&[("file", "x"), ("Artist", "Alice"), ("Artist", "Bob")]);
        assert_eq!(tag(&duet, "Artist"), json!(["Alice", "Bob"]));
        assert_eq!(tag(&duet, "Genre"), json!([]));
        assert_eq!(tag(&duet, "Album"), "");
    }

    #[test]
    fn reads_audio_formats() {
        let format = |rate, bits, channels| json!({ "sampleRate": rate, "bits": bits, "channels": channels });
        assert_eq!(audio_format(Some("44100:24:2")), format(44100, 24, 2));
        assert_eq!(audio_format(Some("dsd64:2")), format(352_800, 225, 2));
        assert_eq!(audio_format(None), format(0, 0, 0));
    }

    #[test]
    fn reads_stickers() {
        let stickers = song(&[
            ("sticker", "rating=8"),
            ("sticker", "mood=a=b"),
            ("sticker", "playCount=3"),
        ]);
        let mut result = Map::new();
        add_stickers(&mut result, &stickers);
        assert_eq!(
            (&result["rating"], &result["playCount"]),
            (&json!(8), &json!(3))
        );
        assert_eq!(result["like"], 1);
        assert_eq!(result["sticker"], json!({ "mood": "a=b" }));
    }

    #[test]
    fn stickers_never_replace_tags() {
        let tags = song(&[("file", "one.mp3"), ("Artist", "Alice")]);
        let stickers = song(&[("sticker", "Artist=x"), ("sticker", "rating=4")]);
        let details = details(&tags, Some(&stickers), "");
        assert_eq!(details["Artist"], json!(["Alice"]));
        assert_eq!(details["sticker"], json!({ "Artist": "x" }));
        assert_eq!(details["rating"], 4);
    }

    #[test]
    fn reads_times() {
        assert_eq!(timestamp(Some("1970-01-01T00:00:00Z")), 0);
        assert_eq!(timestamp(Some("2024-02-29T12:00:00Z")), 1_709_208_000);
        assert_eq!(timestamp(Some("2026-12-27T00:00:00Z")), 1_798_329_600);
        assert_eq!(timestamp(Some("yesterday")), 0);
    }
}
