//! Covers, which MPD reads from the song's folder or from the song itself. Small ones still come from
//! myMPD, since they can have files of their own, which MPD doesn't know.

use crate::{App, files, forward, song};
use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use std::collections::HashMap;
use tokio_util::io::ReaderStream;

/// As in myMPD, since covers rarely change.
const KEEP: &str = "private, max-age=604800";

/// The type of a picture by its first bytes. Only pictures that can't contain a script.
fn picture_type(picture: &[u8]) -> Option<&'static str> {
    match picture {
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        [
            _,
            _,
            _,
            _,
            b'f',
            b't',
            b'y',
            b'p',
            b'a',
            b'v',
            b'i',
            b'f',
            ..,
        ] => Some("image/avif"),
        _ => None,
    }
}

/// myMPD answers whenever there is no cover here: it has pictures of radio stations and its own
/// placeholder, and may have a script that looks for covers elsewhere.
pub async fn cover(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    let uri = query.get("uri").map_or("", String::as_str);
    let first = query.get("offset").is_some_and(|offset| offset == "0");
    if !first || uri.is_empty() || song::is_stream(uri) {
        return forward(State(app), request).await;
    }
    let picture = match app.covers.picture(uri).await {
        Ok(picture) => picture,
        Err(error) => {
            eprintln!("{error}");
            None
        }
    };
    let Some((picture, kind)) =
        picture.and_then(|picture| picture_type(&picture).map(|kind| (picture, kind)))
    else {
        return forward(State(app), request).await;
    };
    let headers = [
        (header::CONTENT_TYPE, kind),
        (header::CACHE_CONTROL, KEEP),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    (headers, picture).into_response()
}

/// Booklets. myMPD serves all other files of the music folder, if it knows where that is.
pub async fn booklet(
    State(app): State<App>,
    Path(path): Path<String>,
    request: Request,
) -> Response {
    let is_booklet = path.rsplit('/').next() == Some(files::BOOKLET);
    let file = app
        .music
        .as_deref()
        .filter(|_| is_booklet)
        .and_then(|music| files::find(music, &path));
    let Some(file) = file else {
        return forward(State(app), request).await;
    };
    match tokio::fs::File::open(file).await {
        Ok(file) => {
            let headers = [
                (header::CONTENT_TYPE, "application/pdf"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ];
            (headers, Body::from_stream(ReaderStream::new(file))).into_response()
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_knows_harmless_pictures() {
        assert_eq!(picture_type(b"\xff\xd8\xff\xe0rest"), Some("image/jpeg"));
        assert_eq!(picture_type(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(picture_type(b"RIFF1234WEBPVP8 "), Some("image/webp"));
        assert_eq!(picture_type(b"<svg onload='x'>"), None);
        assert_eq!(picture_type(b"<html>"), None);
        assert_eq!(picture_type(b""), None);
    }
}
