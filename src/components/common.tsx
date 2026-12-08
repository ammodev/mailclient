/** Small building blocks of the Workbench look shared by the shell and the pages. */
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function Tip({
  label,
  side = "bottom",
  children,
}: {
  label: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A ghost icon button with a tooltip; `label` doubles as the accessible name. */
export function IconButton({
  label,
  tip,
  side,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label"> & { label: string; tip?: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <Tip label={tip ?? label} side={side}>
      <Button variant="ghost" size="icon-sm" aria-label={label} className={cn("text-text-muted hover:text-text", className)} {...props} />
    </Tip>
  );
}

export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-(--radius-control) bg-primary font-brand text-[15px] leading-none font-semibold text-primary-foreground",
        className,
      )}
    >
      S
    </span>
  );
}

/** Uppercase panel heading in the brand font, with optional actions on the right. */
export function SectionLabel({ children, actions, className }: { children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-h-9 items-center gap-2 pt-1.5 pr-2 pb-1 pl-3", className)}>
      <h2 className="min-w-0 flex-1 truncate font-brand text-micro font-semibold tracking-[0.12em] text-text-muted uppercase">
        {children}
      </h2>
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </div>
  );
}

export function AccountDot({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden="true" className={cn("inline-block size-2 shrink-0 rounded-full", className)} style={{ background: color }} />;
}

/** Initials avatar tinted with the account or sender colour. */
export function Monogram({ text, color, className }: { text: string; color?: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-full border border-line bg-surface-raised text-label font-semibold text-text-muted",
        className,
      )}
      style={color ? { color, borderColor: `color-mix(in srgb, ${color} 40%, transparent)`, background: `color-mix(in srgb, ${color} 12%, transparent)` } : undefined}
    >
      {text}
    </span>
  );
}

/** A stable colour per sender address. */
export function senderColor(email: string): string {
  const palette = ["#58a6dc", "#4cbb7f", "#e0a83a", "#e5675e", "#b48ef2", "#4cc2b0", "#dc8c55", "#e75c70", "#8f9cac"];
  let hash = 0;
  for (const ch of email.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return palette[Math.abs(hash) % palette.length];
}
