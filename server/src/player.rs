//! What MPD is doing right now, and the live updates about it.

use crate::{
    mpd::{self, Client, Command, Connection, Error, Pairs, SharedAddress},
    song, triggers,
};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{Notify, broadcast},
    time::sleep,
};

const RETRY: Duration = Duration::from_secs(1);
const WATCHED: &str = "playlist player mixer options output database update stored_playlist sticker subscription \
     message partition neighbor mount";

/// Things MPD doesn't remember.
#[derive(Default)]
struct Memory {
    song_id: Option<i64>,
    last_song_id: Option<i64>,
    started_at: i64,
    jukebox_error: String,
}

impl Memory {
    fn notice(&mut self, status: &Pairs, now: i64) {
        let song_id = mpd::number(status, "songid");
        if song_id != self.song_id {
            self.last_song_id = self.song_id.or(self.last_song_id);
            self.song_id = song_id;
            self.started_at = now - mpd::number(status, "elapsed").unwrap_or(0);
        }
    }
}

pub struct Player {
    pub mpd: Client,
    memory: Mutex<Memory>,
    events: broadcast::Sender<String>,
    /// What MPD reports, as numbers of trigger events.
    news: broadcast::Sender<i64>,
    /// Wakes up the jukebox.
    pub changed: Notify,
    /// Whether there is no myMPD that announces everything else.
    alone: bool,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs() as i64)
}

fn describe(status: &Pairs, memory: &Memory) -> Value {
    let number = |name, missing| mpd::number(status, name).unwrap_or(missing);
    json!({
        "state": mpd::get(status, "state").unwrap_or("unknown"),
        "volume": number("volume", -1),
        "songPos": number("song", -1),
        "elapsedTime": number("elapsed", 0),
        "totalTime": number("duration", 0),
        "currentSongId": number("songid", -1),
        "kbitrate": number("bitrate", 0),
        "queueLength": number("playlistlength", 0),
        "queueVersion": number("playlist", 0),
        "nextSongPos": number("nextsong", -1),
        "nextSongId": number("nextsongid", -1),
        "lastSongId": memory.last_song_id.unwrap_or(-1),
        "partition": "default",
        "AudioFormat": song::audio_format(mpd::get(status, "audio")),
        "updateState": number("updating_db", 0),
        "updateCacheState": false,
        "lastError": mpd::get(status, "error").unwrap_or_default(),
        "lastJukeboxError": memory.jukebox_error,
    })
}

