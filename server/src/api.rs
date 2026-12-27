//! The JSON-RPC methods this server answers itself. All others go to myMPD, if it is there.

use crate::{
    App, ask_mympd, automatic, home, library,
    mpd::{self, Command, Error, Pairs},
    names,
    player::Player,
    playlists, radio, scripts,
    settings::{self, Settings},
    smart, song, timers, triggers,
};
use serde_json::{Map, Value, json};

const PREFIX: &str = "MYMPD_API_";

/// Options that MPD keeps. The others belong to myMPD.
const MPD_OPTIONS: [&str; 8] = [
    "random",
    "repeat",
    "single",
    "consume",
    "crossfade",
    "replaygain",
    "mixrampDb",
    "mixrampDelay",
];

/// A problem to tell the user about.
#[derive(Debug, PartialEq)]
pub struct Problem {
    facility: &'static str,
    message: String,
    data: Value,
}

impl Problem {
    pub fn new(facility: &'static str, message: &str) -> Self {
        Problem {
            facility,
            message: message.to_string(),
            data: json!({}),
        }
    }

    pub fn with(self, data: Value) -> Self {
        Problem { data, ..self }
    }

    pub fn param(name: &str, message: &str) -> Self {
        let path = format!("$.params.{name}");
        Problem {
            facility: "general",
            message: message.replace("{path}", &path),
            data: json!({ "path": path }),
        }
    }

    pub fn invalid(name: &str) -> Self {
        Self::param(
            name,
            "Validation of value for JSON path \"{path}\" has failed",
        )
    }
}

impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        match error {
            Error::Refused { command, message } => Problem {
                facility: "mpd",
                message: "MPD error for command %{cmd}: %{msg}".into(),
                data: json!({ "cmd": command, "msg": message }),
            },
            Error::Offline(_) => Problem::new("mpd", "No connection to MPD"),
        }
    }
}

/// Queue methods give MPD's reason without the technical part.
fn plainly(error: Error) -> Problem {
    match error {
        Error::Refused { message, .. } => Problem::new("queue", &message),
        offline => offline.into(),
    }
}

/// What a method gives back.
pub enum Reply {
    Data(Value),
    Done(&'static str, &'static str),
    /// With values for the placeholders in the message.
    DoneWith(&'static str, &'static str, Value),
    /// Only myMPD can answer this for now.
    AskMympd,
}

pub const OK: Reply = Reply::Done("mpd", "ok");
const QUEUE_OK: Reply = Reply::Done("queue", "ok");
const QUEUE_UPDATED: Reply = Reply::Done("queue", "Queue updated");

pub type Outcome = Result<Reply, Problem>;

/// The values of a call, and its ID.
pub struct Params<'a>(&'a Value, i64);

impl<'a> Params<'a> {
    pub fn new(values: &'a Value) -> Self {
        Params(values, 0)
    }

    pub fn all(&self) -> impl Iterator<Item = (&'a String, &'a Value)> + use<'a> {
        self.0.as_object().into_iter().flatten()
    }

    /// Browser tabs put their own ID in here.
    pub fn request_id(&self) -> i64 {
        self.1
    }

    fn value(&self, name: &str) -> Result<&Value, Problem> {
        self.0
            .get(name)
            .ok_or_else(|| Problem::param(name, "JSON path \"{path}\" not found"))
    }

    pub fn text(&self, name: &str) -> Result<&str, Problem> {
        let text = self.value(name)?.as_str();
        text.ok_or_else(|| Problem::invalid(name))
    }

    pub fn filled(&self, name: &str) -> Result<&str, Problem> {
        let text = self.text(name)?;
        if text.is_empty() {
            let message = "Value length for JSON path \"{path}\" is too short";
            return Err(Problem::param(name, message));
        }
        Ok(text)
    }

    pub fn object(&self, name: &str) -> Result<&Map<String, Value>, Problem> {
        let object = self.value(name)?.as_object();
        object.ok_or_else(|| Problem::invalid(name))
    }

    pub fn flag(&self, name: &str) -> Result<bool, Problem> {
        let flag = self.value(name)?.as_bool();
        flag.ok_or_else(|| Problem::param(name, "Must be a boolean value"))
    }

    pub fn number(&self, name: &str, min: i64, max: i64) -> Result<i64, Problem> {
        let number = self.value(name)?.as_i64();
        let number = number.ok_or_else(|| Problem::invalid(name))?;
        if (min..=max).contains(&number) {
            Ok(number)
        } else {
            Err(Problem::param(name, "Number is out of valid range"))
        }
    }

    pub fn id(&self, name: &str) -> Result<i64, Problem> {
        self.number(name, 0, u32::MAX.into())
    }

    pub fn list<T>(
        &self,
        name: &str,
        read: impl Fn(&Value) -> Option<T>,
    ) -> Result<Vec<T>, Problem> {
        let list = self.value(name)?.as_array();
        list.and_then(|items| items.iter().map(read).collect())
            .ok_or_else(|| Problem::invalid(name))
    }

    pub fn texts(&self, name: &str) -> Result<Vec<String>, Problem> {
        self.list(name, |item| item.as_str().map(String::from))
    }

    fn ids(&self, name: &str) -> Result<Vec<i64>, Problem> {
        let ids = self.list(name, |item| item.as_i64().filter(|id| *id >= 0))?;
        if ids.is_empty() {
            return Err(Problem::new("queue", "No song ids provided"));
        }
        Ok(ids)
    }

    /// A search in MPD's filter language, or an empty text.
    pub fn expression(&self) -> Result<&str, Problem> {
        let text = self.text("expression")?;
        let is_filter = text.starts_with('(') && text.ends_with(')');
        if text.is_empty() || is_filter {
            Ok(text)
        } else {
            Err(Problem::invalid("expression"))
        }
    }
}

