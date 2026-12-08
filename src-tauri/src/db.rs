//! The local cache: accounts, folders, message headers and (once opened) the raw messages, in one SQLite file.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, Row, params, params_from_iter};

use crate::error::{AppError, Result};
use crate::models::*;

pub struct Db {
    conn: Mutex<Connection>,
}

/// A message as it comes from the server, before it is stored.
pub struct NewMessage {
    pub uid: u32,
    pub message_id: Option<String>,
    pub subject: String,
    pub from_name: String,
    pub from_email: String,
    pub to: Vec<Addr>,
    pub date: i64,
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub has_attachments: bool,
    pub snippet: String,
    pub size: i64,
    /// The whole message when it was small enough to come along with the headers.
    pub raw: Option<Vec<u8>>,
}

/// Where a stored message lives on the server.
pub struct MessageLocation {
    pub account_id: String,
    pub folder_id: i64,
    pub folder_path: String,
    pub uid: u32,
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  kind TEXT NOT NULL,
  imap_host TEXT NOT NULL,
  imap_port INTEGER NOT NULL,
  imap_security TEXT NOT NULL,
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL,
  smtp_security TEXT NOT NULL,
  username TEXT NOT NULL,
  color TEXT NOT NULL,
  signature TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  delimiter TEXT,
  role TEXT,
  selectable INTEGER NOT NULL DEFAULT 1,
  unread INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  uid_validity INTEGER,
  UNIQUE(account_id, path)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  uid INTEGER NOT NULL,
  message_id TEXT,
  subject TEXT NOT NULL,
  from_name TEXT NOT NULL,
  from_email TEXT NOT NULL,
  to_json TEXT NOT NULL,
  date INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  flagged INTEGER NOT NULL,
  answered INTEGER NOT NULL,
  has_attachments INTEGER NOT NULL,
  snippet TEXT NOT NULL,
  size INTEGER NOT NULL,
  raw BLOB,
  UNIQUE(folder_id, uid)
);
CREATE TABLE IF NOT EXISTS calendars (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  color TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  ics TEXT,
  fetched_at INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS messages_folder_date ON messages(folder_id, date DESC);
CREATE INDEX IF NOT EXISTS messages_date ON messages(date DESC);
"#;

const SUMMARY_COLUMNS: &str = "m.id, m.account_id, m.folder_id, m.uid, m.subject, m.from_name, m.from_email, m.to_json, \
     m.date, m.seen, m.flagged, m.answered, m.has_attachments, m.snippet";

fn summary_from_row(row: &Row) -> rusqlite::Result<MessageSummary> {
    let to_json: String = row.get(7)?;
    Ok(MessageSummary {
        id: row.get(0)?,
        account_id: row.get(1)?,
        folder_id: row.get(2)?,
        uid: row.get(3)?,
        subject: row.get(4)?,
        from_name: row.get(5)?,
        from_email: row.get(6)?,
        to: serde_json::from_str(&to_json).unwrap_or_default(),
        date: row.get(8)?,
        seen: row.get(9)?,
        flagged: row.get(10)?,
        answered: row.get(11)?,
        has_attachments: row.get(12)?,
        snippet: row.get(13)?,
    })
}

fn account_from_row(row: &Row) -> rusqlite::Result<Account> {
    Ok(Account {
        id: row.get(0)?,
        name: row.get(1)?,
        email: row.get(2)?,
        kind: AccountKind::parse(&row.get::<_, String>(3)?),
        imap_host: row.get(4)?,
        imap_port: row.get(5)?,
        imap_security: Security::parse(&row.get::<_, String>(6)?),
        smtp_host: row.get(7)?,
        smtp_port: row.get(8)?,
        smtp_security: Security::parse(&row.get::<_, String>(9)?),
        username: row.get(10)?,
        color: row.get(11)?,
        signature: row.get(12)?,
        sort: row.get(13)?,
        notify: row.get(14)?,
    })
}

const ACCOUNT_COLUMNS: &str = "id, name, email, kind, imap_host, imap_port, imap_security, smtp_host, smtp_port, \
     smtp_security, username, color, signature, sort, notify";

/// Columns added after the first release: (table, column, definition). Applied once, when missing.
const MIGRATIONS: &[(&str, &str, &str)] = &[("accounts", "notify", "INTEGER NOT NULL DEFAULT 1")];

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    for (table, column, definition) in MIGRATIONS {
        let exists: bool = conn.query_row(
            &format!("SELECT COUNT(*) > 0 FROM pragma_table_info('{table}') WHERE name = ?1"),
            [column],
            |r| r.get(0),
        )?;
        if !exists {
            conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"))?;
        }
    }
    Ok(())
}

