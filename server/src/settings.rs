//! Settings that affect everyone. This server only keeps them itself when it runs without myMPD.

use crate::{
    App,
    api::{Outcome, Params, Problem, Reply},
    automatic::Automatic,
    files::Names,
    mpd::{self, Address, Command, Pairs},
    store::Kind,
};
use serde_json::{Map, Value, json};
use std::collections::HashSet;

/// Shown instead of a password, and means "keep it" when it comes back.
const HIDDEN: &str = "dontsetpassword";
const TAG_LISTS: [&str; 2] = ["tagList", "smartplsGenerateTagList"];

/// The same as in a new installation of myMPD.
pub fn defaults() -> Map<String, Value> {
    let settings = json!({
        "volumeMin": 0, "volumeMax": 100, "volumeStep": 5, "lastPlayedCount": 2000,
        "tagList": "Album,AlbumArtist,Artist,Disc,Genre,Name,Title,Track,Date,OriginalDate,\
            MUSICBRAINZ_ALBUMID,MUSICBRAINZ_ALBUMARTISTID,MUSICBRAINZ_ARTISTID,\
            MUSICBRAINZ_RELEASETRACKID,MUSICBRAINZ_TRACKID",
        "imageNamesSm": "cover-sm,folder-sm", "imageNamesMd": "cover,folder",
        "imageNamesLg": "cover-lg,folder-lg", "bookletName": "booklet.pdf",
        "lyricsUsltExt": "txt", "lyricsSyltExt": "lrc",
        "lyricsVorbisUslt": "LYRICS", "lyricsVorbisSylt": "SYNCEDLYRICS",
        "smartpls": true, "smartplsInterval": 14_400, "smartplsPrefix": "myMPDsmart",
        "smartplsGenerateTagList": "",
    });
    settings.as_object().cloned().unwrap_or_default()
}

/// All settings with the values they have now.
pub struct Settings(Map<String, Value>);

impl Settings {
    /// While myMPD is there, it keeps its own, and these are the defaults.
    pub fn of(app: &App) -> Self {
        let mut settings = defaults();
        if let Some(automatic) = app.standalone() {
            match automatic.store.all(Kind::Setting) {
                Ok(saved) => settings.extend(saved),
                Err(error) => eprintln!("Cannot read the settings: {error}"),
            }
        }
        Settings(settings)
    }

    pub fn text(&self, name: &str) -> &str {
        self.0[name].as_str().unwrap_or_default()
    }

    pub fn number(&self, name: &str) -> i64 {
        self.0[name].as_i64().unwrap_or(0)
    }

    pub fn flag(&self, name: &str) -> bool {
        self.0[name] == true
    }

    /// The parts of a text with commas.
    pub fn list(&self, name: &str) -> Vec<String> {
        parts(self.text(name)).map(String::from).collect()
    }

    /// Whether the volume is between the limits. Without limits, MPD checks it.
    pub fn allows_volume(&self, volume: i64) -> bool {
        (self.number("volumeMin")..=self.number("volumeMax")).contains(&volume)
    }

    pub fn names(&self) -> Names {
        let text = |name: &str| self.text(name).to_string();
        Names {
            booklet: text("bookletName"),
            plain_file: text("lyricsUsltExt"),
            synced_file: text("lyricsSyltExt"),
            plain_tag: text("lyricsVorbisUslt"),
            synced_tag: text("lyricsVorbisSylt"),
        }
    }
}

fn parts(text: &str) -> impl Iterator<Item = &str> {
    text.split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
}

/// A name without a folder, so that nothing outside the song's folder can be meant.
fn is_file_name(text: &str) -> bool {
    !["", ".", ".."].contains(&text) && !text.contains(['/', '\\', '\n', '\r', '\0'])
}

fn is_word(text: &str) -> bool {
    let allowed = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    !text.is_empty() && text.chars().all(allowed)
}

fn check(name: &str, value: &Value, tags: &HashSet<String>) -> Result<(), Problem> {
    let unknown = || Problem::param(name, &format!("Invalid field: \"{name}\""));
    let need = |fits: bool, message: &str| match fits {
        true => Ok(()),
        false => Err(Problem::param(name, message)),
    };
    let range = |min: i64, max: i64, message: &str| {
        let number = value.as_i64().ok_or_else(unknown)?;
        need((min..=max).contains(&number), message)
    };
    let text = || value.as_str().ok_or_else(unknown);
    match name {
        "volumeMin" | "volumeMax" => range(0, 100, "Must be a number between 0 and 100"),
        "volumeStep" => range(1, 25, "Must be a number between 1 and 25"),
        "lastPlayedCount" => range(0, 8192, "Must be a number between 0 and 8192"),
        "smartplsInterval" => range(0, 7_257_600, "Must be zero or a positive number"),
        "smartpls" => need(value.is_boolean(), "Must be a boolean value"),
        "bookletName" | "smartplsPrefix" => need(is_file_name(text()?), "Must be a valid filename"),
        "imageNamesSm" | "imageNamesMd" | "imageNamesLg" => {
            need(parts(text()?).all(is_file_name), "Only filenames allowed")
        }
        "lyricsUsltExt" | "lyricsSyltExt" => {
            need(is_word(text()?), "Must be a valid file extension")
        }
        "lyricsVorbisUslt" | "lyricsVorbisSylt" => {
            need(is_word(text()?), "Must be a valid tag name")
        }
        _ if TAG_LISTS.contains(&name) => need(
            parts(text()?).all(|tag| tags.contains(tag)),
            "Must be a list of MPD tags",
        ),
        _ => Err(unknown()),
    }
}