/// The part of a list that a call asks for.
pub fn page(params: &Params<'_>, items: Vec<Value>) -> Outcome {
    let (offset, limit) = (params.id("offset")?, params.id("limit")?);
    let total = items.len();
    let items = items.into_iter().skip(offset as usize);
    let data: Vec<_> = items.take(limit as usize).collect();
    Ok(Reply::Data(json!({
        "returnedEntities": data.len(),
        "totalEntities": total,
        "offset": offset,
        "limit": limit,
        "data": data,
    })))
}

/// Answers a call, or returns None if myMPD has to.
pub async fn answer(app: &App, call: &Value) -> Option<Value> {
    let full_name = call.get("method")?.as_str()?;
    let method = full_name.strip_prefix(PREFIX)?;
    let nothing = json!({});
    let request_id = call.get("id").and_then(Value::as_i64).unwrap_or(0);
    let params = Params(call.get("params").unwrap_or(&nothing), request_id);
    let outcome = run(app, method, &params).await;
    let done = |facility, message, data| {
        json!({
            "method": full_name, "facility": facility, "severity": "info", "message": message, "data": data,
        })
    };
    let (key, content) = match outcome {
        // Only classic myMPD uses the rest.
        Ok(Reply::AskMympd) if app.standalone().is_some() => (
            "error",
            json!({
                "method": "GENERAL_API_UNKNOWN", "facility": "general", "severity": "error",
                "message": "Invalid API request", "data": {},
            }),
        ),
        Ok(Reply::AskMympd) => return None,
        Ok(Reply::Data(Value::Object(data))) => {
            let mut content = json!({ "method": full_name });
            content.as_object_mut()?.extend(data);
            ("result", content)
        }
        Ok(Reply::Data(other)) => ("result", other),
        Ok(Reply::Done(facility, message)) => ("result", done(facility, message, json!({}))),
        Ok(Reply::DoneWith(facility, message, data)) => ("result", done(facility, message, data)),
        Err(problem) => (
            "error",
            json!({
                "method": full_name, "facility": problem.facility, "severity": "error",
                "message": problem.message, "data": problem.data,
            }),
        ),
    };
    let id = call.get("id").unwrap_or(&Value::Null);
    Some(json!({ "jsonrpc": "2.0", "id": id, key: content }))
}

