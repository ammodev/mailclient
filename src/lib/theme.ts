/** The five Workbench colour themes; light/dark is handled by next-themes (`.dark` on <html>). */
export const COLOR_THEMES = [
  { id: "deepslate", label: "Deepslate", light: "#1d6aa3", dark: "#58a6dc" },
  { id: "amethyst", label: "Amethyst", light: "#7144c6", dark: "#b48ef2" },
  { id: "copper", label: "Copper", light: "#a95a26", dark: "#dc8c55" },
  { id: "prismarine", label: "Prismarine", light: "#137a6c", dark: "#4cc2b0" },
  { id: "crimson", label: "Crimson", light: "#b3263c", dark: "#e75c70" },
] as const;

export type ColorTheme = (typeof COLOR_THEMES)[number]["id"];

const KEY = "surfmail.colorTheme";

export function storedColorTheme(): ColorTheme {
  const value = localStorage.getItem(KEY);
  return COLOR_THEMES.some((t) => t.id === value) ? (value as ColorTheme) : "deepslate";
}

export function applyColorTheme(theme: ColorTheme) {
  document.documentElement.dataset.colorTheme = theme;
  localStorage.setItem(KEY, theme);
}
