//! One error type for every command, serialised to the frontend as its message.

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Msg(String),
    #[error("Datenbank: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("IMAP: {0}")]
    Imap(#[from] async_imap::error::Error),
    #[error("Verbindung: {0}")]
    Io(#[from] std::io::Error),
    #[error("TLS: {0}")]
    Tls(#[from] native_tls::Error),
    #[error("Schlüsselbund: {0}")]
    Keyring(#[from] keyring::Error),
    #[error("HTTP: {0}")]
    Http(#[from] reqwest::Error),
    #[error("SMTP: {0}")]
    Smtp(#[from] lettre::transport::smtp::Error),
    #[error("Nachricht: {0}")]
    Mail(#[from] lettre::error::Error),
    #[error("Ungültige Adresse: {0}")]
    Address(#[from] lettre::address::AddressError),
    #[error("JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Zeitüberschreitung")]
    Timeout(#[from] tokio::time::error::Elapsed),
}

impl AppError {
    pub fn msg(message: impl Into<String>) -> Self {
        AppError::Msg(message.into())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, AppError>;
