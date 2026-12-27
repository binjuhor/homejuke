//! Saves a song on the device of the person who asks for it.

use crate::{
    App, files,
    mpd::{self, Command},
    names, song,
};
use axum::{
    body::Body,
    extract::{Query, State},
    http::{HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use std::collections::HashMap;
use tokio_util::io::ReaderStream;

const MAX_FILE_NAME: usize = 150;

/// A name that every system accepts for a file, without its ending.
fn file_name(title: &str, artist: &str) -> String {
    let name = match artist.is_empty() {
        true => title.to_string(),
        false => format!("{title} - {artist}"),
    };
    let name: String = name
        .chars()
        .map(|it| match it {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            it if it.is_control() => '_',
            it => it,
        })
        .take(MAX_FILE_NAME)
        .collect();
    match name.trim_matches([' ', '.']) {
        "" => "song".to_string(),
        name => name.to_string(),
    }
}

/// Makes the browser save the file under this name instead of opening it.
fn attachment(name: &str) -> HeaderValue {
    let mut value = String::from("attachment; filename*=UTF-8''");
    for byte in name.bytes() {
        match byte.is_ascii_alphanumeric() || b"-._".contains(&byte) {
            true => value.push(char::from(byte)),
            false => value.push_str(&format!("%{byte:02X}")),
        }
    }
    HeaderValue::from_str(&value).unwrap_or(HeaderValue::from_static("attachment"))
}

fn send(name: &str, length: Option<HeaderValue>, content: Body) -> Response {
    let mut reply = content.into_response();
    let headers = reply.headers_mut();
    let kind = HeaderValue::from_static("application/octet-stream");
    headers.insert(header::CONTENT_TYPE, kind);
    headers.insert(header::CONTENT_DISPOSITION, attachment(name));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Some(length) = length {
        headers.insert(header::CONTENT_LENGTH, length);
    }
    reply
}

/// Only songs that MPD knows, and no other files in the music folder.
async fn from_folder(app: &App, uri: &str) -> Option<Response> {
    let found = app.library.mpd.one(Command::new("lsinfo").arg(uri)).await;
    let songs = mpd::split(&found.ok()?, "file");
    songs.iter().find(|song| song::uri(song) == uri)?;
    let path = files::find(app.music.as_deref()?, uri)?;
    let file = tokio::fs::File::open(path).await.ok()?;
    let length = HeaderValue::from(file.metadata().await.ok()?.len());
    let name = uri.rsplit('/').next().unwrap_or(uri);
    let content = Body::from_stream(ReaderStream::new(file));
    Some(send(name, Some(length), content))
}

/// Songs from links come from their helper, just like when MPD plays them.
async fn from_link(app: &App, uri: &str) -> Option<Response> {
    let address: Uri = uri.parse().ok()?;
    let reply = app.http.get(address).await.ok()?;
    if reply.status() != StatusCode::OK {
        return None;
    }
    // Afterwards, since the helper then knows the name already.
    let (title, artist) = names::of_link(app, uri).await.unwrap_or_default();
    let kind = reply.headers().get(header::CONTENT_TYPE);
    let ending = match kind.and_then(|kind| kind.to_str().ok()) {
        Some("audio/mp4") => "m4a",
        Some("audio/webm") => "webm",
        Some("audio/flac") => "flac",
        _ => "mp3",
    };
    let length = reply.headers().get(header::CONTENT_LENGTH).cloned();
    let name = format!("{}.{ending}", file_name(&title, &artist));
    Some(send(&name, length, Body::new(reply.into_body())))
}

pub async fn download(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let uri = query.get("uri").map_or("", String::as_str);
    let reply = match names::is_from_link(uri) {
        true => from_link(&app, uri).await,
        false if uri.is_empty() || song::is_stream(uri) => None,
        false => from_folder(&app, uri).await,
    };
    reply.unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_safe_file_names() {
        assert_eq!(file_name("Tết", "Chi"), "Tết - Chi");
        assert_eq!(file_name("../a:b\n", ""), "_a_b_");
        assert_eq!(file_name("", ""), "song");
        assert_eq!(file_name(&"é".repeat(500), "").chars().count(), 150);
    }

    #[test]
    fn a_name_can_not_add_headers() {
        let value = attachment("Tết \"1\"\r\nSet-Cookie: x.mp3");
        assert_eq!(
            value.to_str().unwrap(),
            "attachment; filename*=UTF-8''T%E1%BA%BFt%20%221%22%0D%0ASet-Cookie%3A%20x.mp3"
        );
    }
}
