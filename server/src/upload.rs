//! Adds songs from people's devices to the music folder. The server only passes them on to the program for
//! scripts, since only its container may write there.

use crate::{
    App, files, names,
    scripts::{self, NO_REPLY},
    tags,
};
use axum::{
    body::{Body, BodyDataStream, to_bytes},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use lofty::file::{FileType, TaggedFileExt};
use std::{
    collections::HashMap,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, task::spawn_blocking, time::timeout};

/// The app names the same limit.
const MAX_SONG: usize = 500 * 1024 * 1024;
/// How long to wait for more of a song before giving up.
const STALLED: Duration = Duration::from_secs(60);
const MAX_REASON: usize = 4096;
/// Most systems allow 255 bytes.
const MAX_NAME: usize = 255;
const ENDINGS: [&str; 9] = [
    "mp3", "flac", "m4a", "aac", "ogg", "opus", "wav", "aiff", "aif",
];

const BAD_NAME: &str = "This file name can't be used.";
const NOT_A_SONG: &str = "This isn't a song that HomeJuke can play, or the file is damaged.";
const TAKEN: &str = "There is already a file with this name in this folder.";
const TOO_LARGE: &str = "The file is too large. A song can have up to 500 MB.";
const INTERRUPTED: &str = "The upload was interrupted.";

/// A song that is still arriving. Whatever goes wrong, it doesn't stay behind.
struct Partial(PathBuf);

impl Drop for Partial {
    fn drop(&mut self) {
        // Gone already if the song is complete.
        let _ = fs::remove_file(&self.0);
    }
}

/// The kind of song that a name stands for. None if a song can't be called that.
fn kind(name: &str) -> Result<FileType, &'static str> {
    if name.len() > MAX_NAME
        || name.starts_with('.')
        || name.contains(['/', '\\'])
        || name.contains(char::is_control)
    {
        return Err(BAD_NAME);
    }
    let ending = name.rsplit_once('.').map_or("", |(_, ending)| ending);
    let ending = ending.to_ascii_lowercase();
    let known = ENDINGS.contains(&ending.as_str());
    let kind = known.then(|| FileType::from_ext(&ending)).flatten();
    kind.ok_or(NOT_A_SONG)
}

/// Gives a complete song its real name.
fn finish(partial: &Path, target: &Path, expected: FileType) -> Result<(), String> {
    let is_ogg = |kind| matches!(kind, FileType::Vorbis | FileType::Opus | FileType::Speex);
    let found = tags::read(partial).map_err(|_| NOT_A_SONG)?.file_type();
    // MPD goes by the ending, so a song with the wrong one wouldn't play.
    if found != expected && !(is_ogg(found) && is_ogg(expected)) {
        return Err(NOT_A_SONG.into());
    }
    // Takes the name first, since renaming would replace a song that is there already.
    if let Err(error) = fs::File::create_new(target) {
        return Err(match error.kind() {
            ErrorKind::AlreadyExists => TAKEN.into(),
            _ => tags::explain(&error),
        });
    }
    fs::rename(partial, target).map_err(|error| {
        let _ = fs::remove_file(target);
        tags::explain(&error)
    })
}

async fn receive(
    music: &Path,
    folder: &str,
    name: &str,
    content: &mut BodyDataStream,
) -> Result<(), String> {
    let kind = kind(name)?;
    let folder = files::folder(music, folder).ok_or("This folder isn't there any more.")?;
    // The name doesn't end like that of a song, so MPD ignores it until it is complete.
    let partial = Partial(folder.join(format!(".homejuke-{:016x}.tmp", fastrand::u64(..))));
    let file = tokio::fs::File::create_new(&partial.0).await;
    let mut file = file.map_err(|error| tags::explain(&error))?;
    let mut size = 0;
    while let Some(part) = timeout(STALLED, content.next())
        .await
        .map_err(|_| INTERRUPTED)?
    {
        let part = part.map_err(|_| INTERRUPTED)?;
        size += part.len();
        if size > MAX_SONG {
            return Err(TOO_LARGE.into());
        }
        let written = file.write_all(&part).await;
        written.map_err(|error| tags::explain(&error))?;
    }
    let synced = file.sync_all().await;
    synced.map_err(|error| tags::explain(&error))?;
    drop(file);
    let target = folder.join(name);
    let done = spawn_blocking(move || finish(&partial.0, &target, kind)).await;
    done.map_err(|_| NOT_A_SONG)?
}

