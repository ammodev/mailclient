/**
 * The opened message: toolbar, header, the remote-content notice, attachments and the body. HTML bodies (already
 * sanitised by the backend) render in a script-less sandboxed iframe on a white "paper" card; links open in the
 * default browser.
 */
import { useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import {
  Archive,
  Download,
  Ellipsis,
  FileText,
  FolderInput,
  Forward,
  ImageOff,
  Loader2,
  Mail,
  MailOpen,
  Reply,
  ReplyAll,
  Star,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AccountDot, IconButton, Monogram, Tip, senderColor } from "@/components/common";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorText, type Attachment, type MessageDetail } from "@/lib/api";
import { useDisplayPreferences } from "@/lib/display";
import { ROLE_LABELS, addrLabel, addrShort, fileSize, fullDate, initials } from "@/lib/format";
import { allowRemote, archive, move, remove, toggleFlagged, toggleSeen, useMail } from "@/store/mail";
import { moveTargets } from "./MessageList";
import { replyTo } from "./actions";

const frameStyle = (fontScale: number) => `
  html { color-scheme: light; overflow-y: hidden; }
  body { margin: 0; padding: 20px 24px; font: ${14 * fontScale}px/1.5 "IBM Plex Sans", "Segoe UI", system-ui, sans-serif; color: #17202b;
         background: #ffffff; overflow-wrap: anywhere; }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; }
  pre { white-space: pre-wrap; }
  blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 3px solid #c6ccd4; color: #546070; }
  a { color: #1d6aa3; }
`;

