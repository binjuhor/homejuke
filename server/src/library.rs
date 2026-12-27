//! Everything about the music itself: search, albums, tags, folders and single songs.

use crate::{
    App,
    api::{OK, Outcome, Params, Problem, Reply},
    ask_mympd, files,
    mpd::{self, Client, Command, Error, Pairs},
    song,
};
use serde_json::{Map, Value, json};
use std::{
    cmp::Ordering,
    collections::{BTreeSet, HashMap},
    sync::Arc,
};
use tokio::sync::Mutex;

/// Songs to read at once for the list of albums.
const PART: usize = 1000;
/// Tags that describe an album. All others belong to single songs.
const ALBUM_TAGS: [&str; 9] = [
    "Album",
    "AlbumArtist",
    "Artist",
    "Genre",
    "Date",
    "OriginalDate",
    "MUSICBRAINZ_ALBUMID",
    "MUSICBRAINZ_ALBUMARTISTID",
    "MUSICBRAINZ_ARTISTID",
];
/// Tags whose values are collected from all songs of an album.
const COLLECTED: [&str; 4] = [
    "Artist",
    "Genre",
    "MUSICBRAINZ_ALBUMARTISTID",
    "MUSICBRAINZ_ARTISTID",
];

/// Quotes a text for MPD's filter language.
pub fn quote(text: &str) -> String {
    let mut quoted = String::from("'");
    for c in text.chars() {
        if matches!(c, '\'' | '"' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    quoted.push('\'');
    quoted
}

/// A filter with a single condition, such as "((Artist == 'Alice'))".
#[derive(Debug, PartialEq)]
struct Condition {
    tag: String,
    exact: bool,
    text: String,
}

impl Condition {
    /// None for any other filter.
    fn read(expression: &str) -> Option<Self> {
        let inner = expression.strip_prefix("((")?.strip_suffix("))")?;
        let (tag, rest) = inner.split_once(' ')?;
        let (operator, quoted) = rest.split_once(' ')?;
        let exact = match operator {
            "==" => true,
            "contains" => false,
            _ => return None,
        };
        let mut chars = quoted.chars();
        let end = chars.next().filter(|c| matches!(c, '\'' | '"'))?;
        let mut text = String::new();
        loop {
            match chars.next()? {
                '\\' => text.push(chars.next()?),
                c if c == end => break,
                c => text.push(c),
            }
        }
        // Anything after the text is another condition.
        chars.next().is_none().then(|| Condition {
            tag: tag.to_string(),
            exact,
            text,
        })
    }

    /// Regardless of upper and lower case, like MPD's own search.
    fn matches(&self, album: &Album) -> bool {
        let wanted = self.text.to_lowercase();
        song::values(&album.tags, &self.tag)
            .iter()
            .any(|value| match self.exact {
                true => value.to_lowercase() == wanted,
                false => value.to_lowercase().contains(&wanted),
            })
    }
}

/// For sorting without regard to upper and lower case.
fn compare_text(a: &str, b: &str) -> Ordering {
    let folded = a.to_lowercase().cmp(&b.to_lowercase());
    folded.then_with(|| a.cmp(b))
}

/// Order of songs on an album.
fn place(song: &Pairs) -> (i64, i64, String) {
    let number = |name| {
        // Some files have "3/12".
        let text = mpd::get(song, name).unwrap_or_default();
        text.split('/')
            .next()
            .unwrap_or_default()
            .trim()
            .parse()
            .unwrap_or(0)
    };
    (number("Disc"), number("Track"), song::uri(song).to_string())
}

#[derive(Debug)]
struct Album {
    id: String,
    /// Tags of the album and file of the first song, in the form of a song.
    tags: Pairs,
    discs: usize,
    songs: usize,
    duration: i64,
    modified: i64,
    added: i64,
}

impl Album {
    /// Needs at least one song.
    fn new(id: String, mut songs: Vec<Pairs>) -> Self {
        songs.sort_by_cached_key(place);
        let first = &songs[0];
        let mut tags = Pairs::new();
        let mut add = |name: &str, value: &str| tags.push((name.to_string(), value.to_string()));
        add("file", song::uri(first));
        for name in ALBUM_TAGS {
            if name == "AlbumArtist" {
                song::album_artists(first)
                    .iter()
                    .for_each(|artist| add(name, artist));
            } else if COLLECTED.contains(&name) {
                let mut known = BTreeSet::new();
                for value in songs.iter().flat_map(|song| song::values(song, name)) {
                    if known.insert(value) {
                        add(name, value);
                    }
                }
            } else if let Some(value) = mpd::get(first, name) {
                add(name, value);
            }
        }
        if let Some(disc) = mpd::get(first, "Disc") {
            add("Disc", disc);
        }
        let newest = |name| {
            let times = songs
                .iter()
                .map(|song| song::timestamp(mpd::get(song, name)));
            times.max().unwrap_or(0)
        };
        let discs: BTreeSet<_> = songs.iter().map(|song| place(song).0).collect();
        Album {
            id,
            discs: discs.len(),
            songs: songs.len(),
            duration: songs.iter().map(song::duration).sum(),
            modified: newest("Last-Modified"),
            added: newest("Added"),
            tags,
        }
    }

    fn describe(&self, fields: &[&str]) -> Map<String, Value> {
        let mut result = Map::new();
        result.insert("Type".into(), json!("album"));
        result.insert("AlbumId".into(), json!(self.id));
        for field in fields {
            let value = match *field {
                "Title" | "Track" => json!(""),
                _ => song::tag(&self.tags, field),
            };
            result.insert(field.to_string(), value);
        }
        let first = song::uri(&self.tags);
        for (name, value) in [
            ("Last-Modified", json!(self.modified)),
            ("Added", json!(self.added)),
            ("uri", json!(first)),
            ("DiscCount", json!(self.discs)),
            ("Duration", json!(self.duration)),
            ("SongCount", json!(self.songs)),
            ("FirstSongUri", json!(first)),
        ] {
            result.insert(name.into(), value);
        }
        result
    }

    /// Under which MPD keeps the rating of an album.
    fn sticker_filter(&self) -> String {
        let double = |text: &str| text.replace('\\', "\\\\").replace('"', "\\\"");
        let mut conditions: Vec<String> = song::values(&self.tags, "AlbumArtist")
            .iter()
            .map(|artist| format!("(AlbumArtist == \"{}\")", double(artist)))
            .collect();
        for name in ["Album", "Date"] {
            if let Some(value) = mpd::get(&self.tags, name) {
                conditions.push(format!("({name} == \"{}\")", double(value)));
            }
        }
        format!("({})", conditions.join(" AND "))
    }
}

#[derive(Default)]
struct Albums {
    /// Time of the database update they were read after.
    version: Option<String>,
    list: Arc<Vec<Album>>,
}

/// Has a connection of its own, so that a long search doesn't delay the buttons of the player.
pub struct Library {
    pub mpd: Client,
    albums: Mutex<Albums>,
}

impl Library {
    pub fn new(address: String) -> Self {
        Library {
            mpd: Client::new(address),
            albums: Mutex::default(),
        }
    }

    /// All albums, read again when the database has changed.
    async fn albums(&self) -> Result<Arc<Vec<Album>>, Error> {
        // Held while reading, so that only the first of several requests does the work.
        let mut albums = self.albums.lock().await;
        let stats = self.mpd.one(Command::new("stats")).await?;
        let version = mpd::get(&stats, "db_update").map(String::from);
        if version.is_none() || albums.version != version {
            albums.list = Arc::new(self.read_albums().await?);
            albums.version = version;
        }
        Ok(albums.list.clone())
    }

    async fn read_albums(&self) -> Result<Vec<Album>, Error> {
        let mut found: HashMap<String, Vec<Pairs>> = HashMap::new();
        let needed = [
            "file",
            "Disc",
            "Track",
            "Time",
            "duration",
            "Last-Modified",
            "Added",
        ];
        for start in (0..).step_by(PART) {
            let command = Command::new("find")
                .arg("((Album != ''))")
                .arg("window")
                .arg(format!("{start}:{}", start + PART));
            let songs = mpd::split(&self.mpd.one(command).await?, "file");
            let count = songs.len();
            for mut song in songs {
                let id = song::album_id(&song);
                if !id.is_empty() {
                    song.retain(|(name, _)| {
                        needed.contains(&name.as_str()) || ALBUM_TAGS.contains(&name.as_str())
                    });
                    found.entry(id).or_default().push(song);
                }
            }
            if count < PART {
                break;
            }
        }
        let albums = found.into_iter().map(|(id, songs)| Album::new(id, songs));
        Ok(albums.collect())
    }

    /// The songs of an album in order, or None if there is no such album.
    async fn album_songs(&self, id: &str) -> Result<Option<Vec<Pairs>>, Error> {
        let albums = self.albums().await?;
        let Some(album) = albums.iter().find(|album| album.id == id) else {
            return Ok(None);
        };
        // Parts of an album with an ID from MusicBrainz can have different names, such as "(Disc 2)".
        let known = ["MUSICBRAINZ_ALBUMID", "Album"]
            .iter()
            .find_map(|tag| mpd::get(&album.tags, tag).map(|value| (tag, value)));
        let Some((tag, value)) = known else {
            return Ok(None);
        };
        let command = Command::new("find").arg(format!("(({tag} == {}))", quote(value)));
        let mut songs = mpd::split(&self.mpd.one(command).await?, "file");
        // Other albums can have the same name.
        songs.retain(|song| song::album_id(song) == id);
        songs.sort_by_cached_key(place);
        Ok(Some(songs))
    }

    /// Addresses of an album's songs, or only of those where a tag has the given value.
    pub async fn album_uris(
        &self,
        id: &str,
        part: Option<(&str, &str)>,
    ) -> Result<Vec<String>, Problem> {
        let songs = self.album_songs(id).await?;
        let mut songs = songs.ok_or_else(|| Problem::new("queue", "Album not found"))?;
        if let Some((tag, value)) = part {
            songs.retain(|song| song::values(song, tag).contains(&value));
            // Otherwise, replacing the queue would only empty it.
            if songs.is_empty() {
                return Err(Problem::new("queue", "No songs found"));
            }
        }
        Ok(songs
            .iter()
            .map(|song| song::uri(song).to_string())
            .collect())
    }

    /// Ratings and the like, or nothing if MPD doesn't have or keep any.
    pub async fn stickers(&self, kind: &str, name: &str) -> Result<Option<Pairs>, Error> {
        let command = Command::new("sticker").arg("list").arg(kind).arg(name);
        match self.mpd.one(command).await {
            Ok(stickers) => Ok(Some(stickers)),
            Err(Error::Refused { .. }) => Ok(None),
            Err(offline) => Err(offline),
        }
    }
}

/// The total is only known on the last page. Behind that, there is nothing to tell where the end was.
pub fn total(offset: i64, limit: i64, returned: usize) -> i64 {
    let returned = returned as i64;
    if returned < limit && (returned > 0 || offset == 0) {
        offset + returned
    } else {
        -1
    }
}

pub async fn run(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    match method {
        "DATABASE_SEARCH" => search(app, params).await,
        "DATABASE_ALBUM_LIST" => albums(app, params).await,
        "DATABASE_ALBUM_DETAIL" => album(app, params).await,
        "DATABASE_TAG_LIST" => tags(app, params).await,
        "DATABASE_FILESYSTEM_LIST" => folder(app, params).await,
        "DATABASE_UPDATE" => update(app, "update", params).await,
        "DATABASE_RESCAN" => update(app, "rescan", params).await,
        "SONG_DETAILS" => details(app, params).await,
        "SONG_COMMENTS" => comments(app, params).await,
        "LYRICS_GET" => lyrics(app, params).await,
        "STATS" => stats(app).await,
        _ => Ok(Reply::AskMympd),
    }
}

async fn search(app: &App, params: &Params<'_>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let expression = params.expression()?;
    let (sort, descending) = (params.text("sort")?, params.flag("sortdesc")?);
    let fields = params.texts("fields")?;
    let mut command = Command::new("search").arg(expression);
    if !sort.is_empty() {
        let direction = if descending { "-" } else { "" };
        command = command.arg("sort").arg(format!("{direction}{sort}"));
    }
    let command = command
        .arg("window")
        .arg(format!("{offset}:{}", offset + limit));
    let songs = mpd::split(&app.library.mpd.one(command).await?, "file");
    Ok(Reply::Data(json!({
        "data": songs.iter().map(|song| song::in_list(song, &fields)).collect::<Vec<_>>(),
        "totalEntities": total(offset, limit, songs.len()),
        "offset": offset,
        "returnedEntities": songs.len(),
        "expression": expression,
        "sort": sort,
        "sortdesc": descending,
    })))
}

async fn albums(app: &App, params: &Params<'_>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let expression = params.expression()?;
    let (sort, descending) = (params.text("sort")?, params.flag("sortdesc")?);
    let fields = params.texts("fields")?;
    let fields: Vec<&str> = fields.iter().map(String::as_str).collect();
    let condition = Condition::read(expression);
    let understood = match &condition {
        Some(condition) => ALBUM_TAGS.contains(&condition.tag.as_str()),
        None => expression.is_empty(),
    };
    // Only classic myMPD uses other filters and orders.
    if !understood || !["Album", "AlbumArtist", "Artist", "Date"].contains(&sort) {
        return Ok(Reply::AskMympd);
    }
    let all = app.library.albums().await?;
    let mut found: Vec<&Album> = all
        .iter()
        .filter(|album| condition.as_ref().is_none_or(|it| it.matches(album)))
        .collect();
    found.sort_by(|a, b| {
        [sort, "Album", "AlbumArtist", "Date"]
            .iter()
            .map(|tag| {
                let text = |album: &Album| song::values(&album.tags, tag).join(", ");
                compare_text(&text(a), &text(b))
            })
            .find(|order| order.is_ne())
            .unwrap_or_else(|| a.id.cmp(&b.id))
    });
    if descending {
        found.reverse();
    }
    let page: Vec<_> = found
        .iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|album| album.describe(&fields))
        .collect();
    Ok(Reply::Data(json!({
        "returnedEntities": page.len(),
        "data": page,
        "totalEntities": found.len(),
        "offset": offset,
        "limit": limit,
        "expression": expression,
        "sort": sort,
        "sortdesc": descending,
        "tag": "Album",
    })))
}

async fn album(app: &App, params: &Params<'_>) -> Outcome {
    let id = params.text("albumid")?;
    let fields = params.texts("fields")?;
    let library = &app.library;
    let not_found = || Problem::new("database", "Album not found");
    let songs = library.album_songs(id).await?.ok_or_else(not_found)?;
    let all = library.albums().await?;
    let album = all.iter().find(|album| album.id == id);
    let album = album.ok_or_else(not_found)?;
    let mut result = album.describe(&ALBUM_TAGS);
    song::add_no_files(&mut result);
    // Only in lists of albums.
    result.remove("Type");
    result.remove("FirstSongUri");
    for (name, value) in [
        (
            "data",
            songs
                .iter()
                .map(|song| song::in_list(song, &fields))
                .collect(),
        ),
        ("totalEntities", json!(songs.len())),
        ("returnedEntities", json!(songs.len())),
        ("offset", json!(0)),
        ("limit", json!(10_000)),
    ] {
        result.insert(name.into(), value);
    }
    let stickers = library.stickers("filter", &album.sticker_filter()).await?;
    song::add_collection_stickers(&mut result, &stickers.unwrap_or_default());
    Ok(Reply::Data(Value::Object(result)))
}

async fn tags(app: &App, params: &Params<'_>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let (tag, descending) = (params.text("tag")?, params.flag("sortdesc")?);
    // Only classic myMPD searches here.
    if !params.text("searchstr")?.is_empty() {
        return Ok(Reply::AskMympd);
    }
    // MPD would take anything else for a filter.
    if tag.is_empty() || !tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err(Problem::invalid("tag"));
    }
    let reply = match app.library.mpd.one(Command::new("list").arg(tag)).await {
        Err(Error::Refused { .. }) => return Err(Problem::invalid("tag")),
        reply => reply?,
    };
    let mut values: Vec<&str> = reply
        .iter()
        .map(|(_, value)| value.as_str())
        .filter(|value| !value.is_empty())
        .collect();
    values.sort_by(|a, b| compare_text(a, b));
    if descending {
        values.reverse();
    }
    let page: Vec<_> = values
        .iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|value| json!({ "Value": value }))
        .collect();
    Ok(Reply::Data(json!({
        "returnedEntities": page.len(),
        "data": page,
        "totalEntities": values.len(),
        "offset": offset,
        "limit": limit,
        "searchstr": "",
        "tag": tag,
        "sortdesc": descending,
        "pics": false,
    })))
}

