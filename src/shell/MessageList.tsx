/** The middle column: the messages of the current folder, unified view or search, newest first. */
import { useEffect, useRef } from "react";
import { Archive, FolderInput, Loader2, Mail, MailOpen, Paperclip, Reply, Search, Star, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { AccountDot, SectionLabel } from "@/components/common";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import type { Folder, MessageSummary } from "@/lib/api";
import { ROLE_LABELS, listDate } from "@/lib/format";
import { archive, loadMore, move, remove, select, toggleFlagged, toggleSeen, useMail } from "@/store/mail";
import { DRAG_TYPE } from "./Sidebar";
import { replyTo } from "./actions";

function useViewTitle(): string {
  const view = useMail((s) => s.view);
  const folders = useMail((s) => s.folders);
  const accounts = useMail((s) => s.accounts);
  const search = useMail((s) => s.search);
  if (search.trim()) return "Suchergebnisse";
  if (view.kind === "unified") {
    return { inbox: "Alle Posteingänge", unread: "Ungelesen", flagged: "Markiert" }[view.which];
  }
  const folder = folders.find((f) => f.id === view.folderId);
  if (!folder) return "Ordner";
  const account = accounts.find((a) => a.id === folder.accountId);
  const name = folder.role ? ROLE_LABELS[folder.role] : folder.name;
  return accounts.length > 1 && account ? `${name} · ${account.name || account.email}` : name;
}

export function moveTargets(folders: Folder[], accountId: string, currentFolderId: number): Folder[] {
  return folders.filter((f) => f.accountId === accountId && f.selectable && f.id !== currentFolderId && f.role !== "all");
}

function Row({ message, selected, showAccount }: { message: MessageSummary; selected: boolean; showAccount: boolean }) {
  const account = useMail((s) => s.accounts.find((a) => a.id === message.accountId));
  const folders = useMail((s) => s.folders);
  const sender = message.fromName || message.fromEmail || "(unbekannt)";
  const targets = moveTargets(folders, message.accountId, message.folderId);
  const unread = !message.seen;

  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            role="option"
            aria-selected={selected}
            tabIndex={-1}
            data-message-id={message.id}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ ids: [message.id], accountId: message.accountId }));
              e.dataTransfer.effectAllowed = "move";
            }}
            onClick={() => void select(message.id)}
            className={cn(
              "group relative flex cursor-default flex-col gap-0.5 border-b border-line px-3.5 py-2.5 outline-none select-none",
              "hover:bg-muted",
              selected && "bg-accent-soft hover:bg-accent-soft",
            )}
          >
            {(selected || unread) && (
              <span
                aria-hidden="true"
                className={cn("absolute inset-y-2 left-0 w-0.5 rounded-full", selected ? "bg-primary" : "bg-primary/60")}
              />
            )}
            <div className="flex min-w-0 items-center gap-2">
              {showAccount && account && <AccountDot color={account.color} />}
              <span className={cn("min-w-0 flex-1 truncate text-label", unread ? "font-semibold text-text" : "text-text")}>{sender}</span>
              {message.answered && <Reply className="size-3.5 shrink-0 text-text-faint" aria-label="Beantwortet" />}
              <span className={cn("shrink-0 font-mono text-micro", unread ? "text-primary" : "text-text-muted")}>{listDate(message.date)}</span>
            </div>
            <div className="flex min-w-0 items-center gap-1.5">
              <span className={cn("min-w-0 flex-1 truncate text-body", unread ? "font-medium text-text" : "text-text-muted")}>
                {message.subject || "(kein Betreff)"}
              </span>
              {message.hasAttachments && <Paperclip className="size-3.5 shrink-0 text-text-muted" aria-label="Anhang" />}
              <button
                type="button"
                aria-label={message.flagged ? "Markierung entfernen" : "Markieren"}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFlagged([message.id], !message.flagged);
                }}
                className={cn(
                  "shrink-0 rounded-sm text-text-faint outline-none hover:text-star",
                  message.flagged ? "text-star" : "opacity-0 group-hover:opacity-100",
                )}
              >
                <Star className={cn("size-3.5", message.flagged && "fill-current")} />
              </button>
            </div>
            {message.snippet && <p className="line-clamp-1 text-meta text-text-faint">{message.snippet}</p>}
          </div>
        }
      />
      <ContextMenuContent className="w-56">
        <ContextMenuItem onClick={() => void replyTo(message.id, "reply")}>
          <Reply /> Antworten
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => toggleSeen([message.id], !message.seen)}>
          {message.seen ? <Mail /> : <MailOpen />} {message.seen ? "Als ungelesen markieren" : "Als gelesen markieren"}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => toggleFlagged([message.id], !message.flagged)}>
          <Star /> {message.flagged ? "Markierung entfernen" : "Markieren"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void archive([message.id])}>
          <Archive /> Archivieren
        </ContextMenuItem>
        {targets.length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <FolderInput /> Verschieben nach
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="max-h-80 w-56 overflow-y-auto">
              {targets.map((f) => (
                <ContextMenuItem key={f.id} onClick={() => void move([message.id], f)}>
                  {f.role ? ROLE_LABELS[f.role] : f.name}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={() => void remove([message.id])}>
          <Trash2 /> Löschen
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function LoadMore() {
  const hasMore = useMail((s) => s.hasMore);
  const loading = useMail((s) => s.loadingOlder);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = sentinel.current;
    if (!element || !hasMore) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void loadMore();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasMore]);
  if (!hasMore) return null;
  return (
    <div ref={sentinel} className="flex justify-center py-3">
      <Button variant="ghost" size="sm" disabled={loading} onClick={() => void loadMore()}>
        {loading && <Loader2 className="animate-spin" />} Ältere Nachrichten laden
      </Button>
    </div>
  );
}

export function MessageList() {
  const messages = useMail((s) => s.messages);
  const selectedId = useMail((s) => s.selectedId);
  const loading = useMail((s) => s.loadingMessages);
  const view = useMail((s) => s.view);
  const search = useMail((s) => s.search);
  const accounts = useMail((s) => s.accounts);
  const title = useViewTitle();
  const list = useRef<HTMLDivElement>(null);
  const showAccount = accounts.length > 1 && (view.kind === "unified" || search.trim() !== "");

  useEffect(() => {
    if (selectedId === null) return;
    list.current?.querySelector(`[data-message-id="${selectedId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  const unread = messages.filter((m) => !m.seen).length;

  return (
    <section aria-label="Nachrichten" className="flex w-[min(400px,36vw)] min-w-72 shrink-0 flex-col border-r border-line bg-surface">
      <SectionLabel
        actions={
          unread > 0 ? (
            <span className="font-mono text-micro text-text-muted">{unread} ungelesen</span>
          ) : undefined
        }
      >
        {title}
      </SectionLabel>
      <div ref={list} role="listbox" aria-label={title} className="min-h-0 flex-1 overflow-y-auto border-t border-line">
        {loading && messages.length === 0 && (
          <div className="flex flex-col">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="flex flex-col gap-1.5 border-b border-line px-3.5 py-3">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3.5 w-4/5" />
                <Skeleton className="h-3 w-3/5" />
              </div>
            ))}
          </div>
        )}
        {!loading && messages.length === 0 && (
          <Empty className="h-full border-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">{search.trim() ? <Search /> : <MailOpen />}</EmptyMedia>
              <EmptyTitle>{search.trim() ? "Nichts gefunden" : accounts.length === 0 ? "Noch keine Konten" : "Keine Nachrichten"}</EmptyTitle>
              <EmptyDescription>
                {search.trim()
                  ? "Die Suche durchsucht Betreff, Absender, Empfänger und Vorschau der geladenen Mails."
                  : accounts.length === 0
                    ? "Füge links unten über das Plus ein Gmail- oder IMAP-Konto hinzu."
                    : "Hier ist gerade nichts."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {messages.map((m) => (
          <Row key={m.id} message={m} selected={m.id === selectedId} showAccount={showAccount} />
        ))}
        <LoadMore />
      </div>
    </section>
  );
}
