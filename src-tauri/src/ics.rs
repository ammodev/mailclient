//! A small iCalendar (RFC 5545) reader for subscribed feeds: VEVENTs with their times (UTC, floating, TZID or
//! all-day), RRULE recurrences (expanded with the `rrule` crate), EXDATEs and RECURRENCE-ID overrides.
//! Everything else in a feed (VTODO, VALARM, VTIMEZONE, …) is skipped; TZIDs are resolved by IANA name.

use std::collections::{HashMap, HashSet};
use std::str::FromStr;

use chrono::{DateTime, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use rrule::{RRule, Tz, Unvalidated};
use serde::Serialize;

/// Upper bound of occurrences one recurring event produces per query.
const MAX_OCCURRENCES: u16 = 1000;

#[derive(Debug, Clone)]
struct Property {
    name: String,
    params: Vec<(String, String)>,
    value: String,
}

impl Property {
    fn param(&self, name: &str) -> Option<&str> {
        self.params.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// A point in time as the feed wrote it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum When {
    Date(NaiveDate),
    Floating(NaiveDateTime),
    Utc(DateTime<Utc>),
    Zoned(NaiveDateTime, chrono_tz::Tz),
}

fn local_instant(naive: NaiveDateTime) -> DateTime<Utc> {
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|| Utc.from_utc_datetime(&naive))
}

impl When {
    fn instant(&self) -> DateTime<Utc> {
        match *self {
            When::Date(d) => local_instant(d.and_time(NaiveTime::MIN)),
            When::Floating(n) => local_instant(n),
            When::Utc(u) => u,
            When::Zoned(n, tz) => tz
                .from_local_datetime(&n)
                .earliest()
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|| local_instant(n)),
        }
    }

    fn is_date(&self) -> bool {
        matches!(self, When::Date(_))
    }

    /// The start as the recurrence engine wants it: in the event's own zone, so "every Monday 9:00" stays 9:00
    /// across daylight-saving changes.
    fn rrule_start(&self) -> Option<DateTime<Tz>> {
        match *self {
            When::Date(d) => Tz::LOCAL.from_local_datetime(&d.and_time(NaiveTime::MIN)).earliest(),
            When::Floating(n) => Tz::LOCAL.from_local_datetime(&n).earliest(),
            When::Utc(u) => Some(u.with_timezone(&Tz::UTC)),
            When::Zoned(n, tz) => Tz::Tz(tz).from_local_datetime(&n).earliest(),
        }
    }

    /// The key an EXDATE or RECURRENCE-ID matches an occurrence by.
    fn key(&self) -> i64 {
        match self {
            When::Date(d) => d.and_time(NaiveTime::MIN).and_utc().timestamp(),
            other => other.instant().timestamp(),
        }
    }
}

#[derive(Debug, Clone)]
struct Event {
    uid: String,
    summary: String,
    location: String,
    description: String,
    url: String,
    cancelled: bool,
    start: When,
    end: Option<When>,
    duration: Option<Duration>,
    rrule: Option<String>,
    exdates: Vec<When>,
    recurrence_id: Option<When>,
}

impl Event {
    fn length(&self) -> Duration {
        if let Some(end) = self.end {
            let length = match (self.start, end) {
                (When::Date(a), When::Date(b)) => Duration::days((b - a).num_days()),
                (a, b) => b.instant() - a.instant(),
            };
            return length.max(Duration::zero());
        }
        if let Some(duration) = self.duration {
            return duration.max(Duration::zero());
        }
        if self.start.is_date() { Duration::days(1) } else { Duration::zero() }
    }
}

/// A parsed feed, kept in memory and expanded per query.
#[derive(Debug, Default)]
pub struct Calendar {
    pub name: Option<String>,
    events: Vec<Event>,
}

/// One occurrence as the frontend shows it. Timed events carry RFC 3339 UTC instants; all-day events carry
/// `YYYY-MM-DD` dates with an exclusive end.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Occurrence {
    pub id: String,
    pub calendar_id: String,
    pub title: String,
    pub location: String,
    pub description: String,
    pub url: String,
    pub all_day: bool,
    pub start: String,
    pub end: String,
}

// ---- reading ----