impl Player {
    pub fn new(address: SharedAddress, alone: bool) -> Arc<Self> {
        Arc::new(Player {
            mpd: Client::new(address),
            memory: Mutex::default(),
            events: broadcast::channel(64).0,
            news: broadcast::channel(64).0,
            changed: Notify::new(),
            alone,
        })
    }

    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.events.subscribe()
    }

    pub fn events_of_mpd(&self) -> broadcast::Receiver<i64> {
        self.news.subscribe()
    }

    pub fn announce(&self, method: &str, params: Value) {
        let event = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        // Fails only when nobody is listening.
        let _ = self.events.send(event.to_string());
    }

    /// For what myMPD would announce otherwise.
    fn announce_if_alone(&self, method: &str) {
        if self.alone {
            self.announce(method, json!({}));
        }
    }

    pub async fn status(&self) -> Result<Pairs, Error> {
        self.mpd.one(Command::new("status")).await
    }

    pub async fn state(&self) -> Result<Value, Error> {
        let status = self.status().await?;
        let mut memory = self.memory.lock().unwrap();
        memory.notice(&status, now());
        Ok(describe(&status, &memory))
    }

    pub fn started_at(&self) -> i64 {
        self.memory.lock().unwrap().started_at
    }

    /// Why the jukebox stopped, or an empty text. Returns whether this is news.
    pub fn set_jukebox_error(&self, error: &str) -> bool {
        let mut memory = self.memory.lock().unwrap();
        if memory.jukebox_error == error {
            return false;
        }
        memory.jukebox_error = error.to_string();
        true
    }

    pub async fn announce_state(&self, method: &str) -> Result<(), Error> {
        let state = self.state().await?;
        self.announce(method, state);
        Ok(())
    }

    /// Turns changes in MPD into live updates, for as long as the server runs.
    pub async fn watch(self: Arc<Self>) {
        let mut reported = false;
        loop {
            if let Err(error) = self.watch_once(&mut reported).await
                && !reported
            {
                eprintln!("{error}. Trying again every second.");
                reported = true;
            }
            sleep(RETRY).await;
        }
    }

    async fn watch_once(&self, reported: &mut bool) -> Result<(), Error> {
        let mut address = self.mpd.address.subscribe();
        let current = address.borrow_and_update().clone();
        let place = current.place.clone();
        let mut connection = Connection::open(current).await?;
        // Changes since the last connection were missed.
        self.announce_state("update_state").await?;
        self.announce_if_alone("mpd_connected");
        eprintln!("Connected to MPD at {place}");
        *reported = false;
        let _ = self.news.send(triggers::CONNECTED);
        loop {
            // MPD remembers what changes while nobody waits, so nothing gets lost in between.
            let changes = tokio::select! {
                changes = connection.idle(WATCHED) => changes,
                _ = address.changed() => Err(Error::Offline("the address has changed".into())),
            };
            if changes.is_err() {
                let _ = self.news.send(triggers::DISCONNECTED);
                self.announce_if_alone("mpd_disconnected");
            }
            for subsystem in changes? {
                if let Some(event) = triggers::event_of(&subsystem) {
                    let _ = self.news.send(event);
                }
                if ["playlist", "player"].contains(&subsystem.as_str()) {
                    self.changed.notify_one();
                }
                match subsystem.as_str() {
                    "playlist" => self.announce_state("update_queue").await?,
                    "player" => self.announce_state("update_state").await?,
                    "mixer" => {
                        let volume = mpd::number(&self.status().await?, "volume").unwrap_or(-1);
                        self.announce("update_volume", json!({ "volume": volume }));
                    }
                    "options" => self.announce("update_options", json!({})),
                    "output" => self.announce("update_outputs", json!({})),
                    "stored_playlist" => self.announce_if_alone("update_stored_playlist"),
                    "database" => self.announce_if_alone("update_database"),
                    "update" => {
                        let busy = mpd::number(&self.status().await?, "updating_db").is_some();
                        let event = if busy {
                            "update_started"
                        } else {
                            "update_finished"
                        };
                        self.announce_if_alone(event);
                    }
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(pairs: &[(&str, &str)]) -> Pairs {
        pairs
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn describes_a_stopped_player_without_volume_control() {
        let stopped = status(&[("state", "stop"), ("playlist", "4")]);
        let state = describe(&stopped, &Memory::default());
        assert_eq!(state["volume"], -1);
        assert_eq!(state["currentSongId"], -1);
        assert_eq!(state["queueVersion"], 4);
        assert_eq!(state["lastSongId"], -1);
    }

    #[test]
    fn times_are_whole_seconds() {
        let playing = status(&[("elapsed", "25.913"), ("duration", "119.980")]);
        let state = describe(&playing, &Memory::default());
        assert_eq!(state["elapsedTime"], 25);
        assert_eq!(state["totalTime"], 119);
    }

    #[test]
    fn remembers_the_song_before() {
        let mut memory = Memory::default();
        memory.notice(&status(&[("songid", "7"), ("elapsed", "3.2")]), 1000);
        assert_eq!((memory.last_song_id, memory.started_at), (None, 997));
        memory.notice(&status(&[("songid", "7"), ("elapsed", "9.0")]), 1006);
        assert_eq!(memory.started_at, 997);
        memory.notice(&status(&[]), 1010);
        memory.notice(&status(&[("songid", "8")]), 1020);
        assert_eq!((memory.last_song_id, memory.started_at), (Some(7), 1020));
    }
}
