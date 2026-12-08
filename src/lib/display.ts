/**
 * Per-device display preferences: the GUI scale (zooms the whole webview, layout included) and the font size
 * (scales only the text tokens through `--font-scale`, plus the mail body). Both live in localStorage like the
 * colour theme, so a laptop and a desktop can differ.
 */
import { useSyncExternalStore } from "react";

export const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;
export const FONT_SCALES = [0.9, 1, 1.1, 1.2, 1.35] as const;

const UI_KEY = "surfmail.uiScale";
const FONT_KEY = "surfmail.fontScale";

function stored(key: string, allowed: readonly number[]): number {
  const value = Number(localStorage.getItem(key));
  return allowed.includes(value) ? value : 1;
}

let uiScale = stored(UI_KEY, UI_SCALES);
let fontScale = stored(FONT_KEY, FONT_SCALES);
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

async function applyUiScale(value: number) {
  if ("__TAURI_INTERNALS__" in window) {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().setZoom(value);
  } else {
    // Browser preview: CSS zoom is close enough.
    document.documentElement.style.zoom = String(value);
  }
}

function applyFontScale(value: number) {
  document.documentElement.style.setProperty("--font-scale", String(value));
}

/** Applies the stored preferences; call once at startup. */
export function applyDisplayPreferences() {
  applyFontScale(fontScale);
  if (uiScale !== 1) void applyUiScale(uiScale).catch(() => undefined);
}

export function setUiScale(value: number) {
  uiScale = value;
  localStorage.setItem(UI_KEY, String(value));
  void applyUiScale(value).catch(() => undefined);
  notify();
}

export function setFontScale(value: number) {
  fontScale = value;
  localStorage.setItem(FONT_KEY, String(value));
  applyFontScale(value);
  notify();
}

/** Steps the GUI scale up or down one notch (Ctrl +/-), or back to 100% with 0. */
export function stepUiScale(direction: 1 | -1 | 0) {
  if (direction === 0) return setUiScale(1);
  const index = UI_SCALES.indexOf(uiScale as (typeof UI_SCALES)[number]);
  const next = UI_SCALES[Math.min(UI_SCALES.length - 1, Math.max(0, (index < 0 ? 2 : index) + direction))];
  if (next !== uiScale) setUiScale(next);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDisplayPreferences() {
  const ui = useSyncExternalStore(subscribe, () => uiScale);
  const font = useSyncExternalStore(subscribe, () => fontScale);
  return { uiScale: ui, fontScale: font };
}

export const percent = (value: number) => `${Math.round(value * 100)} %`;
