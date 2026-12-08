//! "Sign in with Google" for Gmail accounts: OAuth 2.0 with PKCE and a loopback redirect, as Google prescribes for
//! desktop apps. The refresh token goes to the credential manager; access tokens are cached in memory.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::error::{AppError, Result};
use crate::secrets;

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const SCOPES: &str = "https://mail.google.com/ openid email profile";

#[derive(Clone)]
pub struct GoogleClient {
    pub id: String,
    pub secret: String,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: Option<u64>,
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct TokenError {
    error: String,
    error_description: Option<String>,
}

#[derive(Deserialize)]
pub struct Profile {
    pub email: String,
    pub name: Option<String>,
}

pub struct Authorized {
    pub refresh_token: String,
    pub access_token: String,
    pub expires_in: u64,
    pub profile: Profile,
}

static ACCESS_TOKENS: LazyLock<Mutex<HashMap<String, (String, Instant)>>> = LazyLock::new(Default::default);

fn random_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

const DONE_PAGE: &str = "<!doctype html><html lang=\"de\"><head><meta charset=\"utf-8\"><title>Surf Mail</title></head>\
<body style=\"font-family:system-ui;background:#0c0f13;color:#e3e8ee;display:grid;place-items:center;height:100vh;margin:0\">\
<div style=\"text-align:center\"><h2>Anmeldung abgeschlossen</h2><p>Du kannst dieses Fenster schließen und zu Surf Mail zurückkehren.</p></div></body></html>";

/// Runs the browser sign-in and returns the tokens and the Google profile.
pub async fn authorize(client: &GoogleClient, open_url: impl Fn(&str) -> Result<()>) -> Result<Authorized> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    let verifier = random_token();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random_token();

    let mut url = url::Url::parse(AUTH_URL).expect("static url");
    url.query_pairs_mut()
        .append_pair("client_id", &client.id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPES)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("state", &state);
    open_url(url.as_str())?;

    let code = tokio::time::timeout(Duration::from_secs(300), wait_for_code(&listener, &state))
        .await
        .map_err(|_| AppError::msg("Die Google-Anmeldung wurde nicht innerhalb von 5 Minuten abgeschlossen."))??;

    let http = reqwest::Client::new();
    let response = http
        .post(TOKEN_URL)
        .form(&[
            ("code", code.as_str()),
            ("client_id", client.id.as_str()),
            ("client_secret", client.secret.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await?;
    let tokens = parse_token_response(response).await?;
    let refresh_token = tokens
        .refresh_token
        .ok_or_else(|| AppError::msg("Google hat kein Refresh-Token geliefert. Bitte erneut versuchen."))?;
    let profile: Profile =
        http.get(USERINFO_URL).bearer_auth(&tokens.access_token).send().await?.error_for_status()?.json().await?;
    Ok(Authorized {
        refresh_token,
        access_token: tokens.access_token,
        expires_in: tokens.expires_in.unwrap_or(3600),
        profile,
    })
}

async fn parse_token_response(response: reqwest::Response) -> Result<TokenResponse> {
    if response.status().is_success() {
        return Ok(response.json().await?);
    }
    let body = response.text().await.unwrap_or_default();
    let message = match serde_json::from_str::<TokenError>(&body) {
        Ok(e) if e.error == "invalid_grant" => {
            "Die Google-Anmeldung ist abgelaufen oder wurde widerrufen. Bitte das Konto neu verbinden.".to_string()
        }
        Ok(e) => format!("Google: {} {}", e.error, e.error_description.unwrap_or_default()),
        Err(_) => format!("Google: {body}"),
    };
    Err(AppError::msg(message))
}

/// Accepts browser requests on the loopback listener until one carries the authorization code.
async fn wait_for_code(listener: &TcpListener, state: &str) -> Result<String> {
    loop {
        let (mut socket, _) = listener.accept().await?;
        let mut buffer = vec![0u8; 8192];
        let mut read = 0;
        loop {
            let n = socket.read(&mut buffer[read..]).await?;
            if n == 0 {
                break;
            }
            read += n;
            if buffer[..read].windows(4).any(|w| w == b"\r\n\r\n") || read == buffer.len() {
                break;
            }
        }
        let request = String::from_utf8_lossy(&buffer[..read]).to_string();
        let path = request.lines().next().and_then(|line| line.split_whitespace().nth(1)).unwrap_or("/").to_string();
        let parsed = url::Url::parse(&format!("http://127.0.0.1{path}")).ok();
        let param = |name: &str| {
            parsed
                .as_ref()
                .and_then(|u| u.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned()))
        };

        if let Some(error) = param("error") {
            respond(&mut socket, "Anmeldung abgebrochen.").await;
            return Err(AppError::msg(format!("Google-Anmeldung abgebrochen: {error}")));
        }
        match (param("code"), param("state")) {
            (Some(code), Some(got_state)) if got_state == state => {
                respond(&mut socket, DONE_PAGE).await;
                return Ok(code);
            }
            _ => {
                let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
            }
        }
    }
}

async fn respond(socket: &mut tokio::net::TcpStream, body: &str) {
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = socket.write_all(response.as_bytes()).await;
    let _ = socket.shutdown().await;
}

pub fn remember_access_token(account_id: &str, token: String, expires_in: u64) {
    let expiry = Instant::now() + Duration::from_secs(expires_in.saturating_sub(60));
    ACCESS_TOKENS.lock().unwrap_or_else(|p| p.into_inner()).insert(account_id.to_string(), (token, expiry));
}

pub fn forget(account_id: &str) {
    ACCESS_TOKENS.lock().unwrap_or_else(|p| p.into_inner()).remove(account_id);
}

/// A valid access token for the account, refreshed with the stored refresh token when needed.
pub async fn access_token(client: &GoogleClient, account_id: &str) -> Result<String> {
    if let Some((token, expiry)) = ACCESS_TOKENS.lock().unwrap_or_else(|p| p.into_inner()).get(account_id)
        && *expiry > Instant::now()
    {
        return Ok(token.clone());
    }
    let refresh_token = secrets::load(account_id)
        .map_err(|_| AppError::msg("Kein Google-Token gespeichert. Bitte das Konto neu verbinden."))?;
    let response = reqwest::Client::new()
        .post(TOKEN_URL)
        .form(&[
            ("client_id", client.id.as_str()),
            ("client_secret", client.secret.as_str()),
            ("refresh_token", refresh_token.as_str()),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await?;
    let tokens = parse_token_response(response).await?;
    if let Some(new_refresh) = &tokens.refresh_token {
        secrets::store(account_id, new_refresh)?;
    }
    remember_access_token(account_id, tokens.access_token.clone(), tokens.expires_in.unwrap_or(3600));
    Ok(tokens.access_token)
}
