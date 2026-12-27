//! A small client for MPD's text protocol: https://mpd.readthedocs.io/en/stable/protocol.html

use std::{fmt, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    sync::{Mutex, watch},
    time::{Instant, timeout},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Long, because loading a large playlist can take a while on a small computer.
const REPLY_TIMEOUT: Duration = Duration::from_secs(30);
/// MPD closes connections that are silent for a minute, so older ones are checked before use.
const CHECK_AFTER: Duration = Duration::from_secs(10);

/// MPD does nothing else while it works on a command, so slow ones are worth knowing about.
const SLOW: Duration = Duration::from_secs(1);

/// How much of a picture MPD sends at once. Its default of 8 KB would take hundreds of requests.
const PICTURE_PART: usize = 512 * 1024;
/// Larger pictures are left out, so that a few of them can't fill the memory of a small computer.
const MAX_PICTURE: usize = 24 * 1024 * 1024;

/// The "name: value" lines of a reply, in order, since names repeat.
pub type Pairs = Vec<(String, String)>;

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// MPD refused a command.
    Refused { command: String, message: String },
    /// No usable connection.
    Offline(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Error::Refused { command, message } => write!(f, "{command}: {message}"),
            Error::Offline(reason) => write!(f, "No connection to MPD: {reason}"),
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error::Offline(error.to_string())
    }
}

/// One command, with its arguments already quoted.
#[derive(Debug, Clone, PartialEq)]
pub struct Command(String);

impl Command {
    pub fn new(name: &str) -> Self {
        Command(name.to_string())
    }

    /// Without arguments, which could be private.
    fn name(&self) -> &str {
        self.0.split(' ').next().unwrap_or_default()
    }

    /// Adds a quoted argument. A line break would start another command, so it is left out.
    pub fn arg(mut self, value: impl fmt::Display) -> Self {
        self.0.push_str(" \"");
        for c in value.to_string().chars() {
            match c {
                '\n' | '\r' | '\0' => continue,
                '"' | '\\' => self.0.push('\\'),
                _ => {}
            }
            self.0.push(c);
        }
        self.0.push('"');
        self
    }
}

/// Where MPD is.
#[derive(Clone, Debug, PartialEq)]
pub struct Address {
    /// Host and port.
    pub place: String,
    /// Empty if there is none.
    pub password: String,
}

/// Shared by all connections, since the address can change while the server runs.
pub type SharedAddress = Arc<watch::Sender<Address>>;

pub struct Connection {
    address: Address,
    stream: BufReader<TcpStream>,
    last_used: Instant,
    /// Version of the protocol, such as "0.24.0".
    version: String,
}

impl Connection {
    pub async fn open(address: Address) -> Result<Self, Error> {
        let stream = timeout(CONNECT_TIMEOUT, TcpStream::connect(&address.place))
            .await
            .map_err(|_| Error::Offline("connecting took too long".into()))??;
        stream.set_nodelay(true)?;
        let mut connection = Connection {
            address,
            stream: BufReader::new(stream),
            last_used: Instant::now(),
            version: String::new(),
        };
        let greeting = timeout(CONNECT_TIMEOUT, connection.line())
            .await
            .map_err(|_| Error::Offline("no greeting".into()))??;
        let Some(version) = greeting.strip_prefix("OK MPD ") else {
            return Err(Error::Offline("this is not MPD".into()));
        };
        connection.version = version.to_string();
        if !connection.address.password.is_empty() {
            let command = Command::new("password").arg(&connection.address.password);
            let login = timeout(CONNECT_TIMEOUT, connection.run(&[command])).await;
            login.map_err(|_| Error::Offline("no reply to the password".into()))??;
        }
        Ok(connection)
    }

    async fn line(&mut self) -> Result<String, Error> {
        let mut line = Vec::new();
        if self.stream.read_until(b'\n', &mut line).await? == 0 {
            return Err(Error::Offline("connection closed".into()));
        }
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        Ok(String::from_utf8_lossy(&line).into_owned())
    }

