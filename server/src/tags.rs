//! Changes the title and artist inside a song. Runs next to the scripts, since only their container may
//! write to the music folder.

use crate::files;
use lofty::{
    config::WriteOptions,
    file::{AudioFile, TaggedFile, TaggedFileExt},
    probe::Probe,
    tag::{ItemKey, Tag},
};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::{Error, ErrorKind},
    path::Path,
};

const DAMAGED: &str = "This kind of file can't be changed, or it is damaged.";

pub fn read(file: &Path) -> Result<TaggedFile, String> {
    let song = Probe::open(file)
        .and_then(|probe| Ok(probe.guess_file_type()?))
        .and_then(Probe::read);
    song.map_err(|error| {
        eprintln!("Cannot read {}: {error}", file.display());
        DAMAGED.into()
    })
}

pub fn explain(error: &Error) -> String {
    eprintln!("Cannot save a song: {error}");
    match error.kind() {
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => {
            "HomeJuke may not change files in this folder. User 1000 needs permission to write there."
        }
        ErrorKind::StorageFull => "The disk is full.",
        _ => "The file could not be saved.",
    }
    .into()
}

fn set(tag: &mut Tag, key: ItemKey, text: Option<&str>) {
    let Some(text) = text else { return };
    tag.remove_key(key);
    if !text.is_empty() {
        tag.insert_text(key, text.to_string());
    }
}

/// Gives a song another title or artist. An empty text removes it, and what is missing stays as it is.
pub fn rename(
    music: &Path,
    uri: &str,
    title: Option<&str>,
    artist: Option<&str>,
) -> Result<(), String> {
    let file = files::find(music, uri).ok_or("This file isn't there any more.")?;
    // The change is made in a copy that then takes the place of the song. So a power cut can't damage it,
    // and MPD can finish playing the old one. The name doesn't end like that of a song, so MPD ignores it.
    let copy = file.with_file_name(format!(".homejuke-{:016x}.tmp", fastrand::u64(..)));
    let result = change(&file, &copy, title, artist);
    if result.is_err() {
        let _ = fs::remove_file(&copy);
    }
    result
}

fn change(
    file: &Path,
    copy: &Path,
    title: Option<&str>,
    artist: Option<&str>,
) -> Result<(), String> {
    fs::copy(file, copy).map_err(|error| explain(&error))?;
    let mut song = read(copy)?;
    let length = song.properties().duration();
    let main = song.primary_tag_type();
    if song.tag(main).is_none() {
        song.insert_tag(Tag::new(main));
    }
    // Some files have several kinds of tags, and players differ in which they show.
    let kinds: Vec<_> = song.tags().iter().map(Tag::tag_type).collect();
    for kind in kinds {
        if let Some(tag) = song.tag_mut(kind) {
            set(tag, ItemKey::TrackTitle, title);
            set(tag, ItemKey::TrackArtist, artist);
        }
    }
    let saved = song.save_to_path(copy, WriteOptions::default());
    saved.map_err(|error| {
        eprintln!("Cannot write tags to {}: {error}", file.display());
        DAMAGED.to_string()
    })?;

    // Only a copy that is still the same song may replace it.
    let new = read(copy)?;
    let text = |key| {
        let tag = new.tag(main);
        tag.and_then(|tag| tag.get_string(key)).unwrap_or_default()
    };
    let fits = |key, wanted: Option<&str>| wanted.is_none_or(|wanted| text(key) == wanted);
    if new.properties().duration().abs_diff(length).as_millis() > 100
        || !fits(ItemKey::TrackTitle, title)
        || !fits(ItemKey::TrackArtist, artist)
    {
        return Err(DAMAGED.into());
    }
    let synced = File::open(copy).and_then(|copy| copy.sync_all());
    synced
        .and_then(|()| fs::rename(copy, file))
        .map_err(|error| explain(&error))
}

/// What the server asks for.
pub fn answer(music: &Path, call: &Value) -> Result<(), String> {
    let uri = call["uri"].as_str().ok_or("No song")?;
    rename(music, uri, call["title"].as_str(), call["artist"].as_str())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Half a second of silence.
    pub fn sound() -> Vec<u8> {
        let samples = vec![0u8; 8000];
        let mut file = b"RIFF".to_vec();
        file.extend((36 + samples.len() as u32).to_le_bytes());
        file.extend(b"WAVEfmt ");
        file.extend(16u32.to_le_bytes());
        file.extend([1, 0, 1, 0]);
        file.extend(8000u32.to_le_bytes());
        file.extend(16000u32.to_le_bytes());
        file.extend([2, 0, 16, 0]);
        file.extend(b"data");
        file.extend((samples.len() as u32).to_le_bytes());
        file.extend(samples);
        file
    }

    #[test]
    fn renames_only_songs_in_the_music_folder() {
        let root = std::env::temp_dir().join(format!("homejuke-tags-{}", std::process::id()));
        let music = root.join("music");
        fs::create_dir_all(&music).unwrap();
        for file in ["outside.wav", "music/a.wav"] {
            fs::write(root.join(file), sound()).unwrap();
        }
        fs::write(music.join("broken.mp3"), "no song").unwrap();

        let names = || {
            let song = read(&music.join("a.wav")).unwrap();
            let tag = song.primary_tag().unwrap();
            let text = |key| tag.get_string(key).map(str::to_string);
            (text(ItemKey::TrackTitle), text(ItemKey::TrackArtist))
        };
        rename(&music, "a.wav", Some("Tết"), Some("Chi")).unwrap();
        assert_eq!(names(), (Some("Tết".into()), Some("Chi".into())));
        rename(&music, "a.wav", None, Some("")).unwrap();
        assert_eq!(names(), (Some("Tết".into()), None));

        for uri in ["../outside.wav", "missing.wav", "broken.mp3"] {
            assert!(rename(&music, uri, Some("x"), None).is_err(), "{uri}");
        }
        assert_eq!(fs::read(root.join("outside.wav")).unwrap(), sound());
        assert_eq!(fs::read(music.join("broken.mp3")).unwrap(), b"no song");
        // No copies are left behind.
        assert_eq!(fs::read_dir(&music).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }
}
