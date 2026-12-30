/**
 * CRT color themes.
 *
 * Palettes live in globals.css under [data-theme="..."]. This file holds the
 * metadata used by the theme switcher.
 */

export const THEME_STORAGE_KEY = "lava-theme";

export type ThemeKey = "amber" | "green" | "cyan" | "magenta" | "ruby" | "mono";

export const DEFAULT_THEME: ThemeKey = "amber";

export interface ThemeInfo {
  key: ThemeKey;
  label: string;
  swatch: string;
  bg: string;
}

export const THEMES: ThemeInfo[] = [
  { key: "amber", label: "AMBER", swatch: "#FFB000", bg: "#0A0A00" },
  { key: "green", label: "PHOSPHOR", swatch: "#33FF66", bg: "#000A00" },
  { key: "cyan", label: "ICE", swatch: "#3FE0FF", bg: "#000A0F" },
  { key: "magenta", label: "PLASMA", swatch: "#FF4FD8", bg: "#0A000A" },
  { key: "ruby", label: "RUBY", swatch: "#FF4D4D", bg: "#0A0000" },
  { key: "mono", label: "MONO", swatch: "#E8E8E8", bg: "#000000" },
];

export function isValidTheme(value: unknown): value is ThemeKey {
  return typeof value === "string" && THEMES.some((t) => t.key === value);
}

/** Inline script that applies the stored theme before first paint. */
export const THEME_PREPAINT_SCRIPT = `try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t&&/^(amber|green|cyan|magenta|ruby|mono)$/.test(t))document.documentElement.setAttribute("data-theme",t);}catch(e){}`;