async fn run(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    if method.starts_with("PLAYLIST_") {
        return playlists::run(app, method, params).await;
    }
    if method.starts_with("SMARTPLS_") {
        return smart::run(app, method, params).await;
    }
    if method.starts_with("WEBRADIO") {
        return radio::run(app, method, params).await;
    }
    if method.starts_with("JUKEBOX_") {
        return automatic::jukebox(app, method, params).await;
    }
    if method.starts_with("PRESET_") {
        return automatic::preset(app, method, params).await;
    }
    if method.starts_with("SCRIPT_") {
        return scripts::answer(app, method, params).await;
    }
    if method.starts_with("TRIGGER_") {
        return triggers::answer(app, method, params);
    }
    if method.starts_with("TIMER_") {
        return timers::answer(app, method, params);
    }
    if method.starts_with("HOME_") {
        return home::answer(app, method, params);
    }
    if ["LIKE", "RATING"].contains(&method) {
        return triggers::rate(app, method, params).await;
    }
    if method == "SONG_RENAME" {
        return names::rename(app, params).await;
    }
    if method == "SETTINGS_GET" {
        return all_settings(app).await;
    }
    if ["SETTINGS_SET", "CONNECTION_SAVE"].contains(&method) {
        return settings::change(app, method, params).await;
    }
    if !method.starts_with("PLAYER_") && !method.starts_with("QUEUE_") {
        return library::run(app, method, params).await;
    }
    let player = &app.player;
    let mpd = &player.mpd;
    let simple = |name: &str| Command::new(name);
    match method {
        "PLAYER_STATE" => return Ok(Reply::Data(player.state().await?)),
        "PLAYER_CURRENT_SONG" => return current_song(app).await,
        "PLAYER_PLAY" => mpd.one(simple("play")).await?,
        "PLAYER_PAUSE" => mpd.one(simple("pause").arg(1)).await?,
        "PLAYER_RESUME" => mpd.one(simple("pause").arg(0)).await?,
        "PLAYER_STOP" => mpd.one(simple("stop")).await?,
        "PLAYER_NEXT" => mpd.one(simple("next")).await?,
        "PLAYER_PREV" => mpd.one(simple("previous")).await?,
        "PLAYER_PLAY_SONG" => mpd.one(simple("playid").arg(params.id("songId")?)).await?,
        "PLAYER_SEEK_CURRENT" => {
            let seconds = params.number("seek", i32::MIN.into(), i32::MAX.into())?;
            let relative = params.flag("relative")?;
            // MPD only takes a number with a sign as a distance.
            let to = match relative {
                true => format!("{seconds:+}"),
                false => seconds.max(0).to_string(),
            };
            mpd.one(simple("seekcur").arg(to)).await?
        }
        "PLAYER_VOLUME_SET" => {
            let volume = params.number("volume", 0, 100)?;
            check_volume(app, volume)?;
            mpd.one(simple("setvol").arg(volume)).await?
        }
        "PLAYER_VOLUME_CHANGE" if app.standalone().is_some() => {
            let change = params.number("volume", -100, 100)?;
            let volume = mpd::number(&player.status().await?, "volume");
            let volume = volume.ok_or_else(|| Problem::new("player", "Invalid volume level"))?;
            check_volume(app, volume + change)?;
            mpd.one(simple("setvol").arg(volume + change)).await?
        }
        "PLAYER_OPTIONS_SET" => return set_options(app, params).await,
        "PLAYER_OUTPUT_LIST" => return outputs(player).await,
        "PLAYER_OUTPUT_GET" => return output(player, params).await,
        "PLAYER_OUTPUT_TOGGLE" => {
            let name = match params.flag("enabled")? {
                true => "enableoutput",
                false => "disableoutput",
            };
            mpd.one(simple(name).arg(params.id("outputId")?)).await?
        }
        "PLAYER_OUTPUT_ATTRIBUTES_SET" => return set_output(player, params).await,
        "QUEUE_CLEAR" => mpd.one(simple("clear")).await?,
        "QUEUE_SHUFFLE" => mpd.one(simple("shuffle")).await?,
        "QUEUE_MOVE_POSITION" => {
            let (from, to) = (params.id("from")?, params.id("to")?);
            // "to" is the song to end up in front of, and MPD wants the new position.
            let to = if from < to { to - 1 } else { to };
            mpd.one(simple("move").arg(from).arg(to)).await?
        }
        _ => return queue_method(app, method, params).await,
    };
    Ok(OK)
}

/// Refuses a volume outside the limits of the settings.
fn check_volume(app: &App, volume: i64) -> Result<(), Problem> {
    match Settings::of(app).allows_volume(volume) {
        true => Ok(()),
        false => Err(Problem::new("player", "Invalid volume level")),
    }
}

