import { useSyncExternalStore } from "react";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";

export interface AccentPreset {
  id: string;
  label: string;
  primary: string;
  foreground: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: "grey", label: "Cool Grey", primary: "#d4d4d8", foreground: "#09090b" },
  { id: "yellow", label: "Solar Yellow", primary: "#fde047", foreground: "#141205" },
  { id: "lime", label: "Lime", primary: "#a3e635", foreground: "#0d1405" },
  { id: "sage", label: "Sage Green", primary: "#dcf4ca", foreground: "#10140d" },
  { id: "blue", label: "Sky Blue", primary: "#3b82f6", foreground: "#ffffff" },
  { id: "pink", label: "Soft Pink", primary: "#f5d0fe", foreground: "#160a18" },
  { id: "mint", label: "Mint", primary: "#a7f3d0", foreground: "#081410" },
  { id: "red", label: "Crimson", primary: "#ef4444", foreground: "#ffffff" },
  { id: "purple", label: "Violet", primary: "#8b5cf6", foreground: "#ffffff" },
];

export type AppLanguageCode =
  | "en"
  | "ar"
  | "es"
  | "ru"
  | "uk"
  | "de"
  | "it"
  | "fr"
  | "pl"
  | "tr"
  | "pt-BR"
  | "id";

export interface AppLanguageOption {
  code: AppLanguageCode;
  label: string;
  flag: string;
  dir?: "ltr" | "rtl";
}

export const APP_LANGUAGES: AppLanguageOption[] = [
  { code: "en", label: "English", flag: "🇬🇧", dir: "ltr" },
  { code: "ar", label: "العربية (Arabic)", flag: "🇪🇬", dir: "rtl" },
  { code: "es", label: "Español", flag: "🇪🇸", dir: "ltr" },
  { code: "ru", label: "Русский", flag: "🇷🇺", dir: "ltr" },
  { code: "uk", label: "Українська", flag: "🇺🇦", dir: "ltr" },
  { code: "de", label: "Deutsch", flag: "🇩🇪", dir: "ltr" },
  { code: "it", label: "Italiano", flag: "🇮🇹", dir: "ltr" },
  { code: "fr", label: "Français", flag: "🇫🇷", dir: "ltr" },
  { code: "pl", label: "Polski", flag: "🇵🇱", dir: "ltr" },
  { code: "tr", label: "Türkçe", flag: "🇹🇷", dir: "ltr" },
  { code: "pt-BR", label: "Português (BR)", flag: "🇧🇷", dir: "ltr" },
  { code: "id", label: "Bahasa Indonesia", flag: "🇮🇩", dir: "ltr" },
];

const ACCENT_STORAGE_KEY = "opentune_accent_id";
const LANG_STORAGE_KEY = "opentune_app_language";
const CHANGE_EVENT = "opentune-accent-lang-change";

/** Normalizes #rgb/#rrggbb (with or without #) to lowercase #rrggbb. */
export function normalizeAccentHex(value: string | null | undefined): string | null {
  if (!value || typeof value !== "string") return null;
  let hex = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(hex)) return hex;
  if (/^#[0-9a-f]{3}$/.test(hex)) {
    return `#${hex.slice(1).split("").map((ch) => ch + ch).join("")}`;
  }
  hex = hex.replace(/^#/, "");
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return `#${hex.split("").map((ch) => ch + ch).join("")}`;
  }
  return null;
}

/** Picks black or white text for a hex background using WCAG relative luminance. */
export function accentForegroundFor(hex: string): string {
  const normalized = normalizeAccentHex(hex) ?? "#d4d4d8";
  const r = parseInt(normalized.slice(1, 3), 16) / 255;
  const g = parseInt(normalized.slice(3, 5), 16) / 255;
  const b = parseInt(normalized.slice(5, 7), 16) / 255;
  const toLinear = (channel: number) =>
    channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
  const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return luminance > 0.179 ? "#09090b" : "#ffffff";
}

export function isCustomAccentId(id: string | null | undefined): boolean {
  return Boolean(normalizeAccentHex(id));
}

