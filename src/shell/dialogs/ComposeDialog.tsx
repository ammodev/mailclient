/** Writing a new mail, a reply or a forward. Ctrl+Enter sends. */
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { Loader2, Paperclip, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { AccountDot } from "@/components/common";
import { api, errorText } from "@/lib/api";
import { signatureBlock } from "@/lib/compose";
import { splitRecipients } from "@/lib/format";
import { closeCompose, useMail } from "@/store/mail";

function FieldRow({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="flex min-h-9 items-center gap-3 border-b border-line px-4">
      <label htmlFor={htmlFor} className="w-16 shrink-0 text-meta font-medium text-text-muted">
        {label}
      </label>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

const inputClass = "h-9 min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint";

export function ComposeDialog() {
  const compose = useMail((s) => s.compose);
  const accounts = useMail((s) => s.accounts);
  const [accountId, setAccountId] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const toInput = useRef<HTMLInputElement>(null);
  const bodyInput = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!compose) return;
    const d = compose.draft;
    const account = accounts.find((a) => a.id === d.accountId);
    setAccountId(d.accountId);
    setTo((d.to ?? []).join(", "));
    setCc((d.cc ?? []).join(", "));
    setBcc((d.bcc ?? []).join(", "));
    setShowCc(Boolean(d.cc?.length || d.bcc?.length));
    setSubject(d.subject ?? "");
    setBody(d.body ?? signatureBlock(account));
    setAttachments(d.attachments ?? []);
    setSending(false);
    // Replies start in the body, new mails in the recipient field.
    setTimeout(() => {
      if (d.to?.length) {
        bodyInput.current?.focus();
        bodyInput.current?.setSelectionRange(0, 0);
      } else toInput.current?.focus();
    }, 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compose?.key]);

  const changeAccount = (id: string) => {
    const previous = accounts.find((a) => a.id === accountId);
    const next = accounts.find((a) => a.id === id);
    const oldSig = signatureBlock(previous);
    const newSig = signatureBlock(next);
    if (oldSig && body.includes(oldSig)) setBody(body.replace(oldSig, newSig));
    else if (!oldSig && newSig && !body.trim()) setBody(newSig);
    setAccountId(id);
  };

  const addAttachments = async () => {
    const picked = await open({ multiple: true, title: "Anhänge auswählen" });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    setAttachments((current) => [...current, ...paths.filter((p) => !current.includes(p))]);
  };

  const send = async () => {
    if (!compose || sending) return;
    const recipients = [...splitRecipients(to), ...splitRecipients(cc), ...splitRecipients(bcc)];
    if (recipients.length === 0) {
      toast.error("Bitte mindestens einen Empfänger angeben.");
      toInput.current?.focus();
      return;
    }
    setSending(true);
    try {
      await api.sendMessage({
        accountId,
        to: splitRecipients(to),
        cc: splitRecipients(cc),
        bcc: splitRecipients(bcc),
        subject,
        body,
        attachments,
        inReplyTo: compose.draft.inReplyTo ?? null,
        references: compose.draft.references ?? [],
        replyToMessage: compose.draft.replyToMessage ?? null,
      });
      toast.success("Mail gesendet");
      closeCompose();
    } catch (error) {
      toast.error("Senden fehlgeschlagen", { description: errorText(error) });
      setSending(false);
    }
  };

  const account = accounts.find((a) => a.id === accountId);

  return (
    <Dialog open={compose !== null} onOpenChange={(open) => !open && !sending && closeCompose()}>
      <DialogContent
        className="flex h-[min(760px,88vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
      >
        <DialogHeader className="border-b border-line px-4 py-3">
          <DialogTitle className="font-brand text-label tracking-[0.12em] uppercase">
            {compose?.draft.inReplyTo ? "Antworten" : compose?.draft.subject?.startsWith("Fwd") ? "Weiterleiten" : "Neue Mail"}
          </DialogTitle>
          <DialogDescription className="sr-only">Nachricht verfassen</DialogDescription>
        </DialogHeader>

        <FieldRow label="Von" htmlFor="compose-from">
          {account && <AccountDot color={account.color} />}
          <NativeSelect id="compose-from" value={accountId} onChange={(e) => changeAccount(e.target.value)} className="h-7 border-0 bg-transparent px-0 shadow-none">
            {accounts.map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {a.name ? `${a.name} <${a.email}>` : a.email}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </FieldRow>
        <FieldRow label="An" htmlFor="compose-to">
          <input
            ref={toInput}
            id="compose-to"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="name@beispiel.de, …"
            className={inputClass}
            spellCheck={false}
          />
          {!showCc && (
            <Button variant="ghost" size="xs" onClick={() => setShowCc(true)}>
              Cc/Bcc
            </Button>
          )}
        </FieldRow>
        {showCc && (
          <>
            <FieldRow label="Cc" htmlFor="compose-cc">
              <input id="compose-cc" value={cc} onChange={(e) => setCc(e.target.value)} className={inputClass} spellCheck={false} />
            </FieldRow>
            <FieldRow label="Bcc" htmlFor="compose-bcc">
              <input id="compose-bcc" value={bcc} onChange={(e) => setBcc(e.target.value)} className={inputClass} spellCheck={false} />
            </FieldRow>
          </>
        )}
        <FieldRow label="Betreff" htmlFor="compose-subject">
          <input id="compose-subject" value={subject} onChange={(e) => setSubject(e.target.value)} className={inputClass} />
        </FieldRow>

        <Textarea
          ref={bodyInput}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          aria-label="Nachricht"
          className="min-h-0 flex-1 resize-none rounded-none border-0 bg-surface px-4 py-3 text-[14px] leading-relaxed shadow-none focus-visible:ring-0"
        />

        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 border-t border-line px-4 py-2">
            {attachments.map((path) => (
              <span key={path} className="inline-flex h-7 max-w-60 items-center gap-1.5 rounded-(--radius-control) border border-line bg-surface-raised pr-1 pl-2 text-meta">
                <Paperclip className="size-3.5 shrink-0 text-text-muted" />
                <span className="truncate" title={path}>
                  {path.split(/[\\/]/).pop()}
                </span>
                <button
                  type="button"
                  aria-label="Anhang entfernen"
                  className="rounded-sm p-0.5 text-text-muted hover:text-text"
                  onClick={() => setAttachments(attachments.filter((a) => a !== path))}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2 border-t border-line bg-surface-raised px-3 py-2">
          <Button onClick={() => void send()} disabled={sending}>
            {sending ? <Loader2 className="animate-spin" /> : <Send />} Senden
          </Button>
          <Kbd className="hidden sm:inline-flex">Strg Enter</Kbd>
          <span className="flex-1" />
          <Button variant="ghost" onClick={() => void addAttachments()} disabled={sending}>
            <Paperclip /> Anhang
          </Button>
          <Button variant="ghost" onClick={closeCompose} disabled={sending}>
            Verwerfen
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
