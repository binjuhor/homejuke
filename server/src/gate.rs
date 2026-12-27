//! What people reach from their browsers: the login, the app, and the rest of the server for those who
//! are logged in. Everything needs a session unless it is listed in `is_open`.

use crate::{
    App,
    accounts::{Accounts, Session},
    upload, youtube,
};
use axum::{
    Extension, Json, Router,
    body::{Body, Bytes, to_bytes},
    extract::{Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    middleware::{Next, from_fn_with_state},
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use hyper::{server::conn::http1, service::service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    fs, io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    net::TcpListener,
    time::{sleep, timeout},
};
use tower_service::Service;

const COOKIE: &str = "mympd_session";
const LOGIN_PAGE: &str = include_str!("login.html");
/// Creating the first account needs access to the server. Otherwise the first visitor could take over.
const SETUP: &str = r#"<p class="setup">There are no accounts yet. Create yours on the server, in the folder of this project:<br>
<code>docker compose exec server homejuke-server user add yourname</code></p>"#;
const LOGIN_POLICY: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const APP_POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const MAX_FORM: usize = 4096;
const MAX_CALL: usize = 32 * 1024;
const MAX_BODY: usize = 1024 * 1024;
/// For requests that arrive slowly, on purpose or not.
const BODY_TIMEOUT: Duration = Duration::from_secs(15);
const HEADER_TIMEOUT: Duration = Duration::from_secs(60);
const NAME_TIMEOUT: Duration = Duration::from_secs(60);
const SESSION_CHECK: Duration = Duration::from_secs(5);

/// Attempts to log in that each address may make at once, and seconds until it gets another one.
const ATTEMPTS: f64 = 6.0;
const NEXT_ATTEMPT: f64 = 6.0;

struct File {
    content_type: &'static str,
    body: Bytes,
}

pub struct Gate {
    app: App,
    accounts: Arc<Accounts>,
    /// The web app, by path below "/app/".
    files: HashMap<String, File>,
    proxies: Vec<(IpAddr, u8)>,
    attempts: Mutex<HashMap<IpAddr, (f64, Instant)>>,
    /// Host and port of the helper for NCT.
    nct: String,
}

/// Address of the other side of the connection.
#[derive(Clone, Copy)]
struct Peer(IpAddr);

/// Lets a live connection end together with its session.
#[derive(Clone)]
pub struct Watch {
    accounts: Arc<Accounts>,
    token: String,
}

impl Watch {
    pub async fn ended(&self) {
        while self.accounts.check(&self.token).is_some() {
            sleep(SESSION_CHECK).await;
        }
    }
}

fn load_files(folder: PathBuf) -> io::Result<HashMap<String, File>> {
    let mut files = HashMap::new();
    let mut folders = vec![(folder, String::new())];
    while let Some((folder, prefix)) = folders.pop() {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let path = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type()?.is_dir() {
                folders.push((entry.path(), format!("{path}/")));
                continue;
            }
            let content_type = match path.rsplit('.').next().unwrap_or_default() {
                "html" => "text/html; charset=utf-8",
                "js" => "text/javascript; charset=utf-8",
                "css" => "text/css; charset=utf-8",
                "json" => "application/json",
                "webmanifest" => "application/manifest+json",
                "svg" => "image/svg+xml",
                "png" => "image/png",
                "woff2" => "font/woff2",
                "txt" => "text/plain; charset=utf-8",
                _ => "application/octet-stream",
            };
            let body = fs::read(entry.path())?.into();
            files.insert(path, File { content_type, body });
        }
    }
    if !files.contains_key("index.html") {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "there is no index.html",
        ));
    }
    Ok(files)
}

/// Reads an address, or a range such as "172.20.0.0/16".
fn parse_range(text: &str) -> Option<(IpAddr, u8)> {
    let (address, bits) = match text.split_once('/') {
        Some((address, bits)) => (address, Some(bits.parse().ok()?)),
        None => (text, None),
    };
    let address: IpAddr = address.parse().ok()?;
    let all = if address.is_ipv4() { 32 } else { 128 };
    let bits = bits.unwrap_or(all);
    (bits <= all).then_some((address, bits))
}

