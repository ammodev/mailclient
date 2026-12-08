//! IMAP: connecting (TLS or STARTTLS, password or XOAUTH2), folder discovery, header sync and message operations.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use async_imap::types::{Fetch, Flag};
use futures::TryStreamExt;
use mail_parser::MessageParser;
use tokio::net::TcpStream;

use crate::db::{Db, NewMessage};
use crate::error::{AppError, Result};
use crate::models::{Account, Addr, Folder, Security};

pub type Stream = tokio_native_tls::TlsStream<TcpStream>;
pub type Session = async_imap::Session<Stream>;

/// How many of the newest messages a folder brings along on its first sync.
pub const INITIAL_MESSAGES: u32 = 300;
/// How many older messages "load more" fetches.
pub const OLDER_BATCH: usize = 200;
/// The first 24 KiB of every new message come along with its flags: enough for headers and a preview, and the whole
/// message when it is small.
const HEADER_QUERY: &str = "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[]<0.24576>)";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

pub enum Auth {
    Password(String),
    OAuth(String),
}

struct XOAuth2 {
    payload: String,
    sent: bool,
}

impl async_imap::Authenticator for XOAuth2 {
    type Response = String;
    fn process(&mut self, _challenge: &[u8]) -> String {
        // On failure Gmail sends a JSON error as a second challenge, which must be answered with an empty line.
        if self.sent {
            return String::new();
        }
        self.sent = true;
        self.payload.clone()
    }
}

/// An authenticated session plus the folder it has selected.
pub struct Conn {
    pub session: Session,
    selected: Option<String>,
    last_used: Instant,
}

impl Conn {
    pub fn is_stale(&self) -> bool {
        self.last_used.elapsed() > Duration::from_secs(60)
    }

    pub async fn noop(&mut self) -> Result<()> {
        self.session.noop().await?;
        self.last_used = Instant::now();
        Ok(())
    }

    /// Selects the folder unless it already is; returns the SELECT data when a SELECT happened.
    pub async fn select(&mut self, path: &str) -> Result<Option<async_imap::types::Mailbox>> {
        self.last_used = Instant::now();
        while self.session.unsolicited_responses.try_recv().is_ok() {}
        if self.selected.as_deref() == Some(path) {
            return Ok(None);
        }
        self.selected = None;
        let mailbox = self.session.select(path).await?;
        self.selected = Some(path.to_string());
        Ok(Some(mailbox))
    }

    /// Selects the folder anew, so that EXISTS and UIDVALIDITY are fresh.
    pub async fn reselect(&mut self, path: &str) -> Result<async_imap::types::Mailbox> {
        self.selected = None;
        Ok(self.select(path).await?.expect("select after reset"))
    }

    pub async fn logout(mut self) {
        let _ = tokio::time::timeout(Duration::from_secs(5), self.session.logout()).await;
    }
}

pub async fn connect(account: &Account, auth: &Auth) -> Result<Conn> {
    tokio::time::timeout(CONNECT_TIMEOUT, connect_inner(account, auth)).await?
}

async fn connect_inner(account: &Account, auth: &Auth) -> Result<Conn> {
    let host = account.imap_host.as_str();
    let tcp = TcpStream::connect((host, account.imap_port)).await?;
    let connector = tokio_native_tls::TlsConnector::from(native_tls::TlsConnector::new()?);
    let client = match account.imap_security {
        Security::Tls => {
            let tls = connector.connect(host, tcp).await?;
            let mut client = async_imap::Client::new(tls);
            client.read_response().await?.ok_or_else(|| AppError::msg("Der IMAP-Server hat nicht geantwortet"))?;
            client
        }
        Security::Starttls => {
            let mut plain = async_imap::Client::new(tcp);
            plain.read_response().await?.ok_or_else(|| AppError::msg("Der IMAP-Server hat nicht geantwortet"))?;
            plain.run_command_and_check_ok("STARTTLS", None).await?;
            let tls = connector.connect(host, plain.into_inner()).await?;
            async_imap::Client::new(tls)
        }
    };
    let session = match auth {
        Auth::Password(password) => client.login(&account.username, password).await.map_err(|(e, _)| e),
        Auth::OAuth(token) => client
            .authenticate(
                "XOAUTH2",
                XOAuth2 { payload: format!("user={}\x01auth=Bearer {}\x01\x01", account.username, token), sent: false },
            )
            .await
            .map_err(|(e, _)| e),
    }
    .map_err(|e| AppError::msg(format!("Anmeldung am IMAP-Server fehlgeschlagen: {e}")))?;
    Ok(Conn { session, selected: None, last_used: Instant::now() })
}

// ---- folders ----

