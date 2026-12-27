//! Videos whose sound comes through the helper for YouTube. MPD knows nothing about them but the address.

use crate::{App, pictures};
use axum::{
    body::{Body, to_bytes},
    http::Uri,
    response::Response,
};
use std::time::Duration;
use tokio::time::timeout;

/// Host and port. Also part of the addresses in the queue and in playlists, so it must stay the same.
pub const HELPER: &str = "youtube-proxy:5000";
const MAX_COVER: usize = 4 * 1024 * 1024;
const COVER_TIMEOUT: Duration = Duration::from_secs(35);

/// The ID of the video behind an address in the queue.
pub fn video(uri: &str) -> Option<&str> {
    let path = uri.strip_prefix("http://")?.strip_prefix(HELPER)?;
    let id = path.strip_prefix("/stream?id=")?;
    let fits = |it: u8| it.is_ascii_alphanumeric() || it == b'_' || it == b'-';
    (id.len() == 11 && id.bytes().all(fits)).then_some(id)
}

pub async fn cover(app: &App, video: &str, small: bool) -> Option<Response> {
    let size = if small { "&small=1" } else { "" };
    let uri: Uri = format!("http://{HELPER}/cover?id={video}{size}")
        .parse()
        .ok()?;
    let picture = async {
        let reply = app.http.get(uri).await.ok()?;
        if !reply.status().is_success() {
            return None;
        }
        to_bytes(Body::new(reply.into_body()), MAX_COVER).await.ok()
    };
    pictures::show(timeout(COVER_TIMEOUT, picture).await.ok()??.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_video() {
        let of =
            |rest: &str| video(&format!("http://youtube-proxy:5000{rest}")).map(str::to_string);
        assert_eq!(of("/stream?id=dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        for rest in [
            "/stream?id=",
            "/stream?id=dQw4w9WgXcQ&x=1",
            "/stream?id=dQw4w9WgX/Q",
            "/cover?id=dQw4w9WgXcQ",
            ".example.com/stream?id=dQw4w9WgXcQ",
        ] {
            assert_eq!(of(rest), None, "{rest}");
        }
        assert_eq!(video("https://example.com/stream?id=dQw4w9WgXcQ"), None);
    }
}