fn is_in(address: IpAddr, (range, bits): (IpAddr, u8)) -> bool {
    match (address, range) {
        (IpAddr::V4(address), IpAddr::V4(range)) => {
            let mask = u32::MAX.checked_shl(32 - u32::from(bits)).unwrap_or(0);
            (address.to_bits() ^ range.to_bits()) & mask == 0
        }
        (IpAddr::V6(address), IpAddr::V6(range)) => {
            let mask = u128::MAX.checked_shl(128 - u32::from(bits)).unwrap_or(0);
            (Ipv6Addr::to_bits(address) ^ range.to_bits()) & mask == 0
        }
        _ => false,
    }
}

/// Requests from a proxy on this computer arrive from the address where Docker's network ends. People on
/// the local network keep their own address, so nothing they send is trusted.
fn docker_host(routes: &str) -> Option<IpAddr> {
    routes.lines().skip(1).find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let gateway = u32::from_str_radix(fields.get(2)?, 16).ok()?;
        (fields[1] == "00000000" && gateway != 0)
            .then(|| IpAddr::V4(Ipv4Addr::from(gateway.to_le_bytes())))
    })
}

impl Gate {
    pub fn open(
        app: App,
        accounts: Accounts,
        files: PathBuf,
        proxies: &str,
        nct: String,
    ) -> Result<Arc<Self>, String> {
        let files = load_files(files.clone())
            .map_err(|error| format!("Cannot read the app in {}: {error}", files.display()))?;
        let mut trusted = Vec::new();
        for text in proxies.split_whitespace() {
            let range = parse_range(text);
            trusted.push(range.ok_or(format!("TRUSTED_PROXIES has no valid address in {text:?}"))?);
        }
        let routes = fs::read_to_string("/proc/net/route").unwrap_or_default();
        trusted.extend(docker_host(&routes).map(|host| (host, 32)));
        if accounts.is_empty() {
            println!("No users yet. Add one with: homejuke-server user add <name>");
        }
        Ok(Arc::new(Self {
            app,
            accounts: Arc::new(accounts),
            files,
            proxies: trusted,
            attempts: Mutex::default(),
            nct,
        }))
    }

    /// Where a request comes from. Only trusted proxies may say that it is from someone else, since
    /// anyone could use the header to get around the limit of attempts.
    fn client(&self, peer: IpAddr, headers: &HeaderMap) -> IpAddr {
        let told = headers.get("x-real-ip").and_then(|it| it.to_str().ok());
        told.and_then(|told| told.trim().parse().ok())
            .filter(|_| self.proxies.iter().any(|range| is_in(peer, *range)))
            .unwrap_or(peer)
    }

    fn may_try(&self, client: IpAddr, now: Instant) -> bool {
        let left = |(left, since): (f64, Instant)| {
            let gained = now.saturating_duration_since(since).as_secs_f64() / NEXT_ATTEMPT;
            (left + gained).min(ATTEMPTS)
        };
        let mut attempts = self.attempts.lock().unwrap();
        attempts.retain(|_, entry| left(*entry) < ATTEMPTS);
        let left = attempts.get(&client).map_or(ATTEMPTS, |entry| left(*entry));
        let allowed = left >= 1.0;
        attempts.insert(client, (if allowed { left - 1.0 } else { left }, now));
        allowed
    }

    fn session(&self, headers: &HeaderMap) -> Option<Session> {
        self.accounts.check(token(headers))
    }

    fn login_page(&self, status: StatusCode, uri: &Uri, error: &str, name: &str) -> Response {
        let error = match error {
            "" => String::new(),
            error => format!(r#"<p class="error" role="alert">{}</p>"#, escape(error)),
        };
        let setup = if self.accounts.is_empty() { SETUP } else { "" };
        // What people type comes last, so nothing in it is replaced.
        let page = LOGIN_PAGE
            .replace("{next}", next(uri))
            .replace("{setup}", setup)
            .replace("{error}", &error)
            .replace("{username}", &escape(name));
        let headers = [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CONTENT_SECURITY_POLICY, LOGIN_POLICY),
        ];
        (status, headers, page).into_response()
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#x27;")
}

fn text<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    let value = headers.get(name).and_then(|value| value.to_str().ok());
    value.unwrap_or_default()
}