async fn queue_method(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let player = &app.player;
    let mpd = &player.mpd;
    match method {
        "QUEUE_SEARCH" => queue(app, params).await,
        "QUEUE_RM_IDS" => {
            let ids = params.ids("songIds")?;
            let commands: Vec<_> = ids
                .iter()
                .map(|id| Command::new("deleteid").arg(id))
                .collect();
            mpd.run(&commands).await.map_err(plainly)?;
            Ok(QUEUE_OK)
        }
        "QUEUE_MOVE_RELATIVE" => {
            let ids = params.ids("songIds")?;
            let status = player.status().await?;
            let place = Place::read(params)?;
            // The last one first, so that each lands in front of the one after it.
            for id in ids.iter().rev() {
                let song = mpd.one(Command::new("playlistid").arg(id)).await;
                let from = mpd::number(&song.map_err(plainly)?, "Pos").unwrap_or(0);
                let current = mpd::number(&player.status().await?, "song");
                let length = mpd::number(&status, "playlistlength").unwrap_or(0);
                let to = place.position(current, length);
                let to = if from < to { to - 1 } else { to };
                let command = Command::new("moveid").arg(id).arg(to.clamp(0, length - 1));
                mpd.one(command).await.map_err(plainly)?;
            }
            Ok(QUEUE_OK)
        }
        "QUEUE_PRIO_SET_HIGHEST" => {
            let ids = params.ids("songIds")?;
            // More than the song that would be next, so these come first.
            let status = player.status().await?;
            let mut highest = 0;
            if let Some(next) = mpd::number(&status, "nextsongid") {
                let song = mpd.one(Command::new("playlistid").arg(next)).await?;
                highest = mpd::number(&song, "Prio").unwrap_or(0);
            }
            let mut command = Command::new("prioid").arg((highest + 1).min(255));
            for id in ids {
                command = command.arg(id);
            }
            mpd.one(command).await.map_err(plainly)?;
            Ok(QUEUE_OK)
        }
        "QUEUE_CROP" => {
            let status = player.status().await?;
            let stopped = mpd::get(&status, "state") == Some("stop");
            let Some(current) = mpd::number(&status, "song").filter(|_| !stopped) else {
                return Err(Problem::new("queue", "Can not crop the queue"));
            };
            let length = mpd::number(&status, "playlistlength").unwrap_or(0);
            let mut commands = Vec::new();
            if current + 1 < length {
                commands.push(Command::new("delete").arg(format!("{}:", current + 1)));
            }
            if current > 0 {
                commands.push(Command::new("delete").arg(format!("0:{current}")));
            }
            if !commands.is_empty() {
                mpd.run(&commands).await.map_err(plainly)?;
            }
            Ok(QUEUE_OK)
        }
        "QUEUE_SAVE" => {
            let name = playlists::check_name(params, "plist")?;
            let mode = params.text("mode")?;
            if !["create", "replace", "append"].contains(&mode) {
                return Err(Problem::invalid("mode"));
            }
            let command = Command::new("save").arg(name).arg(mode);
            mpd.one(command).await.map_err(plainly)?;
            Ok(QUEUE_OK)
        }
        _ => add_to_queue(app, method, params).await,
    }
}

/// Where in the queue something goes: a distance, and what it counts from.
struct Place {
    to: i64,
    whence: i64,
}

impl Place {
    fn read(params: &Params) -> Result<Self, Problem> {
        Ok(Place {
            to: params.id("to")?,
            whence: params.number("whence", 0, 2)?,
        })
    }

    fn position(&self, current: Option<i64>, length: i64) -> i64 {
        let position = match (self.whence, current) {
            (0, _) => self.to,
            (1, Some(current)) => current + 1 + self.to,
            (_, Some(current)) => current - self.to,
            // Nothing is playing, so the end is as good as any place.
            (_, None) => length,
        };
        position.clamp(0, length)
    }
}

fn add_uris(uris: &[String]) -> Vec<Command> {
    uris.iter()
        .map(|uri| Command::new("add").arg(uri))
        .collect()
}

