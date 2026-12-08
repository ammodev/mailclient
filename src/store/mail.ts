/**
 * App state: accounts, folders, the current list and the opened message. Data comes from the Rust side; this store
 * only keeps what the screen shows and reloads it when the backend reports changes.
 */
import { create } from "zustand";
import { toast } from "sonner";
import {
  api,
  errorText,
  type Account,
  type Draft,
  type Folder,
  type MessageDetail,
  type MessageSummary,
  type MessageView,
  type SyncStatus,
} from "@/lib/api";

const PAGE = 100;

export type Page = "mail" | "calendar" | "settings";

export interface ComposeState {
  /** Bumped on every open, so the dialog resets its fields. */
  key: number;
  draft: Partial<Draft> & { accountId: string };
}

interface MailState {
  ready: boolean;
  page: Page;
  accounts: Account[];
  folders: Folder[];
  settings: Record<string, string>;
  sync: Record<string, SyncStatus>;

  view: MessageView;
  messages: MessageSummary[];
  hasMore: boolean;
  loadingMessages: boolean;
  loadingOlder: boolean;
  search: string;

  selectedId: number | null;
  detail: MessageDetail | null;
  detailLoading: boolean;
  detailError: string | null;
  remoteAllowed: Set<number>;

  compose: ComposeState | null;
  accountDialog: { open: boolean; editing: Account | null };
  paletteOpen: boolean;
}

export const useMail = create<MailState>(() => ({
  ready: false,
  page: "mail",
  accounts: [],
  folders: [],
  settings: {},
  sync: {},
  view: { kind: "unified", which: "inbox" },
  messages: [],
  hasMore: false,
  loadingMessages: false,
  loadingOlder: false,
  search: "",
  selectedId: null,
  detail: null,
  detailLoading: false,
  detailError: null,
  remoteAllowed: new Set(),
  compose: null,
  accountDialog: { open: false, editing: null },
  paletteOpen: false,
}));

const set = useMail.setState;
const get = useMail.getState;

function fail(prefix: string) {
  return (error: unknown) => {
    toast.error(prefix, { description: errorText(error) });
  };
}

// ---- loading ----

export async function init() {
  const [settings, accounts, folders] = await Promise.all([api.getSettings(), api.listAccounts(), api.listFolders()]);
  set({ settings, accounts, folders, ready: true });
  await refreshMessages();
}

export async function refreshAccounts() {
  const [accounts, folders] = await Promise.all([api.listAccounts(), api.listFolders()]);
  set({ accounts, folders });
}

/** Turns new-mail notifications for one account on or off. */
export function setAccountNotify(id: string, notify: boolean) {
  set({ accounts: get().accounts.map((a) => (a.id === id ? { ...a, notify } : a)) });
  api.setAccountNotify(id, notify).catch((e) => {
    toast.error("Einstellung konnte nicht gespeichert werden", { description: errorText(e) });
    void refreshAccounts();
  });
}

/** Moves an account in the sidebar to `toIndex`; the list updates at once, the order is saved in the background. */
export function reorderAccount(id: string, toIndex: number) {
  const accounts = [...get().accounts];
  const from = accounts.findIndex((a) => a.id === id);
  if (from < 0) return;
  const [moved] = accounts.splice(from, 1);
  accounts.splice(from < toIndex ? toIndex - 1 : toIndex, 0, moved);
  if (accounts.every((a, i) => a.id === get().accounts[i].id)) return;
  set({ accounts });
  api.reorderAccounts(accounts.map((a) => a.id)).catch((e) => {
    toast.error("Reihenfolge konnte nicht gespeichert werden", { description: errorText(e) });
    void refreshAccounts();
  });
}

export async function refreshFolders() {
  set({ folders: await api.listFolders() });
}

export async function refreshSettings() {
  set({ settings: await api.getSettings() });
}

let messageRequest = 0;

/** Reloads the current list (or search), keeping as many rows as are shown. */
export async function refreshMessages() {
  const { view, search, messages } = get();
  const request = ++messageRequest;
  set({ loadingMessages: messages.length === 0 });
  try {
    const query = search.trim();
    const limit = Math.max(PAGE, messages.length);
    const list = query ? await api.searchMessages(query) : await api.listMessages(view, 0, limit);
    if (request !== messageRequest) return;
    set({ messages: list, hasMore: !query && list.length >= limit, loadingMessages: false });
    const { selectedId } = get();
    if (selectedId !== null && !list.some((m) => m.id === selectedId) && get().detail?.summary.id !== selectedId) {
      set({ selectedId: null, detail: null });
    }
  } catch (error) {
    if (request === messageRequest) set({ loadingMessages: false });
    fail("Nachrichten konnten nicht geladen werden")(error);
  }
}

export async function loadMore() {
  const { view, messages, loadingOlder, search } = get();
  if (loadingOlder || search.trim()) return;
  set({ loadingOlder: true });
  try {
    let more = await api.listMessages(view, messages.length, PAGE);
    if (more.length < PAGE && view.kind === "folder") {
      const fetched = await api.loadOlder(view.folderId);
      if (fetched > 0) more = await api.listMessages(view, messages.length, PAGE);
    }
    set({
      messages: [...get().messages, ...more.filter((m) => !get().messages.some((x) => x.id === m.id))],
      hasMore: more.length >= PAGE || view.kind === "folder",
    });
    if (more.length === 0) set({ hasMore: false });
  } catch (error) {
    fail("Ältere Nachrichten konnten nicht geladen werden")(error);
  } finally {
    set({ loadingOlder: false });
  }
}

