//! Data of this server that MPD has no place for, in one SQLite file.

use crate::api::Problem;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::{path::Path, sync::Mutex};

/// What an entry is. Names only have to differ within one kind.
#[derive(Clone, Copy)]
pub enum Kind {
    Option,
    Preset,
    SmartPlaylist,
    Station,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Option => "option",
            Kind::Preset => "preset",
            Kind::SmartPlaylist => "smart playlist",
            Kind::Station => "station",
        }
    }
}

pub struct Store(Mutex<Connection>);

impl From<rusqlite::Error> for Problem {
    fn from(error: rusqlite::Error) -> Self {
        eprintln!("Cannot use the saved data: {error}");
        Problem::new("general", "Could not read or save the data")
    }
}

type Result<T> = std::result::Result<T, rusqlite::Error>;

impl Store {
    pub fn open(folder: &Path) -> Result<Self> {
        Self::prepare(Connection::open(folder.join("homejuke.sqlite"))?)
    }

    fn prepare(connection: Connection) -> Result<Self> {
        // Survives a power cut, which small computers without a switch see often.
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.execute(
            "CREATE TABLE IF NOT EXISTS entries (
                kind TEXT NOT NULL, name TEXT NOT NULL, content TEXT NOT NULL,
                PRIMARY KEY (kind, name)
            ) WITHOUT ROWID",
            [],
        )?;
        Ok(Store(Mutex::new(connection)))
    }

    pub fn get(&self, kind: Kind, name: &str) -> Result<Option<Value>> {
        let text: Option<String> = self
            .0
            .lock()
            .unwrap()
            .query_row(
                "SELECT content FROM entries WHERE kind = ?1 AND name = ?2",
                params![kind.name(), name],
                |row| row.get(0),
            )
            .optional()?;
        Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
    }

    /// All entries of a kind, by name.
    pub fn all(&self, kind: Kind) -> Result<Vec<(String, Value)>> {
        let connection = self.0.lock().unwrap();
        let mut query = connection
            .prepare("SELECT name, content FROM entries WHERE kind = ?1 ORDER BY name")?;
        let rows = query.query_map([kind.name()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        rows.map(|row| {
            row.map(|(name, text)| (name, serde_json::from_str(&text).unwrap_or(Value::Null)))
        })
        .collect()
    }

    /// Saves entries, all or none of them.
    pub fn set(&self, kind: Kind, entries: &[(&str, &Value)]) -> Result<()> {
        self.replace(kind, None, entries)
    }

    /// Saves entries and removes the one with the old name, if that is given.
    pub fn replace(&self, kind: Kind, old: Option<&str>, entries: &[(&str, &Value)]) -> Result<()> {
        let mut connection = self.0.lock().unwrap();
        let change = connection.transaction()?;
        if let Some(old) = old {
            change.execute(
                "DELETE FROM entries WHERE kind = ?1 AND name = ?2",
                params![kind.name(), old],
            )?;
        }
        for (name, content) in entries {
            change.execute(
                "INSERT OR REPLACE INTO entries (kind, name, content) VALUES (?1, ?2, ?3)",
                params![kind.name(), name, content.to_string()],
            )?;
        }
        change.commit()
    }

    /// Returns whether there was such an entry.
    pub fn remove(&self, kind: Kind, name: &str) -> Result<bool> {
        let removed = self.0.lock().unwrap().execute(
            "DELETE FROM entries WHERE kind = ?1 AND name = ?2",
            params![kind.name(), name],
        )?;
        Ok(removed > 0)
    }
}

#[cfg(test)]
pub fn in_memory() -> Store {
    Store::prepare(Connection::open_in_memory().unwrap()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_kinds_apart() {
        let store = in_memory();
        store
            .set(Kind::Preset, &[("Night", &json!({ "random": true }))])
            .unwrap();
        store.set(Kind::Station, &[("Night", &json!(1))]).unwrap();
        assert!(store.remove(Kind::Station, "Night").unwrap());
        assert!(!store.remove(Kind::Station, "Night").unwrap());
        let kept = store.get(Kind::Preset, "Night").unwrap();
        assert_eq!(kept, Some(json!({ "random": true })));
    }

    #[test]
    fn renames_in_one_step() {
        let store = in_memory();
        store
            .set(Kind::Station, &[("a", &json!(1)), ("b", &json!(2))])
            .unwrap();
        store
            .replace(Kind::Station, Some("a"), &[("c", &json!(3))])
            .unwrap();
        let names: Vec<_> = store
            .all(Kind::Station)
            .unwrap()
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(names, ["b", "c"]);
    }
}
