//! Scripts that run when something happens.

use crate::{
    App, api,
    api::{Outcome, Params, Problem, Reply},
    covers::KEEP,
    history,
    mpd::{self, Command, Pairs},
    scripts::{self, Run},
};
use axum::{
    http::{HeaderValue, header},
    response::Response,
};
use serde_json::{Value, json};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::{
    sync::broadcast::error::RecvError,
    time::{Instant, sleep, sleep_until},
};

pub const LIST: &str = "triggers";
const SCROBBLE: i64 = -1;
const START: i64 = -2;
pub const STOP: i64 = -3;
pub const CONNECTED: i64 = -4;
pub const DISCONNECTED: i64 = -5;
const FEEDBACK: i64 = -6;
const SKIPPED: i64 = -7;
pub const LYRICS: i64 = -8;
pub const ALBUM_ART: i64 = -9;
pub const TAG_ART: i64 = -10;
pub const JUKEBOX: i64 = -11;
pub const SMART_PLAYLISTS: i64 = -12;
pub const PLAYLIST_ART: i64 = -14;
pub const FOLDER_ART: i64 = -15;
/// A song counts as played after half of it, or this long.
const LONG_ENOUGH: Duration = Duration::from_secs(240);
const RETRY: Duration = Duration::from_secs(5);

/// Tags whose values can have a rating.
const RATED_TAGS: [&str; 17] = [
    "Artist",
    "Album",
    "AlbumArtist",
    "Title",
    "Genre",
    "Composer",
    "Performer",
    "Conductor",
    "Work",
    "Ensemble",
    "Location",
    "Label",
    "MUSICBRAINZ_ARTISTID",
    "MUSICBRAINZ_ALBUMID",
    "MUSICBRAINZ_ALBUMARTISTID",
    "MUSICBRAINZ_RELEASETRACKID",
    "MUSICBRAINZ_WORKID",
];

/// The names of all events, as in myMPD, so existing triggers keep working.
const EVENTS: [(&str, i64); 29] = [
    ("mympd_scrobble", SCROBBLE),
    ("mympd_start", START),
    ("mympd_stop", STOP),
    ("mympd_connected", CONNECTED),
    ("mympd_disconnected", DISCONNECTED),
    ("mympd_feedback", FEEDBACK),
    ("mympd_skipped", SKIPPED),
    ("mympd_lyrics", LYRICS),
    ("mympd_albumart", ALBUM_ART),
    ("mympd_tagart", TAG_ART),
    ("mympd_jukebox", JUKEBOX),
    ("mympd_smartpls", SMART_PLAYLISTS),
    ("mympd_bgimage", -13),
    ("mympd_playlistart", PLAYLIST_ART),
    ("mympd_folderart", FOLDER_ART),
    ("mpd_database", 1),
    ("mpd_stored_playlist", 2),
    ("mpd_queue", 4),
    ("mpd_player", 8),
    ("mpd_mixer", 16),
    ("mpd_output", 32),
    ("mpd_options", 64),
    ("mpd_update", 128),
    ("mpd_sticker", 256),
    ("mpd_subscription", 512),
    ("mpd_message", 1024),
    ("mpd_partition", 2048),
    ("mpd_neighbor", 4096),
    ("mpd_mount", 8192),
];

/// The event for what MPD calls a changed subsystem.
pub fn event_of(subsystem: &str) -> Option<i64> {
    let name = match subsystem {
        "playlist" => "queue",
        other => other,
    };
    let mut events = EVENTS.iter();
    let found = events.find(|(event, _)| event.strip_prefix("mpd_") == Some(name));
    found.map(|(_, number)| *number)
}

pub fn events() -> Value {
    let events = EVENTS
        .iter()
        .map(|(name, number)| (name.to_string(), json!(number)));
    Value::Object(events.collect())
}