/// Whether a value makes sense without asking MPD. Tags it doesn't know are left out later.
pub fn fits(name: &str, value: &Value) -> bool {
    TAG_LISTS.contains(&name) || check(name, value, &HashSet::new()).is_ok()
}

/// Tags that MPD reads from songs.
async fn known_tags(app: &App) -> Result<Vec<String>, mpd::Error> {
    let tags = app.library.mpd.one(Command::new("tagtypes")).await?;
    Ok(tags.into_iter().map(|(_, tag)| tag).collect())
}

/// SETTINGS_SET. Saves all of the values or none.
async fn save(app: &App, automatic: &Automatic, params: &Params<'_>) -> Outcome {
    // Only asked if needed, so the others can be changed while MPD is away.
    let any_tags = params
        .all()
        .any(|(name, _)| TAG_LISTS.contains(&name.as_str()));
    let tags = match any_tags {
        true => known_tags(app).await?.into_iter().collect(),
        false => HashSet::new(),
    };
    let mut entries = Vec::new();
    for (name, value) in params.all() {
        check(name, value, &tags)?;
        entries.push((name.as_str(), value));
    }
    let limit = |name: &str| params.all().find(|(other, _)| *other == name);
    let now = Settings::of(app);
    let limit = |name| limit(name).map_or(now.number(name), |(_, it)| it.as_i64().unwrap_or(0));
    if limit("volumeMin") >= limit("volumeMax") {
        // No volume would be allowed.
        let message = "The highest volume must be above the lowest";
        return Err(Problem::param("volumeMax", message));
    }
    automatic.store.set(Kind::Setting, &entries)?;
    app.player.announce("update_options", json!({}));
    Ok(Reply::Done("general", "ok"))
}

/// Where MPD is: as saved in the settings, or else as this server was started.
pub fn address(automatic: Option<&Automatic>, from_start: &str) -> Address {
    let mut address = Address {
        place: from_start.to_string(),
        password: String::new(),
    };
    let Some(automatic) = automatic else {
        return address;
    };
    let saved = |name| automatic.store.get(Kind::Connection, name).ok().flatten();
    if let Some(place) = saved("place") {
        address.place = place.as_str().unwrap_or(from_start).to_string();
    }
    if let Some(password) = saved("password") {
        address.password = password.as_str().unwrap_or_default().to_string();
    }
    address
}

/// The host and port of an address. IPv6 addresses have more colons.
fn split_place(place: &str) -> (&str, i64) {
    let (host, port) = place.rsplit_once(':').unwrap_or((place, ""));
    let host = host.trim_start_matches('[').trim_end_matches(']');
    (host, port.parse().unwrap_or(6600))
}

/// CONNECTION_SAVE
fn connect(app: &App, automatic: &Automatic, params: &Params<'_>) -> Outcome {
    let now = app.address.borrow().clone();
    let (host, mut port) = split_place(&now.place);
    let mut host = host.to_string();
    let mut password = now.password.clone();
    for (name, value) in params.all() {
        let unknown = || Problem::param(name, &format!("Invalid field: \"{name}\""));
        match name.as_str() {
            "mpdHost" => {
                host = value.as_str().ok_or_else(unknown)?.trim().to_string();
                if host.is_empty() || host.contains(['/', ' ', '\n', '\r', '\0', '[', ']']) {
                    return Err(Problem::param(name, "Must be a host name or an address"));
                }
            }
            "mpdPort" => {
                port = value.as_i64().ok_or_else(unknown)?;
                if !(1024..=65_535).contains(&port) {
                    let message = "Allowed port range is between 1024 and 65535";
                    return Err(Problem::param(name, message));
                }
            }
            "mpdPass" => match value.as_str().ok_or_else(unknown)? {
                HIDDEN => {}
                new => password = new.to_string(),
            },
            _ => return Err(unknown()),
        }
    }
    let place = match host.contains(':') {
        true => format!("[{host}]:{port}"),
        false => format!("{host}:{port}"),
    };
    let new = Address { place, password };
    if new != now {
        let entries = [
            ("place", &json!(new.place)),
            ("password", &json!(new.password)),
        ];
        automatic.store.set(Kind::Connection, &entries)?;
        app.address.send_replace(new);
    }
    Ok(Reply::Done("mpd", "ok"))
}

