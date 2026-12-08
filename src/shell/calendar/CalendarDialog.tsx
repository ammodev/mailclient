/** Subscribing to or editing an iCalendar feed. A new address is fetched once before it is saved. */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, errorText, type CalendarSub } from "@/lib/api";
import { ACCOUNT_COLORS } from "@/lib/format";
import { closeCalendarDialog, loadCalendars, useCalendar } from "@/store/calendar";
import { confirmAction } from "@/shell/dialogs/confirm";

export function confirmDeleteCalendar(sub: CalendarSub) {
  confirmAction({
    title: "Abo entfernen?",
    description: `„${sub.name}“ verschwindet aus dem Kalender. Der Kalender selbst bleibt bei seinem Anbieter unverändert.`,
    confirmLabel: "Entfernen",
    destructive: true,
    onConfirm: async () => {
      try {
        await api.deleteCalendar(sub.id);
        await loadCalendars();
        toast.success("Abo entfernt");
      } catch (error) {
        toast.error("Abo konnte nicht entfernt werden", { description: errorText(error) });
      }
    },
  });
}

function nextColor(subs: CalendarSub[]): string {
  return ACCOUNT_COLORS.find((c) => !subs.some((s) => s.color === c)) ?? ACCOUNT_COLORS[subs.length % ACCOUNT_COLORS.length];
}

export function CalendarDialog() {
  const { open, sub } = useCalendar((s) => s.dialog);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [color, setColor] = useState(ACCOUNT_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setUrl(sub?.url ?? "");
    setName(sub?.name ?? "");
    setColor(sub?.color ?? nextColor(useCalendar.getState().subs));
    setError(null);
    setBusy(false);
  }, [open, sub]);

  const submit = async () => {
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (sub) {
        await api.updateCalendar(sub.id, { name: name.trim() || sub.name, url, color, enabled: sub.enabled });
        toast.success("Kalender gespeichert");
      } else {
        const created = await api.addCalendar(url, name, color);
        toast.success(`„${created.name}“ abonniert`);
      }
      closeCalendarDialog();
      await loadCalendars();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && closeCalendarDialog()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{sub ? "Kalender bearbeiten" : "Kalender abonnieren"}</DialogTitle>
          <DialogDescription>
            Eine ICS-Adresse (https:// oder webcal://), etwa die „geheime Adresse im iCal-Format“ eines Google-Kalenders oder ein Dienstplan-Export. Der
            Kalender wird nur gelesen und alle 30 Minuten neu geladen.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="calendar-url">ICS-Adresse</FieldLabel>
              <Input
                id="calendar-url"
                autoFocus
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/kalender.ics"
                spellCheck={false}
                className="font-mono"
              />
              {error && <FieldDescription className="text-destructive">{error}</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor="calendar-name">Name</FieldLabel>
              <Input id="calendar-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Aus dem Feed übernehmen" />
              {!sub && <FieldDescription>Leer lassen, um den Namen aus dem Kalender zu verwenden.</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel>Farbe</FieldLabel>
              <div className="flex flex-wrap gap-1.5">
                {ACCOUNT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Farbe ${c}`}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    className={cn(
                      "size-6 rounded-full border-2 border-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      color === c && "border-text",
                    )}
                    style={{ background: c }}
                  />
                ))}
              </div>
            </Field>
          </FieldGroup>
          <DialogFooter className="mt-5">
            <Button type="button" variant="outline" disabled={busy} onClick={closeCalendarDialog}>
              Abbrechen
            </Button>
            <Button type="submit" disabled={busy || !url.trim()}>
              {busy && <Loader2 className="animate-spin" />}
              {sub ? "Speichern" : busy ? "Wird geladen …" : "Abonnieren"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