fn token(headers: &HeaderMap) -> &str {
    let cookies = headers.get_all(header::COOKIE).iter();
    cookies
        .filter_map(|cookies| cookies.to_str().ok())
        .flat_map(|cookies| cookies.split(';'))
        .find_map(|cookie| cookie.trim().strip_prefix(COOKIE)?.strip_prefix('='))
        .unwrap_or_default()
}

fn cookie(headers: &HeaderMap, value: &str, max_age: u64) -> String {
    let secure = match text(headers, "x-forwarded-proto") {
        "https" => "; Secure",
        _ => "",
    };
    format!("{COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Lax{secure}")
}

/// Cookies ignore ports, so pages of other services on this computer could send requests too.
fn same_origin(headers: &HeaderMap) -> bool {
    if !headers.contains_key(header::ORIGIN) {
        return true;
    }
    let origin = text(headers, "origin").split_once("://");
    let same = origin.is_some_and(|(_, host)| host.eq_ignore_ascii_case(text(headers, "host")));
    if !same {
        eprintln!(
            "Refused a request from another site. An HTTPS proxy has to pass on the Host header."
        );
    }
    same
}

/// Whether a browser opens this as a page of its own.
fn is_page_load(headers: &HeaderMap) -> bool {
    match headers.get("sec-fetch-mode") {
        Some(mode) => mode == "navigate",
        None => text(headers, "accept")
            .to_ascii_lowercase()
            .contains("text/html"),
    }
}

/// Paths that could mean different things to different programs, such as "/api/..".
fn is_ambiguous(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    path.contains("//")
        || ["%2e", "%2f", "%5c", "\\"]
            .iter()
            .any(|it| lower.contains(it))
        || path.split('/').any(|part| part == "." || part == "..")
}

/// What works without a session. Phones fetch the icons without one when installing the app.
fn is_open(path: &str) -> bool {
    matches!(path, "/" | "/app" | "/login" | "/logout" | "/me" | "/sw.js")
        || path.starts_with("/app/icons/")
}

/// What people without admin rights may do. Everything else is refused, including methods that are added
/// later. Scripts can run commands on the server, so changing them must stay out of this list.
fn is_for_everyone(method: &str) -> bool {
    const ANY_OF: [(&str, &str); 7] = [
        ("PLAYER_", "OUTPUT_ATTRIBUTES_SET"),
        ("QUEUE_", ""),
        ("JUKEBOX_", ""),
        ("PLAYLIST_", "RM_ALL"),
        ("SMARTPLS_", ""),
        ("WEBRADIODB_", "UPDATE"),
        ("WEBRADIO_FAVORITE_", ""),
    ];
    let listed = matches!(
        method,
        "DATABASE_ALBUM_DETAIL"
            | "DATABASE_ALBUM_LIST"
            | "DATABASE_FILESYSTEM_LIST"
            | "DATABASE_LIST_RANDOM"
            | "DATABASE_SEARCH"
            | "DATABASE_TAG_LIST"
            | "HOME_ICON_GET"
            | "HOME_ICON_LIST"
            | "LAST_PLAYED_LIST"
            | "LIKE"
            | "LYRICS_GET"
            | "PARTITION_LIST"
            | "PICTURE_LIST"
            | "PRESET_APPLY"
            | "RATING"
            | "SCRIPT_EXECUTE"
            | "SCRIPT_LIST"
            | "SETTINGS_GET"
            | "SONG_COMMENTS"
            | "SONG_DETAILS"
            | "STATS"
            | "STICKER_FIND"
            | "STICKER_GET"
            | "STICKER_GET_ALL"
            | "STICKER_NAMES"
            | "STICKER_PLAYCOUNT"
    );
    listed
        || ANY_OF.iter().any(|(prefix, except)| {
            let rest = method.strip_prefix(prefix);
            rest.is_some_and(|rest| !rest.is_empty() && rest != *except)
        })
}

