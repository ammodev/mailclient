/** Typed wrappers around the Rust commands. */
import { invoke } from "@tauri-apps/api/core";

export type AccountKind = "gmail" | "imap";
export type Security = "tls" | "starttls";

export interface Account {
  id: string;
  name: string;
  email: string;
  kind: AccountKind;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  username: string;
  color: string;
  signature: string;
  sort: number;
  /** Desktop notifications for new mail in this account's inbox. */
  notify: boolean;
}

export interface ImapAccountInput {
  id?: string;
  name: string;
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  username: string;
  color: string;
  signature: string;
}

export type FolderRole = "inbox" | "sent" | "drafts" | "trash" | "junk" | "archive" | "all" | "flagged" | "important";

export interface Folder {
  id: number;
  accountId: string;
  path: string;
  name: string;
  delimiter: string | null;
  role: FolderRole | null;
  selectable: boolean;
  unread: number;
  total: number;
}

export interface Addr {
  name: string | null;
  email: string;
}

export interface MessageSummary {
  id: number;
  accountId: string;
  folderId: number;
  uid: number;
  subject: string;
  fromName: string;
  fromEmail: string;
  to: Addr[];
  date: number;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
  snippet: string;
}

export interface Attachment {
  index: number;
  filename: string;
  mime: string;
  size: number;
}

export interface MessageDetail {
  summary: MessageSummary;
  messageId: string | null;
  references: string[];
  replyTo: Addr[];
  to: Addr[];
  cc: Addr[];
  html: string | null;
  text: string | null;
  attachments: Attachment[];
  remoteContentBlocked: boolean;
}

export type UnifiedView = "inbox" | "unread" | "flagged";

export type MessageView = { kind: "folder"; folderId: number } | { kind: "unified"; which: UnifiedView };

export interface Draft {
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  attachments: string[];
  inReplyTo: string | null;
  references: string[];
  replyToMessage: number | null;
}

export interface SyncStatus {
  accountId: string;
  state: "syncing" | "idle" | "error";
  error: string | null;
}

export type Flag = "seen" | "flagged" | "answered";

export const api = {
  getSettings: () => invoke<Record<string, string>>("get_settings"),
  setSetting: (key: string, value: string) => invoke<void>("set_setting", { key, value }),

  listAccounts: () => invoke<Account[]>("list_accounts"),
  saveImapAccount: (input: ImapAccountInput, password: string | null) =>
    invoke<Account>("save_imap_account", { input, password }),
  addGoogleAccount: (color: string) => invoke<Account>("add_google_account", { color }),
  updateAccount: (id: string, patch: { name: string; color: string; signature: string }) =>
    invoke<void>("update_account", { id, patch }),
  deleteAccount: (id: string) => invoke<void>("delete_account", { id }),
  reorderAccounts: (ids: string[]) => invoke<void>("reorder_accounts", { ids }),
  setAccountNotify: (id: string, notify: boolean) => invoke<void>("set_account_notify", { id, notify }),

  listFolders: () => invoke<Folder[]>("list_folders"),
  listMessages: (view: MessageView, offset: number, limit: number) =>
    invoke<MessageSummary[]>("list_messages", { view, offset, limit }),
  searchMessages: (query: string) => invoke<MessageSummary[]>("search_messages", { query }),
  getMessage: (id: number, allowRemote: boolean) => invoke<MessageDetail>("get_message", { id, allowRemote }),

  setFlag: (ids: number[], flag: Flag, value: boolean) => invoke<void>("set_flag", { ids, flag, value }),
  moveMessages: (ids: number[], folderId: number) => invoke<void>("move_messages", { ids, folderId }),
  deleteMessages: (ids: number[]) => invoke<void>("delete_messages", { ids }),
  archiveMessages: (ids: number[]) => invoke<void>("archive_messages", { ids }),

  syncNow: (accountId: string | null = null) => invoke<void>("sync_now", { accountId }),
  syncFolder: (folderId: number) => invoke<void>("sync_folder", { folderId }),
  loadOlder: (folderId: number) => invoke<number>("load_older", { folderId }),

  sendMessage: (draft: Draft) => invoke<void>("send_message", { draft }),
  saveAttachment: (id: number, index: number, path: string) => invoke<void>("save_attachment", { id, index, path }),
  openAttachment: (id: number, index: number) => invoke<void>("open_attachment", { id, index }),
  attachmentFiles: (id: number, count: number) => invoke<string[]>("attachment_files", { id, count }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),

  listCalendars: () => invoke<CalendarSub[]>("list_calendars"),
  addCalendar: (url: string, name: string, color: string) => invoke<CalendarSub>("add_calendar", { url, name, color }),
  updateCalendar: (id: string, patch: CalendarPatch) => invoke<void>("update_calendar", { id, patch }),
  deleteCalendar: (id: string) => invoke<void>("delete_calendar", { id }),
  refreshCalendars: (id: string | null = null) => invoke<void>("refresh_calendars", { id }),
  calendarEvents: (from: Date, to: Date) =>
    invoke<CalendarEvent[]>("calendar_events", { from: from.toISOString(), to: to.toISOString() }),
};

/** A subscribed iCalendar feed. `fetchedAt`: last successful fetch in Unix seconds; `error`: last failure. */
export interface CalendarSub {
  id: string;
  name: string;
  url: string;
  color: string;
  enabled: boolean;
  sort: number;
  fetchedAt: number | null;
  error: string | null;
}

export interface CalendarPatch {
  name: string;
  url: string;
  color: string;
  enabled: boolean;
}

/** One occurrence. Timed: RFC 3339 instants. All-day: `YYYY-MM-DD` dates, `end` exclusive. */
export interface CalendarEvent {
  id: string;
  calendarId: string;
  title: string;
  location: string;
  description: string;
  url: string;
  allDay: boolean;
  start: string;
  end: string;
}

/** Error text of a failed command (they reject with the message string). */
export function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}
