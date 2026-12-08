//! The commands the frontend invokes.

use std::collections::HashMap;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::calendar::Calendars;
use crate::engine::Engine;
use crate::ics::Occurrence;
use crate::error::{AppError, Result};
use crate::models::*;

type EngineState<'a> = State<'a, Arc<Engine>>;

#[tauri::command]
pub fn get_settings(engine: EngineState<'_>) -> Result<HashMap<String, String>> {
    Ok(engine.db.settings()?.into_iter().collect())
}

#[tauri::command]
pub fn set_setting(engine: EngineState<'_>, key: String, value: String) -> Result<()> {
    engine.db.set_setting(&key, &value)
}

#[tauri::command]
pub fn list_accounts(engine: EngineState<'_>) -> Result<Vec<Account>> {
    engine.db.accounts()
}

#[tauri::command]
pub async fn save_imap_account(
    engine: EngineState<'_>,
    input: ImapAccountInput,
    password: Option<String>,
) -> Result<Account> {
    engine.inner().save_imap_account(input, password).await
}

#[tauri::command]
pub async fn add_google_account(engine: EngineState<'_>, color: String) -> Result<Account> {
    engine.inner().add_google_account(color).await
}

#[tauri::command]
pub fn update_account(engine: EngineState<'_>, id: String, patch: AccountPatch) -> Result<()> {
    engine.db.patch_account(&id, &patch)
}

#[tauri::command]
pub fn set_account_notify(engine: EngineState<'_>, id: String, notify: bool) -> Result<()> {
    engine.db.set_account_notify(&id, notify)
}

#[tauri::command]
pub fn reorder_accounts(engine: EngineState<'_>, ids: Vec<String>) -> Result<()> {
    engine.db.reorder_accounts(&ids)
}

#[tauri::command]
pub async fn delete_account(engine: EngineState<'_>, id: String) -> Result<()> {
    engine.delete_account(&id).await
}

#[tauri::command]
pub fn list_folders(engine: EngineState<'_>) -> Result<Vec<Folder>> {
    engine.db.folders()
}

#[tauri::command]
pub fn list_messages(engine: EngineState<'_>, view: MessageView, offset: i64, limit: i64) -> Result<Vec<MessageSummary>> {
    engine.db.list_messages(&view, offset, limit)
}

#[tauri::command]
pub fn search_messages(engine: EngineState<'_>, query: String) -> Result<Vec<MessageSummary>> {
    engine.db.search_messages(&query, 300)
}

#[tauri::command]
pub async fn get_message(engine: EngineState<'_>, id: i64, allow_remote: bool) -> Result<MessageDetail> {
    engine.inner().message(id, allow_remote).await
}

#[tauri::command]
pub async fn set_flag(engine: EngineState<'_>, ids: Vec<i64>, flag: String, value: bool) -> Result<()> {
    engine.set_flag(ids, &flag, value).await
}

#[tauri::command]
pub async fn move_messages(engine: EngineState<'_>, ids: Vec<i64>, folder_id: i64) -> Result<()> {
    engine.inner().move_messages(ids, folder_id).await
}

#[tauri::command]
pub async fn delete_messages(engine: EngineState<'_>, ids: Vec<i64>) -> Result<()> {
    engine.inner().delete_messages(ids).await
}

#[tauri::command]
pub async fn archive_messages(engine: EngineState<'_>, ids: Vec<i64>) -> Result<()> {
    engine.inner().archive_messages(ids).await
}

#[tauri::command]
pub fn sync_now(engine: EngineState<'_>, account_id: Option<String>) {
    engine.inner().request_sync(account_id);
}

#[tauri::command]
pub async fn sync_folder(engine: EngineState<'_>, folder_id: i64) -> Result<()> {
    engine.sync_folder(folder_id).await
}

#[tauri::command]
pub async fn load_older(engine: EngineState<'_>, folder_id: i64) -> Result<usize> {
    engine.load_older(folder_id).await
}

#[tauri::command]
pub async fn send_message(engine: EngineState<'_>, draft: Draft) -> Result<()> {
    engine.inner().send(draft).await
}

#[tauri::command]
pub async fn save_attachment(engine: EngineState<'_>, id: i64, index: usize, path: String) -> Result<()> {
    let (_, bytes) = engine.attachment(id, index).await?;
    tokio::fs::write(&path, bytes).await?;
    Ok(())
}

/// Writes an attachment into the app's cache folder and returns the file path.
async fn cache_attachment(app: &AppHandle, engine: &Engine, id: i64, index: usize) -> Result<std::path::PathBuf> {
    let (name, bytes) = engine.attachment(id, index).await?;
    let safe: String = name.chars().map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '_' } else { c }).collect();
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| AppError::msg(e.to_string()))?
        .join("attachments")
        .join(id.to_string())
        .join(index.to_string());
    tokio::fs::create_dir_all(&dir).await?;
    let path = dir.join(if safe.trim().is_empty() { "Anhang".to_string() } else { safe });
    tokio::fs::write(&path, bytes).await?;
    Ok(path)
}

#[tauri::command]
pub async fn open_attachment(app: AppHandle, engine: EngineState<'_>, id: i64, index: usize) -> Result<()> {
    let path = cache_attachment(&app, engine.inner(), id, index).await?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| AppError::msg(e.to_string()))
}

/// Every attachment of a message as a file, for forwarding.
#[tauri::command]
pub async fn attachment_files(app: AppHandle, engine: EngineState<'_>, id: i64, count: usize) -> Result<Vec<String>> {
    let mut paths = Vec::new();
    for index in 0..count {
        paths.push(cache_attachment(&app, engine.inner(), id, index).await?.to_string_lossy().to_string());
    }
    Ok(paths)
}

// ---- calendar ----

type CalendarState<'a> = State<'a, Arc<Calendars>>;

fn instant(value: &str) -> Result<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|d| d.with_timezone(&chrono::Utc))
        .map_err(|_| AppError::msg(format!("Ungültiger Zeitpunkt: {value}")))
}

#[tauri::command]
pub fn list_calendars(calendars: CalendarState<'_>) -> Result<Vec<CalendarSub>> {
    calendars.list()
}

#[tauri::command]
pub async fn add_calendar(calendars: CalendarState<'_>, url: String, name: String, color: String) -> Result<CalendarSub> {
    calendars.add(&url, &name, &color).await
}

#[tauri::command]
pub async fn update_calendar(calendars: CalendarState<'_>, id: String, patch: CalendarPatch) -> Result<()> {
    calendars.update(&id, patch).await
}

#[tauri::command]
pub fn delete_calendar(calendars: CalendarState<'_>, id: String) -> Result<()> {
    calendars.delete(&id)
}

#[tauri::command]
pub async fn refresh_calendars(calendars: CalendarState<'_>, id: Option<String>) -> Result<()> {
    calendars.refresh(id.as_deref()).await
}

#[tauri::command]
pub fn calendar_events(calendars: CalendarState<'_>, from: String, to: String) -> Result<Vec<Occurrence>> {
    calendars.events(instant(&from)?, instant(&to)?)
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<()> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")) {
        return Err(AppError::msg("Nur Web- und Mail-Links werden geöffnet."));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| AppError::msg(e.to_string()))
}
