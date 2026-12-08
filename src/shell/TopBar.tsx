/**
 * The slim bar above the workbench: brand, sync state, the search field (Ctrl+K opens the command palette) and
 * "Neue Mail", the only primary button.
 */
import { useRef } from "react";
import { AlertTriangle, CheckCircle2, Loader2, PenSquare, RefreshCw, Search, X } from "lucide-react";
import { BrandMark, IconButton, Tip } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { openCompose, setSearch, syncAll, useMail } from "@/store/mail";

function SyncState() {
  const sync = useMail((s) => s.sync);
  const accounts = useMail((s) => s.accounts);
  const statuses = accounts.map((a) => ({ account: a, status: sync[a.id] }));
  const syncing = statuses.filter((s) => s.status?.state === "syncing");
  const errors = statuses.filter((s) => s.status?.state === "error");
  if (accounts.length === 0) return null;
  if (syncing.length > 0) {
    return (
      <span className="hidden items-center gap-1.5 text-meta whitespace-nowrap text-text-muted @3xl/top:flex">
        <Loader2 className="size-3.5 animate-spin" /> Synchronisiere …
      </span>
    );
  }
  if (errors.length > 0) {
    return (
      <Tip
        label={
          <span className="flex max-w-80 flex-col gap-1">
            {errors.map((e) => (
              <span key={e.account.id}>
                <span className="font-medium">{e.account.email}:</span> {e.status?.error}
              </span>
            ))}
          </span>
        }
      >
        <span className="flex items-center gap-1.5 text-meta whitespace-nowrap text-warning">
          <AlertTriangle className="size-3.5" />
          <span className="hidden @3xl/top:inline">{errors.length === 1 ? "1 Konto mit Fehler" : `${errors.length} Konten mit Fehler`}</span>
        </span>
      </Tip>
    );
  }
  return (
    <span className="hidden items-center gap-1.5 text-meta whitespace-nowrap text-text-muted @3xl/top:flex">
      <CheckCircle2 className="size-3.5 text-success" /> Aktuell
    </span>
  );
}

function SearchField() {
  const search = useMail((s) => s.search);
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className="flex h-7 w-full max-w-110 min-w-0 items-center gap-2 rounded-(--radius-control) border border-line bg-canvas px-2 text-meta text-muted-foreground focus-within:border-ring focus-within:text-foreground hover:border-line-strong">
      <Search className="size-3.5 shrink-0" />
      <input
        ref={input}
        id="global-search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setSearch("");
            input.current?.blur();
          }
        }}
        placeholder="In allen Postfächern suchen …"
        className="min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-text-faint"
        spellCheck={false}
      />
      {search ? (
        <button type="button" aria-label="Suche leeren" className="text-text-muted hover:text-text" onClick={() => setSearch("")}>
          <X className="size-3.5" />
        </button>
      ) : (
        <Kbd className="hidden @2xl/top:inline-flex">Strg K</Kbd>
      )}
    </label>
  );
}

export function TopBar() {
  return (
    <header className="@container/top flex h-10 min-w-0 items-center gap-1.5 border-b border-line bg-surface px-2.5" data-tauri-drag-region>
      <div className="flex shrink-0 items-center gap-2 pr-1 text-label font-semibold whitespace-nowrap text-foreground">
        <BrandMark />
        <span className="hidden font-brand tracking-wide uppercase @4xl/top:inline">Surf Mail</span>
      </div>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-line" />
      <IconButton label="Alle Konten synchronisieren" tip={<>Synchronisieren <Kbd>F5</Kbd></>} onClick={syncAll}>
        <RefreshCw />
      </IconButton>
      <SyncState />
      <div className="flex min-w-0 flex-1 justify-center px-2">
        <SearchField />
      </div>
      <Tip label={<>Neue Mail <Kbd>Strg N</Kbd></>}>
        <Button size="sm" className="ml-1 shrink-0" onClick={() => openCompose()}>
          <PenSquare /> Neue Mail
        </Button>
      </Tip>
    </header>
  );
}