function HtmlBody({ html }: { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(200);
  const { fontScale } = useDisplayPreferences();
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>${frameStyle(fontScale)}</style></head><body>${html}</body></html>`;

  useEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    let observer: ResizeObserver | undefined;
    const onLoad = () => {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const measure = () => setHeight(Math.max(120, doc.documentElement.scrollHeight + 2));
      measure();
      observer = new ResizeObserver(measure);
      observer.observe(doc.body);
      doc.addEventListener("click", (event) => {
        const anchor = (event.target as HTMLElement | null)?.closest("a");
        const href = anchor?.getAttribute("href");
        if (!anchor || !href) return;
        event.preventDefault();
        if (href.startsWith("#")) return;
        api.openExternal(anchor.href).catch((e) => toast.error("Link konnte nicht geöffnet werden", { description: errorText(e) }));
      });
    };
    iframe.addEventListener("load", onLoad);
    if (iframe.contentDocument?.readyState === "complete" && iframe.contentDocument.body?.childNodes.length) onLoad();
    return () => {
      iframe.removeEventListener("load", onLoad);
      observer?.disconnect();
    };
  }, [doc]);

  return (
    <iframe
      ref={frame}
      title="Nachrichteninhalt"
      sandbox="allow-same-origin allow-popups"
      srcDoc={doc}
      style={{ height }}
      className="block w-full rounded-(--radius-panel) border border-line bg-white"
    />
  );
}

const URL_PATTERN = /(https?:\/\/[^\s<>"')\]]+)/g;

function TextBody({ text }: { text: string }) {
  const parts = text.split(URL_PATTERN);
  return (
    <div className="rounded-(--radius-panel) border border-line bg-surface px-6 py-5 font-sans text-mail whitespace-pre-wrap text-text [overflow-wrap:anywhere]">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={part}
            className="text-primary underline-offset-2 hover:underline"
            onClick={(e) => {
              e.preventDefault();
              void api.openExternal(part);
            }}
          >
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </div>
  );
}

function AttachmentChip({ messageId, attachment }: { messageId: number; attachment: Attachment }) {
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error("Anhang konnte nicht geöffnet werden", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-9 max-w-64 min-w-0 items-center gap-2 rounded-(--radius-control) border border-line bg-surface pr-1 pl-2.5">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
        onClick={() => void run(() => api.openAttachment(messageId, attachment.index))}
        title={`${attachment.filename} öffnen`}
      >
        {busy ? <Loader2 className="size-4 shrink-0 animate-spin text-text-muted" /> : <FileText className="size-4 shrink-0 text-text-muted" />}
        <span className="min-w-0 truncate text-label">{attachment.filename}</span>
        <span className="shrink-0 font-mono text-micro text-text-muted">{fileSize(attachment.size)}</span>
      </button>
      <IconButton
        label="Speichern unter …"
        className="size-7"
        onClick={() =>
          void run(async () => {
            const path = await save({ defaultPath: attachment.filename });
            if (path) {
              await api.saveAttachment(messageId, attachment.index, path);
              toast.success("Anhang gespeichert");
            }
          })
        }
      >
        <Download />
      </IconButton>
    </div>
  );
}

function Toolbar({ detail }: { detail: MessageDetail }) {
  const folders = useMail((s) => s.folders);
  const m = detail.summary;
  const targets = moveTargets(folders, m.accountId, m.folderId);
  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-line bg-surface px-2">
      <IconButton label="Antworten" tip={<>Antworten <Kbd>R</Kbd></>} onClick={() => void replyTo(m.id, "reply")}>
        <Reply />
      </IconButton>
      <IconButton label="Allen antworten" tip={<>Allen antworten <Kbd>⇧ R</Kbd></>} onClick={() => void replyTo(m.id, "replyAll")}>
        <ReplyAll />
      </IconButton>
      <IconButton label="Weiterleiten" tip={<>Weiterleiten <Kbd>F</Kbd></>} onClick={() => void replyTo(m.id, "forward")}>
        <Forward />
      </IconButton>
      <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
      <IconButton label="Archivieren" tip={<>Archivieren <Kbd>E</Kbd></>} onClick={() => void archive([m.id])}>
        <Archive />
      </IconButton>
      <IconButton label="Löschen" tip={<>Löschen <Kbd>Entf</Kbd></>} onClick={() => void remove([m.id])}>
        <Trash2 />
      </IconButton>
      <DropdownMenu>
        <Tip label="Verschieben nach …">
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Verschieben" className="text-text-muted hover:text-text" />}>
            <FolderInput />
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent className="max-h-96 w-56 overflow-y-auto">
          <DropdownMenuLabel>Verschieben nach</DropdownMenuLabel>
          {targets.map((f) => (
            <DropdownMenuItem key={f.id} onClick={() => void move([m.id], f)}>
              {f.role ? ROLE_LABELS[f.role] : f.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex-1" />
      <IconButton
        label={m.flagged ? "Markierung entfernen" : "Markieren"}
        tip={<>{m.flagged ? "Markierung entfernen" : "Markieren"} <Kbd>S</Kbd></>}
        onClick={() => toggleFlagged([m.id], !m.flagged)}
        className={cn(m.flagged && "text-star hover:text-star")}
      >
        <Star className={cn(m.flagged && "fill-current")} />
      </IconButton>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Weitere Aktionen" className="text-text-muted hover:text-text" />}>
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onClick={() => toggleSeen([m.id], !m.seen)}>
            {m.seen ? <Mail /> : <MailOpen />} {m.seen ? "Als ungelesen markieren" : "Als gelesen markieren"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              void navigator.clipboard.writeText(addrLabel({ name: m.fromName || null, email: m.fromEmail }));
              toast.success("Absender kopiert");
            }}
          >
            Absender kopieren
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function Header({ detail }: { detail: MessageDetail }) {
  const account = useMail((s) => s.accounts.find((a) => a.id === detail.summary.accountId));
  const multiple = useMail((s) => s.accounts.length > 1);
  const m = detail.summary;
  const senderName = m.fromName || m.fromEmail;
  return (
    <header className="flex flex-col gap-3">
      <h1 className="m-0 text-page font-semibold text-text [overflow-wrap:anywhere]">{m.subject || "(kein Betreff)"}</h1>
      <div className="flex min-w-0 items-start gap-3">
        <Monogram text={initials(senderName)} color={senderColor(m.fromEmail)} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-label font-semibold text-text">{senderName}</span>
            {m.fromName && <span className="truncate text-meta text-text-muted">&lt;{m.fromEmail}&gt;</span>}
          </div>
          <div className="text-meta text-text-muted">
            <span>An: </span>
            {detail.to.length ? detail.to.map(addrShort).join(", ") : "—"}
            {detail.cc.length > 0 && <span> · Cc: {detail.cc.map(addrShort).join(", ")}</span>}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-meta text-text-muted">{fullDate(m.date)}</span>
          {multiple && account && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 text-micro text-text-muted">
              <AccountDot color={account.color} className="size-1.5" />
              {account.email}
            </span>
          )}
        </div>
      </div>
    </header>
  );
}

export function ReadingPane() {
  const detail = useMail((s) => s.detail);
  const loading = useMail((s) => s.detailLoading);
  const error = useMail((s) => s.detailError);
  const selectedId = useMail((s) => s.selectedId);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [detail?.summary.id]);

  if (selectedId === null) {
    return (
      <section className="flex min-w-0 flex-1 bg-canvas">
        <Empty className="border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Mail />
            </EmptyMedia>
            <EmptyTitle>Keine Nachricht ausgewählt</EmptyTitle>
            <EmptyDescription>
              Wähle links eine Nachricht aus. Mit <Kbd>J</Kbd> und <Kbd>K</Kbd> springst du durch die Liste, <Kbd>Strg K</Kbd> öffnet die Befehle.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </section>
    );
  }

  if (error) {
    return (
      <section className="flex min-w-0 flex-1 bg-canvas">
        <Empty className="border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TriangleAlert />
            </EmptyMedia>
            <EmptyTitle>Nachricht konnte nicht geladen werden</EmptyTitle>
            <EmptyDescription>{error}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </section>
    );
  }

  if (!detail || (loading && detail.summary.id !== selectedId)) {
    return (
      <section className="flex min-w-0 flex-1 flex-col bg-canvas">
        <div className="h-10 border-b border-line bg-surface" />
        <div className="flex flex-col gap-3 p-6">
          <Skeleton className="h-6 w-2/3" />
          <div className="flex items-center gap-3">
            <Skeleton className="size-9 rounded-full" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
          <Skeleton className="mt-4 h-64 w-full" />
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Nachricht" className="flex min-w-0 flex-1 flex-col bg-canvas">
      <Toolbar detail={detail} />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[960px] flex-col gap-4 px-6 py-5">
          <Header detail={detail} />
          {detail.remoteContentBlocked && (
            <div className="flex items-center gap-3 rounded-(--radius-panel) border border-line bg-surface px-3 py-2 text-meta text-text-muted">
              <ImageOff className="size-4 shrink-0" />
              <span className="flex-1">Externe Bilder wurden blockiert, damit der Absender nicht sieht, wann du die Mail öffnest.</span>
              <Button variant="outline" size="xs" onClick={() => allowRemote(detail.summary.id)}>
                Bilder laden
              </Button>
            </div>
          )}
          {detail.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {detail.attachments.map((a) => (
                <AttachmentChip key={a.index} messageId={detail.summary.id} attachment={a} />
              ))}
            </div>
          )}
          {detail.html ? (
            <HtmlBody key={`${detail.summary.id}-${detail.remoteContentBlocked}`} html={detail.html} />
          ) : (
            <TextBody text={detail.text ?? ""} />
          )}
        </div>
      </div>
    </section>
  );
}
