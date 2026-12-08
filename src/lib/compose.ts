/** Builds reply and forward drafts from an opened message. */
import { api, type Account, type Addr, type Draft, type MessageDetail } from "./api";
import { addrLabel, fullDate, prefixSubject } from "./format";

export type ReplyMode = "reply" | "replyAll" | "forward";

export function plainBody(detail: MessageDetail): string {
  if (detail.text?.trim()) return detail.text;
  if (!detail.html) return "";
  const doc = new DOMParser().parseFromString(detail.html, "text/html");
  return doc.body.innerText || doc.body.textContent || "";
}

export function signatureBlock(account: Account | undefined): string {
  return account?.signature.trim() ? `\n\n-- \n${account.signature.trim()}` : "";
}

function sender(detail: MessageDetail): Addr {
  return { name: detail.summary.fromName || null, email: detail.summary.fromEmail };
}

function quote(detail: MessageDetail): string {
  const lines = plainBody(detail).replace(/\r\n/g, "\n").trimEnd().split("\n");
  const header = `Am ${fullDate(detail.summary.date)} schrieb ${addrLabel(sender(detail))}:`;
  return `${header}\n${lines.map((l) => `> ${l}`).join("\n")}`;
}

function forwardBlock(detail: MessageDetail): string {
  const rows = [
    "---------- Weitergeleitete Nachricht ----------",
    `Von: ${addrLabel(sender(detail))}`,
    `Datum: ${fullDate(detail.summary.date)}`,
    `Betreff: ${detail.summary.subject}`,
    `An: ${detail.to.map(addrLabel).join(", ")}`,
  ];
  if (detail.cc.length) rows.push(`Cc: ${detail.cc.map(addrLabel).join(", ")}`);
  return `${rows.join("\n")}\n\n${plainBody(detail).trimEnd()}`;
}

function unique(addrs: Addr[], exclude: string[]): string[] {
  const seen = new Set(exclude.map((e) => e.toLowerCase()));
  const out: string[] = [];
  for (const a of addrs) {
    const key = a.email.toLowerCase();
    if (!a.email || seen.has(key)) continue;
    seen.add(key);
    out.push(addrLabel(a));
  }
  return out;
}

export async function draftFor(mode: ReplyMode, detail: MessageDetail, account: Account | undefined): Promise<Partial<Draft>> {
  const own = account ? [account.email] : [];
  const signature = signatureBlock(account);
  const references = [...detail.references, ...(detail.messageId ? [detail.messageId] : [])];

  if (mode === "forward") {
    const attachments = detail.attachments.length
      ? await api.attachmentFiles(detail.summary.id, detail.attachments.length)
      : [];
    return {
      accountId: detail.summary.accountId,
      subject: prefixSubject("Fwd", detail.summary.subject),
      body: `${signature}\n\n${forwardBlock(detail)}`,
      attachments,
      to: [],
      cc: [],
    };
  }

  const primary = detail.replyTo.length ? detail.replyTo : [sender(detail)];
  const to = unique(primary, own);
  const cc = mode === "replyAll" ? unique([...detail.to, ...detail.cc], [...own, ...primary.map((a) => a.email)]) : [];
  return {
    accountId: detail.summary.accountId,
    to,
    cc,
    subject: prefixSubject("Re", detail.summary.subject),
    body: `${signature}\n\n${quote(detail)}`,
    inReplyTo: detail.messageId,
    references,
    replyToMessage: detail.summary.id,
  };
}