pub struct RemoteFolder {
    pub path: String,
    pub name: String,
    pub delimiter: Option<String>,
    pub role: Option<String>,
    pub selectable: bool,
}

/// Lists every folder with its special use (RFC 6154 attributes, or well-known names as a fallback).
pub async fn list_folders(conn: &mut Conn) -> Result<Vec<RemoteFolder>> {
    conn.last_used = Instant::now();
    let names: Vec<_> = conn.session.list(Some(""), Some("*")).await?.try_collect().await?;
    let mut folders = Vec::new();
    for name in names {
        let path = name.name().to_string();
        let delimiter = name.delimiter().map(str::to_string);
        let attributes: Vec<String> = name.attributes().iter().map(|a| format!("{a:?}").to_lowercase()).collect();
        let selectable = !attributes.iter().any(|a| a.contains("noselect") || a.contains("nonexistent"));
        let last_segment = match &delimiter {
            Some(d) if !d.is_empty() => path.rsplit(d.as_str()).next().unwrap_or(&path).to_string(),
            _ => path.clone(),
        };
        let display = decode_modified_utf7(&last_segment);
        let role = role_from_attributes(&attributes).or_else(|| role_from_name(&path, &display));
        folders.push(RemoteFolder { path, name: display, delimiter, role: role.map(str::to_string), selectable });
    }
    Ok(folders)
}

fn role_from_attributes(attributes: &[String]) -> Option<&'static str> {
    for a in attributes {
        let role = match a.trim_start_matches('\\') {
            "all" => "all",
            "archive" => "archive",
            "drafts" => "drafts",
            "flagged" => "flagged",
            "junk" => "junk",
            "sent" => "sent",
            "trash" => "trash",
            other if other.contains("\\\\important") => "important",
            _ => continue,
        };
        return Some(role);
    }
    None
}

fn role_from_name(path: &str, display: &str) -> Option<&'static str> {
    if path.eq_ignore_ascii_case("INBOX") {
        return Some("inbox");
    }
    let n = display.to_lowercase();
    let role = match n.as_str() {
        "sent" | "sent items" | "sent messages" | "gesendet" | "gesendete elemente" | "gesendete objekte" => "sent",
        "drafts" | "draft" | "entwürfe" | "entwurf" => "drafts",
        "trash" | "deleted" | "deleted items" | "deleted messages" | "papierkorb" | "gelöschte elemente" => "trash",
        "junk" | "spam" | "junk e-mail" | "junk-e-mail" => "junk",
        "archive" | "archiv" | "archives" => "archive",
        _ => return None,
    };
    Some(role)
}

