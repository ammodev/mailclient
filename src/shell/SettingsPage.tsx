/** Settings: look, accounts, the Google OAuth client, privacy, notifications and updates. */
import { useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Bell, BellOff, Check, Laptop, Loader2, Moon, Pencil, Plus, RefreshCw, Sun, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { AccountDot, IconButton, SectionLabel } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api, errorText } from "@/lib/api";
import { COLOR_THEMES, applyColorTheme, storedColorTheme, type ColorTheme } from "@/lib/theme";
import { FONT_SCALES, UI_SCALES, percent, setFontScale, setUiScale, useDisplayPreferences } from "@/lib/display";
import { checkForUpdates } from "@/lib/updater";
import { openAccountDialog, refreshSettings, setAccountNotify, useMail } from "@/store/mail";
import { confirmDeleteAccount } from "./dialogs/confirm";

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-(--radius-panel) border border-line bg-surface">
      <div className="border-b border-line px-4 py-3">
        <h2 className="font-brand text-label font-semibold tracking-[0.12em] text-text uppercase">{title}</h2>
        {description && <p className="mt-0.5 text-meta text-text-muted">{description}</p>}
      </div>
      <div className="flex flex-col gap-4 px-4 py-4">{children}</div>
    </section>
  );
}

function ToggleRow({ title, description, checked, onChange }: { title: string; description: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-start gap-4">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-label font-medium text-text">{title}</span>
        <span className="text-meta text-text-muted">{description}</span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function Appearance() {
  const { theme, setTheme } = useTheme();
  const [color, setColor] = useState<ColorTheme>(storedColorTheme);
  const modes = [
    { id: "light", label: "Hell", icon: Sun },
    { id: "dark", label: "Dunkel", icon: Moon },
    { id: "system", label: "System", icon: Laptop },
  ];
  return (
    <Section title="Darstellung" description="Die Farbschemata des NexoBuilder-Workbench-Designs, jeweils hell und dunkel.">
      <div className="flex flex-col gap-2">
        <span className="text-label font-medium">Modus</span>
        <div className="inline-flex w-fit rounded-(--radius-control) border border-line bg-surface-sunken p-0.5">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setTheme(m.id)}
              aria-pressed={theme === m.id}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-[3px] px-3 text-meta text-text-muted outline-none hover:text-text",
                theme === m.id && "bg-surface text-text shadow-sm",
              )}
            >
              <m.icon className="size-3.5" /> {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-label font-medium">Farbschema</span>
        <div className="grid grid-cols-5 gap-2">
          {COLOR_THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              data-color-theme={t.id}
              onClick={() => {
                applyColorTheme(t.id);
                setColor(t.id);
              }}
              aria-pressed={color === t.id}
              className={cn(
                "flex flex-col overflow-hidden rounded-(--radius-panel) border border-line text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                color === t.id && "ring-2 ring-primary",
              )}
            >
              <span className="flex h-12 gap-1 bg-canvas p-1.5">
                <span className="w-3 rounded-sm bg-surface" />
                <span className="flex flex-1 flex-col gap-1 rounded-sm bg-surface p-1">
                  <span className="h-1.5 w-3/4 rounded-full bg-primary" />
                  <span className="h-1 w-1/2 rounded-full bg-line" />
                  <span className="h-1 w-2/3 rounded-full bg-line" />
                </span>
              </span>
              <span className="flex items-center justify-between gap-1 border-t border-line bg-surface px-2 py-1.5 text-meta text-text">
                {t.label}
                {color === t.id && <Check className="size-3.5 text-primary" />}
              </span>
            </button>
          ))}
        </div>
      </div>
    </Section>
  );
}

function Accounts() {
  const accounts = useMail((s) => s.accounts);
  const sync = useMail((s) => s.sync);
  return (
    <Section title="Konten" description="Rechtsklick auf ein Konto in der Seitenleiste bietet dieselben Aktionen.">
      <div className="flex flex-col divide-y divide-line rounded-(--radius-control) border border-line">
        {accounts.length === 0 && <p className="px-3 py-3 text-meta text-text-muted">Noch keine Konten eingerichtet.</p>}
        {accounts.map((a) => (
          <div key={a.id} className="flex items-center gap-3 px-3 py-2">
            <AccountDot color={a.color} className="size-2.5" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-label font-medium">{a.name || a.email}</span>
              <span className="truncate text-meta text-text-muted">
                {a.email} · {a.imapHost}
                {sync[a.id]?.state === "error" && <span className="text-warning"> · {sync[a.id]?.error}</span>}
              </span>
            </div>
            <Badge variant="outline">{a.kind === "gmail" ? "Gmail" : "IMAP"}</Badge>
            <IconButton label="Bearbeiten" onClick={() => openAccountDialog(a)}>
              <Pencil />
            </IconButton>
            <IconButton label="Entfernen" onClick={() => confirmDeleteAccount(a)} className="hover:text-destructive">
              <Trash2 />
            </IconButton>
          </div>
        ))}
      </div>
      <Button variant="outline" className="w-fit" onClick={() => openAccountDialog(null)}>
        <Plus /> Konto hinzufügen
      </Button>
    </Section>
  );
}