/// QUEUE_APPEND_..., QUEUE_INSERT_... and QUEUE_REPLACE_..., for songs, folders, albums, playlists and searches.
async fn add_to_queue(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let player = &app.player;
    let Some((mode, what)) = method
        .strip_prefix("QUEUE_")
        .and_then(|rest| rest.split_once('_'))
    else {
        return Ok(Reply::AskMympd);
    };
    if !["APPEND", "INSERT", "REPLACE"].contains(&mode) {
        return Ok(Reply::AskMympd);
    }
    let mut commands = match what {
        "URIS" => {
            let uris = params.texts("uris")?;
            if uris.is_empty() {
                return Err(Problem::new("queue", "No uris provided"));
            }
            // Addresses of radio favourites and the like, which only myMPD can look up.
            if uris.iter().any(|uri| uri.starts_with("mympd://")) {
                return Ok(Reply::AskMympd);
            }
            add_uris(&uris)
        }
        "ALBUMS" => {
            let ids = params.texts("albumids")?;
            if ids.is_empty() {
                return Err(Problem::new("queue", "No album ids provided"));
            }
            let mut uris = Vec::new();
            for id in &ids {
                uris.extend(app.library.album_uris(id, None).await?);
            }
            add_uris(&uris)
        }
        "ALBUM_TAG" => {
            let tag = match params.text("tag")?.to_lowercase().as_str() {
                "disc" => "Disc",
                "work" => "Work",
                _ => return Ok(Reply::AskMympd),
            };
            let part = Some((tag, params.text("value")?));
            add_uris(
                &app.library
                    .album_uris(params.text("albumid")?, part)
                    .await?,
            )
        }
        "PLAYLISTS" => {
            let names = params.texts("plists")?;
            if names.is_empty() {
                return Err(Problem::new("queue", "No playlists provided"));
            }
            names
                .iter()
                .map(|name| Command::new("load").arg(name).arg("0:"))
                .collect()
        }
        "SEARCH" => {
            let expression = params.expression()?;
            if expression.is_empty() {
                return Err(Problem::invalid("expression"));
            }
            let mut command = Command::new("searchadd").arg(expression);
            let sort = params.text("sort")?;
            if !sort.is_empty() {
                let direction = if params.flag("sortdesc")? { "-" } else { "" };
                command = command.arg("sort").arg(format!("{direction}{sort}"));
            }
            vec![command]
        }
        _ => return Ok(Reply::AskMympd),
    };
    let play = params.flag("play")?;
    let status = player.status().await?;
    let before = match mode {
        "REPLACE" => 0,
        _ => mpd::number(&status, "playlistlength").unwrap_or(0),
    };
    let mut first = before;
    if mode == "INSERT" {
        first = Place::read(params)?.position(mpd::number(&status, "song"), before);
        for command in &mut commands {
            if what == "SEARCH" {
                *command = command.clone().arg("position");
            }
            *command = command.clone().arg(first);
        }
        // Each goes in front of the ones added before it.
        commands.reverse();
    }
    if mode == "REPLACE" {
        commands.insert(0, Command::new("clear"));
    }
    player.mpd.run(&commands).await.map_err(plainly)?;
    if play {
        let after = mpd::number(&player.status().await?, "playlistlength").unwrap_or(0);
        // A search may have found nothing.
        if after > before {
            let command = Command::new("play").arg(first);
            player.mpd.one(command).await.map_err(plainly)?;
        }
    }
    Ok(QUEUE_UPDATED)
}

async fn current_song(app: &App) -> Outcome {
    let player = &app.player;
    // Also notices when this song started.
    player.state().await?;
    let song = player.mpd.one(Command::new("currentsong")).await?;
    if song.is_empty() {
        return Ok(Reply::Done("player", "No current song"));
    }
    if song::is_stream(song::uri(&song)) {
        let Some(automatic) = &app.automatic else {
            // It may be a station that myMPD knows more about.
            return Ok(Reply::AskMympd);
        };
        let mut details = song::current(&song, player.started_at(), None);
        if let Some(station) = automatic.station(song::uri(&song)) {
            details["webradio"] = station;
        }
        if let Some(details) = details.as_object_mut() {
            names::show(app, details);
        }
        return Ok(Reply::Data(details));
    }
    let command = Command::new("sticker").arg("list").arg("song");
    let stickers = match player.mpd.one(command.arg(song::uri(&song))).await {
        Ok(stickers) => Some(stickers),
        Err(Error::Refused { .. }) => None,
        Err(offline) => return Err(offline.into()),
    };
    let details = song::current(&song, player.started_at(), stickers.as_ref());
    Ok(Reply::Data(details))
}

