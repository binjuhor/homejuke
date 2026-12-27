//! Covers, which MPD reads from the song's folder or from the song itself. Small ones come from
//! myMPD if it is there, since they can have files of their own, which MPD doesn't know.

use crate::{App, files, forward, pictures, settings::Settings, song, triggers, youtube};
use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::collections::HashMap;
use tokio_util::io::ReaderStream;

/// As in myMPD, since covers rarely change.
pub const KEEP: &str = "private, max-age=604800";

/// The type of a picture by its first bytes. Only pictures that can't contain a script.
pub fn picture_type(picture: &[u8]) -> Option<&'static str> {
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

/// Larger pictures are left out, as when MPD sends them.
const MAX_PICTURE: u64 = 24 * 1024 * 1024;

/// A picture with one of these names in the song's folder.
async fn beside(app: &App, uri: &str, names: &[String]) -> Option<Response> {
    let (music, uri, names) = (app.music.clone()?, uri.to_string(), names.to_vec());
    let read = move || {
        let file = files::picture(&music, &uri, &names)?;
        let fits = file.metadata().ok()?.len() <= MAX_PICTURE;
        fits.then(|| std::fs::read(file).ok())?
    };
    pictures::show(tokio::task::spawn_blocking(read).await.ok()??)
}

/// Shown instead of a missing cover. The app draws its own, but scripts can use this one.
pub const PLACEHOLDER: &str = "/assets/coverimage-notavailable";
const PLACEHOLDER_PICTURE: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#333" d="M0 0h24v24H0z"/><path fill="none" stroke="#aaa" d="M9 17V7l8-2v10"/><circle cx="7" cy="17" r="2" fill="#aaa"/><circle cx="15" cy="15" r="2" fill="#aaa"/></svg>"##;

/// Not an error, since most browsers would report one for every song without a cover.
fn no_cover() -> Response {
    let headers = [
        (header::LOCATION, PLACEHOLDER),
        // Somebody may add a cover soon.
        (header::CACHE_CONTROL, "private, max-age=600"),
    ];
    (StatusCode::FOUND, headers).into_response()
}

pub async fn placeholder(State(app): State<App>, request: Request) -> Response {
    if app.standalone().is_none() {
        return forward(State(app), request).await;
    }
    let headers = [
        (header::CONTENT_TYPE, "image/svg+xml"),
        (header::CACHE_CONTROL, KEEP),
    ];
    (headers, PLACEHOLDER_PICTURE).into_response()
}

/// Any cover, for when there is no myMPD to ask. The best size comes first.
async fn find_cover(app: &App, uri: &str, small: bool) -> Option<Response> {
    if uri.is_empty() {
        return None;
    }
    if let Some(video) = youtube::video(uri) {
        return youtube::cover(app, video, small).await;
    }
    if song::is_stream(uri) {
        let station = app.automatic.as_ref()?.station(uri)?;
        return pictures::of_station(app, station["Image"].as_str()?).await;
    }
    let settings = Settings::of(app);
    let list = |name| settings.list(name);
    let (mut first, last) = match small {
        true => (list("imageNamesSm"), list("imageNamesLg")),
        false => (list("imageNamesLg"), list("imageNamesSm")),
    };
    first.extend(list("imageNamesMd"));
    if let Some(cover) = beside(app, uri, &first).await {
        return Some(cover);
    }
    match app.covers.picture(uri).await {
        Ok(picture) => {
            if let Some(cover) = picture.and_then(pictures::show) {
                return Some(cover);
            }
        }
        Err(error) => eprintln!("{error}"),
    }
    if let Some(cover) = beside(app, uri, &last).await {
        return Some(cover);
    }
    triggers::reply(app, triggers::ALBUM_ART, json!({ "uri": uri })).await
}

/// myMPD answers whenever there is no cover here: it has pictures of radio stations and its own
/// placeholder, and may have a script that looks for covers elsewhere.
pub async fn cover(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    let uri = query.get("uri").map_or("", String::as_str);
    if app.standalone().is_some() {
        let cover = find_cover(&app, uri, false).await;
        return cover.unwrap_or_else(no_cover);
    }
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
    if let Some(cover) = picture.and_then(pictures::show) {
        return cover;
    }
    let script = triggers::reply(&app, triggers::ALBUM_ART, json!({ "uri": uri })).await;
    match script {
        Some(reply) => reply,
        None => forward(State(app), request).await,
    }
}

/// Small covers. A script only has to look for those that no song has.
pub async fn small_cover(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    let uri = query.get("uri").map_or("", String::as_str);
    if app.standalone().is_some() {
        let cover = find_cover(&app, uri, true).await;
        return cover.unwrap_or_else(no_cover);
    }
    let may_look = !uri.is_empty() && !song::is_stream(uri);
    if may_look
        && triggers::has(&app, triggers::ALBUM_ART)
        && !matches!(app.covers.picture(uri).await, Ok(Some(_)))
        && let Some(reply) = triggers::reply(&app, triggers::ALBUM_ART, json!({ "uri": uri })).await
    {
        return reply;
    }
    forward(State(app), request).await
}

/// Booklets. myMPD serves all other files of the music folder, if it knows where that is.
pub async fn booklet(
    State(app): State<App>,
    Path(path): Path<String>,
    request: Request,
) -> Response {
    let is_booklet = path.rsplit('/').next() == Some(Settings::of(&app).text("bookletName"));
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