/// Folders come first, then playlists, then songs.
fn folder_order(entry: &Pairs) -> usize {
    match entry[0].0.as_str() {
        "directory" => 0,
        "playlist" => 1,
        _ => 2,
    }
}

async fn folder(app: &App, params: &Params<'_>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let (path, search) = (params.text("path")?, params.text("searchstr")?);
    let fields = params.texts("fields")?;
    // Classic myMPD can also search here, and look into playlists.
    if params.text("type")? != "dir" || !search.is_empty() {
        return Ok(Reply::AskMympd);
    }
    let mpd = &app.library.mpd;
    let reply = mpd.one(Command::new("lsinfo").arg(path)).await?;
    let mut entries = mpd::split_any(&reply, &["directory", "playlist", "file"]);
    if ["", "/"].contains(&path) {
        // MPD adds the saved playlists here, which are not in any folder.
        let saved = mpd.one(Command::new("listplaylists")).await?;
        entries.retain(|entry| entry[0].0 != "playlist" || !saved.contains(&entry[0]));
    }
    let name = |entry: &Pairs| -> String {
        let uri = &entry[0].1;
        uri.rsplit('/').next().unwrap_or(uri).to_string()
    };
    entries.sort_by(|a, b| {
        let kinds = folder_order(a).cmp(&folder_order(b));
        kinds.then_with(|| compare_text(&name(a), &name(b)))
    });
    let page: Vec<Value> = entries
        .iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|entry| {
            let (kind, uri) = &entry[0];
            let name = name(entry);
            if kind == "file" {
                let mut song = song::in_list(entry, &fields);
                song.insert("Filename".into(), json!(name));
                return Value::Object(song);
            }
            let kind = if kind == "directory" { "dir" } else { "plist" };
            json!({ "Type": kind, "uri": uri, "name": name, "Filename": name })
        })
        .collect();
    let mut result = Map::new();
    song::add_no_files(&mut result);
    result.insert("returnedEntities".into(), json!(page.len()));
    result.insert("data".into(), json!(page));
    result.insert("totalEntities".into(), json!(entries.len()));
    result.insert("offset".into(), json!(offset));
    result.insert("limit".into(), json!(limit));
    result.insert("search".into(), json!(""));
    Ok(Reply::Data(Value::Object(result)))
}

