//! Building and sending outgoing mail over SMTP (password or XOAUTH2).

use std::path::Path;

use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::error::{AppError, Result};
use crate::imap::Auth;
use crate::models::{Account, Draft, Security};

fn guess_mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() {
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("txt" | "log") => "text/plain",
        Some("csv") => "text/csv",
        Some("html" | "htm") => "text/html",
        Some("json") => "application/json",
        Some("zip") => "application/zip",
        Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("mp3") => "audio/mpeg",
        Some("mp4") => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn mailboxes(list: &[String]) -> Result<Vec<Mailbox>> {
    list.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| Ok(s.parse::<Mailbox>()?)).collect()
}

pub fn build(account: &Account, draft: &Draft) -> Result<Message> {
    let from = Mailbox::new(Some(account.name.clone()).filter(|n| !n.is_empty()), account.email.parse()?);
    let mut builder = Message::builder().from(from).subject(draft.subject.clone());
    let to = mailboxes(&draft.to)?;
    let cc = mailboxes(&draft.cc)?;
    let bcc = mailboxes(&draft.bcc)?;
    if to.is_empty() && cc.is_empty() && bcc.is_empty() {
        return Err(AppError::msg("Bitte mindestens einen Empfänger angeben."));
    }
    for m in to {
        builder = builder.to(m);
    }
    for m in cc {
        builder = builder.cc(m);
    }
    for m in bcc {
        builder = builder.bcc(m);
    }
    if let Some(id) = &draft.in_reply_to {
        builder = builder.in_reply_to(id.clone());
    }
    if !draft.references.is_empty() {
        builder = builder.references(draft.references.join(" "));
    }

    let text = SinglePart::plain(draft.body.clone());
    if draft.attachments.is_empty() {
        return Ok(builder.singlepart(text)?);
    }
    let mut multipart = MultiPart::mixed().singlepart(text);
    for file in &draft.attachments {
        let path = Path::new(file);
        let bytes = std::fs::read(path)?;
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("Anhang").to_string();
        let content_type = ContentType::parse(guess_mime(path)).unwrap_or(ContentType::TEXT_PLAIN);
        multipart = multipart.singlepart(Attachment::new(name).body(bytes, content_type));
    }
    Ok(builder.multipart(multipart)?)
}

pub async fn send(account: &Account, auth: &Auth, message: Message) -> Result<()> {
    let host = account.smtp_host.as_str();
    let builder = match account.smtp_security {
        Security::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(host)?,
        Security::Starttls => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)?,
    }
    .port(account.smtp_port)
    .timeout(Some(std::time::Duration::from_secs(60)));
    let transport = match auth {
        Auth::Password(password) => builder.credentials(Credentials::new(account.username.clone(), password.clone())),
        Auth::OAuth(token) => builder
            .credentials(Credentials::new(account.username.clone(), token.clone()))
            .authentication(vec![Mechanism::Xoauth2]),
    }
    .build();
    transport.send(message).await?;
    Ok(())
}

/// Checks that the SMTP server accepts the login, without sending anything.
pub async fn test(account: &Account, auth: &Auth) -> Result<()> {
    let host = account.smtp_host.as_str();
    let builder = match account.smtp_security {
        Security::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(host)?,
        Security::Starttls => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)?,
    }
    .port(account.smtp_port)
    .timeout(Some(std::time::Duration::from_secs(30)));
    let transport: AsyncSmtpTransport<Tokio1Executor> = match auth {
        Auth::Password(password) => builder.credentials(Credentials::new(account.username.clone(), password.clone())),
        Auth::OAuth(token) => builder
            .credentials(Credentials::new(account.username.clone(), token.clone()))
            .authentication(vec![Mechanism::Xoauth2]),
    }
    .build();
    if transport.test_connection().await? {
        Ok(())
    } else {
        Err(AppError::msg("Der SMTP-Server hat die Verbindung abgelehnt."))
    }
}
