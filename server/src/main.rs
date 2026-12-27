//! The HomeJuke server. It stands behind the login gateway and controls MPD. If there is a myMPD, it
//! passes on what it can't answer itself. It listens twice: `gate` asks people to log in, and the other
//! address is for scripts and has no login, so it must never be reachable from outside.

mod accounts;
mod api;
mod automatic;
mod covers;
mod download;
mod files;
mod filter;
mod gate;
mod history;
mod home;
mod import;
mod library;
mod live;
mod mpd;
mod names;
mod pictures;
mod player;
mod playlists;
mod radio;
mod runner;
mod scripts;
mod settings;
mod smart;
mod song;
mod store;
mod tags;
mod timers;
mod triggers;
mod upload;
mod web;
mod youtube;

use accounts::Accounts;
use automatic::Automatic;
use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use gate::Gate;
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::TokioExecutor,
};
use library::Library;
use mpd::SharedAddress;
use player::Player;
use scripts::Scripts;
use serde_json::Value;
use std::{env, error::Error, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::watch,
    time::{sleep, timeout},
};

/// myMPD itself takes 16 KB at most, and people may send up to 32.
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
    /// Where MPD is.
    address: SharedAddress,
    /// Host and port. None if this server does everything itself.
    mympd: Option<String>,
    http: Client<HttpConnector, Body>,
}

impl App {
    /// The data of this server if there is no myMPD.
    fn standalone(&self) -> Option<&Arc<Automatic>> {
        self.automatic.as_ref().filter(|_| self.mympd.is_none())
    }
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
    let Some(mympd) = &app.mympd else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(uri) = format!("http://{mympd}{path}").parse::<Uri>() else {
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
    let mympd = app.mympd.as_ref().ok_or("there is no myMPD")?;
    let request = Request::post(format!("http://{mympd}/api/default"))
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

/// Prints the reason and ends the program.
fn stop(reason: impl std::fmt::Display) -> ! {
    eprintln!("{reason}");
    std::process::exit(1);
}

async fn bind(address: &str) -> TcpListener {
    match TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(error) => stop(format!("Cannot listen on {address}: {error}")),
    }
}

/// Starts the part that people reach from their browsers, if this server has accounts.
async fn open_gate(app: &App, router: &Router) {
    let folder = setting("ACCOUNTS_FOLDER", "");
    if folder.is_empty() {
        return;
    }
    if app.mympd.is_some() {
        stop(
            "The login only works without myMPD. Set MYMPD_ADDRESS=none, or remove ACCOUNTS_FOLDER.",
        );
    }
    let Ok(days @ 1..=3650) = setting("SESSION_DAYS", "30").parse::<u64>() else {
        stop("SESSION_DAYS has to be a number from 1 to 3650.");
    };
    let accounts = match Accounts::open(folder.as_ref(), days * 86_400) {
        Ok(accounts) => accounts,
        Err(error) => stop(format!("Cannot use the accounts in {folder}: {error}")),
    };
    let gate = Gate::open(
        app.clone(),
        accounts,
        setting("APP_FOLDER", "/srv/homejuke/app").into(),
        &setting("TRUSTED_PROXIES", ""),
        setting("NCT_ADDRESS", "nct-proxy:5000"),
    );
    let gate = gate.unwrap_or_else(|reason| stop(reason));
    let address = setting("WEB_ADDRESS", "0.0.0.0:8000");
    let listener = bind(&address).await;
    println!("HomeJuke is ready for browsers on {address}");
    tokio::spawn(gate::serve(listener, gate::router(gate, router.clone())));
}

async fn listen(address: &str, router: Router) {
    let listener = bind(address).await;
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
        let music = setting("MUSIC_FOLDER", "/var/lib/mpd/music").into();
        return listen(&address, runner::router(format!("http://{server}/"), music)).await;
    }
    if env::args().nth(1).as_deref() == Some("import") {
        let (Some(from), to) = (env::args().nth(2), setting("DATA_FOLDER", "")) else {
            eprintln!("Usage: homejuke-server import <data folder of myMPD> [--replace]");
            std::process::exit(2);
        };
        let replace = env::args().nth(3).as_deref() == Some("--replace");
        let result = match to.is_empty() {
            true => Err("DATA_FOLDER is not set.".to_string()),
            false => import::run(from.as_ref(), to.as_ref(), replace),
        };
        if let Err(reason) = result {
            eprintln!("The import stopped. {reason}");
            std::process::exit(1);
        }
        return;
    }
    if env::args().nth(1).as_deref() == Some("user") {
        let arguments: Vec<String> = env::args().skip(2).collect();
        let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
        let folder = setting("ACCOUNTS_FOLDER", "");
        if folder.is_empty() {
            stop("ACCOUNTS_FOLDER is not set.");
        }
        match accounts::command(folder.as_ref(), &arguments) {
            Ok(done) => println!("{done}"),
            Err(reason) => stop(reason),
        }
        return;
    }
    let mympd = Some(setting("MYMPD_ADDRESS", "mympd:8080")).filter(|it| it != "none");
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

    if mympd.is_none() && scripts.is_none() {
        eprintln!("Without myMPD, DATA_FOLDER and SCRIPTS_ADDRESS are needed.");
        std::process::exit(1);
    }

    // While myMPD is there, it decides which player this is.
    let own = automatic.as_deref().filter(|_| mympd.is_none());
    let mpd_address = Arc::new(watch::Sender::new(settings::address(own, &mpd)));
    let library = Arc::new(Library::new(mpd_address.clone()));
    let covers = Arc::new(mpd::Client::new(mpd_address.clone()));
    let player = Player::new(mpd_address.clone(), mympd.is_none());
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
        address: mpd_address,
        mympd,
        http,
    };
    match (&app.automatic, &app.mympd) {
        (Some(automatic), _) => {
            tokio::spawn(automatic::follow(app.clone(), automatic.clone()));
            tokio::spawn(smart::keep_filled(app.clone(), automatic.clone()));
        }
        (None, Some(mympd)) => {
            tokio::spawn(live::follow_jukebox(app.clone(), mympd.clone()));
        }
        (None, None) => {}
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
        .route(covers::PLACEHOLDER, get(covers::placeholder))
        .route("/download", get(download::download))
        .route("/proxy-covercache", get(pictures::remote))
        .route("/pics/{*path}", get(pictures::own))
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

    open_gate(&last, &router).await;
    listen(&address, router).await;
    if triggers::has(&last, triggers::STOP) {
        triggers::fire(&last, triggers::STOP, &Value::Null);
        // Long enough to reach the program that runs it.
        sleep(FAREWELL).await;
    }
}