/// Saves a song in the music folder. Gives back the reason if that isn't possible.
pub async fn save(music: &Path, folder: &str, name: &str, content: Body) -> Result<(), String> {
    let mut content = content.into_data_stream();
    let result = receive(music, folder, name, &mut content).await;
    if result.is_err() {
        // Browsers only show the reason once they have sent everything.
        let mut left = MAX_SONG;
        while let Ok(Some(Ok(part))) = timeout(STALLED, content.next()).await {
            left = left.saturating_sub(part.len());
            if left == 0 {
                break;
            }
        }
    }
    result
}

/// What the browser asks for. Whether the person may do this has been checked before.
pub async fn pass_on(app: &App, query: &HashMap<String, String>, content: Body) -> Response {
    let field = |name: &str| query.get(name).map_or("", String::as_str);
    let (folder, name) = (field("folder"), field("name"));
    let refuse = |reason: String| (StatusCode::UNPROCESSABLE_ENTITY, reason).into_response();
    let reply = match scripts::upload(app, folder, name, content).await {
        Ok(reply) => reply,
        Err(reason) => return refuse(reason),
    };
    match reply.status() {
        StatusCode::OK => {}
        StatusCode::UNPROCESSABLE_ENTITY => {
            let reason = to_bytes(reply.into_body(), MAX_REASON).await;
            let reason = reason.unwrap_or_default();
            return refuse(String::from_utf8_lossy(&reason).into_owned());
        }
        _ => return refuse(NO_REPLY.into()),
    }
    let uri = match folder {
        "" => name.to_string(),
        folder => format!("{folder}/{name}"),
    };
    // The song is saved in any case. If this fails, MPD finds it the next time it looks for new music.
    if let Err(error) = names::read_again(app, "update", &uri).await {
        eprintln!("MPD did not look at the new song: {error:?}");
    }
    StatusCode::OK.into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn saves_only_complete_new_songs_in_the_music_folder() {
        let root = std::env::temp_dir().join(format!("homejuke-upload-{}", std::process::id()));
        let music = root.join("music");
        fs::create_dir_all(music.join("a")).unwrap();
        let sound = tags::tests::sound();
        let send = async |folder: &str, name: &str, content: &[u8]| {
            save(&music, folder, name, Body::from(content.to_vec())).await
        };

        assert_eq!(send("", "Tết \"1\".wav", &sound).await, Ok(()));
        assert_eq!(send("a", "b.WAV", &sound).await, Ok(()));
        assert_eq!(fs::read(music.join("a/b.WAV")).unwrap(), sound);

        fs::write(music.join("mine.wav"), "mine").unwrap();
        assert_eq!(send("", "mine.wav", &sound).await, Err(TAKEN.into()));
        assert_eq!(fs::read(music.join("mine.wav")).unwrap(), b"mine");

        for name in ["../x.wav", "a/x.wav", "a\\x.wav", ".x.wav", "x\n.wav"] {
            assert_eq!(send("", name, &sound).await, Err(BAD_NAME.into()), "{name}");
        }
        let long = format!("{}.wav", "x".repeat(MAX_NAME));
        assert_eq!(send("", &long, &sound).await, Err(BAD_NAME.into()));
        // The wrong ending, no ending, and what isn't sound.
        for name in ["x.mp3", "x.lua", "wav", "x"] {
            assert_eq!(
                send("", name, &sound).await,
                Err(NOT_A_SONG.into()),
                "{name}"
            );
        }
        for content in ["", "no song"] {
            let result = send("", "x.wav", content.as_bytes()).await;
            assert_eq!(result, Err(NOT_A_SONG.into()));
        }
        for folder in ["..", "missing", "/", "a/../.."] {
            assert!(send(folder, "x.wav", &sound).await.is_err(), "{folder}");
        }

        let half = futures_util::stream::iter([
            Ok(sound[..100].to_vec()),
            Err(std::io::Error::other("gone")),
        ]);
        let result = save(&music, "", "half.wav", Body::from_stream(half)).await;
        assert_eq!(result, Err(INTERRUPTED.into()));

        // Nothing else was made, and nothing unfinished is left.
        assert_eq!(fs::read_dir(&music).unwrap().count(), 3);
        assert_eq!(fs::read_dir(music.join("a")).unwrap().count(), 1);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
