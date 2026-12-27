//! Radio stations: the user's favourites, and the public directory https://github.com/jcorporation/webradiodb

use crate::{
    App,
    api::{Outcome, Params, Problem, Reply},
    filter::Filter,
    library::{compare_text, total},
    mpd::Pairs,
    store::{Kind, Store},
};
use axum::body::{Body, to_bytes};
use hyper_rustls::HttpsConnectorBuilder;
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::{Duration, SystemTime},
};
use tokio::{
    sync::Mutex,
    time::{Instant, timeout},
};

const DIRECTORY: &str =
    "https://jcorporation.github.io/webradiodb/db/index/webradiodb-combined.min.json";
const PICTURES: &str = "https://jcorporation.github.io/webradiodb/db/pics/";
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_DIRECTORY: usize = 16 * 1024 * 1024;
/// Without internet, not every search should wait for a download that fails.
const RETRY_AFTER: Duration = Duration::from_secs(60);
const REFRESH_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

const TEXTS: [(&str, &str); 7] = [
    ("Name", "name"),
    ("Image", "image"),
    ("Homepage", "homepage"),
    ("Country", "country"),
    ("Region", "region"),
    ("Description", "description"),
    ("Codec", "codec"),
];
/// What a filter can ask for.
const SEARCHABLE: [&str; 10] = [
    "any",
    "Name",
    "Country",
    "Region",
    "Description",
    "Codec",
    "Bitrate",
    "Genres",
    "Languages",
    "StreamUri",
];
const SORTS: [&str; 5] = ["Name", "Country", "Added", "Last-Modified", "Bitrate"];

/// Stations by the address of their stream.
type Stations = HashMap<String, Value>;

/// The public directory, as last downloaded.
pub struct Directory {
    file: PathBuf,
    stations: RwLock<Arc<Stations>>,
    /// When the last download started. Held during a download, so that there is only one at a time.
    download: Mutex<Option<Instant>>,
}

/// Puts a station of the directory into the form of a favourite.
fn read_station(station: &Value) -> Option<(String, Value)> {
    let uri = station["StreamUri"].as_str()?;
    let or = |name: &str, missing: Value| station.get(name).cloned().unwrap_or(missing);
    let image = station["Image"].as_str().unwrap_or_default();
    let image = match image.is_empty() || image.contains("://") {
        true => image.to_string(),
        false => format!("{PICTURES}{image}"),
    };
    let result = json!({
        "Name": station["Name"].as_str()?,
        "Image": image,
        "Homepage": or("Homepage", json!("")),
        "Country": or("Country", json!("")),
        "Region": or("Region", json!("")),
        "Description": or("Description", json!("")),
        "Added": or("Added", json!(0)),
        "Last-Modified": or("Last-Modified", json!(0)),
        "StreamUri": uri,
        "Codec": or("Codec", json!("")),
        "Bitrate": or("Bitrate", json!(0)),
        "alternativeStreams": or("alternativeStreams", json!({})),
        "Genres": or("Genre", json!([])),
        "Languages": or("Languages", json!([])),
        "Type": "webradiodb",
    });
    Some((uri.to_string(), result))
}

fn read_directory(content: &[u8]) -> Option<Stations> {
    let content: Value = serde_json::from_slice(content).ok()?;
    let stations = content["webradios"].as_object()?;
    Some(stations.values().filter_map(read_station).collect())
}

impl Directory {
    pub fn new(folder: &Path) -> Self {
        let file = folder.join("webradiodb.json");
        let saved = std::fs::read(&file).ok();
        let stations = saved.and_then(|content| read_directory(&content));
        Directory {
            file,
            stations: RwLock::new(Arc::new(stations.unwrap_or_default())),
            download: Mutex::default(),
        }
    }

    fn stations(&self) -> Arc<Stations> {
        self.stations.read().unwrap().clone()
    }

    fn is_old(&self) -> bool {
        let changed = std::fs::metadata(&self.file).and_then(|file| file.modified());
        let age = changed
            .ok()
            .and_then(|time| SystemTime::now().duration_since(time).ok());
        age.is_none_or(|age| age > REFRESH_AFTER)
    }

