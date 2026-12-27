//! Scripts: their files, their variables, and running them. The scripts themselves run in another
//! program, see runner.rs.

use crate::{
    App, api,
    api::{Outcome, Params, Problem, Reply},
    automatic::Automatic,
    forward, playlists, runner,
    store::{Kind, Store},
    triggers, web,
};
use axum::{
    Json,
    body::{Body, to_bytes},
    extract::{Path, Query, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    fs, io,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{Notify, broadcast},
    time::timeout,
};

/// The only place that scripts are imported from.
pub const COLLECTION: &str = "https://raw.githubusercontent.com/jcorporation/mympd-scripts/main/";
/// Where people can look at it.
pub const COLLECTION_PAGE: &str = "https://github.com/jcorporation/mympd-scripts/tree/main/";
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_DOWNLOAD: usize = 4 * 1024 * 1024;
const MAX_OUTPUT: usize = 64 * 1024 * 1024;
/// Browser tabs number their calls from their own ID times this.
const CALLS_PER_CLIENT: i64 = 1000;
pub const NO_REPLY: &str = "Scripts are not available right now";

/// A message to the browser tab with this ID, or to all of them.
pub type Message = (Option<i64>, String);

pub struct Scripts {
    /// Host and port of the program that runs them.
    runner: String,
    folder: PathBuf,
    automatic: Arc<Automatic>,
    /// The browser tabs that started the scripts running now, by the token of each run.
    running: Mutex<HashMap<String, Option<i64>>>,
    messages: broadcast::Sender<Message>,
    /// Wakes up the timers.
    pub timers_changed: Notify,
}

/// Who runs a script, and with what.
pub struct Run {
    pub event: &'static str,
    pub arguments: Value,
    pub request_id: i64,
}

impl Run {
    pub fn new(event: &'static str, arguments: Value) -> Self {
        Run {
            event,
            arguments,
            request_id: 0,
        }
    }

    fn client(&self) -> Option<i64> {
        Some(self.request_id / CALLS_PER_CLIENT).filter(|client| *client > 0)
    }
}

/// How a script ended.
enum End {
    Value(Vec<u8>),
    Nothing,
    Error(String),
}

/// The first line of a script file describes it, if it is a comment with JSON.
fn split_file(text: &str) -> (Value, &str) {
    let (line, content) = text.split_once('\n').unwrap_or((text, ""));
    let described = line
        .strip_prefix("--")
        .and_then(|json| serde_json::from_str::<Value>(json).ok());
    match described.filter(Value::is_object) {
        Some(metadata) => (metadata, content),
        None => (json!({ "order": 1 }), text),
    }
}

impl Scripts {
    pub fn open(
        runner: String,
        folder: PathBuf,
        automatic: Arc<Automatic>,
    ) -> Result<Self, io::Error> {
        fs::create_dir_all(&folder)?;
        Ok(Scripts {
            runner,
            folder,
            automatic,
            running: Mutex::default(),
            messages: broadcast::channel(64).0,
            timers_changed: Notify::new(),
        })
    }

    pub fn store(&self) -> &Store {
        &self.automatic.store
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Message> {
        self.messages.subscribe()
    }

    /// Only for names that were checked, or come from the folder.
    fn file(&self, name: &str) -> PathBuf {
        self.folder.join(format!("{name}.lua"))
    }

    fn read(&self, name: &str) -> Option<String> {
        if name.contains(['/', '\0']) {
            return None;
        }
        fs::read_to_string(self.file(name)).ok()
    }

    fn all(&self) -> io::Result<Vec<(String, Value)>> {
        let mut scripts = Vec::new();
        for entry in fs::read_dir(&self.folder)? {
            let name = entry?.file_name();
            let Some(name) = name.to_str().and_then(|name| name.strip_suffix(".lua")) else {
                continue;
            };
            if let Some(text) = self.read(name) {
                scripts.push((name.to_string(), split_file(&text).0));
            }
        }
        scripts.sort_by(|(a, _), (b, _)| a.cmp(b));
        Ok(scripts)
    }

    fn save(&self, name: &str, metadata: &Value, content: &str) -> io::Result<()> {
        // Renamed in one step, so a power cut never leaves half a script.
        let draft = self.folder.join(".draft");
        fs::write(&draft, format!("-- {metadata}\n{content}"))?;
        fs::rename(draft, self.file(name))
    }

    fn tell(&self, client: Option<i64>, message: String) {
        // Fails only when nobody is listening.
        let _ = self.messages.send((client, message));
    }

    fn notify(&self, client: Option<i64>, severity: &str, message: &str, data: Value) {
        let params =
            json!({ "facility": "script", "severity": severity, "message": message, "data": data });
        let event = json!({ "jsonrpc": "2.0", "method": "notify", "params": params });
        self.tell(client, event.to_string());
    }

    fn report(&self, name: &str, client: Option<i64>, end: End) {
        match end {
            End::Nothing => self.notify(
                None,
                "info",
                "Script %{script} executed successfully",
                json!({ "script": name }),
            ),
            End::Error(reason) => {
                eprintln!("Script {name}: {reason}");
                self.notify(
                    None,
                    "error",
                    "Error executing script %{script}: %{msg}",
                    json!({ "script": name, "msg": reason }),
                );
            }
            End::Value(value) => {
                let text = String::from_utf8_lossy(&value).into_owned();
                let event = serde_json::from_str::<Value>(&text).ok();
                match event.filter(|event| event["method"].is_string()) {
                    // A question only concerns the person who started the script.
                    Some(event) if event["method"] == "script_dialog" => {
                        if client.is_some() {
                            self.tell(client, event.to_string());
                        }
                    }
                    Some(event) => self.tell(None, event.to_string()),
                    None if text.is_empty() => self.report(name, client, End::Nothing),
                    None => self.notify(None, "info", &text, json!({})),
                }
            }
        }
    }
}

async fn post(
    app: &App,
    address: &str,
    path: &str,
    body: impl Into<Body>,
) -> Result<Response, String> {
    let request = Request::post(format!("http://{address}/{path}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.into())
        .map_err(|error| error.to_string())?;
    match app.http.request(request).await {
        Ok(reply) => Ok(reply.into_response()),
        Err(error) => {
            eprintln!("The program for scripts did not answer: {error}");
            Err(NO_REPLY.into())
        }
    }
}

/// Runs a script until it ends. None if there is no such script.
async fn run(app: &App, scripts: &Scripts, name: &str, run: &Run) -> Option<End> {
    let text = scripts.read(name)?;
    let variables = scripts.store().all(Kind::Variable).unwrap_or_default();
    let variables: Map<String, Value> = variables.into_iter().collect();
    let token = format!("{:032x}", fastrand::u128(..));
    let call = json!({
        "name": name,
        "content": split_file(&text).1,
        "event": run.event,
        "requestid": run.request_id,
        "arguments": run.arguments,
        "variables": variables,
        "token": token,
    });
    let started = (token.clone(), run.client());
    scripts.running.lock().unwrap().extend([started]);
    let end = async {
        let reply = post(app, &scripts.runner, "run", call.to_string()).await?;
        let outcome = reply.headers().get(runner::OUTCOME).cloned();
        let body = to_bytes(reply.into_body(), MAX_OUTPUT).await;
        let body = body.map_err(|error| error.to_string())?.to_vec();
        match outcome.as_ref().map(HeaderValue::as_bytes) {
            Some(b"value") => Ok(End::Value(body)),
            Some(b"nothing") => Ok(End::Nothing),
            Some(_) => Err(String::from_utf8_lossy(&body).into_owned()),
            None => Err(NO_REPLY.to_string()),
        }
    };
    let end = end.await.unwrap_or_else(End::Error);
    scripts.running.lock().unwrap().remove(&token);
    Some(end)
}

/// Starts a script and tells everyone how it went, once it ends.
pub fn start(app: &App, scripts: &Arc<Scripts>, name: &str, with: Run) {
    let (app, scripts, name) = (app.clone(), scripts.clone(), name.to_string());
    tokio::spawn(async move {
        let end = run(&app, &scripts, &name, &with).await;
        let end = end.unwrap_or_else(|| End::Error("Script not found.".into()));
        scripts.report(&name, with.client(), end);
    });
}

/// The arguments for a script, which are all texts.
pub fn arguments(params: &Params<'_>) -> Result<Value, Problem> {
    let given = params.object("arguments")?;
    if given.values().any(|value| !value.is_string()) {
        return Err(Problem::invalid("arguments"));
    }
    Ok(Value::Object(given.clone()))
}

/// Returns a problem with the code, if there is any.
async fn check(app: &App, scripts: &Scripts, content: &str) -> Result<(), Problem> {
    let problem = async {
        let reply = post(app, &scripts.runner, "check", content.to_string()).await?;
        if !reply.status().is_success() {
            return Err(NO_REPLY.to_string());
        }
        let body = to_bytes(reply.into_body(), MAX_OUTPUT).await;
        let body = body.map_err(|error| error.to_string())?;
        Ok(String::from_utf8_lossy(&body).into_owned())
    };
    match problem.await {
        Ok(problem) if problem.is_empty() => Ok(()),
        Ok(problem) | Err(problem) => Err(Problem::new("script", &problem)),
    }
}

/// Changes the title and artist inside a song. Only the program for scripts can write to the music folder.
pub async fn change_tags(app: &App, change: &Value) -> Result<(), Problem> {
    let failed = |reason: &str| Problem::new("database", reason);
    let Some(scripts) = &app.scripts else {
        return Err(failed("The song could not be changed right now."));
    };
    let reply = post(app, &scripts.runner, "rename", change.to_string()).await;
    let reply = reply.map_err(|reason| failed(&reason))?;
    match reply.status() {
        StatusCode::OK => Ok(()),
        StatusCode::UNPROCESSABLE_ENTITY => {
            let reason = to_bytes(reply.into_body(), MAX_OUTPUT).await;
            Err(failed(&String::from_utf8_lossy(
                &reason.unwrap_or_default(),
            )))
        }
        _ => Err(failed("The song could not be changed right now.")),
    }
}

/// Sends a song to the program for scripts, which saves it in the music folder.
pub async fn upload(
    app: &App,
    folder: &str,
    name: &str,
    content: Body,
) -> Result<Response, String> {
    let scripts = app.scripts.as_ref().ok_or(NO_REPLY)?;
    let query = form_urlencoded::Serializer::new(String::new())
        .append_pair("folder", folder)
        .append_pair("name", name)
        .finish();
    post(app, &scripts.runner, &format!("upload?{query}"), content).await
}

/// SCRIPT_...
pub async fn answer(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(scripts) = &app.scripts else {
        return Ok(Reply::AskMympd);
    };
    let done = Ok(Reply::Done("script", "ok"));
    let failed = |message: &str| Problem::new("script", message);
    match method {
        "SCRIPT_LIST" => {
            let all = params.flag("all")?;
            let found = scripts.all().map_err(|_| failed("Can not open script"))?;
            let found = found
                .into_iter()
                .filter(|(_, metadata)| all || metadata["order"].as_i64().unwrap_or(0) > 0);
            let found = found.map(|(name, metadata)| json!({ "name": name, "metadata": metadata }));
            api::page(params, found.collect())
        }
        "SCRIPT_GET" => {
            let name = playlists::check_name(params, "script")?;
            let text = scripts
                .read(name)
                .ok_or_else(|| failed("Can not open script"))?;
            let (metadata, content) = split_file(&text);
            Ok(Reply::Data(json!({
                "script": name, "metadata": metadata, "content": content,
            })))
        }
        "SCRIPT_SAVE" => {
            let name = playlists::check_name(params, "script")?;
            let old = params.text("oldscript")?;
            if !old.is_empty() {
                playlists::check_name(params, "oldscript")?;
            }
            let content = params.text("content")?;
            let metadata = json!({
                "order": params.number("order", 0, 99)?,
                "file": params.text("file")?,
                "version": params.id("version")?,
                "arguments": params.texts("arguments")?,
            });
            check(app, scripts, content).await?;
            let renamed = !old.is_empty() && old != name;
            if renamed && scripts.read(old).is_none() {
                return Err(failed("Could not save script"));
            }
            scripts
                .save(name, &metadata, content)
                .and_then(|()| match renamed {
                    true => fs::remove_file(scripts.file(old)),
                    false => Ok(()),
                })
                .map_err(|error| {
                    eprintln!("Cannot save the script {name}: {error}");
                    failed("Could not save script")
                })?;
            done
        }
        "SCRIPT_VALIDATE" => {
            check(app, scripts, params.text("content")?).await?;
            done
        }
        "SCRIPT_RM" => {
            let name = playlists::check_name(params, "script")?;
            fs::remove_file(scripts.file(name)).map_err(|_| failed("Could not delete script"))?;
            done
        }
        "SCRIPT_EXECUTE" => {
            let name = playlists::check_name(params, "script")?;
            if scripts.read(name).is_none() {
                return Err(failed("Script not found."));
            }
            let mut run = Run::new("user", arguments(params)?);
            run.request_id = params.request_id();
            start(app, scripts, name, run);
            done
        }
        "SCRIPT_VAR_LIST" => {
            let variables = scripts.store().all(Kind::Variable)?;
            let variables = variables.into_iter();
            let variables = variables.map(|(key, value)| json!({ "key": key, "value": value }));
            api::page(params, variables.collect())
        }
        "SCRIPT_VAR_SET" => {
            let key = params.filled("key")?;
            let value = json!(params.filled("value")?);
            scripts.store().set(Kind::Variable, &[(key, &value)])?;
            done
        }
        "SCRIPT_VAR_DELETE" => match scripts
            .store()
            .remove(Kind::Variable, params.text("key")?)?
        {
            true => done,
            false => Err(failed("Can't delete script variable")),
        },
        _ => Ok(Reply::AskMympd),
    }
}

/// Makes a reply out of the text that a script returns, which has all headers in it.
fn read_reply(output: &[u8]) -> Option<Response> {
    let end = output.windows(4).position(|part| part == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&output[..end]).ok()?;
    let mut lines = head.split("\r\n");
    let status = lines.next()?.strip_prefix("HTTP/1.1 ")?.get(..3)?;
    let mut headers = HeaderMap::new();
    for line in lines {
        let (name, value) = line.split_once(':')?;
        let name = HeaderName::try_from(name.trim()).ok()?;
        // These describe the connection to the script.
        let own = [
            header::CONNECTION,
            header::CONTENT_LENGTH,
            header::TRANSFER_ENCODING,
        ];
        if !own.contains(&name) {
            headers.append(name, HeaderValue::from_str(value.trim()).ok()?);
        }
    }
    let status = StatusCode::from_bytes(status.as_bytes()).ok()?;
    let body = output[end + 4..].to_vec();
    Some((status, headers, Body::from(body)).into_response())
}

/// Runs a script for its reply, for widgets, covers and lyrics.
pub async fn reply(app: &App, scripts: &Scripts, name: &str, with: Run) -> Response {
    let problem = match run(app, scripts, name, &with).await {
        Some(End::Value(output)) => match read_reply(&output) {
            Some(reply) => return reply,
            None => "The script did not send a web page".to_string(),
        },
        Some(End::Nothing) => "Empty http response from script".to_string(),
        Some(End::Error(reason)) => reason,
        None => "Script not found.".to_string(),
    };
    eprintln!("Script {name}: {problem}");
    let headers = [(header::X_CONTENT_TYPE_OPTIONS, "nosniff")];
    (StatusCode::INTERNAL_SERVER_ERROR, headers, problem).into_response()
}

/// Runs a script by its web address.
pub async fn page(
    State(app): State<App>,
    Path(name): Path<String>,
    Query(arguments): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    match app.scripts.clone() {
        Some(scripts) => reply(&app, &scripts, &name, Run::new("http", json!(arguments))).await,
        None => forward(State(app), request).await,
    }
}

/// Lets a running script send a message.
pub async fn message(
    State(app): State<App>,
    headers: HeaderMap,
    Json(content): Json<Value>,
) -> StatusCode {
    let Some(scripts) = &app.scripts else {
        return StatusCode::NOT_FOUND;
    };
    let token = headers
        .get(runner::TOKEN)
        .and_then(|token| token.to_str().ok());
    let running = scripts.running.lock().unwrap();
    let client = token.and_then(|token| running.get(token)).copied();
    drop(running);
    let text = |name: &str| content[name].as_str();
    let (Some(client), Some(severity), Some(message)) = (client, text("severity"), text("message"))
    else {
        return StatusCode::FORBIDDEN;
    };
    // If a timer or an event started the script, nobody is waiting for this.
    let only_client = content["onlyClient"] == true;
    if !only_client || client.is_some() {
        scripts.notify(client.filter(|_| only_client), severity, message, json!({}));
    }
    StatusCode::NO_CONTENT
}

/// Whether an address belongs to the collection of scripts.
fn is_importable(uri: &str) -> bool {
    uri.strip_prefix(COLLECTION)
        .is_some_and(|path| !path.contains("..") && !path.contains(['%', '\\', '?', '#']))
}

/// Downloads scripts to import. The app checks who signed them.
pub async fn import(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    let uri = query.get("uri").map_or("", String::as_str);
    if app.scripts.is_none() || !is_importable(uri) {
        return forward(State(app), request).await;
    }
    let Ok(uri) = uri.replace(' ', "%20").parse::<Uri>() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let download = async {
        let reply = web::client().get(uri).await.ok()?;
        if !reply.status().is_success() {
            return None;
        }
        let body = to_bytes(Body::new(reply.into_body()), MAX_DOWNLOAD).await;
        body.ok()
    };
    match timeout(DOWNLOAD_TIMEOUT, download).await {
        Ok(Some(body)) => {
            let headers = [
                (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ];
            (headers, body).into_response()
        }
        _ => StatusCode::BAD_GATEWAY.into_response(),
    }
}

/// Pictures that only scripts and classic myMPD know: of artists, playlists and folders.
pub async fn picture(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    let value = |name: &str| query.get(name).cloned().unwrap_or_default();
    let (event, arguments) = match request.uri().path() {
        "/tagart" => (
            triggers::TAG_ART,
            json!({ "tag": value("tag"), "value": value("value") }),
        ),
        "/playlistart" => (
            triggers::PLAYLIST_ART,
            json!({ "type": value("type"), "name": value("playlist") }),
        ),
        _ => (triggers::FOLDER_ART, json!({ "path": value("path") })),
    };
    match triggers::reply(&app, event, arguments).await {
        Some(reply) => reply,
        None => forward(State(app), request).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automatic;

    #[test]
    fn reads_script_files() {
        let (metadata, content) = split_file("-- {\"order\":3,\"arguments\":[\"A\"]}\nreturn 1\n");
        assert_eq!(metadata, json!({ "order": 3, "arguments": ["A"] }));
        assert_eq!(content, "return 1\n");
        // Copied in by hand, without a description.
        let (metadata, content) = split_file("-- Says hi\nreturn 'hi'");
        assert_eq!(metadata["order"], 1);
        assert_eq!(content, "-- Says hi\nreturn 'hi'");
    }

    #[tokio::test]
    async fn turns_output_into_a_reply() {
        let output = b"HTTP/1.1 404 Not Found\r\nContent-length: 9\r\nX-A: b:c\r\n\r\nno\r\n\r\nno";
        let reply = read_reply(output).unwrap();
        assert_eq!(reply.status(), StatusCode::NOT_FOUND);
        assert_eq!(reply.headers()["x-a"], "b:c");
        assert!(!reply.headers().contains_key(header::CONTENT_LENGTH));
        let body = to_bytes(reply.into_body(), 100).await.unwrap();
        assert_eq!(body, &b"no\r\n\r\nno"[..]);
        assert!(read_reply(b"just text").is_none());
        assert!(read_reply(b"HTTP/1.1 200 OK\r\nbroken\r\n\r\n").is_none());
    }

    #[test]
    fn only_imports_from_the_collection() {
        let check = |path: &str| is_importable(&format!("{COLLECTION}{path}"));
        assert!(check("Jukebox/Last.fm radio.lua.sig"));
        assert!(!check("../../other/repo/main/x.lua"));
        assert!(!check("%2e%2e/x.lua"));
        assert!(!is_importable("http://mpd:6600/"));
        assert!(!is_importable(
            "https://raw.githubusercontent.com.example.com/"
        ));
    }

    #[test]
    fn sends_results_to_the_right_tabs() {
        let folder = std::env::temp_dir().join("homejuke-test-scripts");
        let automatic = Arc::new(automatic::in_memory());
        let scripts = Scripts::open("runner:1".into(), folder, automatic).unwrap();
        let mut messages = scripts.subscribe();
        let question = r#"{"method":"script_dialog","params":{}}"#;
        scripts.report("A", Some(7), End::Value(question.into()));
        assert_eq!(messages.try_recv().unwrap().0, Some(7));
        // Nobody could answer this one.
        scripts.report("A", None, End::Value(question.into()));
        assert!(messages.try_recv().is_err());
        scripts.report("A", Some(7), End::Value(b"{not json".to_vec()));
        let (client, text) = messages.try_recv().unwrap();
        assert!(client.is_none() && text.contains("{not json"));
    }
}