    /// Runs the commands in one go and returns a reply for each. MPD stops at the first that fails.
    pub async fn run(&mut self, commands: &[Command]) -> Result<Vec<Pairs>, Error> {
        let mut text = String::from("command_list_ok_begin\n");
        for command in commands {
            text.push_str(&command.0);
            text.push('\n');
        }
        text.push_str("command_list_end\n");
        self.stream.get_mut().write_all(text.as_bytes()).await?;

        let mut replies = Vec::with_capacity(commands.len());
        let mut reply = Pairs::new();
        loop {
            let line = self.line().await?;
            if line == "list_OK" {
                replies.push(std::mem::take(&mut reply));
            } else if line == "OK" {
                self.last_used = Instant::now();
                return Ok(replies);
            } else if line.starts_with("ACK ") {
                self.last_used = Instant::now();
                return Err(refusal(&line));
            } else if let Some((name, value)) = line.split_once(": ") {
                reply.push((name.to_string(), value.to_string()));
            }
        }
    }

    /// Reads one part of a picture, and the size of the whole. The size is 0 if there is no picture.
    async fn picture_part(&mut self, command: &Command) -> Result<(usize, Vec<u8>), Error> {
        let text = format!("{}\n", command.0);
        self.stream.get_mut().write_all(text.as_bytes()).await?;
        let (mut size, mut part) = (0, Vec::new());
        let broken = || Error::Offline("unreadable picture".into());
        loop {
            let line = self.line().await?;
            if line == "OK" {
                self.last_used = Instant::now();
                return Ok((size, part));
            } else if line.starts_with("ACK ") {
                self.last_used = Instant::now();
                return Err(refusal(&line));
            } else if let Some(number) = line.strip_prefix("size: ") {
                size = number.parse().map_err(|_| broken())?;
            } else if let Some(number) = line.strip_prefix("binary: ") {
                let length: usize = number.parse().map_err(|_| broken())?;
                if length > PICTURE_PART {
                    return Err(broken());
                }
                part = vec![0; length];
                self.stream.read_exact(&mut part).await?;
                // The line break after the picture.
                self.line().await?;
            }
        }
    }

    /// The cover in the song's folder, or else the one inside the file.
    async fn picture(&mut self, uri: &str) -> Result<Option<Vec<u8>>, Error> {
        self.run(&[Command::new("binarylimit").arg(PICTURE_PART)])
            .await?;
        for name in ["albumart", "readpicture"] {
            let mut picture = Vec::new();
            loop {
                let command = Command::new(name).arg(uri).arg(picture.len());
                let (size, part) = match self.picture_part(&command).await {
                    Ok(found) => found,
                    Err(Error::Refused { .. }) => break,
                    Err(offline) => return Err(offline),
                };
                if part.is_empty() || size > MAX_PICTURE {
                    break;
                }
                picture.extend(part);
                if picture.len() >= size {
                    return Ok(Some(picture));
                }
            }
        }
        Ok(None)
    }

    /// Waits until something changes in one of the subsystems, and returns the ones that did.
    pub async fn idle(&mut self, subsystems: &str) -> Result<Vec<String>, Error> {
        let text = format!("idle {subsystems}\n");
        self.stream.get_mut().write_all(text.as_bytes()).await?;
        let mut changed = Vec::new();
        loop {
            let line = self.line().await?;
            if line == "OK" {
                return Ok(changed);
            } else if line.starts_with("ACK ") {
                return Err(refusal(&line));
            } else if let Some(name) = line.strip_prefix("changed: ") {
                changed.push(name.to_string());
            }
        }
    }
}

/// Reads "ACK [50@0] {playid} No such song".
fn refusal(line: &str) -> Error {
    let (command, message) = line
        .split_once('{')
        .and_then(|(_, rest)| rest.split_once("} "))
        .unwrap_or(("", line));
    Error::Refused {
        command: command.to_string(),
        message: message.to_string(),
    }
}

/// Runs commands one after another over a shared connection.
pub struct Client {
    pub address: SharedAddress,
    connection: Mutex<Option<Connection>>,
}

impl Client {
    pub fn new(address: SharedAddress) -> Self {
        Client {
            address,
            connection: Mutex::new(None),
        }
    }

