//! The HomeJuke server. It stands between the login gateway and myMPD, answers what it can
//! itself, and passes on the rest. It has no login of its own, so it must never be reachable
//! from outside.

mod api;
mod automatic;
mod covers;
mod files;
mod filter;
mod home;
mod library;
mod live;
mod mpd;
mod player;
mod playlists;
mod radio;
mod runner;
mod scripts;
mod smart;
mod song;
mod store;
mod timers;
mod triggers;
mod web;

use automatic::Automatic;
use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::TokioExecutor,
};
use library::Library;
use player::Player;
use scripts::Scripts;
use serde_json::Value;
use std::{env, error::Error, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    time::{sleep, timeout},
};

/// myMPD itself takes 16 KB at most, and the gateway passes on up to 32.
const MAX_CALL: usize = 64 * 1024;
/// The list of smart playlists can be long.
const MAX_REPLY: usize = 4 * 1024 * 1024;
const FAREWELL: Duration = Duration::from_secs(1);
const ASK_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone)]
pub struct App {
    player: Arc<Player>,
    library: Arc<Library>,
    /// Has a connection of its own, since large covers take a while.
    covers: Arc<mpd::Client>,
    /// The music folder, if this server can read it. Without it, myMPD looks for lyrics and booklets.
    music: Option<PathBuf>,
    /// Radio stations, the jukebox, smart playlists and presets. Without a data folder, these stay with myMPD.
    automatic: Option<Arc<Automatic>>,
    /// Scripts, timers, triggers and the home page. Without an address to run scripts, these stay with myMPD.
    scripts: Option<Arc<Scripts>>,
    /// Host and port.
    mympd: String,
    http: Client<HttpConnector, Body>,
}

fn setting(name: &str, default: &str) -> String {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.to_string())
}

/// Passes a request on without changing it.
async fn forward(State(app): State<App>, mut request: Request) -> Response {
    let path = request.uri().path_and_query().map_or("/", |it| it.as_str());
    let Ok(uri) = format!("http://{}{path}", app.mympd).parse::<Uri>() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    // Without the query, which could be private.
    let what = format!("{} {}", request.method(), uri.path());
    *request.uri_mut() = uri;
    remove_connection_headers(request.headers_mut());
    match app.http.request(request).await {
        Ok(mut response) => {
            remove_connection_headers(response.headers_mut());
            response.into_response()
        }
        Err(error) => {
            let reason = error.source().map(ToString::to_string);
            eprintln!(
                "myMPD did not answer {what}: {}",
                reason.unwrap_or_default()
            );
            StatusCode::BAD_GATEWAY.into_response()
        }
    }
}

/// Calls a method of myMPD for the server itself.
async fn ask_mympd(app: &App, call: &Value) -> Result<Value, Box<dyn Error + Send + Sync>> {
    let request = Request::post(format!("http://{}/api/default", app.mympd))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(call.to_string()))?;
    let reply = timeout(ASK_TIMEOUT, app.http.request(request)).await??;
    let body = to_bytes(Body::new(reply.into_body()), MAX_REPLY).await?;
    Ok(serde_json::from_slice(&body)?)
}

/// These describe a single connection, and there are two here.
fn remove_connection_headers(headers: &mut HeaderMap) {
    for name in [
        header::CONNECTION,
        header::TRANSFER_ENCODING,
        header::UPGRADE,
    ] {
        headers.remove(name);
    }
}

async fn call(State(app): State<App>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let Ok(body) = to_bytes(body, MAX_CALL).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    if let Ok(call) = serde_json::from_slice::<Value>(&body)
        && let Some(reply) = api::answer(&app, &call).await
    {
        return json_reply(reply.to_string().into());
    }
    let request = Request::from_parts(parts, Body::from(body));
    forward(State(app), request).await
}

fn json_reply(body: Bytes) -> Response {
    let headers = [
        (header::CONTENT_TYPE, "application/json"),
        (header::CACHE_CONTROL, "no-store"),
    ];
    (headers, body).into_response()
}

/// Lets Docker know that the server works, and is connected to MPD.
async fn health(State(app): State<App>) -> StatusCode {
    match app.player.status().await {
        Ok(_) => StatusCode::OK,
        Err(_) => StatusCode::SERVICE_UNAVAILABLE,
    }
}

