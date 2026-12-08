/**
 * Browser preview only (`pnpm dev` opened outside Tauri): fakes the Rust commands with sample data, so the UI can be
 * looked at and clicked through without real accounts. Never part of the desktop app.
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Account, Folder, MessageDetail, MessageSummary } from "@/lib/api";

const now = Math.floor(Date.now() / 1000);

const accounts: Account[] = [
  {
    id: "a1", name: "Max Mustermann", email: "max.mustermann@gmail.com", kind: "gmail",
    imapHost: "imap.gmail.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecurity: "tls",
    username: "max.mustermann@gmail.com", color: "#58a6dc", signature: "Viele Grüße\nMax", sort: 0,
  },
  {
    id: "a2", name: "Max (Arbeit)", email: "max@beispiel-firma.de", kind: "imap",
    imapHost: "ssl0.ovh.net", imapPort: 993, imapSecurity: "tls", smtpHost: "ssl0.ovh.net", smtpPort: 465, smtpSecurity: "tls",
    username: "max@beispiel-firma.de", color: "#4cbb7f", signature: "", sort: 1,
  },
];

let id = 0;
const folder = (accountId: string, path: string, name: string, role: Folder["role"], unread = 0, total = 0, selectable = true, delimiter = "/"): Folder => ({
  id: ++id, accountId, path, name, delimiter, role, selectable, unread, total,
});
const folders: Folder[] = [
  folder("a1", "INBOX", "INBOX", "inbox", 3, 120),
  folder("a1", "[Gmail]", "[Gmail]", null, 0, 0, false),
  folder("a1", "[Gmail]/Gesendet", "Gesendet", "sent"),
  folder("a1", "[Gmail]/Entwürfe", "Entwürfe", "drafts"),
  folder("a1", "[Gmail]/Alle Nachrichten", "Alle Nachrichten", "all"),
  folder("a1", "[Gmail]/Spam", "Spam", "junk"),
  folder("a1", "[Gmail]/Papierkorb", "Papierkorb", "trash"),
  folder("a1", "Rechnungen", "Rechnungen", null, 1),
  folder("a2", "INBOX", "INBOX", "inbox", 2, 45, true, "."),
  folder("a2", "INBOX.Sent", "Sent", "sent", 0, 0, true, "."),
  folder("a2", "INBOX.Trash", "Trash", "trash", 0, 0, true, "."),
  folder("a2", "INBOX.Projekte", "Projekte", null, 0, 0, true, "."),
  folder("a2", "INBOX.Projekte.Surf", "Surf", null, 0, 0, true, "."),
];

const samples: [string, string, string, string, string, number, boolean, boolean, boolean][] = [
  ["a1", "GitHub", "noreply@github.com", "[SLNE-Development/surf-mail] Release v0.1.0 veröffentlicht", "Ein neues Release wurde für das Repository erstellt. Schau dir die Änderungen an …", 0.2, false, false, false],
  ["a2", "Lisa Schneider", "lisa@beispiel-firma.de", "Abstimmung zum Sprint-Review am Donnerstag", "Hi Max, können wir das Review auf 14 Uhr verschieben? Ich hab vorher noch einen Termin mit dem Kunden …", 1.5, false, true, true],
  ["a1", "OVH", "noreply@ovh.com", "Ihre Rechnung FR12345678 ist verfügbar", "Sehr geehrter Kunde, Ihre Rechnung für den Monat Dezember steht im Kundencenter bereit.", 5, false, false, true],
  ["a2", "Jonas Weber", "jonas.weber@beispiel-firma.de", "Re: Deployment der neuen Version", "Läuft jetzt auf Staging. Die Migration hat ca. 3 Minuten gedauert, keine Fehler im Log.", 26, true, false, false],
  ["a1", "Deutsche Bahn", "buchungsbestaetigung@bahn.de", "Ihre Buchungsbestätigung (Auftrag 123456789)", "Vielen Dank für Ihre Buchung. Ihr Ticket finden Sie im Anhang dieser E-Mail.", 50, true, false, true],
  ["a1", "Anna Klein", "anna.klein@gmail.com", "Fotos vom Wochenende 📸", "Hey! Hier sind endlich die Fotos vom Ausflug, die mit dem Sonnenuntergang sind echt gut geworden.", 75, true, true, false],
  ["a2", "Jira", "jira@beispiel-firma.atlassian.net", "[JIRA] SURF-142: Login schlägt bei Sonderzeichen fehl", "Lisa Schneider hat das Ticket SURF-142 dir zugewiesen. Priorität: Hoch", 100, true, false, false],
  ["a1", "Spotify", "no-reply@spotify.com", "Dein Jahresrückblick 2026 ist da", "Entdecke deine meistgehörten Songs, Künstler und Genres des Jahres.", 200, true, false, false],
];

const messages: MessageSummary[] = samples.map(([accountId, fromName, fromEmail, subject, snippet, hoursAgo, seen, flagged, att], i) => ({
  id: i + 1,
  accountId,
  folderId: folders.find((f) => f.accountId === accountId && f.role === "inbox")!.id,
  uid: 100 - i,
  subject,
  fromName,
  fromEmail,
  to: [{ name: null, email: accounts.find((a) => a.id === accountId)!.email }],
  date: now - Math.round(hoursAgo * 3600),
  seen,
  flagged,
  answered: i === 3,
  hasAttachments: att,
  snippet,
}));

function detail(m: MessageSummary): MessageDetail {
  const html =
    m.id === 1 || m.id === 3
      ? `<div style="max-width:600px;margin:0 auto;font-family:Arial,sans-serif"><h2 style="color:#24292f">${m.subject}</h2><p>${m.snippet}</p><p><a href="https://github.com">Auf GitHub ansehen</a></p><table style="width:100%;border-collapse:collapse;margin-top:16px"><tr><td style="border:1px solid #d0d7de;padding:8px">Version</td><td style="border:1px solid #d0d7de;padding:8px">v0.1.0</td></tr><tr><td style="border:1px solid #d0d7de;padding:8px">Datum</td><td style="border:1px solid #d0d7de;padding:8px">08.12.2026</td></tr></table></div>`
      : null;
  return {
    summary: { ...m, seen: true },
    messageId: `<${m.id}@example.com>`,
    references: [],
    replyTo: [],
    to: m.to,
    cc: m.id === 2 ? [{ name: "Jonas Weber", email: "jonas.weber@beispiel-firma.de" }] : [],
    html,
    text: `${m.snippet}\n\nMehr Infos unter https://example.com/info\n\nBeste Grüße\n${m.fromName}`,
    attachments: m.hasAttachments ? [{ index: 0, filename: "Rechnung-Dezember.pdf", mime: "application/pdf", size: 184_320 }] : [],
    remoteContentBlocked: m.id === 1,
  };
}

export function installMock() {
  mockWindows("main");
  mockIPC(
    (cmd, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      switch (cmd) {
        case "get_settings":
          return { googleClientId: "123.apps.googleusercontent.com" };
        case "list_accounts":
          return accounts;
        case "list_folders":
          return folders;
        case "list_messages": {
          const view = args.view as { kind: string; folderId?: number; which?: string };
          let list = messages;
          if (view.kind === "folder") list = messages.filter((m) => m.folderId === view.folderId);
          else if (view.which === "unread") list = messages.filter((m) => !m.seen);
          else if (view.which === "flagged") list = messages.filter((m) => m.flagged);
          return [...list].sort((a, b) => b.date - a.date).slice(args.offset as number, (args.offset as number) + (args.limit as number));
        }
        case "search_messages": {
          const q = String(args.query).toLowerCase();
          return messages.filter((m) => `${m.subject} ${m.fromName} ${m.snippet}`.toLowerCase().includes(q));
        }
        case "get_message":
          return detail(messages.find((m) => m.id === args.id)!);
        case "plugin:app|version":
          return "0.1.0";
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}