/// Joins folded lines (a line starting with a space or tab continues the previous one).
fn unfold(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if let Some(rest) = line.strip_prefix([' ', '\t'])
            && let Some(last) = lines.last_mut()
        {
            last.push_str(rest);
            continue;
        }
        if !line.is_empty() {
            lines.push(line.to_string());
        }
    }
    lines
}

/// Splits at `sep` outside double quotes.
fn split_unquoted(text: &str, sep: char) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut quoted = false;
    let mut start = 0;
    for (i, c) in text.char_indices() {
        match c {
            '"' => quoted = !quoted,
            c if c == sep && !quoted => {
                parts.push(&text[start..i]);
                start = i + c.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

fn parse_line(line: &str) -> Option<Property> {
    let mut quoted = false;
    let colon = line.char_indices().find_map(|(i, c)| match c {
        '"' => {
            quoted = !quoted;
            None
        }
        ':' if !quoted => Some(i),
        _ => None,
    })?;
    let (head, value) = (&line[..colon], &line[colon + 1..]);
    let mut parts = split_unquoted(head, ';').into_iter();
    let name = parts.next()?.trim().to_ascii_uppercase();
    let params = parts
        .filter_map(|p| p.split_once('='))
        .map(|(k, v)| (k.trim().to_ascii_uppercase(), v.trim().trim_matches('"').to_string()))
        .collect();
    Some(Property { name, params, value: value.to_string() })
}

fn unescape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n' | 'N') => out.push('\n'),
            Some(other) => out.push(other),
            None => out.push('\\'),
        }
    }
    out
}

/// Outlook and Exchange write Windows zone names; map the common ones, everything else falls back to local time.
fn windows_zone(name: &str) -> Option<chrono_tz::Tz> {
    let iana = match name {
        "W. Europe Standard Time" => "Europe/Berlin",
        "Central Europe Standard Time" => "Europe/Budapest",
        "Central European Standard Time" => "Europe/Warsaw",
        "Romance Standard Time" => "Europe/Paris",
        "GMT Standard Time" => "Europe/London",
        "E. Europe Standard Time" => "Europe/Chisinau",
        "FLE Standard Time" => "Europe/Kiev",
        "UTC" | "Coordinated Universal Time" => "UTC",
        "Eastern Standard Time" => "America/New_York",
        "Central Standard Time" => "America/Chicago",
        "Mountain Standard Time" => "America/Denver",
        "Pacific Standard Time" => "America/Los_Angeles",
        _ => return None,
    };
    iana.parse().ok()
}

fn zone(tzid: &str) -> Option<chrono_tz::Tz> {
    let name = tzid.trim().trim_start_matches('/');
    chrono_tz::Tz::from_str(name).ok().or_else(|| windows_zone(name))
}

fn parse_value(value: &str, date_only: bool, tzid: Option<&str>) -> Option<When> {
    let value = value.trim();
    if date_only || value.len() == 8 {
        return NaiveDate::parse_from_str(value, "%Y%m%d").ok().map(When::Date);
    }
    if let Some(utc) = value.strip_suffix('Z') {
        let naive = NaiveDateTime::parse_from_str(utc, "%Y%m%dT%H%M%S").ok()?;
        return Some(When::Utc(naive.and_utc()));
    }
    let naive = NaiveDateTime::parse_from_str(value, "%Y%m%dT%H%M%S").ok()?;
    Some(match tzid.and_then(zone) {
        Some(tz) => When::Zoned(naive, tz),
        None => When::Floating(naive),
    })
}

fn parse_when(p: &Property) -> Vec<When> {
    let date_only = p.param("VALUE").is_some_and(|v| v.eq_ignore_ascii_case("DATE"));
    p.value
        .split(',')
        .filter_map(|v| parse_value(v, date_only, p.param("TZID")))
        .collect()
}

/// RFC 5545 durations like `PT1H30M`, `P1D`, `P2W`, `-PT15M`.
fn parse_duration(value: &str) -> Option<Duration> {
    let value = value.trim();
    let (negative, rest) = match value.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, value.strip_prefix('+').unwrap_or(value)),
    };
    let rest = rest.strip_prefix('P')?;
    let mut total = Duration::zero();
    let mut number = String::new();
    for c in rest.chars() {
        match c {
            '0'..='9' => number.push(c),
            'T' => {}
            unit => {
                let n: i64 = number.parse().ok()?;
                number.clear();
                total += match unit {
                    'W' => Duration::weeks(n),
                    'D' => Duration::days(n),
                    'H' => Duration::hours(n),
                    'M' => Duration::minutes(n),
                    'S' => Duration::seconds(n),
                    _ => return None,
                };
            }
        }
    }
    Some(if negative { -total } else { total })
}