    async fn update(&self) -> Result<(), String> {
        // Newer methods against quantum computers don't matter for a public list, and are slow to build.
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        let https = HttpsConnectorBuilder::new()
            .with_provider_and_webpki_roots(provider)
            .map_err(|error| error.to_string())?
            .https_only()
            .enable_http1()
            .build();
        let client: Client<_, Body> = Client::builder(TokioExecutor::new()).build(https);
        let address = DIRECTORY.parse().map_err(|_| "wrong address")?;
        let content = timeout(DOWNLOAD_TIMEOUT, async {
            let reply = client
                .get(address)
                .await
                .map_err(|error| error.to_string())?;
            if !reply.status().is_success() {
                return Err(reply.status().to_string());
            }
            let body = to_bytes(Body::new(reply.into_body()), MAX_DIRECTORY).await;
            body.map_err(|error| error.to_string())
        });
        let content = content.await.map_err(|_| "no reply in time")??;
        let stations = read_directory(&content).filter(|stations| !stations.is_empty());
        let stations = stations.ok_or("unreadable list")?;
        // Moved into place, so that a crash never leaves half a file.
        let new = self.file.with_extension("new");
        tokio::fs::write(&new, &content)
            .await
            .map_err(|error| error.to_string())?;
        tokio::fs::rename(&new, &self.file)
            .await
            .map_err(|error| error.to_string())?;
        *self.stations.write().unwrap() = Arc::new(stations);
        Ok(())
    }

    /// Unless there was a download just now, or this one is wanted anyway.
    async fn update_or_report(&self, anyway: bool) {
        let mut last = self.download.lock().await;
        if !anyway && last.is_some_and(|time| time.elapsed() < RETRY_AFTER) {
            return;
        }
        *last = Some(Instant::now());
        if let Err(reason) = self.update().await {
            eprintln!("Could not download the list of radio stations: {reason}");
        }
    }
}

fn now() -> i64 {
    let time = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
    time.map_or(0, |time| time.as_secs() as i64)
}

/// The favourite or the station of the directory with this stream.
pub fn station(store: &Store, directory: &Directory, uri: &str) -> Option<Value> {
    let favourites = store.all(Kind::Station).ok()?;
    let favourite = favourites
        .into_iter()
        .map(|(_, it)| it)
        .find(|it| it["StreamUri"] == uri);
    favourite.or_else(|| directory.stations().get(uri).cloned())
}

/// A station as tags, for filters.
fn tags(station: &Value) -> Pairs {
    let mut tags = Pairs::new();
    for name in &SEARCHABLE[1..] {
        match &station[*name] {
            Value::Array(values) => tags.extend(
                values
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|value| (name.to_string(), value.to_string())),
            ),
            Value::String(value) => tags.push((name.to_string(), value.clone())),
            Value::Number(value) => tags.push((name.to_string(), value.to_string())),
            _ => {}
        }
    }
    tags
}

fn search(stations: impl Iterator<Item = Value>, params: &Params<'_>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let expression = params.expression()?;
    let (sort, descending) = (params.text("sort")?, params.flag("sortdesc")?);
    let filter = Filter::read(expression)
        .filter(|filter| {
            filter
                .0
                .iter()
                .all(|it| SEARCHABLE.contains(&it.tag.as_str()))
        })
        .ok_or_else(|| Problem::invalid("expression"))?;
    if !SORTS.contains(&sort) {
        return Err(Problem::invalid("sort"));
    }
    let mut found: Vec<Value> = stations
        .filter(|station| filter.matches(&tags(station)))
        .collect();
    let text = |station: &Value, name: &str| station[name].as_str().unwrap_or_default().to_string();
    found.sort_by(|a, b| {
        let numbers = a[sort].as_i64().cmp(&b[sort].as_i64());
        numbers
            .then_with(|| compare_text(&text(a, sort), &text(b, sort)))
            .then_with(|| compare_text(&text(a, "Name"), &text(b, "Name")))
    });
    if descending {
        found.reverse();
    }
    let page: Vec<Value> = found
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .collect();
    Ok(Reply::Data(json!({
        "totalEntities": total(offset, limit, page.len()),
        "returnedEntities": page.len(),
        "offset": offset,
        "limit": limit,
        "expression": expression,
        "sort": sort,
        "sortdesc": descending,
        "data": page,
    })))
}

