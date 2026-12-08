//! The engine owns the database and one runtime per account: a command connection (shared by sync and user actions),
//! an IDLE connection that watches the inbox, and a sync loop that runs on start, on IDLE news, every few minutes
//! and on request.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use mail_parser::MessageParser;
use serde::Serialize;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::{Mutex, MutexGuard, mpsc};

use crate::db::Db;
use crate::error::{AppError, Result};
use crate::imap::{self, Auth, Conn};
use crate::models::*;
use crate::oauth::{self, GoogleClient};
use crate::{render, secrets, smtp};

const FULL_SYNC_INTERVAL: Duration = Duration::from_secs(5 * 60);
/// Folders that only mirror others (Gmail's All Mail, Important, Starred) sync when opened, not in the background.
const ON_DEMAND_ROLES: [&str; 3] = ["all", "important", "flagged"];

#[derive(Debug, Clone, Copy)]
enum SyncRequest {
    Inbox,
    Full,
}

pub struct Runtime {
    conn: Mutex<Option<Conn>>,
    requests: mpsc::UnboundedSender<SyncRequest>,
    tasks: std::sync::Mutex<Vec<JoinHandle<()>>>,
}

impl Runtime {
    fn request(&self, request: SyncRequest) {
        let _ = self.requests.send(request);
    }
}

pub struct Engine {
    pub db: Arc<Db>,
    app: AppHandle,
    runtimes: Mutex<HashMap<String, Arc<Runtime>>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changed {
    account_id: String,
}

fn is_connection_error(error: &AppError) -> bool {
    matches!(error, AppError::Imap(_) | AppError::Io(_) | AppError::Tls(_) | AppError::Timeout(_))
}

impl Engine {
    pub fn new(db: Db, app: AppHandle) -> Arc<Self> {
        Arc::new(Engine { db: Arc::new(db), app, runtimes: Mutex::new(HashMap::new()) })
    }

    // ---- auth ----

    pub fn google_client(&self) -> Result<GoogleClient> {
        let id = self.db.setting("googleClientId")?.unwrap_or_default();
        let secret = self.db.setting("googleClientSecret")?.unwrap_or_default();
        if id.trim().is_empty() {
            return Err(AppError::msg(
                "Für Gmail fehlt die Google-OAuth-Client-ID. Trage sie unter Einstellungen → Google ein.",
            ));
        }
        Ok(GoogleClient { id: id.trim().to_string(), secret: secret.trim().to_string() })
    }

    pub async fn auth(&self, account: &Account) -> Result<Auth> {
        match account.kind {
            AccountKind::Gmail => Ok(Auth::OAuth(oauth::access_token(&self.google_client()?, &account.id).await?)),
            AccountKind::Imap => Ok(Auth::Password(secrets::load(&account.id).map_err(|_| {
                AppError::msg(format!("Kein Passwort für {} gespeichert. Bitte im Konto neu eingeben.", account.email))
            })?)),
        }
    }

    // ---- runtimes ----

    pub async fn start_all(self: &Arc<Self>) {
        match self.db.accounts() {
            Ok(accounts) => {
                for account in accounts {
                    self.start(&account.id).await;
                }
            }
            Err(e) => log::error!("Konten konnten nicht geladen werden: {e}"),
        }
    }

    pub async fn start(self: &Arc<Self>, account_id: &str) {
        self.stop(account_id).await;
        let (tx, rx) = mpsc::unbounded_channel();
        let runtime = Arc::new(Runtime { conn: Mutex::new(None), requests: tx, tasks: Default::default() });
        self.runtimes.lock().await.insert(account_id.to_string(), runtime.clone());

        let sync = tauri::async_runtime::spawn(self.clone().sync_loop(account_id.to_string(), rx));
        let idle = tauri::async_runtime::spawn(self.clone().idle_loop(account_id.to_string()));
        runtime.tasks.lock().unwrap_or_else(|p| p.into_inner()).extend([sync, idle]);
        runtime.request(SyncRequest::Full);
    }

    pub async fn stop(&self, account_id: &str) {
        if let Some(runtime) = self.runtimes.lock().await.remove(account_id) {
            for task in runtime.tasks.lock().unwrap_or_else(|p| p.into_inner()).drain(..) {
                task.abort();
            }
            if let Some(conn) = runtime.conn.lock().await.take() {
                conn.logout().await;
            }
        }
    }