fn sort(triggers: &mut [Value]) {
    triggers.sort_by_cached_key(|trigger| trigger["name"].as_str().unwrap_or_default().to_string());
}

/// TRIGGER_...
pub fn answer(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(scripts) = &app.scripts else {
        return Ok(Reply::AskMympd);
    };
    let store = scripts.store();
    let done = Ok(Reply::Done("trigger", "ok"));
    let gone = || Problem::new("trigger", "Could not delete trigger");
    match method {
        "TRIGGER_LIST" => {
            let mut triggers = store.list(LIST)?;
            for (trigger, id) in triggers.iter_mut().zip(0..) {
                let event = trigger["event"].as_i64();
                let name = EVENTS.iter().find(|(_, number)| Some(*number) == event);
                *trigger = json!({
                    "id": id,
                    "name": trigger["name"],
                    "event": event,
                    "eventName": name.map_or("", |(name, _)| *name),
                    "partition": trigger["partition"],
                    "script": trigger["script"],
                    "arguments": trigger["arguments"],
                });
            }
            api::page(params, triggers)
        }
        "TRIGGER_SAVE" => {
            let id = params.number("id", -1, u32::MAX.into())?;
            let trigger = json!({
                "name": params.filled("name")?,
                "event": params.number("event", i32::MIN.into(), i32::MAX.into())?,
                "partition": params.filled("partition")?,
                "script": params.filled("script")?,
                "arguments": scripts::arguments(params)?,
            });
            store.change_list(LIST, |triggers| {
                match usize::try_from(id) {
                    Ok(id) => *triggers.get_mut(id).ok_or_else(gone)? = trigger,
                    Err(_) => triggers.push(trigger),
                }
                sort(triggers);
                Ok(())
            })?;
            done
        }
        "TRIGGER_RM" => {
            let id = params.id("id")? as usize;
            store.change_list(LIST, |triggers| {
                if id >= triggers.len() {
                    return Err(gone());
                }
                triggers.remove(id);
                Ok(())
            })?;
            done
        }
        _ => Ok(Reply::AskMympd),
    }
}

/// The scripts for an event, with their arguments.
fn matching(triggers: Vec<Value>, event: i64) -> Vec<(String, Value)> {
    let here = |trigger: &Value| {
        trigger["event"] == event
            && ["default", "!all!"].contains(&trigger["partition"].as_str().unwrap_or_default())
    };
    let found = triggers.into_iter().filter(here);
    found
        .filter_map(|mut trigger| {
            let script = trigger["script"].as_str()?.to_string();
            Some((script, trigger["arguments"].take()))
        })
        .collect()
}

fn scripts_for(app: &App, event: i64) -> Vec<(String, Value)> {
    let triggers = app
        .scripts
        .as_ref()
        .and_then(|scripts| scripts.store().list(LIST).ok());
    matching(triggers.unwrap_or_default(), event)
}

pub fn has(app: &App, event: i64) -> bool {
    !scripts_for(app, event).is_empty()
}

/// Runs the scripts for an event, with more arguments than they have themselves.
pub fn fire(app: &App, event: i64, more: &Value) {
    let Some(scripts) = &app.scripts else {
        return;
    };
    for (script, mut arguments) in scripts_for(app, event) {
        if let (Some(arguments), Some(more)) = (arguments.as_object_mut(), more.as_object()) {
            arguments.extend(more.clone());
        }
        scripts::start(app, scripts, &script, Run::new("trigger", arguments));
    }
}

/// Lets a script answer a request. None if there is no script for this event.
pub async fn reply(app: &App, event: i64, arguments: Value) -> Option<Response> {
    let scripts = app.scripts.as_ref()?;
    let (script, _) = scripts_for(app, event).into_iter().next()?;
    let mut reply = scripts::reply(app, scripts, &script, Run::new("http", arguments)).await;
    // Or every visit of a page would look for the same picture again.
    if reply.status().is_success() {
        let headers = reply.headers_mut().entry(header::CACHE_CONTROL);
        headers.or_insert(HeaderValue::from_static(KEEP));
    }
    Some(reply)
}