fn save(store: &Store, params: &Params<'_>) -> Result<(), Problem> {
    let mut station = json!({});
    for (field, param) in TEXTS {
        station[field] = json!(params.text(param)?);
    }
    let name = params.text("name")?;
    if name.is_empty() {
        let message = "Value length for JSON path \"{path}\" is too short";
        return Err(Problem::param("name", message));
    }
    let old = params.text("oldName")?;
    let uri = params.text("streamUri")?;
    if !uri.contains("://") || uri.contains(['\n', '\r', '\0']) {
        return Err(Problem::invalid("streamUri"));
    }
    let favourites = store.all(Kind::Station)?;
    if favourites
        .iter()
        .any(|(other, it)| it["StreamUri"] == uri && other != old && other != name)
    {
        return Err(Problem::new(
            "database",
            "URI is already saved as webradio favorite",
        ));
    }
    let before = favourites
        .iter()
        .find(|(other, _)| other == if old.is_empty() { name } else { old });
    let added = before
        .and_then(|(_, it)| it["Added"].as_i64())
        .unwrap_or_else(now);
    for (field, value) in [
        ("StreamUri", json!(uri)),
        ("Bitrate", json!(params.id("bitrate")?)),
        ("Genres", json!(params.texts("genres")?)),
        ("Languages", json!(params.texts("languages")?)),
        ("Added", json!(added)),
        ("Last-Modified", json!(now())),
        ("alternativeStreams", json!({})),
        ("Type", json!("favorite")),
    ] {
        station[field] = value;
    }
    store.replace(
        Kind::Station,
        Some(old).filter(|old| !old.is_empty()),
        &[(name, &station)],
    )?;
    Ok(())
}

pub async fn run(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(automatic) = &app.automatic else {
        return Ok(Reply::AskMympd);
    };
    let (store, directory) = (&automatic.store, &automatic.directory);
    let missing = || Problem::new("database", "Webradio favorite not found");
    match method {
        "WEBRADIODB_SEARCH" => {
            if directory.stations().is_empty() {
                directory.update_or_report(false).await;
            } else if directory.is_old() && directory.download.try_lock().is_ok() {
                let directory = directory.clone();
                tokio::spawn(async move { directory.update_or_report(false).await });
            }
            search(directory.stations().values().cloned(), params)
        }
        "WEBRADIODB_UPDATE" => {
            let directory = directory.clone();
            tokio::spawn(async move { directory.update_or_report(true).await });
            Ok(Reply::Done("playlist", "WebradioDB update started"))
        }
        "WEBRADIO_FAVORITE_SEARCH" => search(
            store
                .all(Kind::Station)?
                .into_iter()
                .map(|(_, station)| station),
            params,
        ),
        "WEBRADIO_FAVORITE_GET_BY_NAME" => {
            let station = store.get(Kind::Station, params.text("name")?)?;
            station.map(Reply::Data).ok_or_else(missing)
        }
        "WEBRADIO_FAVORITE_GET_BY_URI" => {
            let uri = params.text("uri")?;
            let stations = store.all(Kind::Station)?;
            let station = stations
                .into_iter()
                .map(|(_, it)| it)
                .find(|it| it["StreamUri"] == uri);
            station.map(Reply::Data).ok_or_else(missing)
        }
        "WEBRADIO_FAVORITE_SAVE" => {
            save(store, params)?;
            Ok(Reply::Done(
                "database",
                "Webradio favorite successfully saved",
            ))
        }
        "WEBRADIO_FAVORITE_RM" => {
            let names = params.texts("names")?;
            if names.is_empty() {
                return Err(Problem::new("database", "No webradio favorites provided"));
            }
            for name in &names {
                store.remove(Kind::Station, name)?;
            }
            Ok(Reply::Done("database", "ok"))
        }
        _ => Ok(Reply::AskMympd),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::in_memory;

    fn station(name: &str, old: &str, uri: &str) -> Value {
        json!({
            "name": name, "oldName": old, "streamUri": uri, "genres": ["Jazz"], "image": "", "homepage": "",
            "country": "", "region": "", "languages": [], "codec": "MP3", "bitrate": 128, "description": "",
        })
    }

    #[test]
    fn a_stream_is_only_saved_once() {
        let store = in_memory();
        let save = |name, old, uri| save(&store, &Params::new(&station(name, old, uri)));
        save("Rain", "", "http://a/1").unwrap();
        assert!(save("Other", "", "http://a/1").is_err());
        save("Storm", "Rain", "http://a/1").unwrap();
        let names: Vec<_> = store
            .all(Kind::Station)
            .unwrap()
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(names, ["Storm"]);
        assert!(save("Bad", "", "nothing").is_err());
    }

    #[test]
    fn reads_the_directory() {
        let content = json!({ "webradios": { "x.m3u": {
            "Name": "Blues", "Genre": ["Blues"], "Image": "x.webp", "StreamUri": "http://x", "Bitrate": 192,
        }, "broken": {} } });
        let stations = read_directory(content.to_string().as_bytes()).unwrap();
        assert_eq!(stations.len(), 1);
        assert_eq!(stations["http://x"]["Genres"], json!(["Blues"]));
        assert_eq!(stations["http://x"]["Image"], format!("{PICTURES}x.webp"));
        assert!(read_directory(b"<html>").is_none());
    }
}
