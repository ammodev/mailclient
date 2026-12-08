/** Keyboard shortcuts of the mail view. Single-letter keys are ignored while typing or with a dialog open. */
import { useEffect } from "react";
import { archive, openCompose, remove, setPaletteOpen, step, syncAll, toggleFlagged, toggleSeen, useMail } from "@/store/mail";
import { stepUiScale } from "@/lib/display";
import { replyTo } from "./actions";

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const state = useMail.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(!state.paletteOpen);
        return;
      }
      if (ctrl && e.key.toLowerCase() === "n") {
        e.preventDefault();
        openCompose();
        return;
      }
      if (ctrl && (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0")) {
        e.preventDefault();
        stepUiScale(e.key === "-" ? -1 : e.key === "0" ? 0 : 1);
        return;
      }
      if (e.key === "F5" || (ctrl && e.key.toLowerCase() === "r")) {
        e.preventDefault();
        syncAll();
        return;
      }
      const dialogOpen = state.compose !== null || state.accountDialog.open || state.paletteOpen || document.querySelector("[role=dialog],[role=alertdialog]");
      if (ctrl || e.altKey || isTyping(e.target) || dialogOpen || state.page !== "mail") return;

      const id = state.selectedId;
      const message = state.messages.find((m) => m.id === id) ?? (state.detail?.summary.id === id ? state.detail?.summary : undefined);
      switch (e.key) {
        case "/":
          e.preventDefault();
          document.getElementById("global-search")?.focus();
          return;
        case "j":
        case "ArrowDown":
          e.preventDefault();
          step(1);
          return;
        case "k":
        case "ArrowUp":
          e.preventDefault();
          step(-1);
          return;
      }
      if (id === null || !message) return;
      switch (e.key) {
        case "r":
          e.preventDefault();
          void replyTo(id, "reply");
          break;
        case "R":
          e.preventDefault();
          void replyTo(id, "replyAll");
          break;
        case "f":
          e.preventDefault();
          void replyTo(id, "forward");
          break;
        case "e":
          e.preventDefault();
          void archive([id]);
          break;
        case "Delete":
        case "#":
          e.preventDefault();
          void remove([id]);
          break;
        case "s":
          e.preventDefault();
          toggleFlagged([id], !message.flagged);
          break;
        case "u":
          e.preventDefault();
          toggleSeen([id], !message.seen);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