/// Decodes IMAP's modified UTF-7 folder names (RFC 3501 5.1.3), e.g. `Entw&APw-rfe` → `Entwürfe`.
pub fn decode_modified_utf7(input: &str) -> String {
    use base64::Engine;
    let mut out = String::new();
    let mut rest = input;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('-') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let encoded = &after[..end];
        if encoded.is_empty() {
            out.push('&');
        } else {
            let b64 = encoded.replace(',', "/");
            match base64::engine::general_purpose::STANDARD_NO_PAD.decode(b64.trim_end_matches('=')) {
                Ok(bytes) => {
                    let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
                    out.push_str(&String::from_utf16_lossy(&units));
                }
                Err(_) => {
                    out.push('&');
                    out.push_str(encoded);
                    out.push('-');
                }
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

// ---- parsing ----

fn flags_of(fetch: &Fetch) -> (bool, bool, bool) {
    let (mut seen, mut flagged, mut answered) = (false, false, false);
    for flag in fetch.flags() {
        match flag {
            Flag::Seen => seen = true,
            Flag::Flagged => flagged = true,
            Flag::Answered => answered = true,
            _ => {}
        }
    }
    (seen, flagged, answered)
}

pub fn addresses(list: Option<mail_parser::AddressList<'_>>) -> Vec<Addr> {
    list.map(|l| {
        l.mailboxes()
            .filter_map(|m| {
                Some(Addr {
                    name: m.name().map(str::to_string).filter(|n| !n.is_empty()),
                    email: m.address()?.to_string(),
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

pub fn preview(message: &mail_parser::Message<'_>) -> String {
    let text = message.body_preview(240).map(|p| p.to_string()).unwrap_or_default();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_fetch(fetch: &Fetch) -> Option<NewMessage> {
    let uid = fetch.uid?;
    let (seen, flagged, answered) = flags_of(fetch);
    let bytes = fetch.body().unwrap_or_default();
    let size = fetch.size.unwrap_or(bytes.len() as u32);
    let parsed = MessageParser::default().parse(bytes);
    let internal = fetch.internal_date().map(|d| d.timestamp()).unwrap_or(0);
    let complete = (bytes.len() as u32) >= size && !bytes.is_empty();
    let message = match parsed {
        Some(m) => m,
        None => {
            return Some(NewMessage {
                uid,
                message_id: None,
                subject: String::new(),
                from_name: String::new(),
                from_email: String::new(),
                to: Vec::new(),
                date: internal,
                seen,
                flagged,
                answered,
                has_attachments: false,
                snippet: String::new(),
                size: size as i64,
                raw: None,
            });
        }
    };
    let from = message.from().and_then(|f| f.first());
    let is_mixed = message
        .content_type()
        .is_some_and(|ct| ct.ctype().eq_ignore_ascii_case("multipart") && ct.subtype().is_some_and(|s| s.eq_ignore_ascii_case("mixed")));
    Some(NewMessage {
        uid,
        message_id: message.message_id().map(str::to_string),
        subject: message.subject().unwrap_or_default().to_string(),
        from_name: from.as_ref().and_then(|f| f.name()).unwrap_or_default().to_string(),
        from_email: from.as_ref().and_then(|f| f.address()).unwrap_or_default().to_string(),
        to: addresses(message.to()),
        date: message.date().map(|d| d.to_timestamp()).filter(|d| *d > 0).unwrap_or(internal),
        seen,
        flagged,
        answered,
        has_attachments: message.attachments().len() > 0 || (!complete && is_mixed),
        snippet: preview(&message),
        size: size as i64,
        raw: complete.then(|| bytes.to_vec()),
    })
}

async fn uid_fetch(conn: &mut Conn, set: &str, query: &str) -> Result<Vec<Fetch>> {
    conn.last_used = Instant::now();
    Ok(conn.session.uid_fetch(set, query).await?.try_collect().await?)
}

// ---- sync ----

/// A message that arrived in this sync, for the desktop notification.
pub struct Arrived {
    pub from: String,
    pub subject: String,
}

/// Brings a folder's cached headers up to date: flags and removals of known messages, then the new ones.
pub async fn sync_folder(conn: &mut Conn, db: &Db, folder: &Folder) -> Result<Vec<Arrived>> {
    let mailbox = conn.reselect(&folder.path).await?;
    if let Some(validity) = mailbox.uid_validity {
        db.check_uid_validity(folder.id, validity)?;
    }
    let unread = if mailbox.exists == 0 {
        0
    } else {
        conn.session.uid_search("UNSEEN").await?.len() as i64
    };
    db.set_folder_counts(folder.id, unread, mailbox.exists as i64)?;

    let known = db.uid_range(folder.id)?;
    if mailbox.exists == 0 {
        if known.is_some() {
            let removed: Vec<u32> = db.folder_uids(folder.id)?.into_iter().map(|(uid, ..)| uid).collect();
            db.apply_flag_sync(folder.id, &[], &removed)?;
        }
        return Ok(Vec::new());
    }

    let mut arrived = Vec::new();
    match known {
        None => {
            let start = mailbox.exists.saturating_sub(INITIAL_MESSAGES - 1).max(1);
            conn.last_used = Instant::now();
            let fetches: Vec<Fetch> =
                conn.session.fetch(format!("{start}:*"), HEADER_QUERY).await?.try_collect().await?;
            let messages: Vec<NewMessage> = fetches.iter().filter_map(parse_fetch).collect();
            db.insert_messages(&folder.account_id, folder.id, &messages)?;
        }
        Some((min_uid, max_uid)) => {
            // Flags and expunges of what we have.
            let server: HashMap<u32, (bool, bool, bool)> = uid_fetch(conn, &format!("{min_uid}:*"), "(UID FLAGS)")
                .await?
                .iter()
                .filter_map(|f| Some((f.uid?, flags_of(f))))
                .collect();
            let mut changed = Vec::new();
            let mut removed = Vec::new();
            for (uid, seen, flagged, answered) in db.folder_uids(folder.id)? {
                match server.get(&uid) {
                    Some(&(s, f, a)) if (s, f, a) != (seen, flagged, answered) => changed.push((uid, s, f, a)),
                    Some(_) => {}
                    None => removed.push(uid),
                }
            }
            db.apply_flag_sync(folder.id, &changed, &removed)?;

            // New mail.
            if server.keys().any(|uid| *uid > max_uid) || mailbox.uid_next.is_none_or(|next| next > max_uid + 1) {
                let fetches = uid_fetch(conn, &format!("{}:*", max_uid + 1), HEADER_QUERY).await?;
                let messages: Vec<NewMessage> =
                    fetches.iter().filter_map(parse_fetch).filter(|m| m.uid > max_uid).collect();
                arrived = messages
                    .iter()
                    .filter(|m| !m.seen)
                    .map(|m| Arrived {
                        from: if m.from_name.is_empty() { m.from_email.clone() } else { m.from_name.clone() },
                        subject: m.subject.clone(),
                    })
                    .collect();
                db.insert_messages(&folder.account_id, folder.id, &messages)?;
            }
        }
    }
    Ok(arrived)
}

/// Fetches the next batch of messages older than the oldest cached one. Returns how many came.
pub async fn load_older(conn: &mut Conn, db: &Db, folder: &Folder) -> Result<usize> {
    let Some((min_uid, _)) = db.uid_range(folder.id)? else {
        sync_folder(conn, db, folder).await?;
        return Ok(0);
    };
    if min_uid <= 1 {
        return Ok(0);
    }
    conn.select(&folder.path).await?;
    let older: HashSet<u32> = conn.session.uid_search(format!("UID 1:{}", min_uid - 1)).await?;
    let mut uids: Vec<u32> = older.into_iter().filter(|u| *u < min_uid).collect();
    uids.sort_unstable_by(|a, b| b.cmp(a));
    uids.truncate(OLDER_BATCH);
    if uids.is_empty() {
        return Ok(0);
    }
    let set = uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let fetches = uid_fetch(conn, &set, HEADER_QUERY).await?;
    let messages: Vec<NewMessage> = fetches.iter().filter_map(parse_fetch).collect();
    db.insert_messages(&folder.account_id, folder.id, &messages)?;
    Ok(messages.len())
}

// ---- message operations ----

pub async fn fetch_raw(conn: &mut Conn, path: &str, uid: u32) -> Result<Vec<u8>> {
    conn.select(path).await?;
    let fetches = uid_fetch(conn, &uid.to_string(), "(UID BODY.PEEK[])").await?;
    fetches
        .iter()
        .find(|f| f.uid == Some(uid))
        .and_then(|f| f.body().map(<[u8]>::to_vec))
        .ok_or_else(|| AppError::msg("Die Nachricht existiert auf dem Server nicht mehr."))
}

pub async fn store_flag(conn: &mut Conn, path: &str, uid: u32, flag: &str, value: bool) -> Result<()> {
    conn.select(path).await?;
    let op = if value { "+FLAGS.SILENT" } else { "-FLAGS.SILENT" };
    let _: Vec<Fetch> = conn.session.uid_store(uid.to_string(), format!("{op} ({flag})")).await?.try_collect().await?;
    Ok(())
}

pub async fn move_message(conn: &mut Conn, path: &str, uid: u32, target: &str) -> Result<()> {
    conn.select(path).await?;
    if conn.session.uid_mv(uid.to_string(), target).await.is_ok() {
        return Ok(());
    }
    // Servers without MOVE: copy, then delete the original.
    conn.session.uid_copy(uid.to_string(), target).await?;
    expunge(conn, path, uid).await
}

pub async fn expunge(conn: &mut Conn, path: &str, uid: u32) -> Result<()> {
    store_flag(conn, path, uid, "\\Deleted", true).await?;
    let uid_expunged: std::result::Result<Vec<u32>, _> = match conn.session.uid_expunge(uid.to_string()).await {
        Ok(stream) => stream.try_collect().await,
        Err(e) => Err(e),
    };
    if uid_expunged.is_err() {
        let _: Vec<u32> = conn.session.expunge().await?.try_collect().await?;
    }
    Ok(())
}

pub async fn append(conn: &mut Conn, path: &str, raw: &[u8], flags: &str) -> Result<()> {
    conn.last_used = Instant::now();
    conn.session.append(path, Some(flags), None, raw).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_modified_utf7() {
        assert_eq!(decode_modified_utf7("Entw&APw-rfe"), "Entwürfe");
        assert_eq!(decode_modified_utf7("Gel&APY-schte Elemente"), "Gelöschte Elemente");
        assert_eq!(decode_modified_utf7("A&-B"), "A&B");
        assert_eq!(decode_modified_utf7("INBOX"), "INBOX");
    }

    #[test]
    fn detects_roles_from_names() {
        assert_eq!(role_from_name("INBOX", "INBOX"), Some("inbox"));
        assert_eq!(role_from_name("INBOX.Sent", "Sent"), Some("sent"));
        assert_eq!(role_from_name("Papierkorb", "Papierkorb"), Some("trash"));
        assert_eq!(role_from_name("Projekte", "Projekte"), None);
    }

    #[test]
    fn detects_roles_from_attributes() {
        assert_eq!(role_from_attributes(&["sent".into()]), Some("sent"));
        assert_eq!(role_from_attributes(&["hasnochildren".into(), "trash".into()]), Some("trash"));
    }
}