/// LIKE and RATING, which MPD keeps.
pub async fn rate(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    if app.scripts.is_none() {
        return Ok(Reply::AskMympd);
    }
    let (sticker, vote) = match method {
        "LIKE" => ("like", params.number("like", 0, 2)?),
        _ => ("rating", params.number("rating", 0, 10)?),
    };
    let (kind, uri) = (params.filled("type")?, params.filled("uri")?);
    if !["song", "playlist", "filter"].contains(&kind) && !RATED_TAGS.contains(&kind) {
        return Err(Problem::invalid("type"));
    }
    // Nothing is saved for no opinion.
    let none = vote == i64::from(sticker == "like");
    let action = if none { "delete" } else { "set" };
    let mut command = Command::new("sticker").arg(action).arg(kind).arg(uri);
    command = command.arg(sticker);
    if !none {
        command = command.arg(vote);
    }
    match app.library.mpd.one(command).await {
        Ok(_) => {}
        // There was none to delete.
        Err(mpd::Error::Refused { .. }) if none => {}
        Err(mpd::Error::Refused { .. }) => {
            return Err(Problem::new("sticker", "Failed to set feedback"));
        }
        Err(offline) => return Err(offline.into()),
    }
    let details = json!({ "uri": uri, "vote": vote.to_string(), "type": sticker });
    fire(app, FEEDBACK, &details);
    Ok(Reply::Done("sticker", "ok"))
}

/// The song that plays now, and for how long somebody has listened to it.
#[derive(Default)]
struct Listening {
    song_id: Option<i64>,
    uri: String,
    heard: Duration,
    /// None while it doesn't play.
    since: Option<Instant>,
    enough: Duration,
    counted: bool,
}

#[derive(Debug, PartialEq)]
enum Heard {
    Enough,
    Skipped,
}

impl Listening {
    fn heard(&self, now: Instant) -> Duration {
        self.heard + self.since.map_or(Duration::ZERO, |since| now - since)
    }

    /// When this song will have played for long enough.
    fn due(&self) -> Option<Instant> {
        let since = self.since.filter(|_| !self.counted)?;
        Some(since + self.enough.saturating_sub(self.heard))
    }

    /// Takes the state of the player and the current song. Returns what happened, and to which song.
    fn notice(&mut self, status: &Pairs, song: &Pairs, now: Instant) -> Vec<(Heard, String)> {
        let mut news = Vec::new();
        self.heard = self.heard(now);
        if self.song_id.is_some() && !self.counted && self.heard >= self.enough {
            self.counted = true;
            news.push((Heard::Enough, self.uri.clone()));
        }
        let playing = mpd::get(status, "state") == Some("play");
        let song_id = mpd::number(status, "songid");
        if song_id != self.song_id {
            // Going on to another song is a skip, stopping is not.
            if self.song_id.is_some() && song_id.is_some() && !self.counted {
                news.push((Heard::Skipped, self.uri.clone()));
            }
            let length = mpd::get(status, "duration").and_then(|length| length.parse().ok());
            let length = Duration::try_from_secs_f64(length.unwrap_or(0.0)).unwrap_or_default();
            *self = Listening {
                song_id,
                uri: mpd::get(song, "file").unwrap_or_default().to_string(),
                // Streams have no end, so only the time counts.
                enough: match length.is_zero() {
                    true => LONG_ENOUGH,
                    false => (length / 2).min(LONG_ENOUGH),
                },
                ..Listening::default()
            };
        }
        self.since = playing.then_some(now);
        news
    }
}