fn folder_from_row(row: &Row) -> rusqlite::Result<Folder> {
    Ok(Folder {
        id: row.get(0)?,
        account_id: row.get(1)?,
        path: row.get(2)?,
        name: row.get(3)?,
        delimiter: row.get(4)?,
        role: row.get(5)?,
        selectable: row.get(6)?,
        unread: row.get(7)?,
        total: row.get(8)?,
    })
}

const FOLDER_COLUMNS: &str = "id, account_id, path, name, delimiter, role, selectable, unread, total";

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn)?;
        Ok(Db { conn: Mutex::new(conn) })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    // ---- settings ----

    pub fn settings(&self) -> Result<Vec<(String, String)>> {
        let conn = self.lock();
        let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        let conn = self.lock();
        Ok(conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.lock().execute(
            "INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // ---- accounts ----

    pub fn accounts(&self) -> Result<Vec<Account>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {ACCOUNT_COLUMNS} FROM accounts ORDER BY sort, name"))?;
        let rows = stmt.query_map([], account_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn account(&self, id: &str) -> Result<Account> {
        let conn = self.lock();
        conn.query_row(&format!("SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE id = ?1"), [id], account_from_row)
            .optional()?
            .ok_or_else(|| AppError::msg("Konto nicht gefunden"))
    }

    pub fn upsert_account(&self, a: &Account) -> Result<()> {
        self.lock().execute(
            "INSERT INTO accounts(id, name, email, kind, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, username, color, signature, sort, notify)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email, imap_host = excluded.imap_host,
               imap_port = excluded.imap_port, imap_security = excluded.imap_security, smtp_host = excluded.smtp_host,
               smtp_port = excluded.smtp_port, smtp_security = excluded.smtp_security, username = excluded.username,
               color = excluded.color, signature = excluded.signature",
            params![
                a.id,
                a.name,
                a.email,
                a.kind.as_str(),
                a.imap_host,
                a.imap_port,
                a.imap_security.as_str(),
                a.smtp_host,
                a.smtp_port,
                a.smtp_security.as_str(),
                a.username,
                a.color,
                a.signature,
                a.sort,
                a.notify
            ],
        )?;
        Ok(())
    }

    pub fn patch_account(&self, id: &str, patch: &AccountPatch) -> Result<()> {
        self.lock().execute(
            "UPDATE accounts SET name = ?2, color = ?3, signature = ?4 WHERE id = ?1",
            params![id, patch.name, patch.color, patch.signature],
        )?;
        Ok(())
    }

    pub fn set_account_notify(&self, id: &str, notify: bool) -> Result<()> {
        self.lock().execute("UPDATE accounts SET notify = ?2 WHERE id = ?1", params![id, notify])?;
        Ok(())
    }

    /// Stores the sidebar order: each id gets its position in `ids` as sort key.
    pub fn reorder_accounts(&self, ids: &[String]) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        for (index, id) in ids.iter().enumerate() {
            tx.execute("UPDATE accounts SET sort = ?2 WHERE id = ?1", params![id, index as i64])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn next_account_sort(&self) -> Result<i64> {
        let conn = self.lock();
        Ok(conn.query_row("SELECT COALESCE(MAX(sort), -1) + 1 FROM accounts", [], |r| r.get(0))?)
    }

    pub fn delete_account(&self, id: &str) -> Result<()> {
        self.lock().execute("DELETE FROM accounts WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---- calendar subscriptions ----

    pub fn calendars(&self) -> Result<Vec<CalendarSub>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, name, url, color, enabled, sort, fetched_at, error FROM calendars ORDER BY sort, name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(CalendarSub {
                id: r.get(0)?,
                name: r.get(1)?,
                url: r.get(2)?,
                color: r.get(3)?,
                enabled: r.get(4)?,
                sort: r.get(5)?,
                fetched_at: r.get(6)?,
                error: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn insert_calendar(&self, sub: &CalendarSub, ics: &str) -> Result<()> {
        let conn = self.lock();
        let sort: i64 = conn.query_row("SELECT COALESCE(MAX(sort), -1) + 1 FROM calendars", [], |r| r.get(0))?;
        conn.execute(
            "INSERT INTO calendars(id, name, url, color, enabled, sort, ics, fetched_at, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)",
            params![sub.id, sub.name, sub.url, sub.color, sub.enabled, sort, ics, sub.fetched_at],
        )?;
        Ok(())
    }

    pub fn patch_calendar(&self, id: &str, patch: &CalendarPatch) -> Result<()> {
        self.lock().execute(
            "UPDATE calendars SET name = ?2, url = ?3, color = ?4, enabled = ?5 WHERE id = ?1",
            params![id, patch.name, patch.url, patch.color, patch.enabled],
        )?;
        Ok(())
    }

    pub fn calendar_ics(&self, id: &str) -> Result<Option<String>> {
        let conn = self.lock();
        Ok(conn.query_row("SELECT ics FROM calendars WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten())
    }

    pub fn store_calendar_fetch(&self, id: &str, ics: &str, fetched_at: i64) -> Result<()> {
        self.lock().execute(
            "UPDATE calendars SET ics = ?2, fetched_at = ?3, error = NULL WHERE id = ?1",
            params![id, ics, fetched_at],
        )?;
        Ok(())
    }

    pub fn store_calendar_error(&self, id: &str, error: &str) -> Result<()> {
        self.lock().execute("UPDATE calendars SET error = ?2 WHERE id = ?1", params![id, error])?;
        Ok(())
    }

    pub fn delete_calendar(&self, id: &str) -> Result<()> {
        self.lock().execute("DELETE FROM calendars WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---- folders ----

    pub fn folders(&self) -> Result<Vec<Folder>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {FOLDER_COLUMNS} FROM folders ORDER BY account_id, path"))?;
        let rows = stmt.query_map([], folder_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn account_folders(&self, account_id: &str) -> Result<Vec<Folder>> {
        let conn = self.lock();
        let mut stmt =
            conn.prepare(&format!("SELECT {FOLDER_COLUMNS} FROM folders WHERE account_id = ?1 ORDER BY path"))?;
        let rows = stmt.query_map([account_id], folder_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn folder(&self, id: i64) -> Result<Folder> {
        let conn = self.lock();
        conn.query_row(&format!("SELECT {FOLDER_COLUMNS} FROM folders WHERE id = ?1"), [id], folder_from_row)
            .optional()?
            .ok_or_else(|| AppError::msg("Ordner nicht gefunden"))
    }

    pub fn folder_by_role(&self, account_id: &str, role: &str) -> Result<Option<Folder>> {
        let conn = self.lock();
        Ok(conn
            .query_row(
                &format!("SELECT {FOLDER_COLUMNS} FROM folders WHERE account_id = ?1 AND role = ?2 ORDER BY id LIMIT 1"),
                params![account_id, role],
                folder_from_row,
            )
            .optional()?)
    }

    pub fn upsert_folder(
        &self,
        account_id: &str,
        path: &str,
        name: &str,
        delimiter: Option<&str>,
        role: Option<&str>,
        selectable: bool,
    ) -> Result<i64> {
        let conn = self.lock();
        conn.execute(
            "INSERT INTO folders(account_id, path, name, delimiter, role, selectable) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(account_id, path) DO UPDATE SET name = excluded.name, delimiter = excluded.delimiter,
               role = excluded.role, selectable = excluded.selectable",
            params![account_id, path, name, delimiter, role, selectable],
        )?;
        Ok(conn.query_row(
            "SELECT id FROM folders WHERE account_id = ?1 AND path = ?2",
            params![account_id, path],
            |r| r.get(0),
        )?)
    }

    /// Removes folders of the account that the server no longer lists.
    pub fn prune_folders(&self, account_id: &str, keep: &[i64]) -> Result<()> {
        let conn = self.lock();
        let mut stmt = conn.prepare("SELECT id FROM folders WHERE account_id = ?1")?;
        let ids: Vec<i64> = stmt.query_map([account_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        for id in ids.into_iter().filter(|id| !keep.contains(id)) {
            conn.execute("DELETE FROM folders WHERE id = ?1", [id])?;
        }
        Ok(())
    }

    pub fn set_folder_counts(&self, id: i64, unread: i64, total: i64) -> Result<()> {
        self.lock()
            .execute("UPDATE folders SET unread = ?2, total = ?3 WHERE id = ?1", params![id, unread, total])?;
        Ok(())
    }

    /// Stores the UIDVALIDITY of a folder; when it changed, every cached message of it is dropped (UIDs are void).
    pub fn check_uid_validity(&self, folder_id: i64, validity: u32) -> Result<()> {
        let conn = self.lock();
        let current: Option<i64> =
            conn.query_row("SELECT uid_validity FROM folders WHERE id = ?1", [folder_id], |r| r.get(0))?;
        if current != Some(validity as i64) {
            conn.execute("DELETE FROM messages WHERE folder_id = ?1", [folder_id])?;
            conn.execute("UPDATE folders SET uid_validity = ?2 WHERE id = ?1", params![folder_id, validity])?;
        }
        Ok(())
    }

    // ---- messages ----

    pub fn uid_range(&self, folder_id: i64) -> Result<Option<(u32, u32)>> {
        let conn = self.lock();
        let (min, max): (Option<u32>, Option<u32>) = conn.query_row(
            "SELECT MIN(uid), MAX(uid) FROM messages WHERE folder_id = ?1",
            [folder_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(min.zip(max))
    }

    pub fn folder_uids(&self, folder_id: i64) -> Result<Vec<(u32, bool, bool, bool)>> {
        let conn = self.lock();
        let mut stmt = conn.prepare("SELECT uid, seen, flagged, answered FROM messages WHERE folder_id = ?1")?;
        let rows = stmt.query_map([folder_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn insert_messages(&self, account_id: &str, folder_id: i64, messages: &[NewMessage]) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO messages(account_id, folder_id, uid, message_id, subject, from_name, from_email, to_json, date,
                   seen, flagged, answered, has_attachments, snippet, size, raw)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
                 ON CONFLICT(folder_id, uid) DO UPDATE SET seen = excluded.seen, flagged = excluded.flagged,
                   answered = excluded.answered",
            )?;
            for m in messages {
                stmt.execute(params![
                    account_id,
                    folder_id,
                    m.uid,
                    m.message_id,
                    m.subject,
                    m.from_name,
                    m.from_email,
                    serde_json::to_string(&m.to)?,
                    m.date,
                    m.seen,
                    m.flagged,
                    m.answered,
                    m.has_attachments,
                    m.snippet,
                    m.size,
                    m.raw
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Writes flags that changed on the server and removes messages that are gone from it.
    pub fn apply_flag_sync(
        &self,
        folder_id: i64,
        changed: &[(u32, bool, bool, bool)],
        removed: &[u32],
    ) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        {
            let mut update =
                tx.prepare("UPDATE messages SET seen = ?3, flagged = ?4, answered = ?5 WHERE folder_id = ?1 AND uid = ?2")?;
            for (uid, seen, flagged, answered) in changed {
                update.execute(params![folder_id, uid, seen, flagged, answered])?;
            }
            let mut delete = tx.prepare("DELETE FROM messages WHERE folder_id = ?1 AND uid = ?2")?;
            for uid in removed {
                delete.execute(params![folder_id, uid])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_messages(&self, view: &MessageView, offset: i64, limit: i64) -> Result<Vec<MessageSummary>> {
        let conn = self.lock();
        let (filter, arg): (&str, Option<i64>) = match view {
            MessageView::Folder { folder_id } => ("m.folder_id = ?3", Some(*folder_id)),
            MessageView::Unified { which } => match which.as_str() {
                "unread" => (
                    "m.seen = 0 AND f.role IS NOT NULL AND f.role NOT IN ('trash', 'junk', 'sent', 'drafts', 'all')",
                    None,
                ),
                "flagged" => ("m.flagged = 1 AND (f.role IS NULL OR f.role NOT IN ('trash', 'all'))", None),
                _ => ("f.role = 'inbox'", None),
            },
        };
        let sql = format!(
            "SELECT {SUMMARY_COLUMNS} FROM messages m JOIN folders f ON f.id = m.folder_id
             WHERE {filter} ORDER BY m.date DESC, m.id DESC LIMIT ?1 OFFSET ?2"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = match arg {
            Some(folder_id) => stmt.query_map(params![limit, offset, folder_id], summary_from_row)?,
            None => stmt.query_map(params![limit, offset], summary_from_row)?,
        };
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn search_messages(&self, query: &str, limit: i64) -> Result<Vec<MessageSummary>> {
        let conn = self.lock();
        let words: Vec<String> = query
            .split_whitespace()
            .map(|w| format!("%{}%", w.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")))
            .collect();
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let clauses: Vec<String> = (0..words.len())
            .map(|i| {
                let p = i + 2;
                format!(
                    "(m.subject LIKE ?{p} ESCAPE '\\' OR m.from_name LIKE ?{p} ESCAPE '\\' OR m.from_email LIKE ?{p} ESCAPE '\\' \
                     OR m.to_json LIKE ?{p} ESCAPE '\\' OR m.snippet LIKE ?{p} ESCAPE '\\')"
                )
            })
            .collect();
        let sql = format!(
            "SELECT {SUMMARY_COLUMNS} FROM messages m JOIN folders f ON f.id = m.folder_id
             WHERE (f.role IS NULL OR f.role != 'all') AND {} ORDER BY m.date DESC LIMIT ?1",
            clauses.join(" AND ")
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut values: Vec<rusqlite::types::Value> = vec![limit.into()];
        values.extend(words.into_iter().map(rusqlite::types::Value::from));
        let rows = stmt.query_map(params_from_iter(values), summary_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn summary(&self, id: i64) -> Result<MessageSummary> {
        let conn = self.lock();
        conn.query_row(&format!("SELECT {SUMMARY_COLUMNS} FROM messages m WHERE m.id = ?1"), [id], summary_from_row)
            .optional()?
            .ok_or_else(|| AppError::msg("Nachricht nicht gefunden"))
    }

    pub fn raw(&self, id: i64) -> Result<Option<Vec<u8>>> {
        let conn = self.lock();
        Ok(conn.query_row("SELECT raw FROM messages WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten())
    }

    pub fn set_raw(&self, id: i64, raw: &[u8], snippet: &str, has_attachments: bool) -> Result<()> {
        self.lock().execute(
            "UPDATE messages SET raw = ?2, snippet = ?3, has_attachments = ?4 WHERE id = ?1",
            params![id, raw, snippet, has_attachments],
        )?;
        Ok(())
    }

    pub fn location(&self, id: i64) -> Result<MessageLocation> {
        let conn = self.lock();
        conn.query_row(
            "SELECT m.account_id, m.folder_id, f.path, m.uid FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?1",
            [id],
            |r| {
                Ok(MessageLocation { account_id: r.get(0)?, folder_id: r.get(1)?, folder_path: r.get(2)?, uid: r.get(3)? })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::msg("Nachricht nicht gefunden"))
    }

    /// Sets seen/flagged/answered locally and keeps the folder's unread counter in step.
    pub fn set_flag(&self, id: i64, column: &str, value: bool) -> Result<()> {
        let column = match column {
            "seen" | "flagged" | "answered" => column,
            _ => return Err(AppError::msg("Unbekanntes Flag")),
        };
        let conn = self.lock();
        let (folder_id, old): (i64, bool) =
            conn.query_row(&format!("SELECT folder_id, {column} FROM messages WHERE id = ?1"), [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        if old == value {
            return Ok(());
        }
        conn.execute(&format!("UPDATE messages SET {column} = ?2 WHERE id = ?1"), params![id, value])?;
        if column == "seen" {
            let delta = if value { -1 } else { 1 };
            conn.execute(
                "UPDATE folders SET unread = MAX(0, unread + ?2) WHERE id = ?1",
                params![folder_id, delta],
            )?;
        }
        Ok(())
    }

    pub fn delete_message(&self, id: i64) -> Result<()> {
        let conn = self.lock();
        let row: Option<(i64, bool)> = conn
            .query_row("SELECT folder_id, seen FROM messages WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        if let Some((folder_id, seen)) = row {
            conn.execute("DELETE FROM messages WHERE id = ?1", [id])?;
            conn.execute(
                "UPDATE folders SET total = MAX(0, total - 1), unread = MAX(0, unread - ?2) WHERE id = ?1",
                params![folder_id, if seen { 0 } else { 1 }],
            )?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_adds_notify_once_and_defaults_to_on() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute(
            "INSERT INTO accounts(id, name, email, kind, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, username, color)
             VALUES ('a', 'A', 'a@x', 'imap', 'h', 993, 'tls', 'h', 465, 'tls', 'a', '#fff')",
            [],
        )
        .unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let db = Db { conn: Mutex::new(conn) };
        assert!(db.account("a").unwrap().notify);
        db.set_account_notify("a", false).unwrap();
        assert!(!db.account("a").unwrap().notify);
    }
}
