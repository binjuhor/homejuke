//! Runs scripts, as a program of its own. Scripts can run any command, so they belong in a container
//! without access to accounts, tokens and the data of the server.

use crate::{tags, upload, web};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{DefaultBodyLimit, Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{any, post},
};
use md5::Md5;
use mlua::{Lua, LuaOptions, LuaString, StdLib, Table, Value as LuaValue};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};
use sha2::Sha256;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{runtime::Handle, task::spawn_blocking, time::timeout};

const HELPERS: &str = include_str!("runner.lua");
/// Says whether a script gave back a value, nothing or an error.
pub const OUTCOME: &str = "x-outcome";
/// Lets a running script send messages.
pub const TOKEN: &str = "x-script-token";
const WEB_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_WEB_REPLY: usize = 64 * 1024 * 1024;
const MAX_CALL: usize = 1024 * 1024;

/// What scripts can keep for each other until a restart, with the time it is forgotten.
type Memory = Arc<Mutex<HashMap<String, (String, u64)>>>;

#[derive(Clone)]
struct Runner {
    /// Address of the server, such as "http://server:8080/".
    server: String,
    http: web::Client,
    memory: Memory,
    /// The music folder, which scripts may change.
    music: PathBuf,
}

fn now() -> u64 {
    let time = SystemTime::now().duration_since(UNIX_EPOCH);
    time.map_or(0, |time| time.as_secs())
}

fn lua_error(text: impl ToString) -> mlua::Error {
    mlua::Error::runtime(text.to_string())
}

fn to_lua(lua: &Lua, value: &Value) -> mlua::Result<LuaValue> {
    Ok(match value {
        Value::Null => LuaValue::Nil,
        Value::Bool(it) => LuaValue::Boolean(*it),
        Value::Number(it) => match it.as_i64() {
            Some(whole) => LuaValue::Integer(whole),
            None => LuaValue::Number(it.as_f64().unwrap_or(0.0)),
        },
        Value::String(it) => LuaValue::String(lua.create_string(it)?),
        Value::Array(items) => {
            let table = lua.create_table()?;
            for (item, index) in items.iter().zip(1..) {
                table.raw_set(index, to_lua(lua, item)?)?;
            }
            LuaValue::Table(table)
        }
        Value::Object(items) => {
            let table = lua.create_table()?;
            for (key, item) in items {
                table.raw_set(key.as_str(), to_lua(lua, item)?)?;
            }
            LuaValue::Table(table)
        }
    })
}

