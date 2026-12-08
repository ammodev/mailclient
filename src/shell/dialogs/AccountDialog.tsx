/**
 * Adding or editing an account. Gmail signs in through Google in the browser; IMAP accounts (OVH presets included)
 * are checked against the IMAP and SMTP server before they are saved.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ExternalLink, Loader2, Mail, Server } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, errorText, type Account, type ImapAccountInput, type Security } from "@/lib/api";
import { ACCOUNT_COLORS } from "@/lib/format";
import { closeAccountDialog, refreshAccounts, refreshSettings, setPage, setView, useMail } from "@/store/mail";

interface Preset {
  id: string;
  label: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  hint?: string;
}

const PRESETS: Preset[] = [
  {
    id: "ovh-mx",
    label: "OVH – MX Plan / Webhosting",
    imapHost: "ssl0.ovh.net",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "ssl0.ovh.net",
    smtpPort: 465,
    smtpSecurity: "tls",
    hint: "Benutzername ist die vollständige E-Mail-Adresse.",
  },
  {
    id: "ovh-pro",
    label: "OVH – E-Mail Pro",
    imapHost: "pro1.mail.ovh.net",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "pro1.mail.ovh.net",
    smtpPort: 587,
    smtpSecurity: "starttls",
    hint: "Der Server kann je nach Plattform pro1 … pro4 heißen; er steht im OVH-Kundencenter.",
  },
  {
    id: "gmail-app",
    label: "Gmail mit App-Passwort",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecurity: "tls",
    hint: "Nur nötig ohne Google-Anmeldung. Das App-Passwort erzeugst du unter myaccount.google.com/apppasswords.",
  },
  {
    id: "custom",
    label: "Anderer Anbieter",
    imapHost: "",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "",
    smtpPort: 465,
    smtpSecurity: "tls",
  },
];

function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {ACCOUNT_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={`Farbe ${color}`}
          aria-pressed={value === color}
          onClick={() => onChange(color)}
          className={cn("size-6 rounded-full border-2 border-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring", value === color && "border-text")}
          style={{ background: color }}
        />
      ))}
    </div>
  );
}

function nextColor(accounts: Account[]): string {
  return ACCOUNT_COLORS.find((c) => !accounts.some((a) => a.color === c)) ?? ACCOUNT_COLORS[accounts.length % ACCOUNT_COLORS.length];
}

function emptyImap(color: string): ImapAccountInput {
  const preset = PRESETS[0];
  return {
    name: "",
    email: "",
    imapHost: preset.imapHost,
    imapPort: preset.imapPort,
    imapSecurity: preset.imapSecurity,
    smtpHost: preset.smtpHost,
    smtpPort: preset.smtpPort,
    smtpSecurity: preset.smtpSecurity,
    username: "",
    color,
    signature: "",
  };
}

function ServerFields({
  label,
  host,
  port,
  security,
  onChange,
}: {
  label: string;
  host: string;
  port: number;
  security: Security;
  onChange: (patch: { host?: string; port?: number; security?: Security }) => void;
}) {
  return (
    <div className="grid grid-cols-[1fr_88px_130px] gap-2">
      <Field>
        <FieldLabel>{label}-Server</FieldLabel>
        <Input value={host} onChange={(e) => onChange({ host: e.target.value })} placeholder="mail.beispiel.de" spellCheck={false} />
      </Field>
      <Field>
        <FieldLabel>Port</FieldLabel>
        <Input type="number" value={port} onChange={(e) => onChange({ port: Number(e.target.value) })} />
      </Field>
      <Field>
        <FieldLabel>Verschlüsselung</FieldLabel>
        <NativeSelect value={security} onChange={(e) => onChange({ security: e.target.value as Security })}>
          <NativeSelectOption value="tls">SSL/TLS</NativeSelectOption>
          <NativeSelectOption value="starttls">STARTTLS</NativeSelectOption>
        </NativeSelect>
      </Field>
    </div>
  );
}

function ImapForm({ editing, onDone }: { editing: Account | null; onDone: () => void }) {
  const accounts = useMail((s) => s.accounts);
  const [form, setForm] = useState<ImapAccountInput>(() =>
    editing
      ? {
          id: editing.id,
          name: editing.name,
          email: editing.email,
          imapHost: editing.imapHost,
          imapPort: editing.imapPort,
          imapSecurity: editing.imapSecurity,
          smtpHost: editing.smtpHost,
          smtpPort: editing.smtpPort,
          smtpSecurity: editing.smtpSecurity,
          username: editing.username,
          color: editing.color,
          signature: editing.signature,
        }
      : emptyImap(nextColor(accounts)),
  );
  const [preset, setPreset] = useState(editing ? "custom" : PRESETS[0].id);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const patch = (p: Partial<ImapAccountInput>) => setForm((f) => ({ ...f, ...p }));
  const presetInfo = PRESETS.find((p) => p.id === preset);

  const applyPreset = (id: string) => {
    setPreset(id);
    const p = PRESETS.find((x) => x.id === id);
    if (p && id !== "custom") {
      patch({
        imapHost: p.imapHost,
        imapPort: p.imapPort,
        imapSecurity: p.imapSecurity,
        smtpHost: p.smtpHost,
        smtpPort: p.smtpPort,
        smtpSecurity: p.smtpSecurity,
      });
    }
  };

  const submit = async () => {
    if (!form.email.trim() || !form.imapHost.trim() || !form.smtpHost.trim()) {
      toast.error("Bitte E-Mail-Adresse und beide Server angeben.");
      return;
    }
    if (!editing && !password) {
      toast.error("Bitte das Passwort eingeben.");
      return;
    }
    setBusy(true);
    try {
      const account = await api.saveImapAccount(
        { ...form, username: form.username.trim() || form.email.trim(), name: form.name.trim() || form.email.trim() },
        password || null,
      );
      await refreshAccounts();
      toast.success(editing ? "Konto gespeichert" : `${account.email} hinzugefügt`, {
        description: editing ? undefined : "Die Ordner und Mails werden jetzt geladen.",
      });
      onDone();
    } catch (error) {
      toast.error("Verbindung fehlgeschlagen", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <FieldGroup className="gap-3">
        {!editing && (
          <Field>
            <FieldLabel>Anbieter</FieldLabel>
            <NativeSelect value={preset} onChange={(e) => applyPreset(e.target.value)}>
              {PRESETS.map((p) => (
                <NativeSelectOption key={p.id} value={p.id}>
                  {p.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {presetInfo?.hint && <FieldDescription>{presetInfo.hint}</FieldDescription>}
          </Field>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder="Max Mustermann" />
          </Field>
          <Field>
            <FieldLabel>E-Mail-Adresse</FieldLabel>
            <Input
              type="email"
              value={form.email}
              onChange={(e) => patch({ email: e.target.value })}
              placeholder="max@beispiel.de"
              spellCheck={false}
              autoFocus={!editing}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field>
            <FieldLabel>Benutzername</FieldLabel>
            <Input value={form.username} onChange={(e) => patch({ username: e.target.value })} placeholder={form.email || "wie E-Mail-Adresse"} spellCheck={false} />
          </Field>
          <Field>
            <FieldLabel>Passwort</FieldLabel>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={editing ? "unverändert lassen" : ""}
              autoComplete="new-password"
            />
          </Field>
        </div>
        <ServerFields
          label="IMAP"
          host={form.imapHost}
          port={form.imapPort}
          security={form.imapSecurity}
          onChange={(p) => patch({ imapHost: p.host ?? form.imapHost, imapPort: p.port ?? form.imapPort, imapSecurity: p.security ?? form.imapSecurity })}
        />
        <ServerFields
          label="SMTP"
          host={form.smtpHost}
          port={form.smtpPort}
          security={form.smtpSecurity}
          onChange={(p) => patch({ smtpHost: p.host ?? form.smtpHost, smtpPort: p.port ?? form.smtpPort, smtpSecurity: p.security ?? form.smtpSecurity })}
        />
        <Field>
          <FieldLabel>Farbe</FieldLabel>
          <ColorPicker value={form.color} onChange={(color) => patch({ color })} />
        </Field>
        <Field>
          <FieldLabel>Signatur</FieldLabel>
          <Textarea value={form.signature} onChange={(e) => patch({ signature: e.target.value })} rows={3} placeholder="Viele Grüße …" />
        </Field>
      </FieldGroup>
      <FieldDescription>Das Passwort wird in der Windows-Anmeldeinformationsverwaltung gespeichert, nicht in Surf Mail selbst.</FieldDescription>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone} disabled={busy}>
          Abbrechen
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="animate-spin" />} {busy ? "Verbindung wird geprüft …" : editing ? "Speichern" : "Konto hinzufügen"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function GoogleForm({ onDone }: { onDone: () => void }) {
  const accounts = useMail((s) => s.accounts);
  const settings = useMail((s) => s.settings);
  const [color, setColor] = useState(() => nextColor(accounts));
  const [clientId, setClientId] = useState(settings.googleClientId ?? "");
  const [clientSecret, setClientSecret] = useState(settings.googleClientSecret ?? "");
  const [busy, setBusy] = useState(false);
  const configured = Boolean(settings.googleClientId?.trim());

  const signIn = async () => {
    setBusy(true);
    try {
      if (!configured) {
        if (!clientId.trim()) {
          toast.error("Bitte die OAuth-Client-ID eintragen.");
          setBusy(false);
          return;
        }
        await api.setSetting("googleClientId", clientId.trim());
        await api.setSetting("googleClientSecret", clientSecret.trim());
        await refreshSettings();
      }
      const account = await api.addGoogleAccount(color);
      await refreshAccounts();
      toast.success(`${account.email} verbunden`, { description: "Die Ordner und Mails werden jetzt geladen." });
      onDone();
    } catch (error) {
      toast.error("Google-Anmeldung fehlgeschlagen", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-body text-text-muted">
        Surf Mail öffnet die Google-Anmeldung im Browser. Danach liest und sendet es über IMAP und SMTP mit einem Token – dein Google-Passwort sieht die App nie.
      </p>
      {!configured && (
        <FieldGroup className="gap-3 rounded-(--radius-panel) border border-line bg-surface-sunken p-3">
          <p className="text-meta text-text-muted">
            Einmalig nötig: eine eigene OAuth-Client-ID (Typ „Desktop-App“) aus der Google Cloud Console. Die Anleitung steht unter Einstellungen → Google-Anmeldung.
          </p>
          <Field>
            <FieldLabel>Client-ID</FieldLabel>
            <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="…apps.googleusercontent.com" spellCheck={false} />
          </Field>
          <Field>
            <FieldLabel>Client-Secret</FieldLabel>
            <Input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="GOCSPX-…" />
          </Field>
          <Button
            type="button"
            variant="link"
            className="h-auto justify-start p-0 text-meta"
            onClick={() => {
              onDone();
              setPage("settings");
            }}
          >
            <ExternalLink /> Zur Anleitung in den Einstellungen
          </Button>
        </FieldGroup>
      )}
      <Field>
        <FieldLabel>Farbe</FieldLabel>
        <ColorPicker value={color} onChange={setColor} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone} disabled={busy}>
          Abbrechen
        </Button>
        <Button onClick={() => void signIn()} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Mail />} {busy ? "Warte auf den Browser …" : "Mit Google anmelden"}
        </Button>
      </DialogFooter>
    </div>
  );
}

function GmailEditForm({ account, onDone }: { account: Account; onDone: () => void }) {
  const [name, setName] = useState(account.name);
  const [color, setColor] = useState(account.color);
  const [signature, setSignature] = useState(account.signature);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.updateAccount(account.id, { name, color, signature });
      await refreshAccounts();
      toast.success("Konto gespeichert");
      onDone();
    } catch (error) {
      toast.error("Speichern fehlgeschlagen", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  const reconnect = async () => {
    setBusy(true);
    try {
      await api.addGoogleAccount(color);
      await refreshAccounts();
      toast.success("Google-Zugang erneuert");
    } catch (error) {
      toast.error("Google-Anmeldung fehlgeschlagen", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel>Anzeigename</FieldLabel>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
          <FieldDescription>Erscheint als Absendername ({account.email}).</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>Farbe</FieldLabel>
          <ColorPicker value={color} onChange={setColor} />
        </Field>
        <Field>
          <FieldLabel>Signatur</FieldLabel>
          <Textarea value={signature} onChange={(e) => setSignature(e.target.value)} rows={3} />
        </Field>
      </FieldGroup>
      <DialogFooter className="sm:justify-between">
        <Button variant="outline" onClick={() => void reconnect()} disabled={busy}>
          Neu mit Google verbinden
        </Button>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onDone} disabled={busy}>
            Abbrechen
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />} Speichern
          </Button>
        </div>
      </DialogFooter>
    </div>
  );
}

function PatchOnlyFields({ account }: { account: Account }) {
  // IMAP accounts are edited with the full form (servers may change), Gmail ones only cosmetically.
  return account.kind === "gmail" ? <GmailEditForm account={account} onDone={closeAccountDialog} /> : <ImapForm editing={account} onDone={closeAccountDialog} />;
}

export function AccountDialog() {
  const { open, editing } = useMail((s) => s.accountDialog);
  const [tab, setTab] = useState("gmail");
  useEffect(() => {
    if (open && !editing) setTab("gmail");
  }, [open, editing]);

  const done = () => {
    closeAccountDialog();
    if (!editing) setView({ kind: "unified", which: "inbox" });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && closeAccountDialog()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-brand tracking-[0.12em] uppercase">{editing ? "Konto bearbeiten" : "Konto hinzufügen"}</DialogTitle>
          <DialogDescription>{editing ? editing.email : "Gmail über die Google-Anmeldung oder ein beliebiges IMAP-Postfach, zum Beispiel bei OVH."}</DialogDescription>
        </DialogHeader>
        {editing ? (
          <PatchOnlyFields account={editing} />
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
            <TabsList className="w-full">
              <TabsTrigger value="gmail">
                <Mail /> Gmail
              </TabsTrigger>
              <TabsTrigger value="imap">
                <Server /> IMAP / OVH
              </TabsTrigger>
            </TabsList>
            <TabsContent value="gmail">
              <GoogleForm onDone={done} />
            </TabsContent>
            <TabsContent value="imap">
              <ImapForm editing={null} onDone={done} />
            </TabsContent>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
