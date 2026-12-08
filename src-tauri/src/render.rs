//! Turns a raw message into what the reading pane shows: sanitised HTML (no scripts, inline images resolved, remote
//! content blocked on request), the plain text and the attachment list.

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mail_parser::{Message, MessagePart};

use crate::models::Attachment;

pub struct Rendered {
    pub html: Option<String>,
    pub text: Option<String>,
    pub attachments: Vec<Attachment>,
    pub remote_blocked: bool,
}

fn mime_of(part: &MessagePart<'_>) -> String {
    part.content_type()
        .map(|ct| format!("{}/{}", ct.ctype(), ct.subtype().unwrap_or("octet-stream")).to_lowercase())
        .unwrap_or_else(|| "application/octet-stream".to_string())
}

pub fn attachment_list(message: &Message<'_>) -> Vec<Attachment> {
    message
        .attachments()
        .enumerate()
        .map(|(index, part)| Attachment {
            index,
            filename: part.attachment_name().map(str::to_string).unwrap_or_else(|| format!("Anhang {}", index + 1)),
            mime: mime_of(&part),
            size: part.decoded_len(),
        })
        .collect()
}

fn has_real_html(message: &Message<'_>) -> bool {
    message.html_body().any(|p| p.is_content_type("text", "html"))
}

/// Replaces `cid:` references with data URIs of the matching inline parts.
fn inline_cid_images(message: &Message<'_>, html: &str) -> String {
    let mut html = html.to_string();
    if !html.contains("cid:") {
        return html;
    }
    for part in message.parts() {
        let Some(cid) = part.content_id() else { continue };
        let cid = cid.trim_matches(|c| c == '<' || c == '>');
        let needle = format!("cid:{cid}");
        if html.contains(&needle) {
            let data = format!("data:{};base64,{}", mime_of(&part), STANDARD.encode(part.decoded()));
            html = html.replace(&needle, &data);
        }
    }
    html
}

fn is_remote(value: &str) -> bool {
    let v = value.trim_start().to_ascii_lowercase();
    v.starts_with("http:") || v.starts_with("https:") || v.starts_with("//")
}

pub fn sanitize_html(html: &str, block_remote: bool) -> (String, bool) {
    let blocked = Arc::new(AtomicBool::new(false));
    let mut html = html.to_string();
    if block_remote && html.to_ascii_lowercase().contains("url(") {
        // Remote CSS backgrounds are tracking pixels as much as images are.
        let lower = html.to_ascii_lowercase();
        let mut out = String::with_capacity(html.len());
        let mut last = 0;
        for (i, _) in lower.match_indices("url(") {
            let rest = lower[i + 4..].trim_start_matches(['"', '\'', ' ']);
            if is_remote(rest) {
                out.push_str(&html[last..i]);
                out.push_str("blocked(");
                last = i + 4;
                blocked.store(true, Ordering::Relaxed);
            }
        }
        out.push_str(&html[last..]);
        html = out;
    }

    let flag = blocked.clone();
    let mut builder = ammonia::Builder::default();
    builder
        .add_tags(&["style", "center", "font", "span", "div", "table", "tbody", "thead", "tfoot", "tr", "td", "th"])
        .rm_clean_content_tags(&["style"])
        .add_generic_attributes(&[
            "style", "class", "width", "height", "align", "valign", "bgcolor", "border", "cellpadding", "cellspacing",
            "color", "dir", "background",
        ])
        .add_tag_attributes("font", &["face", "size", "color"])
        .add_tag_attributes("img", &["src", "alt", "width", "height"])
        .url_schemes(HashSet::from(["http", "https", "mailto", "tel", "data"]))
        .link_rel(Some("noopener noreferrer"))
        .strip_comments(true)
        .attribute_filter(move |element, attribute, value| {
            if block_remote {
                let remote_media = (element == "img" && (attribute == "src" || attribute == "srcset"))
                    || attribute == "background";
                if remote_media && is_remote(value) {
                    flag.store(true, Ordering::Relaxed);
                    return None;
                }
            }
            Some(value.into())
        });
    let clean = builder.clean(&html).to_string();
    (clean, blocked.load(Ordering::Relaxed))
}

pub fn render(message: &Message<'_>, block_remote: bool) -> Rendered {
    let text = message.body_text(0).map(|t| t.to_string());
    let (html, remote_blocked) = if has_real_html(message) {
        let raw_html = message.body_html(0).map(|h| h.to_string()).unwrap_or_default();
        let with_images = inline_cid_images(message, &raw_html);
        let (clean, blocked) = sanitize_html(&with_images, block_remote);
        (Some(clean), blocked)
    } else {
        (None, false)
    };
    Rendered { html, text, attachments: attachment_list(message), remote_blocked }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_scripts_and_blocks_remote_images() {
        let (html, blocked) = sanitize_html(
            r#"<p onclick="x()">Hi</p><script>alert(1)</script><img src="https://t.example/p.gif"><img src="data:image/png;base64,AA==">"#,
            true,
        );
        assert!(!html.contains("script"));
        assert!(!html.contains("onclick"));
        assert!(!html.contains("t.example"));
        assert!(html.contains("data:image/png"));
        assert!(blocked);
    }

    #[test]
    fn keeps_remote_images_when_allowed() {
        let (html, blocked) = sanitize_html(r#"<img src="https://t.example/p.gif">"#, false);
        assert!(html.contains("t.example"));
        assert!(!blocked);
    }

    #[test]
    fn blocks_remote_css_backgrounds() {
        let (html, blocked) = sanitize_html(r#"<div style="background: url('https://t.example/x.png')">x</div>"#, true);
        assert!(!html.contains("url('https"));
        assert!(blocked);
    }
}
