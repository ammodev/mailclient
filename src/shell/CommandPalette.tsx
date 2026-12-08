/** Ctrl+K: jump to any folder, run an action or search all mail. */
import { useState } from "react";
import { CalendarDays, CalendarPlus, Folder as FolderIcon, Inbox, MailOpen, PenSquare, Plus, RefreshCw, Search, Settings, Star } from "lucide-react";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { AccountDot } from "@/components/common";
import { ROLE_LABELS, ROLE_ORDER } from "@/lib/format";
import { openCalendarDialog } from "@/store/calendar";
import { openAccountDialog, openCompose, setPage, setPaletteOpen, setSearch, setView, syncAll, useMail } from "@/store/mail";

export function CommandPalette() {
  const open = useMail((s) => s.paletteOpen);
  const accounts = useMail((s) => s.accounts);
  const folders = useMail((s) => s.folders);
  const [query, setQuery] = useState("");

  const run = (action: () => void) => {
    setPaletteOpen(false);
    setQuery("");
    action();
  };

  const sortedFolders = [...folders]
    .filter((f) => f.selectable)
    .sort((a, b) => {
      const ra = a.role ? ROLE_ORDER.indexOf(a.role) : 99;
      const rb = b.role ? ROLE_ORDER.indexOf(b.role) : 99;
      return ra - rb || a.name.localeCompare(b.name, "de");
    });

  return (
    <CommandDialog open={open} onOpenChange={(o) => setPaletteOpen(o)} title="Befehle" description="Ordner öffnen, Aktionen ausführen oder suchen">
      <CommandInput placeholder="Ordner, Aktion oder Suchbegriff …" value={query} onValueChange={setQuery} />
      <CommandList>
        <CommandEmpty>Nichts gefunden.</CommandEmpty>
        {query.trim() && (
          <CommandGroup heading="Suche">
            <CommandItem value={`suche ${query}`} onSelect={() => run(() => setSearch(query.trim()))}>
              <Search /> „{query.trim()}“ in allen Postfächern suchen
            </CommandItem>
          </CommandGroup>
        )}
        <CommandGroup heading="Aktionen">
          <CommandItem onSelect={() => run(() => openCompose())}>
            <PenSquare /> Neue Mail <CommandShortcut>Strg N</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => run(syncAll)}>
            <RefreshCw /> Alle Konten synchronisieren <CommandShortcut>F5</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => run(() => openAccountDialog(null))}>
            <Plus /> Konto hinzufügen
          </CommandItem>
          <CommandItem onSelect={() => run(() => setPage("calendar"))}>
            <CalendarDays /> Kalender
          </CommandItem>
          <CommandItem onSelect={() => run(() => openCalendarDialog(null))}>
            <CalendarPlus /> Kalender abonnieren
          </CommandItem>
          <CommandItem onSelect={() => run(() => setPage("settings"))}>
            <Settings /> Einstellungen
          </CommandItem>
        </CommandGroup>
        <CommandGroup heading="Ansichten">
          <CommandItem onSelect={() => run(() => setView({ kind: "unified", which: "inbox" }))}>
            <Inbox /> Alle Posteingänge
          </CommandItem>
          <CommandItem onSelect={() => run(() => setView({ kind: "unified", which: "unread" }))}>
            <MailOpen /> Ungelesen
          </CommandItem>
          <CommandItem onSelect={() => run(() => setView({ kind: "unified", which: "flagged" }))}>
            <Star /> Markiert
          </CommandItem>
        </CommandGroup>
        <CommandGroup heading="Ordner">
          {sortedFolders.map((f) => {
            const account = accounts.find((a) => a.id === f.accountId);
            const name = f.role ? ROLE_LABELS[f.role] : f.name;
            return (
              <CommandItem key={f.id} value={`${name} ${f.path} ${account?.email ?? ""}`} onSelect={() => run(() => setView({ kind: "folder", folderId: f.id }))}>
                <FolderIcon />
                <span className="flex-1 truncate">{name}</span>
                {account && (
                  <span className="flex items-center gap-1.5 text-meta text-text-muted">
                    <AccountDot color={account.color} /> {account.email}
                  </span>
                )}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
