//! Things in the music folder that MPD doesn't pass on: lyrics and booklets.

use lofty::{
    config::{ParseOptions, ParsingMode},
    file::{AudioFile, FileType},
    flac::FlacFile,
    id3::v2::{Frame, Id3v2Tag, SynchronizedTextFrame, TimestampFormat},
    mpeg::MpegFile,
    ogg::{OpusFile, VorbisFile, tag::VorbisComments},
    probe::Probe,
};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::BufReader,
    path::{Component, Path, PathBuf},
};

/// What files and tags are called, which can be changed in the settings.
pub struct Names {
    pub booklet: String,
    /// Endings of files with lyrics.
    pub plain_file: String,
    pub synced_file: String,
    /// Tags with lyrics.
    pub plain_tag: String,
    pub synced_tag: String,
}

/// Endings of pictures.
const PICTURES: [&str; 6] = ["jpg", "jpeg", "png", "webp", "avif", "gif"];

const MAX_LYRICS: u64 = 1024 * 1024;

/// Something in the music folder. None if it isn't there, or not really inside.
fn locate(music: &Path, relative: &str) -> Option<PathBuf> {
    let relative = Path::new(relative);
    let inside = |part| matches!(part, Component::Normal(_));
    if !relative.components().all(inside) {
        return None;
    }
    let found = music.join(relative).canonicalize().ok()?;
    found
        .starts_with(music.canonicalize().ok()?)
        .then_some(found)
}

pub fn find(music: &Path, relative: &str) -> Option<PathBuf> {
    locate(music, relative).filter(|found| found.is_file())
}

/// A folder in the music folder, or the music folder itself if the name is empty.
pub fn folder(music: &Path, relative: &str) -> Option<PathBuf> {
    locate(music, relative).filter(|found| found.is_dir())
}

/// Web address of the booklet in a song's folder.
pub fn booklet(music: &Path, uri: &str, name: &str) -> Option<String> {
    let relative = Path::new(uri).with_file_name(name);
    let relative = relative.to_str()?;
    find(music, relative).map(|_| format!("/music/{relative}"))
}

/// A picture in a song's folder. Names can leave out the ending.
pub fn picture(music: &Path, uri: &str, names: &[String]) -> Option<PathBuf> {
    names.iter().find_map(|name| {
        let look = |name: &str| find(music, Path::new(uri).with_file_name(name).to_str()?);
        let endings = PICTURES.iter();
        look(name).or_else(|| {
            endings
                .into_iter()
                .find_map(|end| look(&format!("{name}.{end}")))
        })
    })
}

fn entry(synced: bool, language: &str, description: &str, text: &str) -> Option<Value> {
    let text = text.trim_end();
    (!text.is_empty())
        .then(|| json!({ "synced": synced, "lang": language, "desc": description, "text": text }))
}

/// Lyrics in a file next to the song.
fn beside(music: &Path, uri: &str, extension: &str, synced: bool) -> Option<Value> {
    let name = Path::new(uri).with_extension(extension);
    let file = find(music, name.to_str()?)?;
    if file.metadata().ok()?.len() > MAX_LYRICS {
        return None;
    }
    let text = String::from_utf8_lossy(&fs::read(file).ok()?).into_owned();
    let text = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    entry(synced, "", "", &text)
}

fn from_comments(comments: &VorbisComments, names: &Names, found: &mut Vec<Value>) {
    for (name, synced) in [(&names.plain_tag, false), (&names.synced_tag, true)] {
        found.extend(
            comments
                .get_all(name)
                .filter_map(|text| entry(synced, "", "", text)),
        );
    }
}

/// Lines like "[01:20.50]Row me home".
fn lines(content: &[(u32, String)]) -> String {
    let line = |(time, text): &(u32, String)| {
        let (minutes, rest) = (time / 60_000, time % 60_000);
        let text = text.trim();
        format!(
            "[{minutes:02}:{:02}.{:02}]{text}\n",
            rest / 1000,
            rest % 1000 / 10
        )
    };
    content.iter().map(line).collect()
}

fn from_id3(tag: &Id3v2Tag, found: &mut Vec<Value>) {
    for frame in tag {
        match frame {
            Frame::UnsynchronizedText(lyrics) => {
                let language = String::from_utf8_lossy(&lyrics.language);
                let language = language.trim_matches('\0');
                found.extend(entry(false, language, &lyrics.description, &lyrics.content));
            }
            Frame::Binary(binary) if frame.id_str() == "SYLT" => {
                let Ok(lyrics) =
                    SynchronizedTextFrame::parse(&binary.data, ParsingMode::Relaxed, frame.flags())
                else {
                    continue;
                };
                // The other format counts in parts of the sound file, which says nothing about time.
                if lyrics.timestamp_format == TimestampFormat::MS {
                    let language = String::from_utf8_lossy(&lyrics.language);
                    let description = lyrics.description.as_deref().unwrap_or_default();
                    let text = lines(&lyrics.content);
                    found.extend(entry(true, &language, description, &text));
                }
            }
            _ => {}
        }
    }
}

