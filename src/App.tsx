/**
 * The app frame: the top bar over the workbench (activity bar, folder panel, message list, reading pane) or the
 * settings page. Mounts the dialogs, the command palette and the toasts once, and listens to backend events.
 */
import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { Loader2 } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SyncStatus } from "@/lib/api";
import { checkForUpdates } from "@/lib/updater";
import { init, refreshAccounts, refreshFolders, refreshMessages, setSyncStatus, useMail } from "@/store/mail";
import { loadCalendars } from "@/store/calendar";
import { ActivityBar } from "@/shell/ActivityBar";
import { CalendarDialog } from "@/shell/calendar/CalendarDialog";
import { CalendarPage } from "@/shell/calendar/CalendarPage";
import { CommandPalette } from "@/shell/CommandPalette";
import { MessageList } from "@/shell/MessageList";
import { ReadingPane } from "@/shell/ReadingPane";
import { SettingsPage } from "@/shell/SettingsPage";
import { Sidebar } from "@/shell/Sidebar";
import { TopBar } from "@/shell/TopBar";
import { AccountDialog } from "@/shell/dialogs/AccountDialog";
import { ComposeDialog } from "@/shell/dialogs/ComposeDialog";
import { ConfirmHost } from "@/shell/dialogs/confirm";
import { useShortcuts } from "@/shell/useShortcuts";

/** Coalesces bursts of "mail-changed" events (one per synced folder) into one reload. */
function useBackendEvents() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void refreshFolders();
        void refreshMessages();
      }, 250);
    };
    const unlisten = Promise.all([
      listen("mail-changed", reload),
      listen<SyncStatus>("sync-status", (e) => setSyncStatus(e.payload)),
      listen("accounts-changed", () => void refreshAccounts()),
      listen("calendars-changed", () => void loadCalendars()),
    ]);
    return () => {
      clearTimeout(timer);
      void unlisten.then((fns) => fns.forEach((fn) => fn()));
    };
  }, []);
}

function Workbench() {
  const page = useMail((s) => s.page);
  return (
    <div className="flex min-h-0 min-w-0">
      <ActivityBar />
      {page === "mail" ? (
        <>
          <Sidebar />
          <MessageList />
          <ReadingPane />
        </>
      ) : page === "calendar" ? (
        <CalendarPage />
      ) : (
        <SettingsPage />
      )}
    </div>
  );
}

export default function App() {
  const ready = useMail((s) => s.ready);
  useBackendEvents();
  useShortcuts();

  useEffect(() => {
    void init();
    if (localStorage.getItem("surfmail.autoUpdate") !== "false" && !import.meta.env.DEV) {
      const timer = setTimeout(() => void checkForUpdates(true), 4000);
      return () => clearTimeout(timer);
    }
  }, []);

  return (
    <TooltipProvider delay={400}>
      <div className="grid h-screen grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background text-foreground">
        <TopBar />
        {ready ? (
          <Workbench />
        ) : (
          <div className="grid place-items-center text-text-muted">
            <Loader2 className="size-5 animate-spin" />
          </div>
        )}
      </div>
      <CommandPalette />
      <ComposeDialog />
      <AccountDialog />
      <CalendarDialog />
      <ConfirmHost />
      <Toaster position="bottom-right" closeButton />
    </TooltipProvider>
  );
}
