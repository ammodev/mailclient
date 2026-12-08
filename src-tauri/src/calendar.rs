//! Calendar subscriptions: fetches iCalendar feeds by URL (no account calendars), keeps the last good copy in the
//! database and the parsed form in memory, and refreshes every feed in the background.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use tauri::{AppHandle, Emitter};

use crate::db::Db;
use crate::error::{AppError, Result};
use crate::ics::{self, Calendar, Occurrence};
use crate::models::{CalendarPatch, CalendarSub};

const REFRESH_EVERY: Duration = Duration::from_secs(30 * 60);

pub struct Calendars {
    db: Arc<Db>,
    app: AppHandle,
    http: reqwest::Client,
    parsed: Mutex<HashMap<String, Arc<Calendar>>>,
}

/// `webcal://` is just an https feed with a different scheme.
fn normalize_url(url: &str) -> Result<String> {
    let url = url.trim();
    let url = match url.split_once("://") {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("webcal") || scheme.eq_ignore_ascii_case("webcals") => {
            format!("https://{rest}")
        }
        _ => url.to_string(),
    };
    let parsed = url::Url::parse(&url).map_err(|_| AppError::msg("Das ist keine gültige Adresse."))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::msg("Nur http-, https- und webcal-Adressen werden unterstützt."));
    }
    Ok(url)
}

impl Calendars {
    pub fn new(db: Arc<Db>, app: AppHandle) -> Arc<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!("SurfMail/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default();
        Arc::new(Calendars { db, app, http, parsed: Mutex::new(HashMap::new()) })
    }

    fn changed(&self) {
        let _ = self.app.emit("calendars-changed", ());
    }

    async fn download(&self, url: &str) -> Result<(String, Calendar)> {
        let response = self.http.get(url).send().await?;
        let status = response.status();
        if !status.is_success() {
            return Err(AppError::msg(format!("Der Server antwortet mit {status}.")));
        }
        let text = response.text().await?;
        let calendar = ics::parse(&text).map_err(AppError::msg)?;
        Ok((text, calendar))
    }

    pub fn list(&self) -> Result<Vec<CalendarSub>> {
        self.db.calendars()
    }

    /// Fetches the feed once before saving, so a wrong address fails right in the dialog.
    pub async fn add(&self, url: &str, name: &str, color: &str) -> Result<CalendarSub> {
        let url = normalize_url(url)?;
        let (text, calendar) = self.download(&url).await?;
        let name = Some(name.trim().to_string())
            .filter(|n| !n.is_empty())
            .or_else(|| calendar.name.clone())
            .unwrap_or_else(|| "Kalender".into());
        let sub = CalendarSub {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            url,
            color: color.to_string(),
            enabled: true,
            sort: 0,
            fetched_at: Some(Utc::now().timestamp()),
            error: None,
        };
        self.db.insert_calendar(&sub, &text)?;
        self.parsed.lock().unwrap().insert(sub.id.clone(), Arc::new(calendar));
        self.changed();
        Ok(sub)
    }

    pub async fn update(&self, id: &str, mut patch: CalendarPatch) -> Result<()> {
        patch.url = normalize_url(&patch.url)?;
        let old_url = self.db.calendars()?.into_iter().find(|c| c.id == id).map(|c| c.url);
        self.db.patch_calendar(id, &patch)?;
        if old_url.as_deref() != Some(patch.url.as_str()) {
            self.refresh_one(id, &patch.url).await;
        }
        self.changed();
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        self.db.delete_calendar(id)?;
        self.parsed.lock().unwrap().remove(id);
        self.changed();
        Ok(())
    }

    async fn refresh_one(&self, id: &str, url: &str) {
        match self.download(url).await {
            Ok((text, calendar)) => {
                if let Err(e) = self.db.store_calendar_fetch(id, &text, Utc::now().timestamp()) {
                    log::error!("Kalender {id} konnte nicht gespeichert werden: {e}");
                }
                self.parsed.lock().unwrap().insert(id.to_string(), Arc::new(calendar));
            }
            Err(e) => {
                log::warn!("Kalender {id} konnte nicht geladen werden: {e}");
                let _ = self.db.store_calendar_error(id, &e.to_string());
            }
        }
    }

    /// Fetches every subscription (or just one), keeping the last good copy when a fetch fails.
    pub async fn refresh(&self, only: Option<&str>) -> Result<()> {
        let subs = self.db.calendars()?;
        let jobs = subs
            .iter()
            .filter(|c| only.is_none_or(|id| id == c.id))
            .map(|c| self.refresh_one(&c.id, &c.url));
        futures::future::join_all(jobs).await;
        self.changed();
        Ok(())
    }

    pub fn spawn_refresh_loop(self: &Arc<Self>) {
        let this = self.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                if let Err(e) = this.refresh(None).await {
                    log::error!("Kalender-Aktualisierung fehlgeschlagen: {e}");
                }
                tokio::time::sleep(REFRESH_EVERY).await;
            }
        });
    }

    fn parsed(&self, id: &str) -> Option<Arc<Calendar>> {
        if let Some(calendar) = self.parsed.lock().unwrap().get(id) {
            return Some(calendar.clone());
        }
        // After a restart the stored copy is parsed on first use.
        let text = self.db.calendar_ics(id).ok().flatten()?;
        let calendar = Arc::new(ics::parse(&text).ok()?);
        self.parsed.lock().unwrap().insert(id.to_string(), calendar.clone());
        Some(calendar)
    }

    /// Occurrences of every enabled subscription overlapping `[from, to)`, sorted by start.
    pub fn events(&self, from: DateTime<Utc>, to: DateTime<Utc>) -> Result<Vec<Occurrence>> {
        if to <= from {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for sub in self.db.calendars()?.into_iter().filter(|c| c.enabled) {
            if let Some(calendar) = self.parsed(&sub.id) {
                out.extend(calendar.occurrences(&sub.id, from, to));
            }
        }
        out.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.title.cmp(&b.title)));
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::normalize_url;

    #[test]
    fn urls() {
        assert_eq!(normalize_url(" webcal://x.dev/a.ics ").unwrap(), "https://x.dev/a.ics");
        assert_eq!(normalize_url("https://x.dev/a.ics").unwrap(), "https://x.dev/a.ics");
        assert!(normalize_url("file:///c:/a.ics").is_err());
        assert!(normalize_url("kein link").is_err());
    }
}