    /// Only put a connection back after a complete reply. A request that is cancelled halfway leaves
    /// unread lines behind, which the next command would take for its own.
    async fn take(&self, shared: &mut Option<Connection>) -> Result<Connection, Error> {
        let address = self.address.borrow().clone();
        match shared.take() {
            Some(connection) if connection.address != address => Connection::open(address).await,
            Some(mut connection) if connection.last_used.elapsed() > CHECK_AFTER => {
                let ping = [Command::new("ping")];
                match timeout(CONNECT_TIMEOUT, connection.run(&ping)).await {
                    Ok(Ok(_)) => Ok(connection),
                    _ => Connection::open(address).await,
                }
            }
            Some(connection) => Ok(connection),
            None => Connection::open(address).await,
        }
    }

    /// Never repeats commands after a failure, since "next" must not run twice.
    pub async fn run(&self, commands: &[Command]) -> Result<Vec<Pairs>, Error> {
        let mut shared = self.connection.lock().await;
        let mut connection = self.take(&mut shared).await?;
        let started = Instant::now();
        let result = timeout(REPLY_TIMEOUT, connection.run(commands))
            .await
            .unwrap_or_else(|_| Err(Error::Offline("no reply in time".into())));
        if started.elapsed() > SLOW {
            let names: Vec<_> = commands.iter().map(Command::name).collect();
            let seconds = started.elapsed().as_secs_f32();
            eprintln!("MPD took {seconds:.1} s for: {}", names.join(", "));
        }
        if !matches!(result, Err(Error::Offline(_))) {
            *shared = Some(connection);
        }
        result
    }

    /// The cover of a song, if there is one.
    pub async fn picture(&self, uri: &str) -> Result<Option<Vec<u8>>, Error> {
        let mut shared = self.connection.lock().await;
        let mut connection = self.take(&mut shared).await?;
        let result = timeout(REPLY_TIMEOUT, connection.picture(uri))
            .await
            .unwrap_or_else(|_| Err(Error::Offline("no picture in time".into())));
        if !matches!(result, Err(Error::Offline(_))) {
            *shared = Some(connection);
        }
        result
    }

    /// Version of MPD's protocol.
    pub async fn version(&self) -> Result<String, Error> {
        let mut shared = self.connection.lock().await;
        let connection = self.take(&mut shared).await?;
        let version = connection.version.clone();
        *shared = Some(connection);
        Ok(version)
    }

    pub async fn one(&self, command: Command) -> Result<Pairs, Error> {
        Ok(self.run(&[command]).await?.pop().unwrap_or_default())
    }
}

/// The first value with this name.
pub fn get<'a>(pairs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    pairs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

pub fn number(pairs: &[(String, String)], name: &str) -> Option<i64> {
    // Whole seconds are enough where MPD gives fractions.
    get(pairs, name)?.split('.').next()?.parse().ok()
}

/// Splits a list of things, each of which starts with the same name.
pub fn split(pairs: &Pairs, first: &str) -> Vec<Pairs> {
    split_any(pairs, &[first])
}

/// Splits a list of different things, each of which starts with one of the names.
pub fn split_any(pairs: &Pairs, first: &[&str]) -> Vec<Pairs> {
    let mut items: Vec<Pairs> = Vec::new();
    for pair in pairs {
        if first.contains(&pair.0.as_str()) {
            items.push(Pairs::new());
        }
        if let Some(item) = items.last_mut() {
            item.push(pair.clone());
        }
    }
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_arguments() {
        let command = Command::new("add").arg(r#"It's "quoted" \ fine"#).arg(3);
        assert_eq!(command.0, r#"add "It's \"quoted\" \\ fine" "3""#);
    }

    #[test]
    fn an_argument_cannot_start_another_command() {
        assert_eq!(Command::new("add").arg("a\nclear\r\0").0, r#"add "aclear""#);
    }

    #[test]
    fn reads_refusals() {
        let expected = Error::Refused {
            command: "playid".into(),
            message: "No such song".into(),
        };
        assert_eq!(refusal("ACK [50@0] {playid} No such song"), expected);
    }

    #[test]
    fn splits_lists() {
        let pairs: Pairs = [("file", "a"), ("Title", "A"), ("file", "b")]
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .to_vec();
        let items = split(&pairs, "file");
        assert_eq!(items.len(), 2);
        assert_eq!(get(&items[0], "Title"), Some("A"));
        assert_eq!(get(&items[1], "Title"), None);
    }
}