/// Lyrics inside the song. Files that can't be read have none.
fn embedded(file: &Path, names: &Names) -> Vec<Value> {
    let mut found = Vec::new();
    let options = ParseOptions::new()
        .read_properties(false)
        .read_cover_art(false);
    let kind = Probe::open(file)
        .and_then(|probe| Ok(probe.guess_file_type()?))
        .ok()
        .and_then(|probe| probe.file_type());
    let Ok(file) = File::open(file) else {
        return found;
    };
    let mut file = BufReader::new(file);
    match kind {
        Some(FileType::Mpeg) => {
            if let Ok(song) = MpegFile::read_from(&mut file, options)
                && let Some(tag) = song.id3v2()
            {
                from_id3(tag, &mut found);
            }
        }
        Some(FileType::Flac) => {
            if let Ok(song) = FlacFile::read_from(&mut file, options)
                && let Some(comments) = song.vorbis_comments()
            {
                from_comments(comments, names, &mut found);
            }
        }
        Some(FileType::Vorbis) => {
            if let Ok(song) = VorbisFile::read_from(&mut file, options) {
                from_comments(song.vorbis_comments(), names, &mut found);
            }
        }
        Some(FileType::Opus) => {
            if let Ok(song) = OpusFile::read_from(&mut file, options) {
                from_comments(song.vorbis_comments(), names, &mut found);
            }
        }
        _ => {}
    }
    found
}

/// All lyrics of a song: first the plain ones, then those that follow the song.
pub fn lyrics(music: &Path, uri: &str, names: &Names) -> Vec<Value> {
    let mut found: Vec<Value> = beside(music, uri, &names.plain_file, false)
        .into_iter()
        .collect();
    let inside = find(music, uri).map(|file| embedded(&file, names));
    let (synced, plain): (Vec<_>, Vec<_>) = inside
        .unwrap_or_default()
        .into_iter()
        .partition(|entry| entry["synced"] == true);
    found.extend(plain);
    found.extend(beside(music, uri, &names.synced_file, true));
    found.extend(synced);
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_inside_the_music_folder() {
        let root = std::env::temp_dir().join(format!("homejuke-files-{}", std::process::id()));
        let music = root.join("music");
        fs::create_dir_all(music.join("a")).unwrap();
        fs::write(root.join("secret.txt"), "secret").unwrap();
        fs::write(music.join("a/song.txt"), "\u{feff}One\r\nTwo\n\n").unwrap();
        fs::write(music.join("a/booklet.pdf"), "pdf").unwrap();
        std::os::unix::fs::symlink(root.join("secret.txt"), music.join("link.txt")).unwrap();

        assert!(find(&music, "a/song.txt").is_some());
        let outside = root.join("secret.txt");
        for path in ["../secret.txt", "a/../../secret.txt", "link.txt", "a", ""] {
            assert_eq!(find(&music, path), None, "{path}");
        }
        assert_eq!(find(&music, outside.to_str().unwrap()), None);

        let names = Names {
            booklet: "booklet.pdf".into(),
            plain_file: "txt".into(),
            synced_file: "lrc".into(),
            plain_tag: "LYRICS".into(),
            synced_tag: "SYNCEDLYRICS".into(),
        };
        let found = lyrics(&music, "a/song.mp3", &names);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["text"], "One\nTwo");
        assert_eq!(lyrics(&music, "../secret.mp3", &names), Vec::<Value>::new());
        assert_eq!(
            booklet(&music, "a/song.mp3", "booklet.pdf").as_deref(),
            Some("/music/a/booklet.pdf")
        );
        assert_eq!(booklet(&music, "song.mp3", "booklet.pdf"), None);
        fs::write(music.join("a/cover.png"), "png").unwrap();
        fs::write(music.join("a/small.jpg"), "jpg").unwrap();
        let covers = |names: &[&str]| {
            let names: Vec<_> = names.iter().map(ToString::to_string).collect();
            picture(&music, "a/song.mp3", &names)
        };
        assert!(covers(&["none", "cover"]).unwrap().ends_with("a/cover.png"));
        assert!(covers(&["small.jpg"]).unwrap().ends_with("a/small.jpg"));
        assert_eq!(covers(&["../secret.txt", "none"]), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn writes_times_like_lrc_files() {
        let content = [(1_000, "\nOne".to_string()), (80_500, "Two".to_string())];
        assert_eq!(lines(&content), "[00:01.00]One\n[01:20.50]Two\n");
    }
}