export function resolveAccentPreset(id: string): AccentPreset {
  const preset = ACCENT_PRESETS.find((p) => p.id === id);
  if (preset) return preset;
  const customHex = normalizeAccentHex(id);
  if (customHex) {
    return {
      id: customHex,
      label: `Custom ${customHex}`,
      primary: customHex,
      foreground: accentForegroundFor(customHex),
    };
  }
  return ACCENT_PRESETS[0];
}

export function readAccentId(): string {
  try {
    const val = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (val && ACCENT_PRESETS.some((p) => p.id === val)) return val;
    const customHex = normalizeAccentHex(val);
    if (customHex) return customHex;
  } catch {}
  return "grey";
}

export function applyAccentColor(id = readAccentId()): void {
  if (typeof document === "undefined") return;
  const preset = resolveAccentPreset(id);
  const root = document.documentElement;
  // "Cool Grey" is the default accent, and every theme already defines its own primary for
  // it (black on light, grey on dark, blue on lucid...). Inlining it would pin one theme's
  // value on all of them. Only an explicitly picked color is written inline.
  if (preset.id === "grey") {
    root.style.removeProperty("--color-primary");
    root.style.removeProperty("--color-primary-foreground");
    root.style.removeProperty("--color-ring");
    return;
  }
  root.style.setProperty("--color-primary", preset.primary);
  root.style.setProperty("--color-primary-foreground", preset.foreground);
  root.style.setProperty("--color-ring", preset.primary);
}

export function setAccentId(id: string): void {
  const presetId = ACCENT_PRESETS.some((p) => p.id === id) ? id : null;
  const customHex = presetId ? null : normalizeAccentHex(id);
  const stored = presetId ?? customHex;
  if (!stored) return;
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, stored);
  } catch {}
  void setAppSetting(ACCENT_STORAGE_KEY, stored);
  applyAccentColor(stored);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function readAppLanguage(): AppLanguageCode {
  try {
    const val = localStorage.getItem(LANG_STORAGE_KEY) as AppLanguageCode | null;
    if (val && APP_LANGUAGES.some((l) => l.code === val)) return val;
  } catch {}
  return "en";
}

export function applyAppLanguage(code = readAppLanguage()): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("lang", code);
}

export function setAppLanguage(code: AppLanguageCode): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, code);
  } catch {}
  void setAppSetting(LANG_STORAGE_KEY, code);
  applyAppLanguage(code);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export async function hydrateAccentAndLanguage(): Promise<void> {
  try {
    const [storedAccent, storedLang] = await Promise.all([
      getAppSetting<string>(ACCENT_STORAGE_KEY),
      getAppSetting<AppLanguageCode>(LANG_STORAGE_KEY),
    ]);
    const normalizedAccent = storedAccent && ACCENT_PRESETS.some((p) => p.id === storedAccent)
      ? storedAccent
      : normalizeAccentHex(storedAccent);
    if (normalizedAccent) {
      /*
       * Local storage is written the instant a color is picked; the durable setting is an
       * async copy that can lag behind (or be stale after a crash). It must never overwrite
       * a newer local choice - otherwise a picked custom color reverts on the next launch.
       */
      const localAccent = (() => {
        try {
          return localStorage.getItem(ACCENT_STORAGE_KEY);
        } catch {
          return null;
        }
      })();
      const hasLocalChoice = Boolean(
        localAccent
        && (ACCENT_PRESETS.some((p) => p.id === localAccent) || normalizeAccentHex(localAccent)),
      );
      if (!hasLocalChoice) {
        localStorage.setItem(ACCENT_STORAGE_KEY, normalizedAccent);
        applyAccentColor(normalizedAccent);
      } else {
        applyAccentColor();
      }
    }
    if (storedLang && APP_LANGUAGES.some((l) => l.code === storedLang)) {
      localStorage.setItem(LANG_STORAGE_KEY, storedLang);
      applyAppLanguage(storedLang);
    }
  } catch {}
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function useAccentId(): string {
  return useSyncExternalStore(subscribe, readAccentId, () => "grey");
}

export function useAppLanguage(): AppLanguageCode {
  return useSyncExternalStore(subscribe, readAppLanguage, () => "en");
}