async fn queue(app: &App, params: &Params<'_>) -> Outcome {
    let player = &app.player;
    let offset = params.id("offset")?;
    let limit = params.id("limit")?;
    let expression = params.expression()?;
    let fields = params.texts("fields")?;
    let (songs, total) = if expression.is_empty() {
        let status = player.status().await?;
        let total = mpd::number(&status, "playlistlength").unwrap_or(0);
        let end = (offset + limit).min(total);
        if offset >= end {
            (Vec::new(), total)
        } else {
            let command = Command::new("playlistinfo").arg(format!("{offset}:{end}"));
            (mpd::split(&player.mpd.one(command).await?, "file"), total)
        }
    } else {
        let command = Command::new("playlistsearch").arg(expression);
        let found = mpd::split(&player.mpd.one(command).await?, "file");
        let total = found.len() as i64;
        let page: Vec<Pairs> = found
            .into_iter()
            .skip(offset as usize)
            .take(limit as usize)
            .collect();
        (page, total)
    };
    let any_stream = songs.iter().any(|song| song::is_stream(song::uri(song)));
    if any_stream && app.automatic.is_none() {
        return Ok(Reply::AskMympd);
    }
    let describe = |song: &Pairs| {
        let mut entry = song::in_queue(song, &fields);
        if song::is_stream(song::uri(song))
            && let Some(station) = app
                .automatic
                .as_ref()
                .and_then(|it| it.station(song::uri(song)))
        {
            entry["webradio"] = station;
            entry["Type"] = json!("webradio");
        }
        if let Some(entry) = entry.as_object_mut() {
            names::show(app, entry);
        }
        entry
    };
    Ok(Reply::Data(json!({
        "data": songs.iter().map(describe).collect::<Vec<_>>(),
        "totalTime": songs.iter().map(song::duration).sum::<i64>(),
        "totalEntities": total,
        "offset": offset,
        "returnedEntities": songs.len(),
    })))
}

/// Commands for the options that MPD keeps. Leaves out all others.
pub fn mpd_options(params: &Params<'_>) -> Result<Vec<Command>, Problem> {
    let mut commands = Vec::new();
    for name in params
        .all()
        .map(|(name, _)| name)
        .filter(|name| MPD_OPTIONS.contains(&name.as_str()))
    {
        commands.push(match name.as_str() {
            "random" | "repeat" => Command::new(name).arg(i32::from(params.flag(name)?)),
            "single" | "consume" => {
                let mode = params.text(name)?;
                if !["0", "1", "oneshot"].contains(&mode) {
                    return Err(Problem::param(name, "Must be on, off or oneshot"));
                }
                Command::new(name).arg(mode)
            }
            "crossfade" => Command::new(name).arg(params.number(name, 0, 100)?),
            "replaygain" => {
                let mode = params.text(name)?;
                if !["off", "auto", "track", "album"].contains(&mode) {
                    return Err(Problem::param(name, "Must be off, auto, track or album"));
                }
                Command::new("replay_gain_mode").arg(mode)
            }
            _ => {
                let number = params.value(name)?.as_f64();
                let number = number.ok_or_else(|| Problem::invalid(name))?;
                match name.as_str() {
                    "mixrampDb" => Command::new("mixrampdb").arg(number),
                    // MPD turns it off with "nan". A negative delay means the same here.
                    _ if number < 0.0 => Command::new("mixrampdelay").arg("nan"),
                    _ => Command::new("mixrampdelay").arg(number),
                }
            }
        });
    }
    Ok(commands)
}

async fn set_options(app: &App, params: &Params<'_>) -> Outcome {
    if !params.0.is_object() {
        return Err(Problem::new("general", "Invalid API request"));
    }
    if let Some(automatic) = &app.automatic {
        return automatic::set_options(app, automatic, params).await;
    }
    // Presets, the jukebox and so on. myMPD then sets the rest too, so nothing is done twice.
    let foreign = |name: &String| {
        name == "name" || name == "autoPlay" || name == "partition" || name.starts_with("jukebox")
    };
    if params.all().any(|(name, _)| foreign(name)) {
        return Ok(Reply::AskMympd);
    }
    let commands = mpd_options(params)?;
    if !commands.is_empty() {
        app.player.mpd.run(&commands).await?;
    }
    Ok(OK)
}

/// All settings, with the options that this server keeps.
async fn all_settings(app: &App) -> Outcome {
    let Some(automatic) = &app.automatic else {
        return Ok(Reply::AskMympd);
    };
    let mut settings = match app.standalone() {
        Some(_) => settings::describe(app).await,
        None => {
            let call = json!({ "jsonrpc": "2.0", "id": 0, "method": "MYMPD_API_SETTINGS_GET", "params": {} });
            let reply = ask_mympd(app, &call).await;
            reply.map_or(Value::Null, |mut reply| reply["result"].take())
        }
    };
    let Some(partition) = settings["partition"].as_object_mut() else {
        return Err(Problem::new("general", "Could not read the settings"));
    };
    partition.extend(automatic.options()?);
    partition.insert("presets".into(), json!(automatic.presets()?));
    if app.scripts.is_some() {
        settings["triggerEvents"] = triggers::events();
        settings["scriptsImportUri"] = json!(scripts::COLLECTION);
        settings["scriptsUri"] = json!(scripts::COLLECTION_PAGE);
        settings["features"]["featScripting"] = json!(true);
    }
    Ok(Reply::Data(settings))
}