async fn wait_for_stop() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut stop = signal(SignalKind::terminate()).expect("signals should work");
    tokio::select! {
        _ = stop.recv() => {}
        _ = tokio::signal::ctrl_c() => {}
    }
}

async fn listen(address: &str, router: Router) {
    let listener = match TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("Cannot listen on {address}: {error}");
            std::process::exit(1);
        }
    };
    println!("HomeJuke server listening on {address}");
    // Doesn't wait for open connections to end, since live updates never do.
    tokio::select! {
        result = async { axum::serve(listener, router).await } => {
            if let Err(error) = result {
                eprintln!("{error}");
            }
        }
        () = wait_for_stop() => {}
    }
}

#[tokio::main]
async fn main() {
    let address = setting("LISTEN_ADDRESS", "0.0.0.0:8080");
    if env::args().nth(1).as_deref() == Some("run-scripts") {
        let server = setting("SERVER_ADDRESS", "homejuke-server:8080");
        return listen(&address, runner::router(format!("http://{server}/"))).await;
    }
    let mympd = setting("MYMPD_ADDRESS", "mympd:8080");
    let mpd = setting("MPD_ADDRESS", "mpd:6600");

    let folder = |name| {
        Some(setting(name, ""))
            .filter(|folder| !folder.is_empty())
            .map(PathBuf::from)
    };
    let music = folder("MUSIC_FOLDER");
    let automatic = folder("DATA_FOLDER").map(|folder| match Automatic::open(&folder) {
        Ok(automatic) => Arc::new(automatic),
        Err(error) => {
            eprintln!("Cannot save data in {}: {error}", folder.display());
            std::process::exit(1);
        }
    });

    let runner = Some(setting("SCRIPTS_ADDRESS", "")).filter(|address| !address.is_empty());
    let scripts = runner.map(|runner| {
        let (Some(folder), Some(automatic)) = (folder("DATA_FOLDER"), &automatic) else {
            eprintln!("SCRIPTS_ADDRESS needs DATA_FOLDER, where the scripts are kept.");
            std::process::exit(1);
        };
        match Scripts::open(runner, folder.join("scripts"), automatic.clone()) {
            Ok(scripts) => Arc::new(scripts),
            Err(error) => {
                eprintln!("Cannot save scripts in {}: {error}", folder.display());
                std::process::exit(1);
            }
        }
    });

    let library = Arc::new(Library::new(mpd.clone()));
    let covers = Arc::new(mpd::Client::new(mpd.clone()));
    let player = Player::new(mpd);
    tokio::spawn(player.clone().watch());

    let http = Client::builder(TokioExecutor::new())
        // myMPD closes connections without warning, which would lose the next request on them.
        .pool_max_idle_per_host(0)
        .build_http();
    let app = App {
        player,
        library,
        covers,
        music,
        automatic,
        scripts,
        mympd,
        http,
    };
    match &app.automatic {
        Some(automatic) => {
            tokio::spawn(automatic::follow(app.clone(), automatic.clone()));
            tokio::spawn(smart::keep_filled(app.clone(), automatic.clone()));
        }
        None => {
            tokio::spawn(live::follow_jukebox(app.clone()));
        }
    }
    if let Some(scripts) = &app.scripts {
        tokio::spawn(triggers::follow(app.clone()));
        tokio::spawn(timers::follow(app.clone(), scripts.clone()));
    }
    let last = app.clone();
    let router = Router::new()
        .route("/api/default", post(call))
        .route("/ws/default", get(live::connect))
        .route("/albumart", get(covers::cover))
        .route("/albumart-thumb", get(covers::small_cover))
        .route("/tagart", get(scripts::picture))
        .route("/playlistart", get(scripts::picture))
        .route("/folderart", get(scripts::picture))
        .route(
            "/script/default/{name}",
            get(scripts::page).post(scripts::page),
        )
        .route("/script-message", post(scripts::message))
        .route("/proxy", get(scripts::import))
        .route("/music/{*path}", get(covers::booklet))
        .route("/health", any(health))
        .fallback(forward)
        .layer(DefaultBodyLimit::disable())
        .with_state(app);

    listen(&address, router).await;
    if triggers::has(&last, triggers::STOP) {
        triggers::fire(&last, triggers::STOP, &Value::Null);
        // Long enough to reach the program that runs it.
        sleep(FAREWELL).await;
    }
}