fn may_call(call: &Map<String, Value>, is_admin: bool) -> bool {
    let method = call.get("method").and_then(Value::as_str);
    let Some(method) = method.and_then(|method| method.strip_prefix("MYMPD_API_")) else {
        return false;
    };
    // Naming options also saves them as a preset, which a timer may rely on.
    let saves_preset = method == "PLAYER_OPTIONS_SET"
        && call
            .get("params")
            .is_some_and(|params| params.get("name").is_some());
    is_admin || (is_for_everyone(method) && !saves_preset)
}

fn refuse_call(status: StatusCode, message: &str) -> Response {
    let error =
        json!({ "facility": "session", "severity": "error", "message": message, "data": {} });
    let body = Json(json!({ "jsonrpc": "2.0", "id": 0, "error": error }));
    (status, [(header::CACHE_CONTROL, "no-store")], body).into_response()
}

/// Checks a call, and writes it out again, so it can't be read differently later on.
async fn check_call(request: Request, session: &Session) -> Result<Request, Response> {
    let invalid = || refuse_call(StatusCode::BAD_REQUEST, "Invalid API request");
    // Another site can't send this type without asking first, and the answer to that is no.
    let content_type = text(request.headers(), "content-type").to_ascii_lowercase();
    let content_type = content_type.split(';').next().unwrap_or_default().trim();
    if request.method() != Method::POST || content_type != "application/json" {
        return Err(invalid());
    }
    let (mut parts, body) = request.into_parts();
    let body = match timeout(BODY_TIMEOUT, to_bytes(body, MAX_CALL)).await {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => return Err(StatusCode::PAYLOAD_TOO_LARGE.into_response()),
        Err(_) => return Err(StatusCode::REQUEST_TIMEOUT.into_response()),
    };
    let Ok(Value::Object(mut call)) = serde_json::from_slice(&body) else {
        return Err(invalid());
    };
    if !may_call(&call, session.is_admin()) {
        let message = "Only an administrator can do this.";
        return Err(refuse_call(StatusCode::FORBIDDEN, message));
    }
    call.retain(|name, _| matches!(name.as_str(), "jsonrpc" | "id" | "method" | "params"));
    parts.headers.remove(header::CONTENT_LENGTH);
    Ok(Request::from_parts(
        parts,
        Body::from(Value::Object(call).to_string()),
    ))
}

async fn check(State(gate): State<Arc<Gate>>, mut request: Request, next: Next) -> Response {
    let path = request.uri().path().to_string();
    let headers = request.headers();
    if is_ambiguous(&path) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if is_open(&path) {
        return next.run(request).await;
    }
    // Only pages of the app may run a script, not a link someone was tricked into opening, or a picture.
    let is_script = path.starts_with("/script/");
    if is_script && (is_page_load(headers) || text(headers, "sec-fetch-dest") == "image") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(session) = gate.session(headers) else {
        let no_store = [(header::CACHE_CONTROL, "no-store")];
        if is_page_load(headers) {
            let to_login = [(header::LOCATION, "/login?next=app")];
            return (StatusCode::FOUND, no_store, to_login).into_response();
        }
        return (StatusCode::UNAUTHORIZED, no_store).into_response();
    };
    match path.as_str() {
        "/api/default" => {
            request = match check_call(request, &session).await {
                Ok(request) => request,
                Err(refusal) => return refusal,
            }
        }
        "/ws/default" => {
            if !same_origin(headers) {
                return StatusCode::FORBIDDEN.into_response();
            }
            let watch = Watch {
                accounts: gate.accounts.clone(),
                token: token(headers).to_string(),
            };
            request.extensions_mut().insert(watch);
        }
        // Passed on as it arrives, since songs are large.
        "/upload" => {
            // Another site can't send this type without asking first, and the answer to that is no.
            let is_song = text(headers, "content-type") == "application/octet-stream";
            if request.method() != Method::POST || !is_song {
                return StatusCode::BAD_REQUEST.into_response();
            }
            if !session.is_admin() || !same_origin(headers) {
                return StatusCode::FORBIDDEN.into_response();
            }
        }
        // Only for the program that runs the scripts, and for Docker.
        "/script-message" | "/health" => return StatusCode::NOT_FOUND.into_response(),
        _ => {
            let (parts, body) = request.into_parts();
            let Ok(Ok(body)) = timeout(BODY_TIMEOUT, to_bytes(body, MAX_BODY)).await else {
                return StatusCode::PAYLOAD_TOO_LARGE.into_response();
            };
            request = Request::from_parts(parts, Body::from(body));
        }
    }
    // Nothing behind this needs it.
    request.headers_mut().remove(header::COOKIE);
    next.run(request).await
}

