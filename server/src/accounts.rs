//! Who may use HomeJuke. Accounts are kept in "users.json", with a password hash and a role each.
//! Sessions are signed values in a cookie, so only those that ended early have to be remembered.

use data_encoding::{BASE64URL_NOPAD, HEXLOWER};
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{self, ErrorKind, IsTerminal, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::{sync::Semaphore, task::spawn_blocking};

const USERS: &str = "users.json";
const SECRET: &str = "secret";
const ENDED: &str = "sessions.json";
const MIN_PASSWORD: usize = 10;
/// Each hash needs about 32 MB, so this limits how many run at once.
const HASHES_AT_ONCE: usize = 2;
/// Compared with for unknown names, so the time it takes does not reveal who exists.
const NOBODY: &str = "00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

const USAGE: &str = "Usage:
  homejuke-server user list
  homejuke-server user add <name> [admin|user]    add someone, or change their password
  homejuke-server user role <name> <admin|user>
  homejuke-server user remove <name>";

pub struct Session {
    pub name: String,
    pub role: String,
    expires: u64,
    signature: String,
}

impl Session {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

/// Sessions that ended before they expired.
#[derive(Default)]
struct Ended {
    /// When each would have expired, so it can be forgotten then.
    sessions: HashMap<String, u64>,
    /// Part of each signature. A new value ends all earlier sessions of that person.
    markers: HashMap<String, String>,
}

pub struct Accounts {
    folder: PathBuf,
    secret: hmac::Key,
    ended: Mutex<Ended>,
    hashes: Semaphore,
    /// How long a session lasts, in seconds.
    pub lifetime: u64,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

fn random<const LENGTH: usize>() -> [u8; LENGTH] {
    let mut bytes = [0; LENGTH];
    SystemRandom::new()
        .fill(&mut bytes)
        .expect("the system should have random numbers");
    bytes
}

/// Reads a JSON file, or gives nothing if there is none. A damaged file is an error, never "no accounts".
fn read(path: &Path) -> io::Result<Map<String, Value>> {
    match fs::read(path) {
        Ok(text) => Ok(serde_json::from_slice(&text)?),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Map::new()),
        Err(error) => Err(error),
    }
}

/// Replaces a file in one step, so nobody ever reads half of it.
fn write(path: &Path, content: &Value) -> io::Result<()> {
    let new = path.with_extension(format!("{}.new", HEXLOWER.encode(&random::<8>())));
    let mut file = private_file(&new)?;
    let written = file
        .write_all(format!("{content:#}").as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| fs::rename(&new, path));
    if written.is_err() {
        let _ = fs::remove_file(&new);
    }
    written
}

/// Creates a file that only this server can read.
fn private_file(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

fn load_secret(path: &Path) -> io::Result<Vec<u8>> {
    match private_file(path) {
        Ok(mut file) => file.write_all(&random::<32>())?,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let secret = fs::read(path)?;
    if secret.len() < 32 {
        let reason = format!("{} is damaged. Delete it and restart.", path.display());
        return Err(io::Error::new(ErrorKind::InvalidData, reason));
    }
    Ok(secret)
}

fn load_users(folder: &Path) -> io::Result<Map<String, Value>> {
    let mut users = read(&folder.join(USERS))?;
    // Files from before there were roles only hold the hash. Everyone could do everything then.
    for account in users.values_mut().filter(|account| account.is_string()) {
        *account = json!({ "password": account.take(), "role": "admin" });
    }
    Ok(users)
}

fn hash(password: &str, salt: &[u8]) -> String {
    let settings = scrypt::Params::new(15, 8, 1).expect("the settings should be valid");
    let mut digest = [0; 64];
    scrypt::scrypt(password.as_bytes(), salt, &settings, &mut digest)
        .expect("the length should be valid");
    format!("{}${}", HEXLOWER.encode(salt), HEXLOWER.encode(&digest))
}

fn matches(password: &str, stored: &str) -> bool {
    let salt = stored.split_once('$').map(|(salt, _)| salt.as_bytes());
    let Some(Ok(salt)) = salt.map(|salt| HEXLOWER.decode(salt)) else {
        return false;
    };
    hash(password, &salt)
        .as_bytes()
        .ct_eq(stored.as_bytes())
        .into()
}

impl Accounts {
    pub fn open(folder: &Path, lifetime: u64) -> io::Result<Self> {
        let content = Value::Object(read(&folder.join(ENDED))?);
        let entries = |name: &str| content[name].as_object().cloned().unwrap_or_default();
        let sessions = entries("ended").into_iter();
        let markers = entries("markers").into_iter();
        load_users(folder)?;
        Ok(Self {
            folder: folder.to_path_buf(),
            secret: hmac::Key::new(hmac::HMAC_SHA256, &load_secret(&folder.join(SECRET))?),
            ended: Mutex::new(Ended {
                sessions: sessions
                    .filter_map(|(key, expires)| Some((key, expires.as_u64()?)))
                    .collect(),
                markers: markers
                    .filter_map(|(name, marker)| Some((name, marker.as_str()?.to_string())))
                    .collect(),
            }),
            hashes: Semaphore::new(HASHES_AT_ONCE),
            lifetime,
        })
    }

    /// Read again every time, so changes made on the command line apply at once.
    fn users(&self) -> Map<String, Value> {
        load_users(&self.folder).unwrap_or_else(|error| {
            eprintln!("Cannot read the accounts, so nobody can log in: {error}");
            Map::new()
        })
    }

    /// Whether nobody has an account yet.
    pub fn is_empty(&self) -> bool {
        load_users(&self.folder).is_ok_and(|users| users.is_empty())
    }

    pub async fn verify(self: &Arc<Self>, name: &str, password: String) -> bool {
        let users = self.users();
        let stored = users.get(name).and_then(|it| it["password"].as_str());
        let exists = stored.is_some();
        let stored = stored.unwrap_or(NOBODY).to_string();
        let _turn = self.hashes.acquire().await;
        let same = spawn_blocking(move || matches(&password, &stored)).await;
        same.unwrap_or(false) && exists
    }

    /// Signs the stored hash too, so a new password ends all sessions.
    fn sign(&self, name: &str, expires: u64, stored: &str, nonce: &str) -> String {
        let mut text = format!("{name}\n{expires}\n{stored}");
        // Left out when empty, as in sessions from before these existed.
        if !nonce.is_empty() {
            text += &format!("\nnonce:{nonce}");
        }
        if let Some(marker) = self.ended.lock().unwrap().markers.get(name) {
            text += &format!("\nmarker:{marker}");
        }
        HEXLOWER.encode(hmac::sign(&self.secret, text.as_bytes()).as_ref())
    }

    /// Starts a session for someone who has just logged in.
    pub fn create(&self, name: &str) -> Option<String> {
        let users = self.users();
        let stored = users.get(name)?["password"].as_str()?;
        let expires = now() + self.lifetime;
        // Without it, two logins in the same second would share one session.
        let nonce = HEXLOWER.encode(&random::<8>());
        let signature = self.sign(name, expires, stored, &nonce);
        let name = BASE64URL_NOPAD.encode(name.as_bytes());
        Some(format!("{name}.{expires}.{nonce}.{signature}"))
    }

    pub fn check(&self, token: &str) -> Option<Session> {
        let parts: Vec<&str> = token.split('.').collect();
        let (name, expires, nonce, signature) = match parts[..] {
            [name, expires, signature] => (name, expires, "", signature),
            [name, expires, nonce, signature] => (name, expires, nonce, signature),
            _ => return None,
        };
        let name = String::from_utf8(BASE64URL_NOPAD.decode(name.as_bytes()).ok()?).ok()?;
        let expires: u64 = expires.parse().ok()?;
        if expires < now() {
            return None;
        }
        let users = self.users();
        let account = users.get(&name)?;
        let expected = self.sign(&name, expires, account["password"].as_str()?, nonce);
        let same: bool = expected.as_bytes().ct_eq(signature.as_bytes()).into();
        if !same || self.ended.lock().unwrap().sessions.contains_key(&expected) {
            return None;
        }
        let role = account["role"].as_str()?.to_string();
        Some(Session {
            name,
            role,
            expires,
            signature: expected,
        })
    }

    pub fn end(&self, session: &Session) -> io::Result<()> {
        self.change(|ended| {
            ended.sessions.retain(|_, expires| *expires > now());
            ended
                .sessions
                .insert(session.signature.clone(), session.expires);
        })
    }

    /// Ends the sessions on all devices of this person.
    pub fn end_all(&self, session: &Session) -> io::Result<()> {
        self.change(|ended| {
            let marker = HEXLOWER.encode(&random::<8>());
            ended.markers.insert(session.name.clone(), marker);
        })
    }

    fn change(&self, change: impl FnOnce(&mut Ended)) -> io::Result<()> {
        let mut ended = self.ended.lock().unwrap();
        change(&mut ended);
        let content = json!({ "ended": ended.sessions, "markers": ended.markers });
        write(&self.folder.join(ENDED), &content)
    }
}

fn is_name(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|it| it.is_ascii_alphanumeric() || b"._-".contains(&it))
}

fn ask(question: &str) -> io::Result<String> {
    if io::stdin().is_terminal() {
        return rpassword::prompt_password(question);
    }
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    Ok(line.trim_end_matches(['\r', '\n']).to_string())
}

fn save_users(folder: &Path, users: Map<String, Value>) -> Result<(), String> {
    if !users.is_empty() && users.values().all(|account| account["role"] != "admin") {
        return Err("There must be at least one admin.".into());
    }
    write(&folder.join(USERS), &Value::Object(users)).map_err(|error| error.to_string())
}

/// Runs a command of the person who looks after this server.
pub fn command(folder: &Path, arguments: &[&str]) -> Result<String, String> {
    let mut users = load_users(folder).map_err(|error| error.to_string())?;
    match arguments {
        ["list"] if users.is_empty() => Ok("No users.".into()),
        ["list"] => {
            let mut lines: Vec<String> = users
                .iter()
                .map(|(name, account)| {
                    format!("{name} ({})", account["role"].as_str().unwrap_or("?"))
                })
                .collect();
            lines.sort();
            Ok(lines.join("\n"))
        }
        ["add", name] | ["add", name, "admin" | "user"] => {
            if !is_name(name) {
                return Err("Use 1-32 letters, numbers, dots, dashes or underscores.".into());
            }
            let password = ask("Password: ").map_err(|error| error.to_string())?;
            if password.chars().count() < MIN_PASSWORD {
                return Err(format!("Use at least {MIN_PASSWORD} characters."));
            }
            if password != ask("Repeat password: ").map_err(|error| error.to_string())? {
                return Err("The passwords do not match.".into());
            }
            let before = users.get(*name).and_then(|it| it["role"].as_str());
            let default = if users.is_empty() { "admin" } else { "user" };
            let role = arguments.get(2).copied().or(before).unwrap_or(default);
            let role = role.to_string();
            let done = if before.is_some() { "Updated" } else { "Added" };
            let account = json!({ "password": hash(&password, &random::<16>()), "role": role });
            users.insert(name.to_string(), account);
            save_users(folder, users)?;
            Ok(format!("{done} {name} ({role})."))
        }
        ["role", name, role @ ("admin" | "user")] => {
            let account = users
                .get_mut(*name)
                .ok_or(format!("No user named {name}."))?;
            account["role"] = json!(role);
            save_users(folder, users)?;
            Ok(format!("{name} now has the role {role}."))
        }
        ["remove", name] => {
            users
                .shift_remove(*name)
                .ok_or(format!("No user named {name}."))?;
            save_users(folder, users)?;
            Ok(format!("Removed {name}."))
        }
        _ => Err(USAGE.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made by the login service that came before this one.
    const HASH: &str = "000102030405060708090a0b0c0d0e0f$555ef61785e59e567fd22516340ab1219eb21718219c6210df4e56c6115216ec8fce6f98b135199de34e7f238efd0ce701d08967c6322620f0d8506eebc1961b";
    const OLDEST: &str =
        "U29tZS5vbmU.4102444800.5befef7a64d172c7d1372fdc674e046d7ad1fb5b5f2460ad32b8fa44ef52f509";
    const OLD: &str = "U29tZS5vbmU.4102444800.00112233aabbccdd.c4c91526be422ce508af6775c1261acec532b53a460c2db7cf7872e1b291de8a";
    const MARKED: &str = "U29tZS5vbmU.4102444800.00112233aabbccdd.250a3ec4572b11adaab4a54177b55733a44e34612e894d99b69be18f713ed27f";

    struct Folder(PathBuf);

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn folder() -> Folder {
        let name = format!("homejuke-accounts-{}", HEXLOWER.encode(&random::<8>()));
        let folder = std::env::temp_dir().join(name);
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join(SECRET), (0..32).collect::<Vec<u8>>()).unwrap();
        let users = json!({ "Some.one": { "password": HASH, "role": "user" }, "old": HASH });
        fs::write(folder.join(USERS), users.to_string()).unwrap();
        Folder(folder)
    }

    #[test]
    fn existing_passwords_and_sessions_stay_valid() {
        let folder = folder();
        let accounts = Accounts::open(&folder.0, 60).unwrap();
        assert!(matches("sample-password-ế", HASH));
        assert!(!matches("sample-password-e", HASH));
        for token in [OLDEST, OLD] {
            let session = accounts.check(token).unwrap();
            assert_eq!(
                (session.name.as_str(), session.is_admin()),
                ("Some.one", false)
            );
        }
        assert!(accounts.check(MARKED).is_none());
        let ended = json!({ "ended": {}, "markers": { "Some.one": "feedfeedfeedfeed" } });
        fs::write(folder.0.join(ENDED), ended.to_string()).unwrap();
        let accounts = Accounts::open(&folder.0, 60).unwrap();
        assert!(accounts.check(MARKED).is_some());
        assert!(accounts.check(OLD).is_none());
        // From before there were roles.
        let token = accounts.create("old").unwrap();
        assert!(accounts.check(&token).unwrap().is_admin());
    }

    #[test]
    fn refuses_changed_and_expired_sessions() {
        let folder = folder();
        let accounts = Accounts::open(&folder.0, 60).unwrap();
        let other = BASE64URL_NOPAD.encode(b"old");
        for token in [
            "",
            "...",
            "a.b.c.d.e",
            &OLD.replace("4102444800", "4102444801"),
            &OLD.replace("U29tZS5vbmU", &other),
            &OLD.replace("aabbccdd", "aabbccde"),
            &OLD.to_uppercase(),
            &OLD[..OLD.len() - 1],
        ] {
            assert!(accounts.check(token).is_none(), "{token}");
        }
        let signature = accounts.sign("Some.one", 1000, HASH, "");
        assert!(
            accounts
                .check(&format!("U29tZS5vbmU.1000.{signature}"))
                .is_none()
        );
    }

    #[test]
    fn sessions_end_on_logout_for_good() {
        let folder = folder();
        let accounts = Accounts::open(&folder.0, 60).unwrap();
        let [phone, laptop, other] =
            ["Some.one", "Some.one", "old"].map(|name| accounts.create(name).unwrap());
        assert_ne!(phone, laptop);
        accounts.end(&accounts.check(&phone).unwrap()).unwrap();
        let accounts = Accounts::open(&folder.0, 60).unwrap();
        assert!(accounts.check(&phone).is_none());
        // Another way to write the same session.
        let rewritten = phone.replacen('.', ".+", 1);
        assert!(accounts.check(&rewritten).is_none());
        accounts.end_all(&accounts.check(&laptop).unwrap()).unwrap();
        let accounts = Accounts::open(&folder.0, 60).unwrap();
        assert!(accounts.check(&laptop).is_none());
        assert!(accounts.check(&other).is_some());
        assert!(
            accounts
                .check(&accounts.create("Some.one").unwrap())
                .is_some()
        );
    }

    #[tokio::test]
    async fn a_damaged_file_lets_nobody_in() {
        let folder = folder();
        let accounts = Arc::new(Accounts::open(&folder.0, 60).unwrap());
        let password = || "sample-password-ế".to_string();
        assert!(accounts.verify("Some.one", password()).await);
        assert!(!accounts.verify("nobody", password()).await);
        assert!(!accounts.verify("nobody", String::new()).await);
        fs::write(folder.0.join(USERS), "{").unwrap();
        assert!(accounts.check(OLD).is_none());
        assert!(!accounts.verify("Some.one", password()).await);
        // The page must not offer to create a first account, and no command may replace the file.
        assert!(!accounts.is_empty());
        assert!(command(&folder.0, &["remove", "old"]).is_err());
        assert!(Accounts::open(&folder.0, 60).is_err());
    }

    #[test]
    fn commands_keep_an_admin() {
        let folder = folder();
        let run = |arguments: &[&str]| command(&folder.0, arguments);
        assert_eq!(run(&["list"]).unwrap(), "Some.one (user)\nold (admin)");
        assert!(run(&["remove", "old"]).is_err());
        assert!(run(&["role", "old", "user"]).is_err());
        assert!(run(&["role", "nobody", "admin"]).is_err());
        assert!(run(&["role", "Some.one", "boss"]).is_err());
        assert!(run(&["add", "../x"]).is_err());
        run(&["role", "Some.one", "admin"]).unwrap();
        run(&["remove", "old"]).unwrap();
        assert_eq!(run(&["list"]).unwrap(), "Some.one (admin)");
        let accounts = Accounts::open(&folder.0, 60).unwrap();
        assert!(accounts.check(OLD).unwrap().is_admin());
    }
}
