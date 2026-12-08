/**
 * The folder panel: the unified views across every account, then each account with its special folders first and
 * its own folders as a tree. Folders accept messages dragged from the list.
 */
import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  Bell,
  BellOff,
  ChevronDown,
  ChevronRight,
  File,
  Folder as FolderIcon,
  Inbox,
  Loader2,
  type LucideIcon,
  Mail,
  MailOpen,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Star,
  Tag,
  Trash2,
  Trash,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AccountDot, IconButton, SectionLabel, Tip } from "@/components/common";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { api, type Account, type Folder, type FolderRole, type MessageView } from "@/lib/api";
import { ROLE_LABELS, ROLE_ORDER } from "@/lib/format";
import { move, openAccountDialog, reorderAccount, setAccountNotify, setView, useMail } from "@/store/mail";
import { confirmDeleteAccount } from "@/shell/dialogs/confirm";

export const DRAG_TYPE = "application/x-surfmail";

const ROLE_ICONS: Record<FolderRole, LucideIcon> = {
  inbox: Inbox,
  sent: Send,
  drafts: File,
  trash: Trash2,
  junk: ShieldAlert,
  archive: Archive,
  all: Mail,
  flagged: Star,
  important: Tag,
};

function sameView(a: MessageView, b: MessageView): boolean {
  if (a.kind === "folder" && b.kind === "folder") return a.folderId === b.folderId;
  if (a.kind === "unified" && b.kind === "unified") return a.which === b.which;
  return false;
}

function Row({
  icon: Icon,
  label,
  count,
  depth = 0,
  active,
  muted,
  onClick,
  onDrop,
  title,
}: {
  icon: LucideIcon;
  label: ReactNode;
  count?: number;
  depth?: number;
  active?: boolean;
  muted?: boolean;
  onClick?: () => void;
  onDrop?: (ids: number[], accountId: string) => void;
  title?: string;
}) {
  const [over, setOver] = useState(false);
  const accepts = (e: DragEvent) => onDrop && e.dataTransfer.types.includes(DRAG_TYPE);
  return (
    <button
      type="button"
      title={title}
      disabled={!onClick}
      onClick={onClick}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        const data = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as { ids: number[]; accountId: string };
        onDrop?.(data.ids, data.accountId);
      }}
      style={{ paddingLeft: 12 + depth * 14 }}
      className={cn(
        "relative flex h-(--tree-row-height) w-full min-w-0 items-center gap-2 pr-2.5 text-left text-body text-text outline-none",
        "hover:bg-muted focus-visible:bg-muted disabled:cursor-default disabled:hover:bg-transparent",
        active && "bg-accent-soft text-primary hover:bg-accent-soft",
        muted && "text-text-muted",
        over && "bg-accent-soft ring-1 ring-primary ring-inset",
      )}
    >
      {active && <span aria-hidden="true" className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-primary" />}
      <Icon className={cn("size-4 shrink-0", active ? "text-primary" : "text-text-muted")} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span className={cn("shrink-0 font-mono text-meta font-medium", active ? "text-primary" : "text-text-muted")}>{count}</span>
      )}
    </button>
  );
}

/** Special folders in fixed order, then the account's own folders sorted as a tree. */
function arrange(folders: Folder[]): { folder: Folder; depth: number }[] {
  const special = folders
    .filter((f) => f.role && f.selectable)
    .sort((a, b) => ROLE_ORDER.indexOf(a.role!) - ROLE_ORDER.indexOf(b.role!));
  const own = folders.filter((f) => !f.role).sort((a, b) => a.path.localeCompare(b.path, "de"));
  const ownPaths = new Set(own.map((f) => f.path));
  const depthOf = (f: Folder) => {
    if (!f.delimiter) return 0;
    const parts = f.path.split(f.delimiter);
    let depth = 0;
    for (let i = 1; i < parts.length; i++) {
      if (ownPaths.has(parts.slice(0, i).join(f.delimiter))) depth++;
    }
    return depth;
  };
  // A non-selectable parent (like Gmail's "[Gmail]") is only shown when it holds own folders.
  const visibleOwn = own.filter(
    (f) => f.selectable || own.some((o) => o !== f && f.delimiter && o.path.startsWith(f.path + f.delimiter)),
  );
  return [...special.map((folder) => ({ folder, depth: 0 })), ...visibleOwn.map((folder) => ({ folder, depth: depthOf(folder) }))];
}