function GoogleClient() {
  const settings = useMail((s) => s.settings);
  const [clientId, setClientId] = useState(settings.googleClientId ?? "");
  const [clientSecret, setClientSecret] = useState(settings.googleClientSecret ?? "");
  const dirty = clientId !== (settings.googleClientId ?? "") || clientSecret !== (settings.googleClientSecret ?? "");
  const save = async () => {
    try {
      await api.setSetting("googleClientId", clientId.trim());
      await api.setSetting("googleClientSecret", clientSecret.trim());
      await refreshSettings();
      toast.success("Google-Zugangsdaten gespeichert");
    } catch (error) {
      toast.error("Speichern fehlgeschlagen", { description: errorText(error) });
    }
  };
  const link = (url: string, label: string) => (
    <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => void api.openExternal(url)}>
      {label}
    </button>
  );
  return (
    <Section title="Google-Anmeldung" description="Gmail-Konten melden sich über deinen eigenen OAuth-Client an. Das musst du nur einmal einrichten.">
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-body text-text-muted marker:font-mono marker:text-text-faint">
        <li>
          In der {link("https://console.cloud.google.com/projectcreate", "Google Cloud Console")} ein neues Projekt anlegen, z. B. „Surf Mail“.
        </li>
        <li>
          Unter {link("https://console.cloud.google.com/apis/library/gmail.googleapis.com", "APIs & Dienste → Bibliothek")} die <span className="text-text">Gmail API</span> aktivieren.
        </li>
        <li>
          {link("https://console.cloud.google.com/auth/branding", "Google Auth Platform")} einrichten: Zielgruppe <span className="text-text">Extern</span>, App-Name und deine E-Mail eintragen. Unter <span className="text-text">Datenzugriff</span> den Bereich{" "}
          <code className="rounded-sm bg-surface-sunken px-1 font-mono text-meta text-text">https://mail.google.com/</code> hinzufügen.
        </li>
        <li>
          Unter <span className="text-text">Zielgruppe</span> auf <span className="text-text">App veröffentlichen</span> klicken (Status „In Produktion“). Sonst läuft die Anmeldung alle 7 Tage ab. Eine Prüfung durch Google ist für die eigene Nutzung nicht nötig; beim Anmelden erscheint der Hinweis „Google hat diese App nicht überprüft“ → <span className="text-text">Erweitert → Weiter zu Surf Mail</span>.
        </li>
        <li>
          Unter {link("https://console.cloud.google.com/auth/clients", "Clients")} einen Client vom Typ <span className="text-text">Desktop-App</span> erstellen und Client-ID und Client-Secret hier eintragen.
        </li>
      </ol>
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel>Client-ID</FieldLabel>
          <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="…apps.googleusercontent.com" spellCheck={false} />
        </Field>
        <Field>
          <FieldLabel>Client-Secret</FieldLabel>
          <Input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="GOCSPX-…" />
        </Field>
      </div>
      <FieldDescription>Google behandelt das Secret einer Desktop-App nicht als geheim; die Anmeldung ist zusätzlich mit PKCE abgesichert.</FieldDescription>
      <Button className="w-fit" disabled={!dirty} onClick={() => void save()}>
        Speichern
      </Button>
    </Section>
  );
}

function Privacy() {
  const settings = useMail((s) => s.settings);
  const toggle = async (key: string, value: boolean) => {
    await api.setSetting(key, String(value));
    await refreshSettings();
  };
  return (
    <Section title="Datenschutz">
      <ToggleRow
        title="Externe Bilder blockieren"
        description="Bilder von fremden Servern (oft Tracking-Pixel) werden erst nach einem Klick geladen."
        checked={settings.blockRemote !== "false"}
        onChange={(v) => void toggle("blockRemote", v)}
      />
    </Section>
  );
}

