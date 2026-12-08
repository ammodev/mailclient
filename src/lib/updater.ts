/** Checks GitHub Releases for a newer signed build and installs it on request. */
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { toast } from "sonner";
import { errorText } from "./api";

export async function installUpdate(update: Update) {
  const id = toast.loading(`Update ${update.version} wird geladen …`);
  try {
    let total = 0;
    let done = 0;
    await update.downloadAndInstall((event) => {
      if (event.event === "Started") total = event.data.contentLength ?? 0;
      if (event.event === "Progress") {
        done += event.data.chunkLength;
        if (total) toast.loading(`Update ${update.version} wird geladen … ${Math.round((done / total) * 100)} %`, { id });
      }
      if (event.event === "Finished") toast.loading("Update wird installiert …", { id });
    });
    toast.success("Update installiert – Surf Mail startet neu.", { id });
    await relaunch();
  } catch (error) {
    toast.error("Update fehlgeschlagen", { id, description: errorText(error) });
  }
}

/** Looks for an update; `silent` skips the "you are up to date" and error toasts (used on startup). */
export async function checkForUpdates(silent: boolean): Promise<Update | null> {
  try {
    const update = await check();
    if (!update) {
      if (!silent) toast.success("Surf Mail ist aktuell.");
      return null;
    }
    toast(`Update ${update.version} verfügbar`, {
      description: update.body?.slice(0, 200) || "Eine neue Version von Surf Mail ist bereit.",
      duration: Infinity,
      action: { label: "Installieren", onClick: () => void installUpdate(update) },
    });
    return update;
  } catch (error) {
    if (!silent) toast.error("Update-Prüfung fehlgeschlagen", { description: errorText(error) });
    return null;
  }
}
