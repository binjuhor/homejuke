//! Live updates. Those about the player and the queue come from here, all others from myMPD if it is there.

use crate::{App, ask_mympd, gate::Watch, scripts};
use axum::{
    Extension,
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{future::pending, time::Duration};
use tokio::{
    sync::broadcast::{self, error::RecvError},
    time::{interval, sleep, timeout},
};
use tokio_tungstenite::{connect_async, tungstenite};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const RETRY: Duration = Duration::from_secs(2);
const PING: Duration = Duration::from_secs(20);
/// Clients only send short texts, such as "ping".
const MAX_MESSAGE: usize = 1024;

/// myMPD sends these too, but would only repeat what this server has already said.
/// "update_options" is not among them, since the jukebox can turn itself off.
const OURS: [&str; 4] = [
    "update_state",
    "update_queue",
    "update_volume",
    "update_outputs",
];

/// More of them, which come from this server if it runs the jukebox.
const OURS_WITH_JUKEBOX: [&str; 2] = ["update_options", "update_jukebox"];

/// Live updates after which the jukebox may have turned itself off.
const JUKEBOX_NEWS: [&str; 3] = ["update_options", "update_jukebox", "notify"];

pub async fn connect(
    State(app): State<App>,
    session: Option<Extension<Watch>>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ended = async move {
        match session {
            Some(Extension(session)) => session.ended().await,
            None => pending().await,
        }
    };
    upgrade
        .max_message_size(MAX_MESSAGE)
        .on_upgrade(|socket| async move {
            tokio::select! {
                () = relay(app, socket) => {}
                () = ended => {}
            }
        })
}

fn method(event: &Value) -> &str {
    event["method"].as_str().unwrap_or_default()
}

/// The next message of a script. Waits forever if this server runs none.
async fn next_message(
    messages: &mut Option<broadcast::Receiver<scripts::Message>>,
) -> scripts::Message {
    if let Some(messages) = messages {
        loop {
            match messages.recv().await {
                Ok(message) => return message,
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => break,
            }
        }
    }
    pending().await
}

/// The next item, or none ever if there is no source.
async fn next_of<S: futures_util::Stream + Unpin>(source: &mut Option<S>) -> Option<S::Item> {
    match source {
        Some(source) => source.next().await,
        None => pending().await,
    }
}

/// Joins both sources for one browser tab. Ends when either side does, and the app then connects again.
async fn relay(app: App, socket: WebSocket) {
    let mut ours = app.player.subscribe();
    let mut messages = app.scripts.as_ref().map(|scripts| scripts.subscribe());
    let mut client = None;
    let mut mympd = None;
    if let Some(address) = &app.mympd {
        let address = format!("ws://{address}/ws/default");
        let Ok(Ok((socket, _))) = timeout(CONNECT_TIMEOUT, connect_async(address)).await else {
            return;
        };
        mympd = Some(socket.split());
    }
    let (mut to_mympd, mut from_mympd) = mympd.unzip();
    let (mut to_browser, mut from_browser) = socket.split();
    loop {
        let text = tokio::select! {
            event = ours.recv() => match event {
                Ok(event) => event,
                // This tab is too slow. The current state makes up for what it missed.
                Err(RecvError::Lagged(_)) => match app.player.state().await {
                    Ok(state) => {
                        json!({ "jsonrpc": "2.0", "method": "update_state", "params": state }).to_string()
                    }
                    Err(_) => return,
                },
                Err(RecvError::Closed) => return,
            },
            message = next_message(&mut messages) => match message {
                (Some(only), _) if Some(only) != client => continue,
                (_, text) => text,
            },
            message = next_of(&mut from_mympd) => match message {
                Some(Ok(tungstenite::Message::Text(text))) => {
                    let event = serde_json::from_str(&text).unwrap_or(Value::Null);
                    let from_here = app.automatic.is_some() && OURS_WITH_JUKEBOX.contains(&method(&event));
                    if from_here || OURS.contains(&method(&event)) {
                        continue;
                    }
                    text.to_string()
                }
                Some(Ok(tungstenite::Message::Close(_)) | Err(_)) | None => return,
                Some(Ok(_)) => continue,
            },
            message = from_browser.next() => {
                match message {
                    // The ID of the tab, which myMPD needs for replies of scripts, and pings.
                    Some(Ok(Message::Text(text))) => {
                        if let Some(id) = text.strip_prefix("id:") {
                            client = id.parse().ok();
                        }
                        let Some(to_mympd) = &mut to_mympd else {
                            // The app takes silence for a broken connection.
                            let reply = if text.as_str() == "ping" { "pong" } else { "ok" };
                            if to_browser.send(Message::text(reply)).await.is_err() {
                                return;
                            }
                            continue;
                        };
                        let text = tungstenite::Message::text(text.as_str());
                        if to_mympd.send(text).await.is_err() {
                            return;
                        }
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => return,
                    Some(Ok(_)) => {}
                }
                continue;
            }
        };
        if to_browser.send(Message::text(text)).await.is_err() {
            return;
        }
    }
}

/// Listens to myMPD for as long as the server runs, for what only the jukebox knows.
pub async fn follow_jukebox(app: App, mympd: String) {
    loop {
        let address = format!("ws://{mympd}/ws/default");
        if let Ok((mut socket, _)) = connect_async(address).await {
            check_jukebox(&app).await;
            let mut ping = interval(PING);
            loop {
                tokio::select! {
                    _ = ping.tick() => {
                        if socket.send(tungstenite::Message::text("ping")).await.is_err() {
                            break;
                        }
                    }
                    message = socket.next() => match message {
                        Some(Ok(tungstenite::Message::Text(text))) => {
                            let event = serde_json::from_str(&text).unwrap_or(Value::Null);
                            if JUKEBOX_NEWS.contains(&method(&event)) {
                                check_jukebox(&app).await;
                            }
                        }
                        Some(Ok(_)) => {}
                        Some(Err(_)) | None => break,
                    },
                }
            }
        }
        sleep(RETRY).await;
    }
}

/// No live update has the reason why the jukebox stopped, so this asks for it.
async fn check_jukebox(app: &App) {
    let call =
        json!({ "jsonrpc": "2.0", "id": 0, "method": "MYMPD_API_PLAYER_STATE", "params": {} });
    let state = match ask_mympd(app, &call).await {
        Ok(state) => state,
        Err(problem) => return eprintln!("myMPD did not tell its state: {problem}"),
    };
    let Some(error) = state["result"]["lastJukeboxError"].as_str() else {
        return;
    };
    if app.player.set_jukebox_error(error)
        && let Err(problem) = app.player.announce_state("update_state").await
    {
        eprintln!("{problem}");
    }
}