function Notifications() {
  const settings = useMail((s) => s.settings);
  const accounts = useMail((s) => s.accounts);
  const enabled = settings.notifications !== "false";
  return (
    <Section title="Benachrichtigungen" description="Windows-Benachrichtigung für neue ungelesene Mails im Posteingang.">
      <ToggleRow
        title="Benachrichtigungen erlauben"
        description="Hauptschalter: aus heißt keine Benachrichtigung, egal was bei den Konten eingestellt ist."
        checked={enabled}
        onChange={async (v) => {
          await api.setSetting("notifications", String(v));
          await refreshSettings();
        }}
      />
      {accounts.length > 0 && (
        <div className={cn("flex flex-col gap-2", !enabled && "opacity-50")}>
          <span className="text-label font-medium text-text">Pro Konto</span>
          <div className="flex flex-col divide-y divide-line rounded-(--radius-control) border border-line">
            {accounts.map((a) => (
              <label key={a.id} className="flex items-center gap-3 px-3 py-2">
                <AccountDot color={a.color} className="size-2.5" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-label font-medium">{a.name || a.email}</span>
                  <span className="truncate text-meta text-text-muted">{a.email}</span>
                </span>
                {a.notify ? <Bell className="size-3.5 text-text-muted" /> : <BellOff className="size-3.5 text-text-muted" />}
                <Switch checked={a.notify} disabled={!enabled} onCheckedChange={(v) => setAccountNotify(a.id, v)} aria-label={`Benachrichtigungen für ${a.email}`} />
              </label>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}

function Updates() {
  const [version, setVersion] = useState("");
  const [checking, setChecking] = useState(false);
  const [auto, setAuto] = useState(() => localStorage.getItem("surfmail.autoUpdate") !== "false");
  useEffect(() => {
    void getVersion().then(setVersion);
  }, []);
  return (
    <Section title="Updates" description="Neue Versionen kommen signiert über GitHub Releases und werden mit einem Klick installiert.">
      <div className="flex items-center gap-3">
        <span className="text-body">
          Installiert: <span className="font-mono text-text">v{version}</span>
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            await checkForUpdates(false);
            setChecking(false);
          }}
        >
          {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />} Nach Updates suchen
        </Button>
      </div>
      <ToggleRow
        title="Beim Start nach Updates suchen"
        description="Ist eine neue Version da, erscheint ein Hinweis zum Installieren."
        checked={auto}
        onChange={(v) => {
          setAuto(v);
          localStorage.setItem("surfmail.autoUpdate", String(v));
        }}
      />
    </Section>
  );
}

function ScaleRow({ title, description, values, value, onChange }: { title: string; description: string; values: readonly number[]; value: number; onChange: (value: number) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="flex flex-col gap-0.5">
        <span className="text-label font-medium text-text">{title}</span>
        <span className="text-meta text-text-muted">{description}</span>
      </span>
      <div className="inline-flex w-fit rounded-(--radius-control) border border-line bg-surface-sunken p-0.5">
        {values.map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => onChange(v)}
            aria-pressed={value === v}
            className={cn(
              "flex h-7 items-center rounded-[3px] px-3 font-mono text-meta text-text-muted tabular-nums outline-none hover:text-text",
              value === v && "bg-surface text-text shadow-sm",
            )}
          >
            {percent(v)}
          </button>
        ))}
      </div>
    </div>
  );
}

function Scaling() {
  const { uiScale, fontScale } = useDisplayPreferences();
  return (
    <Section title="Größe" description="Gilt nur für dieses Gerät.">
      <ScaleRow
        title="GUI-Skalierung"
        description="Vergrößert oder verkleinert die gesamte Oberfläche. Auch mit Strg + Plus, Strg + Minus und Strg + 0."
        values={UI_SCALES}
        value={uiScale}
        onChange={setUiScale}
      />
      <ScaleRow
        title="Schriftgröße"
        description="Ändert nur die Textgröße in Listen, Menüs und im Nachrichteninhalt, das Layout bleibt gleich."
        values={FONT_SCALES}
        value={fontScale}
        onChange={setFontScale}
      />
    </Section>
  );
}

export function SettingsPage() {
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-canvas">
      <SectionLabel className="border-b border-line bg-surface">Einstellungen</SectionLabel>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
          <Appearance />
          <Scaling />
          <Accounts />
          <GoogleClient />
          <Notifications />
          <Privacy />
          <Updates />
        </div>
      </div>
    </div>
  );
}