fn build_event(props: &[Property]) -> Option<Event> {
    let get = |name: &str| props.iter().find(|p| p.name == name);
    let text = |name: &str| get(name).map(|p| unescape(&p.value)).unwrap_or_default();
    let start = get("DTSTART").and_then(|p| parse_when(p).into_iter().next())?;
    Some(Event {
        uid: text("UID"),
        summary: text("SUMMARY"),
        location: text("LOCATION"),
        description: text("DESCRIPTION"),
        url: text("URL"),
        cancelled: get("STATUS").is_some_and(|p| p.value.trim().eq_ignore_ascii_case("CANCELLED")),
        start,
        end: get("DTEND").and_then(|p| parse_when(p).into_iter().next()),
        duration: get("DURATION").and_then(|p| parse_duration(&p.value)),
        rrule: get("RRULE").map(|p| p.value.trim().to_string()),
        exdates: props.iter().filter(|p| p.name == "EXDATE").flat_map(parse_when).collect(),
        recurrence_id: get("RECURRENCE-ID").and_then(|p| parse_when(p).into_iter().next()),
    })
}

/// Reads a feed. Fails only when the text is not an iCalendar at all.
pub fn parse(text: &str) -> Result<Calendar, String> {
    let text = text.trim_start_matches('\u{feff}');
    if !text.trim_start().to_ascii_uppercase().starts_with("BEGIN:VCALENDAR") {
        return Err("Die Adresse liefert keinen iCalendar-Feed (BEGIN:VCALENDAR fehlt).".into());
    }
    let mut calendar = Calendar::default();
    // Component stack; properties only count directly inside a VEVENT.
    let mut stack: Vec<String> = Vec::new();
    let mut current: Vec<Property> = Vec::new();
    for line in unfold(text) {
        let Some(prop) = parse_line(&line) else { continue };
        match prop.name.as_str() {
            "BEGIN" => {
                let component = prop.value.trim().to_ascii_uppercase();
                if component == "VEVENT" {
                    current.clear();
                }
                stack.push(component);
            }
            "END" => {
                if stack.pop().as_deref() == Some("VEVENT")
                    && let Some(event) = build_event(&current)
                {
                    calendar.events.push(event);
                }
            }
            "X-WR-CALNAME" if stack.len() == 1 => calendar.name = Some(unescape(&prop.value)).filter(|n| !n.trim().is_empty()),
            _ if stack.last().map(String::as_str) == Some("VEVENT") => current.push(prop),
            _ => {}
        }
    }
    Ok(calendar)
}

// ---- expanding ----

fn occurrence(calendar_id: &str, event: &Event, start: When, length: Duration) -> Occurrence {
    let (all_day, start_text, end_text) = match start {
        When::Date(d) => {
            let days = length.num_days().max(1);
            (true, d.format("%Y-%m-%d").to_string(), (d + Duration::days(days)).format("%Y-%m-%d").to_string())
        }
        other => {
            let s = other.instant();
            (false, s.to_rfc3339(), (s + length).to_rfc3339())
        }
    };
    Occurrence {
        id: format!("{calendar_id}/{}/{start_text}", event.uid),
        calendar_id: calendar_id.to_string(),
        title: event.summary.clone(),
        location: event.location.clone(),
        description: event.description.clone(),
        url: event.url.clone(),
        all_day,
        start: start_text,
        end: end_text,
    }
}

fn overlaps(start: When, length: Duration, from: DateTime<Utc>, to: DateTime<Utc>) -> bool {
    let s = start.instant();
    let e = s + length;
    s < to && (e > from || (length.is_zero() && s >= from))
}