const COLLAPSED_KEY = "surfmail.collapsedAccounts";

/** Drag type for reordering accounts; distinct from DRAG_TYPE so folders ignore it and vice versa. */
const ACCOUNT_DRAG_TYPE = "application/x-surfmail-account";

function AccountSection({
  account,
  index,
  count,
  folders,
  collapsed,
  onToggle,
}: {
  account: Account;
  index: number;
  count: number;
  folders: Folder[];
  collapsed: boolean;
  onToggle: () => void;
}) {
  const view = useMail((s) => s.view);
  const [dropAt, setDropAt] = useState<"before" | "after" | null>(null);
  const [dragging, setDragging] = useState(false);
  const status = useMail((s) => s.sync[account.id]);
  const rows = useMemo(() => arrange(folders), [folders]);
  const unread = folders.find((f) => f.role === "inbox")?.unread ?? 0;

  const dropInto = (folder: Folder) => (ids: number[], accountId: string) => {
    if (accountId !== account.id) return;
    void move(ids, folder);
  };

  const isAccountDrag = (e: DragEvent) => e.dataTransfer.types.includes(ACCOUNT_DRAG_TYPE);

  return (
    <div
      className={cn("relative mt-1", dragging && "opacity-50")}
      onDragOver={(e) => {
        if (!isAccountDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const box = e.currentTarget.getBoundingClientRect();
        setDropAt(e.clientY < box.top + Math.min(box.height / 2, 32) ? "before" : "after");
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null);
      }}
      onDrop={(e) => {
        const target = dropAt;
        setDropAt(null);
        if (!isAccountDrag(e) || !target) return;
        e.preventDefault();
        reorderAccount(e.dataTransfer.getData(ACCOUNT_DRAG_TYPE), target === "before" ? index : index + 1);
      }}
    >
      {dropAt && (
        <span
          aria-hidden="true"
          className={cn("pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary", dropAt === "before" ? "-top-0.5" : "-bottom-0.5")}
        />
      )}
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <div
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(ACCOUNT_DRAG_TYPE, account.id);
                e.dataTransfer.effectAllowed = "move";
                setDragging(true);
              }}
              onDragEnd={() => setDragging(false)}
              title="Ziehen zum Sortieren"
              className="group flex h-8 cursor-grab items-center gap-1.5 pr-1 pl-1.5 hover:bg-muted active:cursor-grabbing"
            >
              <button type="button" onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none">
                {collapsed ? <ChevronRight className="size-3.5 text-text-muted" /> : <ChevronDown className="size-3.5 text-text-muted" />}
                <AccountDot color={account.color} />
                <span className="min-w-0 flex-1 truncate text-label font-semibold" title={account.email}>
                  {account.name || account.email}
                </span>
                {!account.notify && (
                  <BellOff aria-label="Benachrichtigungen aus" className="size-3 shrink-0 text-text-faint" />
                )}
                {collapsed && unread > 0 && <span className="font-mono text-meta text-text-muted">{unread}</span>}
              </button>
              {status?.state === "syncing" && <Loader2 className="size-3.5 shrink-0 animate-spin text-text-muted" />}
              {status?.state === "error" && (
                <Tip label={status.error ?? "Fehler"} side="right">
                  <AlertTriangle className="size-3.5 shrink-0 text-warning" />
                </Tip>
              )}
            </div>
          }
        />
        <ContextMenuContent className="w-56">
          <ContextMenuItem onClick={() => void api.syncNow(account.id)}>
            <RefreshCw /> Jetzt synchronisieren
          </ContextMenuItem>
          <ContextMenuItem onClick={() => openAccountDialog(account)}>
            <Pencil /> Konto bearbeiten
          </ContextMenuItem>
          <ContextMenuItem onClick={() => setAccountNotify(account.id, !account.notify)}>
            {account.notify ? <BellOff /> : <Bell />} {account.notify ? "Benachrichtigungen aus" : "Benachrichtigungen an"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={index === 0} onClick={() => reorderAccount(account.id, index - 1)}>
            <ArrowUp /> Nach oben
          </ContextMenuItem>
          <ContextMenuItem disabled={index === count - 1} onClick={() => reorderAccount(account.id, index + 2)}>
            <ArrowDown /> Nach unten
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onClick={() => confirmDeleteAccount(account)}>
            <Trash /> Konto entfernen
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {!collapsed && (
        <div>
          {rows.length === 0 && (
            <p className="flex items-center gap-2 py-1 pl-8 text-meta text-text-muted">
              <Loader2 className="size-3.5 animate-spin" /> Ordner werden geladen …
            </p>
          )}
          {rows.map(({ folder, depth }) => {
            const folderView: MessageView = { kind: "folder", folderId: folder.id };
            const Icon = folder.role ? ROLE_ICONS[folder.role] : FolderIcon;
            const label = folder.role ? ROLE_LABELS[folder.role] : folder.name;
            return (
              <Row
                key={folder.id}
                icon={Icon}
                label={label}
                title={folder.path}
                depth={folder.role ? 1 : depth + 1}
                count={folder.role === "sent" || folder.role === "trash" || folder.role === "all" ? undefined : folder.unread}
                active={sameView(view, folderView)}
                muted={!folder.selectable}
                onClick={folder.selectable ? () => setView(folderView) : undefined}
                onDrop={folder.selectable ? dropInto(folder) : undefined}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Sidebar() {
  const accounts = useMail((s) => s.accounts);
  const folders = useMail((s) => s.folders);
  const view = useMail((s) => s.view);
  const [collapsed, setCollapsed] = useState<string[]>(() => JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]"));
  const toggle = (id: string) => {
    const next = collapsed.includes(id) ? collapsed.filter((c) => c !== id) : [...collapsed, id];
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
  };

  const inboxUnread = folders.filter((f) => f.role === "inbox").reduce((sum, f) => sum + f.unread, 0);
  const unified = (which: "inbox" | "unread" | "flagged"): MessageView => ({ kind: "unified", which });

  return (
    <aside aria-label="Postfächer" className="flex w-64 shrink-0 flex-col border-r border-line bg-surface">
      <SectionLabel
        actions={
          <IconButton label="Konto hinzufügen" onClick={() => openAccountDialog(null)}>
            <Plus />
          </IconButton>
        }
      >
        Postfächer
      </SectionLabel>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        <Row icon={Inbox} label="Alle Posteingänge" count={inboxUnread} active={sameView(view, unified("inbox"))} onClick={() => setView(unified("inbox"))} />
        <Row icon={MailOpen} label="Ungelesen" active={sameView(view, unified("unread"))} onClick={() => setView(unified("unread"))} />
        <Row icon={Star} label="Markiert" active={sameView(view, unified("flagged"))} onClick={() => setView(unified("flagged"))} />
        <div className="mx-3 my-2 h-px bg-line" />
        {accounts.length === 0 && (
          <div className="px-3 py-2 text-meta text-text-muted">
            Noch kein Konto.{" "}
            <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => openAccountDialog(null)}>
              Konto hinzufügen
            </button>
          </div>
        )}
        {accounts.map((account, index) => (
          <AccountSection
            key={account.id}
            account={account}
            index={index}
            count={accounts.length}
            folders={folders.filter((f) => f.accountId === account.id)}
            collapsed={collapsed.includes(account.id)}
            onToggle={() => toggle(account.id)}
          />
        ))}
      </div>
    </aside>
  );
}
