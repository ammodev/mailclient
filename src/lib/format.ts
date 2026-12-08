import type { Addr, FolderRole } from "./api";

const timeFormat = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
const weekdayFormat = new Intl.DateTimeFormat("de-DE", { weekday: "short" });
const dayFormat = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" });
const yearFormat = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const fullFormat = new Intl.DateTimeFormat("de-DE", { dateStyle: "full", timeStyle: "short" });

/** Short date for the message list: time today, weekday this week, date otherwise. */
export function listDate(unixSeconds: number): string {
  if (!unixSeconds) return "";
  const date = new Date(unixSeconds * 1000);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= startOfToday) return timeFormat.format(date);
  if (date.getTime() >= startOfToday - 6 * 86_400_000) return weekdayFormat.format(date);
  if (date.getFullYear() === now.getFullYear()) return dayFormat.format(date);
  return yearFormat.format(date);
}

export function fullDate(unixSeconds: number): string {
  return unixSeconds ? fullFormat.format(new Date(unixSeconds * 1000)) : "";
}

export function addrLabel(addr: Addr): string {
  return addr.name ? `${addr.name} <${addr.email}>` : addr.email;
}

export function addrShort(addr: Addr): string {
  return addr.name || addr.email;
}

export function initials(nameOrEmail: string): string {
  const clean = nameOrEmail.replace(/<.*>/, "").replace(/["']/g, "").trim();
  const parts = clean.split(/[\s.@_-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

export const ROLE_LABELS: Record<FolderRole, string> = {
  inbox: "Posteingang",
  sent: "Gesendet",
  drafts: "Entwürfe",
  trash: "Papierkorb",
  junk: "Spam",
  archive: "Archiv",
  all: "Alle Nachrichten",
  flagged: "Markiert",
  important: "Wichtig",
};

/** Folder order inside an account: special folders first, in this order. */
export const ROLE_ORDER: FolderRole[] = ["inbox", "flagged", "important", "drafts", "sent", "archive", "all", "junk", "trash"];

/** Account colours to pick from. */
export const ACCOUNT_COLORS = ["#58a6dc", "#4cbb7f", "#e0a83a", "#e5675e", "#b48ef2", "#4cc2b0", "#dc8c55", "#e75c70"];

/** Splits a comma/semicolon separated recipient field. */
export function splitRecipients(value: string): string[] {
  return value
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Prefixes a subject with `Re:`/`Fwd:` once. */
export function prefixSubject(prefix: "Re" | "Fwd", subject: string): string {
  const pattern = prefix === "Re" ? /^(re|aw|antw)\s*:/i : /^(fwd?|wg)\s*:/i;
  return pattern.test(subject.trim()) ? subject : `${prefix}: ${subject}`;
}
