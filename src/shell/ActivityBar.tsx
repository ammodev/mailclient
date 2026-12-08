/** The narrow rail on the left: mail, add account and settings. */
import type { ReactNode } from "react";
import { CalendarDays, Mail, Plus, Settings } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/common";
import { openAccountDialog, setPage, useMail } from "@/store/mail";

function RailButton({
  label,
  hint,
  active,
  badge,
  onClick,
  children,
}: {
  label: string;
  hint: string;
  active?: boolean;
  badge?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tip
      side="right"
      label={
        <span className="flex flex-col">
          <span className="font-medium">{label}</span>
          <span className="opacity-70">{hint}</span>
        </span>
      }
    >
      <button
        type="button"
        aria-label={label}
        aria-current={active ? "true" : undefined}
        onClick={onClick}
        className={cn(
          "relative grid size-8.5 place-items-center rounded-(--radius-control) text-text-muted outline-none hover:bg-muted hover:text-text",
          "focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4.5",
          active && "bg-accent-soft text-primary hover:bg-accent-soft hover:text-primary",
        )}
      >
        {active && <span aria-hidden="true" className="absolute inset-y-1.5 -left-1.5 w-0.5 rounded-full bg-primary" />}
        {children}
        {badge !== undefined && badge > 0 && (
          <span className="pointer-events-none absolute top-0.5 right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-primary px-0.5 font-mono text-[10px] leading-none font-medium text-primary-foreground">
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </button>
    </Tip>
  );
}

export function ActivityBar() {
  const page = useMail((s) => s.page);
  const unread = useMail((s) => s.folders.filter((f) => f.role === "inbox").reduce((sum, f) => sum + f.unread, 0));
  return (
    <nav aria-label="Bereiche" className="flex w-11.5 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2">
      <RailButton label="Mail" hint="Postfächer und Nachrichten" active={page === "mail"} badge={unread} onClick={() => setPage("mail")}>
        <Mail />
      </RailButton>
      <RailButton label="Kalender" hint="Abonnierte ICS-Kalender" active={page === "calendar"} onClick={() => setPage("calendar")}>
        <CalendarDays />
      </RailButton>
      <span className="flex-1" />
      <RailButton label="Konto hinzufügen" hint="Gmail oder IMAP (z. B. OVH)" onClick={() => openAccountDialog(null)}>
        <Plus />
      </RailButton>
      <RailButton label="Einstellungen" hint="Konten, Design, Google, Updates" active={page === "settings"} onClick={() => setPage("settings")}>
        <Settings />
      </RailButton>
    </nav>
  );
}