async fn update(app: &App, command: &str, params: &Params<'_>) -> Outcome {
    let command = Command::new(command).arg(params.text("uri")?);
    app.library.mpd.one(command).await?;
    Ok(OK)
}

/// The address of a song in the library. Streams have no details.
fn library_uri<'a>(params: &'a Params<'_>) -> Result<&'a str, Problem> {
    let uri = params.text("uri")?;
    if uri.is_empty() || song::is_stream(uri) {
        return Err(Problem::invalid("uri"));
    }
    Ok(uri)
}

async fn details(app: &App, params: &Params<'_>) -> Outcome {
    let uri = library_uri(params)?;
    // Only myMPD may know if there is a booklet.
    let Some(music) = &app.music else {
        return Ok(Reply::AskMympd);
    };
    let library = &app.library;
    let reply = library.mpd.one(Command::new("lsinfo").arg(uri)).await?;
    let songs = mpd::split(&reply, "file");
    let song = songs.iter().find(|song| song::uri(song) == uri);
    let song = song.ok_or_else(|| Problem::new("mpd", "No such song"))?;
    let stickers = library.stickers("song", uri).await?;
    let booklet = files::booklet(music, uri).unwrap_or_default();
    Ok(Reply::Data(song::details(
        song,
        stickers.as_ref(),
        &booklet,
    )))
}

