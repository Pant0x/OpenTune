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

export function readAccentId(): string {
  try {
    const val = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (val && ACCENT_PRESETS.some((p) => p.id === val)) return val;
  } catch {}
  return "grey";
}

export function applyAccentColor(id = readAccentId()): void {
  if (typeof document === "undefined") return;
  const preset = ACCENT_PRESETS.find((p) => p.id === id) ?? ACCENT_PRESETS[0];
  const root = document.documentElement;
  root.style.setProperty("--color-primary", preset.primary);
  root.style.setProperty("--color-primary-foreground", preset.foreground);
  root.style.setProperty("--color-ring", preset.primary);
}

export function setAccentId(id: string): void {
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, id);
  } catch {}
  void setAppSetting(ACCENT_STORAGE_KEY, id);
  applyAccentColor(id);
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
    if (storedAccent && ACCENT_PRESETS.some((p) => p.id === storedAccent)) {
      localStorage.setItem(ACCENT_STORAGE_KEY, storedAccent);
      applyAccentColor(storedAccent);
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
