/** Reply/forward entry points shared by the list, the reading pane, the palette and the shortcuts. */
import { toast } from "sonner";
import { api, errorText } from "@/lib/api";
import { draftFor, type ReplyMode } from "@/lib/compose";
import { openCompose, useMail } from "@/store/mail";

export async function replyTo(messageId: number, mode: ReplyMode) {
  try {
    const state = useMail.getState();
    const detail = state.detail?.summary.id === messageId ? state.detail : await api.getMessage(messageId, false);
    const account = state.accounts.find((a) => a.id === detail.summary.accountId);
    openCompose(await draftFor(mode, detail, account));
  } catch (error) {
    toast.error("Antwort konnte nicht vorbereitet werden", { description: errorText(error) });
  }
}