async fn comments(app: &App, params: &Params<'_>) -> Outcome {
    let command = Command::new("readcomments").arg(library_uri(params)?);
    let comments = app.library.mpd.one(command).await?;
    let data: Map<String, Value> = comments
        .into_iter()
        .map(|(name, value)| (name, json!(value)))
        .collect();
    Ok(Reply::Data(json!({
        "returnedEntities": data.len(),
        "totalEntities": data.len(),
        "data": data,
    })))
}

async fn lyrics(app: &App, params: &Params<'_>) -> Outcome {
    let uri = library_uri(params)?.to_string();
    let Some(music) = app.music.clone() else {
        return Ok(Reply::AskMympd);
    };
    let found = tokio::task::spawn_blocking(move || files::lyrics(&music, &uri)).await;
    let found = found.unwrap_or_default();
    // myMPD may have a script that looks for lyrics elsewhere.
    if found.is_empty() {
        return Ok(Reply::AskMympd);
    }
    Ok(Reply::Data(json!({
        "returnedEntities": found.len(),
        "totalEntities": found.len(),
        "data": found,
    })))
}

async fn stats(app: &App) -> Outcome {
    let stats = app.library.mpd.one(Command::new("stats")).await?;
    let number = |name| mpd::number(&stats, name).unwrap_or(0);
    let mut result = json!({
        "artists": number("artists"),
        "albums": number("albums"),
        "songs": number("songs"),
        "playtime": number("playtime"),
        "uptime": number("uptime"),
        "dbUpdated": number("db_update"),
        "dbPlaytime": number("db_playtime"),
        "mpdProtocolVersion": app.library.mpd.version().await?,
    });
    // The pages also show these for as long as myMPD is there.
    let call = json!({ "jsonrpc": "2.0", "id": 0, "method": "MYMPD_API_STATS", "params": {} });
    let theirs = ask_mympd(app, &call).await.unwrap_or_default();
    for name in [
        "mympdVersion",
        "myMPDuptime",
        "libmpdclientVersion",
        "myMPDuri",
    ] {
        let value = &theirs["result"][name];
        result[name] = if value.is_null() {
            json!("")
        } else {
            value.clone()
        };
    }
    Ok(Reply::Data(result))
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
    fn reads_single_conditions_only() {
        let condition = |tag: &str, exact, text: &str| {
            Some(Condition {
                tag: tag.into(),
                exact,
                text: text.into(),
            })
        };
        let read = Condition::read;
        assert_eq!(
            read("((Artist == 'Alice'))"),
            condition("Artist", true, "Alice")
        );
        let quoted = format!("((Album contains {}))", quote(r#"It's "a" \ b"#));
        assert_eq!(read(&quoted), condition("Album", false, r#"It's "a" \ b"#));
        assert_eq!(read("((Artist == 'x') AND (Genre == 'y'))"), None);
        assert_eq!(read("((Artist != 'x'))"), None);
        assert_eq!(read("((Artist == 'x"), None);
        assert_eq!(read(""), None);
    }

    #[test]
    fn collects_albums_from_their_songs() {
        let part = |file, artist, disc, track, genre| {
            song(&[
                ("file", file),
                ("Album", "Multi"),
                ("AlbumArtist", "Gus"),
                ("Artist", artist),
                ("Disc", disc),
                ("Track", track),
                ("Genre", genre),
                ("duration", "12.5"),
            ])
        };
        let album = Album::new(
            "id".into(),
            vec![
                part("10.flac", "Hal", "1", "10/11", "Folk"),
                part("d2.flac", "Gus", "2", "1", "Pop"),
                part("2.flac", "Gus", "1", "2", "Pop"),
            ],
        );
        assert_eq!((album.songs, album.discs, album.duration), (3, 2, 36));
        assert_eq!(song::uri(&album.tags), "2.flac");
        assert_eq!(song::values(&album.tags, "Artist"), ["Gus", "Hal"]);
        assert_eq!(song::values(&album.tags, "Genre"), ["Pop", "Folk"]);
        let hal = Condition::read("((Artist == 'hal'))").unwrap();
        let part = Condition::read("((Artist == 'ha'))").unwrap();
        assert!(hal.matches(&album) && !part.matches(&album));
    }

    #[test]
    fn finds_the_ratings_of_albums() {
        let tags = [
            ("file", "x"),
            ("Album", "The \"B\""),
            ("Artist", "Eve"),
            ("Date", "1999"),
        ];
        let album = Album::new("id".into(), vec![song(&tags)]);
        assert_eq!(
            album.sticker_filter(),
            r#"((AlbumArtist == "Eve") AND (Album == "The \"B\"") AND (Date == "1999"))"#
        );
    }

    #[test]
    fn sorts_without_regard_to_case() {
        let mut names = vec!["bob", "Chi", "alice", "Alice"];
        names.sort_by(|a, b| compare_text(a, b));
        assert_eq!(names, ["Alice", "alice", "bob", "Chi"]);
    }

    #[test]
    fn totals_are_known_at_the_end() {
        assert_eq!(total(100, 100, 100), -1);
        assert_eq!(total(100, 100, 7), 107);
        assert_eq!(total(0, 100, 0), 0);
        assert_eq!(total(200, 100, 0), -1);
    }
}