/// Splits an RRULE value into the rule without UNTIL and the UNTIL value, which is re-applied in UTC because
/// the `rrule` crate is strict about the zone UNTIL is written in.
fn split_until(rule: &str) -> (String, Option<&str>) {
    let mut until = None;
    let rest: Vec<&str> = rule
        .split(';')
        .filter(|part| match part.split_once('=') {
            Some((k, v)) if k.eq_ignore_ascii_case("UNTIL") => {
                until = Some(v);
                false
            }
            _ => !part.is_empty(),
        })
        .collect();
    (rest.join(";"), until)
}

/// The starts of a recurring event within the window, as the event's own kind of time.
fn expand(event: &Event, rule: &str, from: DateTime<Utc>, to: DateTime<Utc>) -> Option<Vec<When>> {
    let dt_start = event.start.rrule_start()?;
    let (rule, until) = split_until(rule);
    let mut parsed: RRule<Unvalidated> = rule.parse().ok()?;
    if let Some(until) = until {
        let until = parse_value(until, false, None)?;
        let until = match until {
            // A date-only UNTIL includes that whole day.
            When::Date(d) => local_instant(d.and_time(NaiveTime::MIN)) + Duration::days(1) - Duration::seconds(1),
            other => other.instant(),
        };
        parsed = parsed.until(until.with_timezone(&Tz::UTC));
    }
    let length = event.length();
    let set = parsed
        .build(dt_start)
        .ok()?
        .after((from - length - Duration::seconds(1)).with_timezone(&Tz::UTC))
        .before(to.with_timezone(&Tz::UTC));
    let starts = set.all(MAX_OCCURRENCES).dates;
    Some(
        starts
            .into_iter()
            .map(|d| match event.start {
                When::Date(_) => When::Date(d.date_naive()),
                When::Floating(_) => When::Floating(d.naive_local()),
                When::Utc(_) => When::Utc(d.with_timezone(&Utc)),
                When::Zoned(_, tz) => When::Zoned(d.with_timezone(&tz).naive_local(), tz),
            })
            .collect(),
    )
}

impl Calendar {
    #[cfg(test)]
    pub fn event_count(&self) -> usize {
        self.events.len()
    }

    /// Every occurrence overlapping `[from, to)`, sorted by start.
    pub fn occurrences(&self, calendar_id: &str, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<Occurrence> {
        // Instances replaced by a RECURRENCE-ID override, per UID.
        let mut overridden: HashMap<&str, HashSet<i64>> = HashMap::new();
        for event in &self.events {
            if let Some(id) = event.recurrence_id {
                overridden.entry(event.uid.as_str()).or_default().insert(id.key());
            }
        }

        let mut out = Vec::new();
        for event in &self.events {
            if event.cancelled {
                continue;
            }
            let length = event.length();
            let rule = event.rrule.as_deref().filter(|_| event.recurrence_id.is_none());
            let Some(rule) = rule else {
                if overlaps(event.start, length, from, to) {
                    out.push(occurrence(calendar_id, event, event.start, length));
                }
                continue;
            };
            let skip: HashSet<i64> = event
                .exdates
                .iter()
                .map(When::key)
                .chain(overridden.get(event.uid.as_str()).into_iter().flatten().copied())
                .collect();
            // A rule the engine cannot read still shows its first occurrence.
            let starts = expand(event, rule, from, to).unwrap_or_else(|| vec![event.start]);
            for start in starts {
                if !skip.contains(&start.key()) && overlaps(start, length, from, to) {
                    out.push(occurrence(calendar_id, event, start, length));
                }
            }
        }
        out.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.title.cmp(&b.title)));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(from: &str, to: &str) -> (DateTime<Utc>, DateTime<Utc>) {
        (from.parse().unwrap(), to.parse().unwrap())
    }

    const FEED: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Dienst\\, Plan\r\n\
BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n\
BEGIN:VEVENT\r\nUID:a@x\r\nDTSTART:20261014T191500\r\nDTEND:20261015T073000\r\nSUMMARY:ATW 19-1\r\n\
DESCRIPTION:ATWN\\nMit: Forster\\, Simon\r\nLOCATION:Wache 18\r\nBEGIN:VALARM\r\nDESCRIPTION:Alarm\r\nEND:VALARM\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:b@x\r\nDTSTART;TZID=Europe/Berlin:20261005T090000\r\nDURATION:PT1H\r\n\
RRULE:FREQ=WEEKLY;UNTIL=20261102T070000Z\r\nEXDATE;TZID=Europe/Berlin:20261012T090000\r\nSUMMARY:Weekly\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:b@x\r\nRECURRENCE-ID;TZID=Europe/Berlin:20261019T090000\r\nDTSTART;TZID=Europe/Berlin:20261019T110000\r\n\
DTEND;TZID=Europe/Berlin:20261019T120000\r\nSUMMARY:Weekly (moved)\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:c@x\r\nDTSTART;VALUE=DATE:20261024\r\nDTEND;VALUE=DATE:20261026\r\nSUMMARY:Wochen\r\n\
\x20ende\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:d@x\r\nDTSTART:20261020T100000Z\r\nSTATUS:CANCELLED\r\nSUMMARY:Gone\r\nEND:VEVENT\r\n\
END:VCALENDAR\r\n";