/// Lua has one kind of table. An empty one becomes a list, as in myMPD.
fn from_lua(value: &LuaValue, depth: usize) -> mlua::Result<Value> {
    if depth > 100 {
        return Err(lua_error("table is nested too deeply"));
    }
    Ok(match value {
        LuaValue::Nil => Value::Null,
        LuaValue::Boolean(it) => json!(it),
        LuaValue::Integer(it) => json!(it),
        LuaValue::Number(it) => json!(it),
        LuaValue::String(it) => json!(it.to_string_lossy()),
        LuaValue::Table(table) => {
            let count = table.pairs::<LuaValue, LuaValue>().count();
            if count == table.raw_len() {
                let items = table.sequence_values::<LuaValue>();
                return items
                    .map(|item| from_lua(&item?, depth + 1))
                    .collect::<mlua::Result<Vec<_>>>()
                    .map(Value::Array);
            }
            let mut object = Map::new();
            for pair in table.pairs::<LuaValue, LuaValue>() {
                let (key, item) = pair?;
                let LuaValue::String(key) = key else {
                    return Err(lua_error("invalid table: mixed or invalid key types"));
                };
                object.insert(key.to_string_lossy(), from_lua(&item, depth + 1)?);
            }
            Value::Object(object)
        }
        other => {
            return Err(lua_error(format!(
                "unexpected type '{}'",
                other.type_name()
            )));
        }
    })
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn read_headers(text: &str) -> HeaderMap {
    let pairs = text.split("\r\n").filter_map(|line| line.split_once(':'));
    pairs
        .filter_map(|(name, value)| {
            let name = HeaderName::try_from(name.trim()).ok()?;
            Some((name, HeaderValue::from_str(value.trim()).ok()?))
        })
        .collect()
}

struct WebReply {
    status: u16,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Runner {
    async fn ask(
        &self,
        method: &str,
        uri: &str,
        headers: HeaderMap,
        body: Vec<u8>,
    ) -> Result<WebReply, String> {
        let method = Method::from_bytes(method.to_uppercase().as_bytes())
            .map_err(|error| error.to_string())?;
        let mut request = Request::builder()
            .method(method)
            .uri(uri)
            .body(Body::from(body))
            .map_err(|error| error.to_string())?;
        *request.headers_mut() = headers;
        let reply = self
            .http
            .request(request)
            .await
            .map_err(|_| "HTTP connection failed")?;
        let (parts, body) = reply.into_parts();
        let body = to_bytes(Body::new(body), MAX_WEB_REPLY)
            .await
            .map_err(|error| error.to_string())?;
        Ok(WebReply {
            status: parts.status.as_u16(),
            headers: parts.headers,
            body: body.to_vec(),
        })
    }

    /// Functions that Lua doesn't have. Scripts run on threads of their own, so these may wait.
    fn native(&self, lua: &Lua, token: &str) -> mlua::Result<Table> {
        let native = lua.create_table()?;
        let handle = Handle::current();
        native.set(
            "json_encode",
            lua.create_function(|_, value: LuaValue| Ok(from_lua(&value, 0)?.to_string()))?,
        )?;
        native.set(
            "json_decode",
            lua.create_function(|lua, text: LuaString| {
                let value: Value = serde_json::from_slice(&text.as_bytes()).map_err(lua_error)?;
                to_lua(lua, &value)
            })?,
        )?;
        let post = {
            let (runner, handle, token) = (self.clone(), handle.clone(), token.to_string());
            move |path: &str, content: String| {
                let mut headers = HeaderMap::new();
                headers.insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json"),
                );
                if let Ok(token) = HeaderValue::from_str(&token) {
                    headers.insert(TOKEN, token);
                }
                let uri = format!("{}{path}", runner.server);
                handle.block_on(runner.ask("POST", &uri, headers, content.into()))
            }
        };
        let call = post.clone();
        native.set(
            "api",
            lua.create_function(move |lua, (method, params): (String, String)| {
                let params: Value = serde_json::from_str(&params).map_err(lua_error)?;
                // An empty table could be either, and params are never a list.
                let params = if params.is_array() { json!({}) } else { params };
                let call_text =
                    json!({ "jsonrpc": "2.0", "id": 0, "method": method, "params": params });
                let reply = call("api/default", call_text.to_string()).map_err(lua_error)?;
                lua.create_string(reply.body)
            })?,
        )?;
        native.set(
            "notify",
            lua.create_function(move |_, (only_client, severity, message): (bool, String, String)| {
                let content = json!({ "onlyClient": only_client, "severity": severity, "message": message });
                post("script-message", content.to_string()).map_err(lua_error)?;
                Ok(())
            })?,
        )?;
        let runner = self.clone();
        native.set(
            "http",
            lua.create_function(
                move |lua, (method, uri, headers, body): (String, String, String, LuaString)| {
                    let ask = runner.ask(
                        &method,
                        &uri,
                        read_headers(&headers),
                        body.as_bytes().to_vec(),
                    );
                    let reply = handle.block_on(async { timeout(WEB_TIMEOUT, ask).await });
                    let table = lua.create_table()?;
                    let result = match reply
                        .unwrap_or_else(|_| Err("HTTP connection timed out".into()))
                    {
                        Ok(reply) => {
                            for (name, value) in &reply.headers {
                                table.set(name.as_str(), lua.create_string(value.as_bytes())?)?;
                            }
                            let rc = i64::from(reply.status >= 400);
                            (
                                rc,
                                i64::from(reply.status),
                                table,
                                lua.create_string(reply.body)?,
                            )
                        }
                        Err(reason) => (2, 0, table, lua.create_string(reason)?),
                    };
                    Ok(result)
                },
            )?,
        )?;
        native.set(
            "log",
            lua.create_function(|_, (level, text): (String, String)| {
                println!("{level}: {text}");
                Ok(())
            })?,
        )?;
        native.set(
            "sleep",
            lua.create_function(|_, ms: u64| {
                std::thread::sleep(Duration::from_millis(ms));
                Ok(())
            })?,
        )?;
        native.set(
            "md5",
            lua.create_function(|_, text: LuaString| Ok(hex(Md5::digest(text.as_bytes()))))?,
        )?;
        native.set(
            "sha1",
            lua.create_function(|_, text: LuaString| Ok(hex(Sha1::digest(text.as_bytes()))))?,
        )?;
        native.set(
            "sha256",
            lua.create_function(|_, text: LuaString| Ok(hex(Sha256::digest(text.as_bytes()))))?,
        )?;

        let memory = self.memory.clone();
        native.set(
            "remember",
            lua.create_function(move |_, (key, value, lifetime): (String, String, u64)| {
                let until = if lifetime == 0 {
                    u64::MAX
                } else {
                    now() + lifetime
                };
                let mut memory = memory.lock().unwrap();
                memory.retain(|_, (_, until)| *until > now());
                memory.insert(key, (value, until));
                Ok(())
            })?,
        )?;
        let memory = self.memory.clone();
        native.set(
            "recall",
            lua.create_function(move |_, key: String| {
                let found = memory
                    .lock()
                    .unwrap()
                    .get(&key)
                    .filter(|(_, until)| *until > now())
                    .cloned();
                // Whole numbers in Lua are signed.
                Ok(found.map_or((String::new(), 0), |(value, until)| {
                    (value, i64::try_from(until).unwrap_or(0))
                }))
            })?,
        )?;
        let memory = self.memory.clone();
        native.set(
            "recall_all",
            lua.create_function(move |lua, ()| {
                let memory = memory.lock().unwrap();
                let current = memory.iter().filter(|(_, (_, until))| *until > now());
                lua.create_table_from(current.map(|(key, (value, _))| (key.clone(), value.clone())))
            })?,
        )?;
        let memory = self.memory.clone();
        native.set(
            "forget",
            lua.create_function(move |_, key: String| {
                memory.lock().unwrap().remove(&key);
                Ok(())
            })?,
        )?;
        Ok(native)
    }

    /// Returns "value", "nothing" or "error", and the text that goes with it.
    fn execute(&self, call: &Value) -> mlua::Result<(String, Vec<u8>)> {
        // Without the functions that can break the program itself.
        let lua = Lua::new_with(StdLib::ALL_SAFE, LuaOptions::default())?;
        let script = lua.create_table()?;
        for name in ["name", "event", "requestid", "arguments", "variables"] {
            script.set(name, to_lua(&lua, &call[name])?)?;
        }
        script.set("server", self.server.as_str())?;
        let native = self.native(&lua, call["token"].as_str().unwrap_or_default())?;
        let run: mlua::Function = lua
            .load(HELPERS)
            .set_name("=helpers")
            .call((native, script))?;
        let content = call["content"].as_str().unwrap_or_default();
        let chunk = match lua.load(content).set_name(content).into_function() {
            Ok(chunk) => chunk,
            Err(error) => return Ok(("error".into(), syntax_error(&error).into())),
        };
        let (outcome, text): (String, LuaString) = run.call(chunk)?;
        Ok((outcome, text.as_bytes().to_vec()))
    }
}

fn syntax_error(error: &mlua::Error) -> String {
    let reason = match error {
        mlua::Error::SyntaxError { message, .. } => message.clone(),
        other => other.to_string(),
    };
    format!("Syntax error during precompilation: {reason}")
}

async fn run(State(runner): State<Runner>, Json(call): Json<Value>) -> Response {
    let done = spawn_blocking(move || {
        runner
            .execute(&call)
            .unwrap_or_else(|error| ("error".into(), format!("Runtime error: {error}").into()))
    });
    let (outcome, text) = done.await.unwrap_or_else(|_| {
        (
            "error".into(),
            b"Runtime error: the script crashed".to_vec(),
        )
    });
    let outcome = HeaderValue::from_str(&outcome).unwrap_or(HeaderValue::from_static("error"));
    ([(HeaderName::from_static(OUTCOME), outcome)], text).into_response()
}

/// Replies with what is wrong with a script, or nothing.
async fn check(content: String) -> String {
    let lua = Lua::new();
    let function = lua
        .load(content.as_str())
        .set_name(content.as_str())
        .into_function();
    function
        .err()
        .map(|error| syntax_error(&error))
        .unwrap_or_default()
}

/// Changes the title and artist inside a song. Gives back the reason if that isn't possible.
async fn rename(State(runner): State<Runner>, Json(call): Json<Value>) -> Response {
    let done = spawn_blocking(move || tags::answer(&runner.music, &call)).await;
    match done {
        Ok(Ok(())) => StatusCode::OK.into_response(),
        Ok(Err(reason)) => (StatusCode::UNPROCESSABLE_ENTITY, reason).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// Saves a song in the music folder. Gives back the reason if that isn't possible.
async fn receive(
    State(runner): State<Runner>,
    Query(query): Query<HashMap<String, String>>,
    content: Body,
) -> Response {
    let field = |name: &str| query.get(name).map_or("", String::as_str);
    match upload::save(&runner.music, field("folder"), field("name"), content).await {
        Ok(()) => StatusCode::OK.into_response(),
        Err(reason) => (StatusCode::UNPROCESSABLE_ENTITY, reason).into_response(),
    }
}

pub fn router(server: String, music: PathBuf) -> Router {
    let runner = Runner {
        server,
        http: web::client(),
        memory: Memory::default(),
        music,
    };
    Router::new()
        .route("/run", post(run))
        .route("/check", post(check))
        .route("/rename", post(rename))
        .route("/upload", post(receive))
        .route("/health", any(|| async { StatusCode::OK }))
        .layer(DefaultBodyLimit::max(MAX_CALL))
        .with_state(runner)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn result(content: &str) -> (String, String) {
        let runner = Runner {
            server: "http://127.0.0.1:1/".into(),
            http: web::client(),
            memory: Memory::default(),
            music: PathBuf::new(),
        };
        let call = json!({
            "name": "Test", "event": "user", "requestid": 7, "token": "", "content": content,
            "arguments": { "Who": "Tết" }, "variables": { "key": "value" },
        });
        let done = spawn_blocking(move || runner.execute(&call).unwrap())
            .await
            .unwrap();
        (done.0, String::from_utf8_lossy(&done.1).into_owned())
    }

    async fn value(content: &str) -> String {
        let (outcome, text) = result(content).await;
        assert_eq!(outcome, "value", "{text}");
        text
    }

    #[tokio::test]
    async fn gives_back_values_and_errors() {
        assert_eq!(
            value("return 'Hi ' .. mympd_arguments.Who .. mympd_env.var.key").await,
            "Hi Tếtvalue"
        );
        assert_eq!(value("return 5").await, "5");
        assert_eq!(result("local x = 1").await.0, "nothing");
        assert_eq!(
            result("error('oops', 0)").await,
            ("error".into(), "Runtime error: oops".into())
        );
        let (_, text) = result("local x = nil; return x.y").await;
        assert_eq!(
            text,
            "Runtime error: [string \"local x = nil; return x.y\"]:1: attempt to index a nil value (local 'x')"
        );
        let (_, text) = result("json.decode('nonsense')").await;
        assert!(
            text.starts_with("Runtime error: expected") && !text.contains('\n'),
            "{text}"
        );
        assert_eq!(result("os.exit(1)").await.0, "error");
        assert_eq!(result("return ((").await.1, check("return ((".into()).await);
    }

    #[tokio::test]
    async fn encodes_like_mympd() {
        assert_eq!(value("return json.encode({})").await, "[]");
        assert_eq!(
            value("return json.encode({1, 'a', {b = true}})").await,
            r#"[1,"a",{"b":true}]"#
        );
        assert_eq!(
            value("return json.decode('{\"a\":[1,2.5]}').a[2]").await,
            "2.5"
        );
        assert_eq!(result("return json.encode({1, a = 2})").await.0, "error");
    }

    #[tokio::test]
    async fn has_the_helpers() {
        assert_eq!(
            value("return mympd.htmlencode([[<a b='c'>&\"]])").await,
            "&lt;a b=&#39;c&#39;&gt;&amp;&quot;"
        );
        assert_eq!(
            value("return mympd.urlencode('a b/ü') .. mympd.urldecode('+%20', true)").await,
            "a%20b/%C3%BC  "
        );
        assert_eq!(
            value("return mympd.hash_md5('a')").await,
            "0cc175b9c0f1b6a831c399e269772661"
        );
        assert_eq!(
            value("return mympd.os_capture('echo hi; echo there')").await,
            "hi\nthere"
        );
        assert_eq!(
            value("mympd.tmpvar_set('a', 1) return mympd.tmpvar_get('a')").await,
            "1"
        );
        assert_eq!(
            value("local ok, why = mympd.check_arguments({No = 'required'}) return why").await,
            "Argument No not found."
        );
        let reply = value("return mympd.http_reply('200', 'A: b\\r\\n', 'xy')").await;
        assert_eq!(
            reply,
            "HTTP/1.1 200 OK\r\nContent-length: 2\r\nConnection: close\r\nA: b\r\n\r\nxy"
        );
    }

    #[tokio::test]
    async fn serves_pictures_that_a_script_found() {
        let script = "local path = mympd.tmp_file()
            local file = io.open(path, 'wb') file:write('\\x89PNG rest') file:close()
            local rc, name = mympd.cache_cover_write(path, \"it's.mp3\")
            mympd.update_mtime(name)
            return mympd.http_serve_file_rm(name)";
        let reply = value(script).await;
        assert!(reply.contains("image/png") && reply.ends_with("PNG rest"));
        let reply = value("return mympd.http_serve_file('/nowhere')").await;
        assert!(reply.starts_with("HTTP/1.1 404"));
    }

    #[tokio::test]
    async fn checks_without_running() {
        assert_eq!(check("os.execute('exit 1')".into()).await, "");
        let problem = check("return (((".into()).await;
        assert_eq!(
            problem,
            "Syntax error during precompilation: [string \"return (((\"]:1: unexpected symbol near <eof>"
        );
    }
}
