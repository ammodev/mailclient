import React from "react";
import ReactDOM from "react-dom/client";
import { ThemeProvider } from "next-themes";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/chakra-petch/500.css";
import "@fontsource/chakra-petch/600.css";
import "./index.css";
import App from "./App";
import { applyColorTheme, storedColorTheme } from "./lib/theme";
import { applyDisplayPreferences } from "./lib/display";

applyColorTheme(storedColorTheme());
applyDisplayPreferences();

// The webview's own context menu (reload, inspect) makes no sense in a desktop app.
if (!import.meta.env.DEV) {
  window.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement;
    if (!target.closest("input, textarea, [contenteditable]")) e.preventDefault();
  });
}

async function start() {
  // `pnpm dev` in a plain browser: sample data instead of the Rust side.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    (await import("./dev/mock")).installMock();
  }
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem storageKey="surfmail.mode" disableTransitionOnChange>
        <App />
      </ThemeProvider>
    </React.StrictMode>,
  );
}

void start();