/// Runs scripts for everything that MPD reports and for songs that were played or skipped, for as
/// long as the server runs.
pub async fn follow(app: App) {
    fire(&app, START, &Value::Null);
    let mut events = app.player.events_of_mpd();
    let mut listening = Listening::default();
    loop {
        let due = listening.due();
        let wait = async {
            match due {
                Some(due) => sleep_until(due).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            event = events.recv() => match event {
                Ok(event) => {
                    fire(&app, event, &Value::Null);
                    if ![event_of("player"), Some(CONNECTED)].contains(&Some(event)) {
                        continue;
                    }
                }
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => return,
            },
            () = wait => {}
        }
        // Both at once, so that they belong together.
        let commands = [Command::new("status"), Command::new("currentsong")];
        let replies = app.player.mpd.run(&commands).await;
        let Ok([status, song]) = replies.as_deref() else {
            sleep(RETRY).await;
            continue;
        };
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let now = now.map_or(0, |time| time.as_secs() as i64);
        for (news, uri) in listening.notice(status, song, Instant::now()) {
            let event = match news {
                Heard::Enough => {
                    history::played(&app, &uri, now).await;
                    SCROBBLE
                }
                Heard::Skipped => {
                    history::skipped(&app, &uri, now).await;
                    SKIPPED
                }
            };
            fire(&app, event, &Value::Null);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_what_mpd_reports() {
        assert_eq!(event_of("playlist"), Some(4));
        assert_eq!(event_of("stored_playlist"), Some(2));
        assert_eq!(event_of("mixer"), Some(16));
        assert_eq!(event_of("nonsense"), None);
    }

    #[test]
    fn only_runs_scripts_for_this_player() {
        let trigger = |script: &str, event: i64, partition: &str| json!({ "event": event, "partition": partition, "script": script, "arguments": {} });
        let triggers = vec![
            trigger("a", 4, "default"),
            trigger("b", 4, "!all!"),
            trigger("c", 4, "kitchen"),
            trigger("d", 8, "default"),
        ];
        let found: Vec<_> = matching(triggers, 4)
            .into_iter()
            .map(|(script, _)| script)
            .collect();
        assert_eq!(found, ["a", "b"]);
    }

    fn status(state: &str, id: &str, length: &str) -> Pairs {
        let pairs = [("state", state), ("songid", id), ("duration", length)];
        let pairs = pairs.iter().filter(|(_, value)| !value.is_empty());
        pairs
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn counts_songs_after_half_of_them() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut listening = Listening::default();
        let notice = |listening: &mut Listening, status: Pairs, time| {
            let id = mpd::get(&status, "songid").unwrap_or_default();
            let song = vec![("file".to_string(), format!("{id}.mp3"))];
            listening.notice(&status, &song, time)
        };
        assert_eq!(
            notice(&mut listening, status("play", "1", "60.0"), at(0)),
            []
        );
        assert_eq!(listening.due(), Some(at(30)));
        // A break doesn't count.
        assert_eq!(
            notice(&mut listening, status("pause", "1", "60.0"), at(10)),
            []
        );
        assert_eq!(listening.due(), None);
        assert_eq!(
            notice(&mut listening, status("play", "1", "60.0"), at(100)),
            []
        );
        assert_eq!(listening.due(), Some(at(120)));
        let news = notice(&mut listening, status("play", "1", "60.0"), at(120));
        assert_eq!(news, [(Heard::Enough, "1.mp3".into())]);
        // Only once, and not a skip any more.
        assert_eq!(
            notice(&mut listening, status("play", "2", "60.0"), at(125)),
            []
        );
        let news = notice(&mut listening, status("play", "3", "3.0"), at(130));
        assert_eq!(news, [(Heard::Skipped, "2.mp3".into())]);
        // Too short for the timer to notice in time.
        let news = notice(&mut listening, status("play", "4", "900.0"), at(133));
        assert_eq!(news, [(Heard::Enough, "3.mp3".into())]);
        assert_eq!(listening.due(), Some(at(133 + 240)));
        assert_eq!(notice(&mut listening, status("stop", "", ""), at(140)), []);
    }
}