    async fn runtime(&self, account_id: &str) -> Result<Arc<Runtime>> {
        self.runtimes
            .lock()
            .await
            .get(account_id)
            .cloned()
            .ok_or_else(|| AppError::msg("Konto ist nicht aktiv"))
    }

    /// The account's command connection, (re)connected when needed.
    async fn connected<'a>(&self, runtime: &'a Runtime, account: &Account) -> Result<MutexGuard<'a, Option<Conn>>> {
        let mut guard = runtime.conn.lock().await;
        if let Some(conn) = guard.as_mut()
            && conn.is_stale()
            && conn.noop().await.is_err()
        {
            *guard = None;
        }
        if guard.is_none() {
            let auth = self.auth(account).await?;
            *guard = Some(imap::connect(account, &auth).await?);
        }
        Ok(guard)
    }

    pub fn request_sync(self: &Arc<Self>, account_id: Option<String>) {
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            let runtimes = engine.runtimes.lock().await;
            for (id, runtime) in runtimes.iter() {
                if account_id.as_deref().is_none_or(|a| a == id) {
                    runtime.request(SyncRequest::Full);
                }
            }
        });
    }

    fn emit_status(&self, account_id: &str, state: &str, error: Option<String>) {
        let _ = self.app.emit(
            "sync-status",
            SyncStatus { account_id: account_id.to_string(), state: state.to_string(), error },
        );
    }

    fn emit_changed(&self, account_id: &str) {
        let _ = self.app.emit("mail-changed", Changed { account_id: account_id.to_string() });
    }

    // ---- loops ----

    async fn sync_loop(self: Arc<Self>, account_id: String, mut rx: mpsc::UnboundedReceiver<SyncRequest>) {
        let mut first = true;
        loop {
            let request = match tokio::time::timeout(FULL_SYNC_INTERVAL, rx.recv()).await {
                Ok(Some(request)) => request,
                Ok(None) => return,
                Err(_) => SyncRequest::Full,
            };
            // Coalesce a burst of requests into one run; a full sync wins over an inbox-only one.
            let mut request = request;
            while let Ok(next) = rx.try_recv() {
                if matches!(next, SyncRequest::Full) {
                    request = SyncRequest::Full;
                }
            }
            self.emit_status(&account_id, "syncing", None);
            match self.sync_account(&account_id, request, !first).await {
                Ok(()) => self.emit_status(&account_id, "idle", None),
                Err(e) => {
                    log::warn!("Sync {account_id}: {e}");
                    self.emit_status(&account_id, "error", Some(e.to_string()));
                }
            }
            first = false;
        }
    }

    async fn sync_account(&self, account_id: &str, request: SyncRequest, notify: bool) -> Result<()> {
        let account = self.db.account(account_id)?;
        let runtime = self.runtime(account_id).await?;
        let mut attempt = 0;
        loop {
            attempt += 1;
            let result = self.sync_account_once(&account, &runtime, request, notify).await;
            match result {
                Err(e) if attempt < 2 && is_connection_error(&e) => {
                    *runtime.conn.lock().await = None;
                }
                other => return other,
            }
        }
    }

    async fn sync_account_once(
        &self,
        account: &Account,
        runtime: &Runtime,
        request: SyncRequest,
        notify: bool,
    ) -> Result<()> {
        // The connection is locked per step, not for the whole run, so opening a message or flagging one does not
        // wait for a long first sync.
        let folders = if matches!(request, SyncRequest::Full) || self.db.account_folders(&account.id)?.is_empty() {
            let remote = {
                let mut guard = self.connected(runtime, account).await?;
                imap::list_folders(guard.as_mut().expect("connected")).await?
            };
            let mut keep = Vec::new();
            for f in &remote {
                keep.push(self.db.upsert_folder(
                    &account.id,
                    &f.path,
                    &f.name,
                    f.delimiter.as_deref(),
                    f.role.as_deref(),
                    f.selectable,
                )?);
            }
            self.db.prune_folders(&account.id, &keep)?;
            self.emit_changed(&account.id);
            self.db.account_folders(&account.id)?
        } else {
            self.db.account_folders(&account.id)?
        };

        let mut ordered: Vec<&Folder> = folders
            .iter()
            .filter(|f| f.selectable)
            .filter(|f| match request {
                SyncRequest::Inbox => f.role.as_deref() == Some("inbox"),
                SyncRequest::Full => !f.role.as_deref().is_some_and(|r| ON_DEMAND_ROLES.contains(&r)),
            })
            .collect();
        ordered.sort_by_key(|f| if f.role.as_deref() == Some("inbox") { 0 } else { 1 });

        for folder in ordered {
            let mut guard = self.connected(runtime, account).await?;
            let result = imap::sync_folder(guard.as_mut().expect("connected"), &self.db, folder).await;
            drop(guard);
            let arrived = match result {
                Ok(arrived) => arrived,
                Err(e) if is_connection_error(&e) => return Err(e),
                Err(e) => {
                    log::warn!("Ordner {} übersprungen: {e}", folder.path);
                    continue;
                }
            };
            self.emit_changed(&account.id);
            if notify && folder.role.as_deref() == Some("inbox") && !arrived.is_empty() {
                self.notify_arrivals(account, &arrived);
            }
        }
        Ok(())
    }

    fn notify_arrivals(&self, account: &Account, arrived: &[imap::Arrived]) {
        // The global switch mutes everything; otherwise each account decides for itself.
        if self.db.setting("notifications").ok().flatten().as_deref() == Some("false") || !account.notify {
            return;
        }
        let (title, body) = if arrived.len() == 1 {
            (arrived[0].from.clone(), arrived[0].subject.clone())
        } else {
            (format!("{} neue Mails", arrived.len()), account.email.clone())
        };
        let _ = self.app.notification().builder().title(title).body(body).show();
    }

    async fn idle_loop(self: Arc<Self>, account_id: String) {
        let mut backoff = Duration::from_secs(15);
        loop {
            match self.idle_once(&account_id).await {
                Ok(()) => backoff = Duration::from_secs(15),
                Err(e) => {
                    log::info!("IDLE {account_id}: {e}");
                    tokio::time::sleep(backoff).await;
                    backoff = (backoff * 2).min(Duration::from_secs(300));
                }
            }
        }
    }

    async fn idle_once(&self, account_id: &str) -> Result<()> {
        let account = self.db.account(account_id)?;
        let auth = self.auth(&account).await?;
        let mut conn = imap::connect(&account, &auth).await?;
        let inbox = self
            .db
            .folder_by_role(account_id, "inbox")?
            .map(|f| f.path)
            .unwrap_or_else(|| "INBOX".to_string());
        conn.select(&inbox).await?;
        // One IDLE round per connection, at most 20 minutes (servers drop IDLE after 30); the loop reconnects, which
        // also gives OAuth accounts a fresh token.
        let mut handle = conn.session.idle();
        handle.init().await?;
        let response = {
            let (wait, _stop) = handle.wait_with_timeout(Duration::from_secs(20 * 60));
            wait.await?
        };
        let mut session = handle.done().await?;
        if let async_imap::extensions::idle::IdleResponse::NewData(_) = response
            && let Ok(runtime) = self.runtime(account_id).await
        {
            runtime.request(SyncRequest::Inbox);
        }
        let _ = tokio::time::timeout(Duration::from_secs(5), session.logout()).await;
        Ok(())
    }

    // ---- folder and message reads ----

    pub async fn sync_folder(&self, folder_id: i64) -> Result<()> {
        let folder = self.db.folder(folder_id)?;
        if !folder.selectable {
            return Ok(());
        }
        let account = self.db.account(&folder.account_id)?;
        let runtime = self.runtime(&account.id).await?;
        let mut guard = self.connected(&runtime, &account).await?;
        let result = imap::sync_folder(guard.as_mut().expect("connected"), &self.db, &folder).await;
        if result.as_ref().is_err_and(is_connection_error) {
            *guard = None;
        }
        result?;
        self.emit_changed(&account.id);
        Ok(())
    }

    pub async fn load_older(&self, folder_id: i64) -> Result<usize> {
        let folder = self.db.folder(folder_id)?;
        let account = self.db.account(&folder.account_id)?;
        let runtime = self.runtime(&account.id).await?;
        let mut guard = self.connected(&runtime, &account).await?;
        let result = imap::load_older(guard.as_mut().expect("connected"), &self.db, &folder).await;
        if result.as_ref().is_err_and(is_connection_error) {
            *guard = None;
        }
        result
    }

    async fn raw_message(&self, id: i64) -> Result<Vec<u8>> {
        if let Some(raw) = self.db.raw(id)? {
            return Ok(raw);
        }
        let location = self.db.location(id)?;
        let account = self.db.account(&location.account_id)?;
        let runtime = self.runtime(&account.id).await?;
        let raw = {
            let mut guard = self.connected(&runtime, &account).await?;
            let result =
                imap::fetch_raw(guard.as_mut().expect("connected"), &location.folder_path, location.uid).await;
            if result.as_ref().is_err_and(is_connection_error) {
                *guard = None;
            }
            result?
        };
        if let Some(parsed) = MessageParser::default().parse(&raw) {
            self.db.set_raw(id, &raw, &imap::preview(&parsed), parsed.attachments().len() > 0)?;
        }
        Ok(raw)
    }

    pub async fn message(self: &Arc<Self>, id: i64, allow_remote: bool) -> Result<MessageDetail> {
        let raw = self.raw_message(id).await?;
        let summary = self.db.summary(id)?;
        let parsed = MessageParser::default()
            .parse(&raw)
            .ok_or_else(|| AppError::msg("Die Nachricht konnte nicht gelesen werden."))?;
        let block_remote = !allow_remote && self.db.setting("blockRemote")?.as_deref() != Some("false");
        let rendered = render::render(&parsed, block_remote);
        let detail = MessageDetail {
            message_id: parsed.message_id().map(str::to_string),
            references: parsed.references().map(|r| r.iter().map(str::to_string).collect()).unwrap_or_default(),
            reply_to: imap::addresses(parsed.reply_to()),
            to: imap::addresses(parsed.to()),
            cc: imap::addresses(parsed.cc()),
            html: rendered.html,
            text: rendered.text,
            attachments: rendered.attachments,
            remote_content_blocked: rendered.remote_blocked,
            summary: MessageSummary { seen: true, ..summary.clone() },
        };
        if !summary.seen {
            let engine = self.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = engine.set_flag(vec![id], "seen", true).await {
                    log::warn!("Als gelesen markieren fehlgeschlagen: {e}");
                }
            });
        }
        Ok(detail)
    }

    pub async fn attachment(&self, id: i64, index: usize) -> Result<(String, Vec<u8>)> {
        let raw = self.raw_message(id).await?;
        let parsed = MessageParser::default()
            .parse(&raw)
            .ok_or_else(|| AppError::msg("Die Nachricht konnte nicht gelesen werden."))?;
        let list = render::attachment_list(&parsed);
        let part = parsed.attachments().nth(index).ok_or_else(|| AppError::msg("Anhang nicht gefunden"))?;
        let name = list.get(index).map(|a| a.filename.clone()).unwrap_or_else(|| "Anhang".into());
        Ok((name, part.decoded().into_owned()))
    }

    // ---- message actions ----

    /// Runs `op` for every message, grouped by account on that account's connection.
    async fn for_each_message<F>(&self, ids: &[i64], mut op: F) -> Result<Vec<String>>
    where
        F: for<'c> FnMut(
            &'c mut Conn,
            &'c crate::db::MessageLocation,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + 'c>>,
    {
        let mut by_account: HashMap<String, Vec<crate::db::MessageLocation>> = HashMap::new();
        for id in ids {
            let location = self.db.location(*id)?;
            by_account.entry(location.account_id.clone()).or_default().push(location);
        }
        let mut touched = Vec::new();
        for (account_id, locations) in by_account {
            let account = self.db.account(&account_id)?;
            let runtime = self.runtime(&account_id).await?;
            let mut guard = self.connected(&runtime, &account).await?;
            for location in &locations {
                let conn = guard.as_mut().expect("connected");
                if let Err(e) = op(conn, location).await {
                    if is_connection_error(&e) {
                        *guard = None;
                    }
                    return Err(e);
                }
            }
            touched.push(account_id);
        }
        Ok(touched)
    }

    pub async fn set_flag(&self, ids: Vec<i64>, flag: &str, value: bool) -> Result<()> {
        let imap_flag = match flag {
            "seen" => "\\Seen",
            "flagged" => "\\Flagged",
            "answered" => "\\Answered",
            _ => return Err(AppError::msg("Unbekanntes Flag")),
        };
        for id in &ids {
            self.db.set_flag(*id, flag, value)?;
        }
        let touched = self
            .for_each_message(&ids, |conn, loc| {
                Box::pin(async move { imap::store_flag(conn, &loc.folder_path, loc.uid, imap_flag, value).await })
            })
            .await?;
        for account in touched {
            self.emit_changed(&account);
        }
        Ok(())
    }

    pub async fn move_messages(self: &Arc<Self>, ids: Vec<i64>, target_folder_id: i64) -> Result<()> {
        let target = self.db.folder(target_folder_id)?;
        let mut locations = Vec::new();
        for id in &ids {
            let location = self.db.location(*id)?;
            if location.account_id != target.account_id {
                return Err(AppError::msg("Nachrichten können nur innerhalb desselben Kontos verschoben werden."));
            }
            locations.push(location);
        }
        let path = target.path.clone();
        self.for_each_message(&ids, |conn, loc| {
            let path = path.clone();
            Box::pin(async move { imap::move_message(conn, &loc.folder_path, loc.uid, &path).await })
        })
        .await?;
        for id in &ids {
            self.db.delete_message(*id)?;
        }
        self.emit_changed(&target.account_id);
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            let _ = engine.sync_folder(target_folder_id).await;
        });
        Ok(())
    }

    /// Moves to the trash; in the trash or spam folder it deletes for good.
    pub async fn delete_messages(self: &Arc<Self>, ids: Vec<i64>) -> Result<()> {
        let mut permanent = Vec::new();
        let mut to_trash: HashMap<i64, Vec<i64>> = HashMap::new();
        for id in ids {
            let location = self.db.location(id)?;
            let folder = self.db.folder(location.folder_id)?;
            let trash = self.db.folder_by_role(&location.account_id, "trash")?;
            match (folder.role.as_deref(), trash) {
                (Some("trash" | "junk"), _) | (_, None) => permanent.push(id),
                (_, Some(trash)) => to_trash.entry(trash.id).or_default().push(id),
            }
        }
        for (trash_id, ids) in to_trash {
            self.move_messages(ids, trash_id).await?;
        }
        if !permanent.is_empty() {
            let touched = self
                .for_each_message(&permanent, |conn, loc| {
                    Box::pin(async move { imap::expunge(conn, &loc.folder_path, loc.uid).await })
                })
                .await?;
            for id in &permanent {
                self.db.delete_message(*id)?;
            }
            for account in touched {
                self.emit_changed(&account);
            }
        }
        Ok(())
    }

    pub async fn archive_messages(self: &Arc<Self>, ids: Vec<i64>) -> Result<()> {
        let mut by_target: HashMap<i64, Vec<i64>> = HashMap::new();
        for id in ids {
            let location = self.db.location(id)?;
            let account = self.db.account(&location.account_id)?;
            let target = match account.kind {
                AccountKind::Gmail => self.db.folder_by_role(&account.id, "all")?,
                AccountKind::Imap => match self.db.folder_by_role(&account.id, "archive")? {
                    Some(folder) => Some(folder),
                    None => Some(self.create_archive_folder(&account).await?),
                },
            }
            .ok_or_else(|| AppError::msg("Kein Archiv-Ordner gefunden"))?;
            if target.id != location.folder_id {
                by_target.entry(target.id).or_default().push(id);
            }
        }
        for (target, ids) in by_target {
            self.move_messages(ids, target).await?;
        }
        Ok(())
    }

    async fn create_archive_folder(&self, account: &Account) -> Result<Folder> {
        let folders = self.db.account_folders(&account.id)?;
        let inbox = folders.iter().find(|f| f.role.as_deref() == Some("inbox"));
        let delimiter = inbox.and_then(|f| f.delimiter.clone()).unwrap_or_else(|| "/".into());
        // Servers that keep every folder below INBOX (Courier-style namespaces) need the prefix.
        let prefix = format!("INBOX{delimiter}");
        let nested = folders.iter().filter(|f| f.role.as_deref() != Some("inbox")).all(|f| f.path.starts_with(&prefix));
        let path = if nested && folders.len() > 1 { format!("{prefix}Archive") } else { "Archive".to_string() };
        let runtime = self.runtime(&account.id).await?;
        let mut guard = self.connected(&runtime, account).await?;
        guard.as_mut().expect("connected").session.create(&path).await?;
        let id = self.db.upsert_folder(&account.id, &path, "Archive", Some(&delimiter), Some("archive"), true)?;
        self.emit_changed(&account.id);
        self.db.folder(id)
    }

    pub async fn send(self: &Arc<Self>, draft: Draft) -> Result<()> {
        let account = self.db.account(&draft.account_id)?;
        let message = smtp::build(&account, &draft)?;
        let raw = message.formatted();
        let auth = self.auth(&account).await?;
        smtp::send(&account, &auth, message).await?;

        // Gmail files sent mail itself; other servers need a copy in the Sent folder.
        if account.kind == AccountKind::Imap
            && let Some(sent) = self.db.folder_by_role(&account.id, "sent")?
        {
            let runtime = self.runtime(&account.id).await?;
            let mut guard = self.connected(&runtime, &account).await?;
            if let Err(e) = imap::append(guard.as_mut().expect("connected"), &sent.path, &raw, "(\\Seen)").await {
                log::warn!("Kopie in Gesendet fehlgeschlagen: {e}");
                *guard = None;
            }
        }
        if let Some(original) = draft.reply_to_message {
            let _ = self.set_flag(vec![original], "answered", true).await;
        }
        self.request_sync(Some(account.id.clone()));
        Ok(())
    }

    // ---- accounts ----

    pub async fn save_imap_account(self: &Arc<Self>, input: ImapAccountInput, password: Option<String>) -> Result<Account> {
        let existing = match &input.id {
            Some(id) => Some(self.db.account(id)?),
            None => None,
        };
        let id = existing.as_ref().map(|a| a.id.clone()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let account = Account {
            id: id.clone(),
            name: input.name.trim().to_string(),
            email: input.email.trim().to_string(),
            kind: AccountKind::Imap,
            imap_host: input.imap_host.trim().to_string(),
            imap_port: input.imap_port,
            imap_security: input.imap_security,
            smtp_host: input.smtp_host.trim().to_string(),
            smtp_port: input.smtp_port,
            smtp_security: input.smtp_security,
            username: input.username.trim().to_string(),
            color: input.color,
            signature: input.signature,
            sort: match &existing {
                Some(a) => a.sort,
                None => self.db.next_account_sort()?,
            },
            notify: existing.as_ref().is_none_or(|a| a.notify),
        };
        let password = match password.filter(|p| !p.is_empty()) {
            Some(p) => p,
            None => secrets::load(&id).map_err(|_| AppError::msg("Bitte das Passwort eingeben."))?,
        };
        let auth = Auth::Password(password.clone());
        let conn = imap::connect(&account, &auth).await?;
        conn.logout().await;
        smtp::test(&account, &auth).await.map_err(|e| AppError::msg(format!("SMTP: {e}")))?;

        secrets::store(&id, &password)?;
        self.db.upsert_account(&account)?;
        self.start(&id).await;
        let _ = self.app.emit("accounts-changed", ());
        Ok(account)
    }

    pub async fn add_google_account(self: &Arc<Self>, color: String) -> Result<Account> {
        let client = self.google_client()?;
        let app = self.app.clone();
        let authorized = oauth::authorize(&client, move |url| {
            use tauri_plugin_opener::OpenerExt;
            app.opener().open_url(url, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
        })
        .await?;
        let email = authorized.profile.email.clone();
        let existing = self.db.accounts()?.into_iter().find(|a| a.kind == AccountKind::Gmail && a.email.eq_ignore_ascii_case(&email));
        let account = match existing {
            Some(a) => a,
            None => Account {
                id: uuid::Uuid::new_v4().to_string(),
                name: authorized.profile.name.clone().unwrap_or_else(|| email.clone()),
                email: email.clone(),
                kind: AccountKind::Gmail,
                imap_host: "imap.gmail.com".into(),
                imap_port: 993,
                imap_security: Security::Tls,
                smtp_host: "smtp.gmail.com".into(),
                smtp_port: 465,
                smtp_security: Security::Tls,
                username: email.clone(),
                color,
                signature: String::new(),
                sort: self.db.next_account_sort()?,
                notify: true,
            },
        };
        secrets::store(&account.id, &authorized.refresh_token)?;
        oauth::remember_access_token(&account.id, authorized.access_token, authorized.expires_in);
        self.db.upsert_account(&account)?;
        self.start(&account.id).await;
        let _ = self.app.emit("accounts-changed", ());
        Ok(account)
    }

    pub async fn delete_account(&self, account_id: &str) -> Result<()> {
        self.stop(account_id).await;
        self.db.delete_account(account_id)?;
        secrets::delete(account_id)?;
        oauth::forget(account_id);
        let _ = self.app.emit("accounts-changed", ());
        Ok(())
    }
}