    #[test]
    fn reads_names_text_and_folding() {
        let cal = parse(FEED).unwrap();
        assert_eq!(cal.name.as_deref(), Some("Dienst, Plan"));
        assert_eq!(cal.event_count(), 5);
        let (from, to) = window("2026-10-24T00:00:00Z", "2026-10-25T00:00:00Z");
        let all = cal.occurrences("k", from, to);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].title, "Wochenende");
        assert!(all[0].all_day);
        assert_eq!((all[0].start.as_str(), all[0].end.as_str()), ("2026-10-24", "2026-10-26"));
    }

    #[test]
    fn floating_overnight_event_overlaps_both_days() {
        let cal = parse(FEED).unwrap();
        let (from, to) = window("2026-10-15T00:00:00Z", "2026-10-15T23:00:00Z");
        let hits = cal.occurrences("k", from, to);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].description, "ATWN\nMit: Forster, Simon");
        assert_eq!(hits[0].location, "Wache 18");
    }

    #[test]
    fn expands_rules_with_exdate_override_and_until() {
        let cal = parse(FEED).unwrap();
        let (from, to) = window("2026-10-01T00:00:00Z", "2026-12-01T00:00:00Z");
        let weekly: Vec<_> = cal.occurrences("k", from, to).into_iter().filter(|o| o.title.starts_with("Weekly")).collect();
        // 5 Oct, (12 Oct excluded), 19 Oct moved to 11:00, 26 Oct; UNTIL ends before 2 Nov 09:00 Berlin.
        let starts: Vec<_> = weekly.iter().map(|o| (o.title.as_str(), o.start.as_str())).collect();
        assert_eq!(
            starts,
            vec![
                ("Weekly", "2026-10-05T07:00:00+00:00"),
                ("Weekly (moved)", "2026-10-19T09:00:00+00:00"),
                ("Weekly", "2026-10-26T08:00:00+00:00"),
            ]
        );
        assert_eq!(weekly[0].end, "2026-10-05T08:00:00+00:00");
    }

    #[test]
    fn skips_cancelled_and_rejects_non_calendars() {
        let cal = parse(FEED).unwrap();
        let (from, to) = window("2026-10-20T00:00:00Z", "2026-10-21T00:00:00Z");
        assert!(cal.occurrences("k", from, to).iter().all(|o| o.title != "Gone"));
        assert!(parse("<html>nope</html>").is_err());
    }

    /// `ICS_SAMPLE=path cargo test --lib ics -- --ignored --nocapture` runs a real feed through the reader.
    #[test]
    #[ignore]
    fn sample_feed() {
        let path = std::env::var("ICS_SAMPLE").expect("ICS_SAMPLE");
        let cal = parse(&std::fs::read_to_string(path).unwrap()).unwrap();
        let (from, to) = window("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z");
        let all = cal.occurrences("k", from, to);
        println!("{:?}: {} events, {} occurrences", cal.name, cal.event_count(), all.len());
        for o in all.iter().take(3) {
            println!("{} – {} {}", o.start, o.end, o.title);
        }
        assert_eq!(all.len(), cal.event_count());
    }

    #[test]
    fn durations() {
        assert_eq!(parse_duration("PT1H30M"), Some(Duration::minutes(90)));
        assert_eq!(parse_duration("P1W"), Some(Duration::weeks(1)));
        assert_eq!(parse_duration("-PT15M"), Some(Duration::minutes(-15)));
        assert_eq!(parse_duration("P1DT2H"), Some(Duration::hours(26)));
    }
}
