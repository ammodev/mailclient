/** A promise-free confirm dialog: `confirmAction(...)` opens it, `ConfirmHost` (mounted once) renders it. */
import { create } from "zustand";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { api, errorText, type Account } from "@/lib/api";
import { refreshAccounts, refreshMessages, setView } from "@/store/mail";

interface ConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
}

const useConfirm = create<{ request: ConfirmRequest | null; busy: boolean }>(() => ({ request: null, busy: false }));

export function confirmAction(request: ConfirmRequest) {
  useConfirm.setState({ request, busy: false });
}

export function confirmDeleteAccount(account: Account) {
  confirmAction({
    title: "Konto entfernen?",
    description: `${account.email} wird aus Surf Mail entfernt, samt der lokal zwischengespeicherten Mails und dem gespeicherten ${
      account.kind === "gmail" ? "Google-Zugang" : "Passwort"
    }. Auf dem Server bleibt alles erhalten.`,
    confirmLabel: "Entfernen",
    destructive: true,
    onConfirm: async () => {
      try {
        await api.deleteAccount(account.id);
        await refreshAccounts();
        setView({ kind: "unified", which: "inbox" });
        void refreshMessages();
        toast.success("Konto entfernt");
      } catch (error) {
        toast.error("Konto konnte nicht entfernt werden", { description: errorText(error) });
      }
    },
  });
}

export function ConfirmHost() {
  const { request, busy } = useConfirm();
  const close = () => useConfirm.setState({ request: null });
  return (
    <AlertDialog open={request !== null} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{request?.title}</AlertDialogTitle>
          <AlertDialogDescription>{request?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Abbrechen</AlertDialogCancel>
          <Button
            variant={request?.destructive ? "destructive" : "default"}
            disabled={busy}
            onClick={async () => {
              if (!request) return;
              useConfirm.setState({ busy: true });
              await request.onConfirm();
              close();
            }}
          >
            {request?.confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