/// The part of the address that says where to go after the login. A fixed list, so a crafted login link
/// can't send people to another site.
fn next(uri: &Uri) -> &'static str {
    match query(uri, "next").as_deref() {
        Some("app") => "?next=app",
        _ => "",
    }
}

fn query(uri: &Uri, name: &str) -> Option<String> {
    field(uri.query().unwrap_or_default().as_bytes(), name)
}

fn field(form: &[u8], name: &str) -> Option<String> {
    form_urlencoded::parse(form)
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

fn see_other(location: &str, cookie: Option<String>) -> Response {
    let headers = [
        (header::LOCATION, location),
        (header::CACHE_CONTROL, "no-store"),
    ];
    let mut response = (StatusCode::SEE_OTHER, headers).into_response();
    if let Some(Ok(cookie)) = cookie.map(HeaderValue::try_from) {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
}

async fn show_login(State(gate): State<Arc<Gate>>, headers: HeaderMap, uri: Uri) -> Response {
    match gate.session(&headers) {
        Some(_) => see_other("/app/", None),
        None => gate.login_page(StatusCode::OK, &uri, "", ""),
    }
}

async fn log_in(
    State(gate): State<Arc<Gate>>,
    Extension(Peer(peer)): Extension<Peer>,
    request: Request,
) -> Response {
    let (parts, body) = request.into_parts();
    let client = gate.client(peer, &parts.headers);
    if !gate.may_try(client, Instant::now()) {
        let message = "Too many attempts. Wait a minute and try again.";
        return gate.login_page(StatusCode::TOO_MANY_REQUESTS, &parts.uri, message, "");
    }
    let Ok(Ok(form)) = timeout(BODY_TIMEOUT, to_bytes(body, MAX_FORM)).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let name = field(&form, "username").unwrap_or_default();
    let name = name.trim();
    let password = field(&form, "password").unwrap_or_default();
    let token = match gate.accounts.verify(name, password).await {
        true => gate.accounts.create(name),
        false => None,
    };
    let Some(token) = token else {
        eprintln!("Failed login from {client}");
        let message = "Wrong username or password.";
        return gate.login_page(StatusCode::UNAUTHORIZED, &parts.uri, message, name);
    };
    let cookie = cookie(&parts.headers, &token, gate.accounts.lifetime);
    see_other("/app/", Some(cookie))
}

async fn log_out(State(gate): State<Arc<Gate>>, headers: HeaderMap, uri: Uri) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(session) = gate.session(&headers) {
        let everywhere = query(&uri, "all").is_some_and(|all| !all.is_empty());
        let result = match everywhere {
            true => gate.accounts.end_all(&session),
            false => gate.accounts.end(&session),
        };
        if let Err(error) = result {
            eprintln!("The logout is lost when the server restarts: {error}");
        }
    }
    see_other(
        &format!("/login{}", next(&uri)),
        Some(cookie(&headers, "", 0)),
    )
}

/// Name and role of the person who is logged in.
async fn me(State(gate): State<Arc<Gate>>, headers: HeaderMap) -> Response {
    let no_store = [(header::CACHE_CONTROL, "no-store")];
    match gate.session(&headers) {
        Some(session) => {
            let body = Json(json!({ "name": session.name, "role": session.role }));
            (no_store, body).into_response()
        }
        None => (StatusCode::UNAUTHORIZED, no_store).into_response(),
    }
}

async fn to_app() -> Response {
    (StatusCode::FOUND, [(header::LOCATION, "/app/")]).into_response()
}

async fn start_page(State(gate): State<Arc<Gate>>) -> Response {
    file(&gate, "index.html")
}

async fn app_file(State(gate): State<Arc<Gate>>, Path(path): Path<String>) -> Response {
    file(&gate, &path)
}

fn file(gate: &Gate, path: &str) -> Response {
    let is_icon = path.starts_with("icons/");
    let is_asset = path.starts_with("assets/");
    let (path, found) = match gate.files.get(path) {
        Some(found) => (path, found),
        None if is_icon || is_asset => return StatusCode::NOT_FOUND.into_response(),
        None => ("index.html", &gate.files["index.html"]),
    };
    let caching = match path {
        _ if is_icon => "public, max-age=86400",
        // These names contain a hash of the content, so they never change.
        _ if is_asset => "private, max-age=31536000, immutable",
        _ => "no-cache",
    };
    let headers = [
        (header::CONTENT_TYPE, found.content_type),
        (header::CACHE_CONTROL, caching),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CONTENT_SECURITY_POLICY, APP_POLICY),
        (header::REFERRER_POLICY, "same-origin"),
    ];
    (headers, found.body.clone()).into_response()
}