fn describe_output(output: &Pairs) -> Value {
    json!({
        "id": mpd::number(output, "outputid").unwrap_or(-1),
        "name": mpd::get(output, "outputname").unwrap_or_default(),
        "enabled": mpd::get(output, "outputenabled") == Some("1"),
        "plugin": mpd::get(output, "plugin").unwrap_or_default(),
    })
}

async fn read_outputs(player: &Player) -> Result<Vec<Pairs>, Problem> {
    let reply = player.mpd.one(Command::new("outputs")).await?;
    Ok(mpd::split(&reply, "outputid"))
}

async fn outputs(player: &Player) -> Outcome {
    let outputs = read_outputs(player).await?;
    Ok(Reply::Data(json!({
        "data": outputs.iter().map(describe_output).collect::<Vec<_>>(),
        "returnedEntities": outputs.len(),
        "totalEntities": outputs.len(),
        "offset": 0,
        "limit": 100,
    })))
}

async fn output(player: &Player, params: &Params<'_>) -> Outcome {
    let name = params.text("outputName")?;
    let outputs = read_outputs(player).await?;
    let output = outputs
        .iter()
        .find(|output| mpd::get(output, "outputname") == Some(name))
        .ok_or_else(|| Problem::new("mpd", "Output not found"))?;
    let attributes: serde_json::Map<String, Value> = output
        .iter()
        .filter(|(key, _)| key == "attribute")
        .filter_map(|(_, text)| text.split_once('='))
        .map(|(key, value)| (key.to_string(), json!(value)))
        .collect();
    let mut details = describe_output(output);
    details["attributes"] = Value::Object(attributes);
    Ok(Reply::Data(details))
}

async fn set_output(player: &Player, params: &Params<'_>) -> Outcome {
    let id = params.id("outputId")?;
    let attributes = params.value("attributes")?.as_object();
    let attributes = attributes.ok_or_else(|| Problem::invalid("attributes"))?;
    let mut commands = Vec::new();
    for (name, value) in attributes {
        let value = value
            .as_str()
            .ok_or_else(|| Problem::invalid("attributes"))?;
        commands.push(Command::new("outputset").arg(id).arg(name).arg(value));
    }
    if !commands.is_empty() {
        player.mpd.run(&commands).await?;
    }
    // MPD doesn't report these changes.
    player.announce("update_outputs", json!({}));
    Ok(OK)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explains_wrong_params() {
        let values = json!({ "volume": 155, "seek": "x" });
        let params = Params::new(&values);
        let problem = params.number("volume", 0, 100).unwrap_err();
        assert_eq!(problem.message, "Number is out of valid range");
        assert_eq!(problem.data, json!({ "path": "$.params.volume" }));
        let problem = params.id("songId").unwrap_err();
        assert_eq!(problem.message, "JSON path \"$.params.songId\" not found");
        assert_eq!(
            params.id("seek").unwrap_err().message,
            "Validation of value for JSON path \"$.params.seek\" has failed"
        );
    }

    #[test]
    fn finds_places_in_the_queue() {
        let place = |to, whence| Place { to, whence };
        assert_eq!(place(0, 0).position(Some(3), 9), 0);
        assert_eq!(place(0, 1).position(Some(3), 9), 4);
        assert_eq!(place(1, 1).position(Some(3), 9), 5);
        assert_eq!(place(0, 2).position(Some(3), 9), 3);
        assert_eq!(place(5, 1).position(Some(8), 9), 9);
        assert_eq!(place(0, 1).position(None, 9), 9);
    }

    #[test]
    fn only_accepts_whole_search_expressions() {
        let check = |text: &str| {
            Params::new(&json!({ "expression": text }))
                .expression()
                .is_ok()
        };
        assert!(check(""));
        assert!(check("((Title contains 'x'))"));
        assert!(!check("(("));
        assert!(!check("Title"));
    }
}
