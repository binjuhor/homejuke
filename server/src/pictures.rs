//! Pictures that don't belong to a song: those of radio stations, and the user's own. Without myMPD,
//! this server fetches them, so that stations never learn who is looking.

use crate::{
    App,
    covers::{KEEP, picture_type},
    files, forward, web,
};
use axum::{
    body::{Body, to_bytes},
    extract::{Path, Query, Request, State},
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    net::IpAddr,
    path::{Path as FilePath, PathBuf},
    time::Duration,
};
use tokio::{fs, net::lookup_host, time::timeout};

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_PICTURE: usize = 4 * 1024 * 1024;
const MAX_REDIRECTS: usize = 3;
const FETCH_AGAIN_AFTER: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// A picture, or nothing if this is something else.
pub fn show(content: Vec<u8>) -> Option<Response> {
    let kind = picture_type(&content)?;
    let headers = [
        (header::CONTENT_TYPE, kind),
        (header::CACHE_CONTROL, KEEP),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    Some((headers, content).into_response())
}

/// Whether an address is on the internet, and not in the home or on this computer.
fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(it) => {
            let [a, b, ..] = it.octets();
            !(it.is_private()
                || it.is_loopback()
                || it.is_link_local()
                || it.is_multicast()
                || a == 0
                || a >= 240
                // Shared by the customers of a provider.
                || (a == 100 && (64..128).contains(&b)))
        }
        IpAddr::V6(it) => match it.to_ipv4_mapped() {
            Some(it) => is_public(IpAddr::V4(it)),
            // The rest is not in use on the internet.
            None => it.segments()[0] & 0xe000 == 0x2000,
        },
    }
}

/// Everyone can save a station, so its picture must not lead to other programs in the home.
async fn leads_outside(uri: &Uri) -> bool {
    let Some(host) = uri.host() else {
        return false;
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let port = uri.port_u16().unwrap_or(80);
    match lookup_host((host, port)).await {
        Ok(found) => {
            let found: Vec<_> = found.collect();
            !found.is_empty() && found.iter().all(|address| is_public(address.ip()))
        }
        Err(_) => false,
    }
}

async fn download(address: &str) -> Option<Vec<u8>> {
    let client = web::client();
    let mut uri: Uri = address.parse().ok()?;
    for _ in 0..=MAX_REDIRECTS {
        if !leads_outside(&uri).await {
            return None;
        }
        let reply = client.get(uri).await.ok()?;
        if reply.status().is_redirection() {
            let next = reply.headers().get(header::LOCATION)?;
            // Only complete addresses. Others are rare.
            uri = next.to_str().ok()?.parse().ok()?;
            continue;
        }
        if !reply.status().is_success() {
            return None;
        }
        let body = to_bytes(Body::new(reply.into_body()), MAX_PICTURE).await;
        return body.ok().map(|body| body.to_vec());
    }
    None
}

async fn is_fresh(file: &FilePath) -> bool {
    let changed = fs::metadata(file).await.and_then(|file| file.modified());
    let age = changed.ok().and_then(|time| time.elapsed().ok());
    age.is_some_and(|age| age < FETCH_AGAIN_AFTER)
}

async fn keep(file: &FilePath, content: &[u8]) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder).await?;
    }
    // Moved into place, so that nobody reads half a picture.
    let new = file.with_extension(format!("new-{:x}", fastrand::u64(..)));
    fs::write(&new, content).await?;
    fs::rename(&new, file).await
}

/// The picture of a station, from the last download or a new one.
pub async fn of_station(app: &App, address: &str) -> Option<Response> {
    let automatic = app.standalone()?;
    if !automatic.has_picture(address) {
        return None;
    }
    let name: String = Sha256::digest(address.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let file = automatic.folder.join("station-pictures").join(name);
    if is_fresh(&file).await
        && let Ok(content) = fs::read(&file).await
    {
        return show(content);
    }
    match timeout(DOWNLOAD_TIMEOUT, download(address)).await.ok()? {
        Some(content) if picture_type(&content).is_some() => {
            if let Err(error) = keep(&file, &content).await {
                eprintln!("Could not keep the picture of a station: {error}");
            }
            show(content)
        }
        // An old one is better than none.
        _ => show(fs::read(&file).await.ok()?),
    }
}

/// Pictures on other servers.
pub async fn remote(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    if app.standalone().is_none() {
        return forward(State(app), request).await;
    }
    let address = query.get("uri").map_or("", String::as_str);
    let picture = of_station(&app, address).await;
    picture.unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
}

/// Pictures that the user has put into the data folder.
pub async fn own(State(app): State<App>, Path(path): Path<String>, request: Request) -> Response {
    let Some(automatic) = app.standalone() else {
        return forward(State(app), request).await;
    };
    let file: Option<PathBuf> = files::find(&automatic.folder.join("pics"), &path);
    let picture = match file {
        Some(file) => fs::read(file).await.ok().and_then(show),
        None => None,
    };
    picture.unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn never_fetches_from_the_home() {
        for address in [
            "127.0.0.1",
            "10.1.2.3",
            "172.20.0.4",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:192.168.1.1",
        ] {
            assert!(!is_public(address.parse().unwrap()), "{address}");
        }
        for address in ["1.1.1.1", "172.32.0.1", "2606:4700::1111"] {
            assert!(is_public(address.parse().unwrap()), "{address}");
        }
        assert!(!leads_outside(&"http://127.0.0.1/a.png".parse().unwrap()).await);
        assert!(!leads_outside(&"http://[::1]:8080/a.png".parse().unwrap()).await);
    }
}