/// Browsers that knew myMPD at this address would keep showing it without this.
async fn service_worker() -> Response {
    let headers = [
        (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
        (header::CACHE_CONTROL, "no-cache"),
    ];
    (headers, include_str!("sw.js")).into_response()
}

/// Names of songs from links. Nothing else of the helpers can be reached from outside.
async fn song_name(gate: &Gate, helper: &str, request: Request) -> Response {
    if request.method() != Method::GET {
        return StatusCode::FORBIDDEN.into_response();
    }
    let query = request.uri().query().unwrap_or_default();
    let Ok(uri) = format!("http://{helper}/info?{query}").parse::<Uri>() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let reply = async {
        let reply = gate.app.http.get(uri).await.ok()?;
        let status = reply.status();
        let body = to_bytes(Body::new(reply.into_body()), MAX_BODY)
            .await
            .ok()?;
        let headers = [
            (header::CONTENT_TYPE, "application/json"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ];
        Some((status, headers, body))
    };
    match timeout(NAME_TIMEOUT, reply).await {
        Ok(Some(reply)) => reply.into_response(),
        _ => StatusCode::BAD_GATEWAY.into_response(),
    }
}

async fn nct_name(State(gate): State<Arc<Gate>>, request: Request) -> Response {
    song_name(&gate, &gate.nct, request).await
}

async fn youtube_name(State(gate): State<Arc<Gate>>, request: Request) -> Response {
    song_name(&gate, youtube::HELPER, request).await
}

async fn receive_song(
    State(gate): State<Arc<Gate>>,
    Query(query): Query<HashMap<String, String>>,
    content: Body,
) -> Response {
    upload::pass_on(&gate.app, &query, content).await
}

pub fn router(gate: Arc<Gate>, server: Router) -> Router {
    Router::new()
        .route("/", any(to_app))
        .route("/app", any(to_app))
        .route("/app/", get(start_page))
        .route("/app/{*path}", get(app_file))
        .route("/login", get(show_login).post(log_in))
        .route("/logout", post(log_out))
        .route("/me", get(me))
        .route("/sw.js", get(service_worker))
        .route("/nct-info", any(nct_name))
        .route("/youtube-info", any(youtube_name))
        .route("/upload", post(receive_song))
        .with_state(gate.clone())
        .fallback_service(server)
        .layer(from_fn_with_state(gate, check))
}

/// Answers browsers for as long as the server runs.
pub async fn serve(listener: TcpListener, router: Router) {
    loop {
        let (stream, peer): (_, SocketAddr) = match listener.accept().await {
            Ok(connection) => connection,
            Err(error) => {
                eprintln!("Cannot accept a connection: {error}");
                sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let _ = stream.set_nodelay(true);
        let router = router.clone();
        tokio::spawn(async move {
            let service = service_fn(move |request: hyper::Request<hyper::body::Incoming>| {
                let mut request = request.map(Body::new);
                request.extensions_mut().insert(Peer(peer.ip()));
                router.clone().call(request)
            });
            // Errors only mean that the browser went away.
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HEADER_TIMEOUT)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_calls_are_for_everyone() {
        for method in [
            "PLAYER_STATE",
            "PLAYER_OUTPUT_TOGGLE",
            "QUEUE_CLEAR",
            "PLAYLIST_RM",
            "SCRIPT_EXECUTE",
            "WEBRADIODB_SEARCH",
            "WEBRADIO_FAVORITE_SAVE",
        ] {
            assert!(is_for_everyone(method), "{method}");
        }
        for method in [
            "",
            "PLAYER_",
            "PLAYER_OUTPUT_ATTRIBUTES_SET",
            "PLAYLIST_RM_ALL",
            "WEBRADIODB_UPDATE",
            "SCRIPT_SAVE",
            "SCRIPT_GET",
            "SCRIPT_VAR_LIST",
            "SETTINGS_SET",
            "CONNECTION_SAVE",
            "TIMER_LIST",
            "TRIGGER_LIST",
            "HOME_ICON_RM",
            "DATABASE_UPDATE",
            "PRESET_SAVE",
            "SONG_RENAME",
            "SOMETHING_NEW",
        ] {
            assert!(!is_for_everyone(method), "{method}");
        }
    }

    #[test]
    fn checks_the_whole_call() {
        let may = |call: Value, is_admin| may_call(call.as_object().unwrap(), is_admin);
        let named =
            json!({ "method": "MYMPD_API_PLAYER_OPTIONS_SET", "params": { "name": "Morning" } });
        assert!(!may(named.clone(), false));
        assert!(may(named, true));
        for method in [
            json!("INTERNAL_API_SCRIPTS_INIT"),
            json!(1),
            json!(null),
            json!(["MYMPD_API_STATS"]),
        ] {
            assert!(!may(json!({ "method": method }), true));
        }
        assert!(!may(json!({}), true));
    }

    #[test]
    fn refuses_ambiguous_paths() {
        for path in [
            "/api/..",
            "/api/../default",
            "/./api",
            "/api/%2E%2e/default",
            "/a%2Fb",
            "/a%5cb",
            "//api/default",
            "/api//default",
        ] {
            assert!(is_ambiguous(path), "{path}");
        }
        for path in ["/", "/app/", "/music/a..b/.hidden/c%20d.pdf"] {
            assert!(!is_ambiguous(path), "{path}");
        }
    }

    #[test]
    fn knows_trusted_addresses() {
        let is_in = |address: &str, range: &str| {
            is_in(address.parse().unwrap(), parse_range(range).unwrap())
        };
        assert!(is_in("192.168.1.5", "192.168.1.5"));
        assert!(!is_in("192.168.1.6", "192.168.1.5"));
        assert!(is_in("172.20.9.1", "172.20.0.0/16"));
        assert!(!is_in("172.21.9.1", "172.20.0.0/16"));
        assert!(is_in("10.0.0.1", "0.0.0.0/0"));
        assert!(is_in("fd00::5", "fd00::/8"));
        assert!(!is_in("fe80::5", "fd00::/8"));
        assert!(!is_in("10.0.0.1", "::/0"));
        for text in ["", "x", "1.2.3.4/33", "1.2.3.4/", "::1/129"] {
            assert!(parse_range(text).is_none(), "{text}");
        }
        let routes = "Iface\tDestination\tGateway\tFlags\neth0\t000013AC\t00000000\t0001\neth0\t00000000\t010013AC\t0003\n";
        assert_eq!(docker_host(routes), Some("172.19.0.1".parse().unwrap()));
        assert_eq!(docker_host(""), None);
    }

    #[test]
    fn finds_the_session_cookie() {
        let mut headers = HeaderMap::new();
        assert_eq!(token(&headers), "");
        let cookies = "a=1; mympd_session_old=2; mympd_session=x.y.z; b=3";
        headers.insert(header::COOKIE, HeaderValue::from_static(cookies));
        assert_eq!(token(&headers), "x.y.z");
    }

    #[test]
    fn compares_the_site_with_its_port() {
        let with = |origin: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::HOST, HeaderValue::from_static("music.lan:8085"));
            headers.insert(header::ORIGIN, HeaderValue::from_static(origin));
            same_origin(&headers)
        };
        assert!(with("http://Music.lan:8085"));
        assert!(!with("http://music.lan:9999"));
        assert!(!with("http://music.lan"));
        assert!(!with("null"));
        assert!(same_origin(&HeaderMap::new()));
    }
}