export function setView(view: MessageView) {
  set({ view, page: "mail", messages: [], selectedId: null, detail: null, search: "", hasMore: false });
  void refreshMessages();
  if (view.kind === "folder") {
    api
      .syncFolder(view.folderId)
      .then(() => refreshMessages())
      .catch(() => {
        /* offline or not selectable: the cache is shown */
      });
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
export function setSearch(search: string) {
  set({ search, page: "mail" });
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void refreshMessages(), 180);
}

export function setPage(page: Page) {
  set({ page });
}

// ---- reading ----

let detailRequest = 0;

export async function select(id: number | null) {
  set({ selectedId: id, detailError: null });
  if (id === null) {
    set({ detail: null });
    return;
  }
  const request = ++detailRequest;
  set({ detailLoading: true });
  try {
    const detail = await api.getMessage(id, get().remoteAllowed.has(id));
    if (request !== detailRequest) return;
    set({
      detail,
      detailLoading: false,
      messages: get().messages.map((m) => (m.id === id ? { ...m, seen: true, hasAttachments: detail.attachments.length > 0 } : m)),
    });
  } catch (error) {
    if (request !== detailRequest) return;
    set({ detail: null, detailLoading: false, detailError: errorText(error) });
  }
}

export function allowRemote(id: number) {
  set({ remoteAllowed: new Set(get().remoteAllowed).add(id) });
  void select(id);
}

/** Selects the row above/below the current one. */
export function step(delta: 1 | -1) {
  const { messages, selectedId } = get();
  if (messages.length === 0) return;
  const index = messages.findIndex((m) => m.id === selectedId);
  const next = index < 0 ? 0 : Math.min(messages.length - 1, Math.max(0, index + delta));
  void select(messages[next].id);
}

// ---- actions ----

function patchLocal(ids: number[], patch: Partial<MessageSummary>) {
  set({
    messages: get().messages.map((m) => (ids.includes(m.id) ? { ...m, ...patch } : m)),
    detail:
      get().detail && ids.includes(get().detail!.summary.id)
        ? { ...get().detail!, summary: { ...get().detail!.summary, ...patch } }
        : get().detail,
  });
}

/** Removes rows from the list and moves the selection to the next row. */
function removeLocal(ids: number[]) {
  const { messages, selectedId } = get();
  const index = messages.findIndex((m) => m.id === selectedId);
  const rest = messages.filter((m) => !ids.includes(m.id));
  set({ messages: rest });
  if (selectedId !== null && ids.includes(selectedId)) {
    const next = rest[Math.min(index, rest.length - 1)];
    void select(next ? next.id : null);
  }
}

export function toggleSeen(ids: number[], seen: boolean) {
  patchLocal(ids, { seen });
  api.setFlag(ids, "seen", seen).catch(fail("Status konnte nicht geändert werden"));
}

export function toggleFlagged(ids: number[], flagged: boolean) {
  patchLocal(ids, { flagged });
  api.setFlag(ids, "flagged", flagged).catch(fail("Markierung konnte nicht geändert werden"));
}

export async function archive(ids: number[]) {
  removeLocal(ids);
  try {
    await api.archiveMessages(ids);
    toast.success(ids.length === 1 ? "Archiviert" : `${ids.length} Nachrichten archiviert`);
  } catch (error) {
    fail("Archivieren fehlgeschlagen")(error);
    void refreshMessages();
  }
}

export async function remove(ids: number[]) {
  removeLocal(ids);
  try {
    await api.deleteMessages(ids);
    toast.success(ids.length === 1 ? "Gelöscht" : `${ids.length} Nachrichten gelöscht`);
  } catch (error) {
    fail("Löschen fehlgeschlagen")(error);
    void refreshMessages();
  }
}

export async function move(ids: number[], folder: Folder) {
  removeLocal(ids);
  try {
    await api.moveMessages(ids, folder.id);
    toast.success(`Verschoben nach ${folder.name}`);
  } catch (error) {
    fail("Verschieben fehlgeschlagen")(error);
    void refreshMessages();
  }
}

export function syncAll() {
  api.syncNow(null).catch(fail("Synchronisation fehlgeschlagen"));
  const { view } = get();
  if (view.kind === "folder") void api.syncFolder(view.folderId).then(refreshMessages).catch(() => {});
}

export function setSyncStatus(status: SyncStatus) {
  set({ sync: { ...get().sync, [status.accountId]: status } });
}

// ---- dialogs ----

let composeKey = 0;

export function openCompose(draft?: Partial<Draft>) {
  const { accounts, view, folders } = get();
  if (accounts.length === 0) {
    openAccountDialog(null);
    return;
  }
  const viewAccount = view.kind === "folder" ? folders.find((f) => f.id === view.folderId)?.accountId : undefined;
  const accountId = draft?.accountId ?? viewAccount ?? accounts[0].id;
  set({ compose: { key: ++composeKey, draft: { ...draft, accountId } } });
}

export function closeCompose() {
  set({ compose: null });
}

export function openAccountDialog(editing: Account | null) {
  set({ accountDialog: { open: true, editing } });
}

export function closeAccountDialog() {
  set({ accountDialog: { open: false, editing: get().accountDialog.editing } });
}

export function setPaletteOpen(open: boolean) {
  set({ paletteOpen: open });
}