pub async fn change(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    match (app.standalone(), method) {
        (Some(automatic), "SETTINGS_SET") => save(app, automatic, params).await,
        (Some(automatic), _) => connect(app, automatic, params),
        (None, _) => Ok(Reply::AskMympd),
    }
}

/// The options that MPD keeps, in the form that the app knows.
fn describe_options(status: &Pairs, replaygain: &Pairs) -> Value {
    let on = |name| mpd::get(status, name) == Some("1");
    let mode = |name| mpd::get(status, name).unwrap_or("0");
    let decimal = |name, missing: f64| {
        let number = mpd::get(status, name).and_then(|text| text.parse::<f64>().ok());
        number.filter(|it| it.is_finite()).unwrap_or(missing)
    };
    json!({
        "mpdConnected": true,
        "random": on("random"), "repeat": on("repeat"),
        "single": mode("single"), "consume": mode("consume"),
        "crossfade": mpd::number(status, "xfade").unwrap_or(0),
        "mixrampDb": decimal("mixrampdb", 0.0), "mixrampDelay": decimal("mixrampdelay", -1.0),
        "replaygain": mpd::get(replaygain, "replay_gain_mode").unwrap_or("off"),
    })
}

/// SETTINGS_GET, except for what other parts of this server add. Works while MPD is away.
pub async fn describe(app: &App) -> Value {
    let settings = Settings::of(app);
    let address = app.address.borrow().clone();
    let (host, port) = split_place(&address.place);
    let commands = [
        Command::new("status"),
        Command::new("replay_gain_status"),
        Command::new("commands"),
        Command::new("tagtypes"),
    ];
    let replies = app.library.mpd.run(&commands).await;
    let none = Pairs::new();
    let (partition, commands, tags) = match replies.as_deref() {
        Ok([status, replaygain, commands, tags]) => {
            (describe_options(status, replaygain), commands, tags)
        }
        _ => (json!({ "mpdConnected": false }), &none, &none),
    };
    let known: HashSet<&str> = tags.iter().map(|(_, tag)| tag.as_str()).collect();
    let mut result = settings.0.clone();
    for name in TAG_LISTS {
        let mut list = settings.list(name);
        list.retain(|tag| known.contains(tag.as_str()));
        result.insert(name.into(), json!(list));
    }
    let password = if address.password.is_empty() {
        ""
    } else {
        HIDDEN
    };
    for (name, value) in [
        ("mpdHost", json!(host)),
        ("mpdPort", json!(port)),
        ("mpdPass", json!(password)),
        (
            "features",
            json!({
                "featStickers": commands.iter().any(|(_, name)| name == "sticker"),
                "featLibrary": app.music.is_some(),
            }),
        ),
        ("partition", partition),
    ] {
        result.insert(name.into(), value);
    }
    Value::Object(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_values() {
        let tags = HashSet::from(["Artist".to_string()]);
        let fits = |name: &str, value: Value| check(name, &value, &tags).is_ok();
        for (name, value) in defaults() {
            assert!(TAG_LISTS.contains(&name.as_str()) || fits(&name, value));
        }
        assert!(fits("tagList", json!("Artist, ")) && !fits("tagList", json!("Artist,Bogus")));
        assert!(fits("volumeStep", json!(25)) && !fits("volumeStep", json!(26)));
        assert!(!fits("volumeStep", json!("5")) && !fits("nope", json!(1)));
        assert!(!fits("bookletName", json!("../secret.pdf")) && !fits("bookletName", json!("..")));
        assert!(!fits("imageNamesSm", json!("cover,a/b")) && fits("imageNamesSm", json!("")));
        assert!(!fits("lyricsUsltExt", json!("a.b")));
    }

    #[test]
    fn splits_addresses() {
        assert_eq!(split_place("mpd:6601"), ("mpd", 6601));
        assert_eq!(split_place("[::1]:6600"), ("::1", 6600));
        assert_eq!(split_place("mpd"), ("mpd", 6600));
    }

    #[test]
    fn describes_options() {
        let pairs = |pairs: &[(&str, &str)]| -> Pairs {
            let pairs = pairs.iter();
            pairs.map(|(a, b)| (a.to_string(), b.to_string())).collect()
        };
        let status = pairs(&[("random", "1"), ("single", "oneshot"), ("mixrampdb", "-17")]);
        let options = describe_options(&status, &pairs(&[("replay_gain_mode", "track")]));
        assert_eq!(
            (&options["random"], &options["repeat"]),
            (&json!(true), &json!(false))
        );
        assert_eq!(
            (&options["single"], &options["consume"]),
            (&json!("oneshot"), &json!("0"))
        );
        assert_eq!(
            (&options["mixrampDb"], &options["mixrampDelay"]),
            (&json!(-17.0), &json!(-1.0))
        );
        assert_eq!(options["replaygain"], "track");
    }
}
