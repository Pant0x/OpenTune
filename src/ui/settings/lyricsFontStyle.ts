import { useSyncExternalStore } from "react";
import { getAppSetting, removeAppSetting, setAppSetting } from "../../internal/appSettings";

const STORAGE_KEY = "lyrics-font-style";
const CHANGE_EVENT = "lyrics-font-style-change";

export type LyricsFontStyleId = "gotham" | "sans" | "mono" | "serif";

export interface LyricsFontStyleOption {
  id: LyricsFontStyleId;
  label: string;
  fontFamily: string;
}

export const DEFAULT_LYRICS_FONT_STYLE: LyricsFontStyleId = "gotham";

export const LYRICS_FONT_STYLES: readonly LyricsFontStyleOption[] = [
  {
    id: "gotham",
    label: "Gotham",
    fontFamily: '"Gotham", ui-sans-serif, system-ui, "Readex Pro", "Cairo", sans-serif',
  },
  {
    id: "sans",
    label: "OpenTune Sans",
    fontFamily: '"Segoe UI Variable Display", "Segoe UI", ui-sans-serif, system-ui, "Readex Pro", "Cairo", sans-serif',
  },
  {
    id: "mono",
    label: "OpenTune Mono",
    fontFamily: '"Cascadia Mono", "Consolas", ui-monospace, SFMono-Regular, "Readex Pro", "Cairo", monospace',
  },
  {
    id: "serif",
    label: "OpenTune Serif",
    fontFamily: '"Georgia", "Cambria", ui-serif, "Readex Pro", "Cairo", serif',
  },
];

export function normalizeLyricsFontStyle(value: unknown): LyricsFontStyleId {
  if (typeof value !== "string") return DEFAULT_LYRICS_FONT_STYLE;
  const match = LYRICS_FONT_STYLES.find((option) => option.id === value);
  return match ? match.id : DEFAULT_LYRICS_FONT_STYLE;
}

export function getLyricsFontStyleOption(id: LyricsFontStyleId): LyricsFontStyleOption {
  return LYRICS_FONT_STYLES.find((option) => option.id === id) ?? LYRICS_FONT_STYLES[0]!;
}

export function getNextLyricsFontStyle(current: LyricsFontStyleId): LyricsFontStyleId {
  const idx = LYRICS_FONT_STYLES.findIndex((option) => option.id === current);
  const nextIdx = idx < 0 ? 0 : (idx + 1) % LYRICS_FONT_STYLES.length;
  return LYRICS_FONT_STYLES[nextIdx]!.id;
}

export function getLyricsFontStyle(): LyricsFontStyleId {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? DEFAULT_LYRICS_FONT_STYLE : normalizeLyricsFontStyle(raw);
  } catch {
    return DEFAULT_LYRICS_FONT_STYLE;
  }
}

export function setLyricsFontStyle(value: LyricsFontStyleId): void {
  const styleId = normalizeLyricsFontStyle(value);
  try {
    if (styleId === DEFAULT_LYRICS_FONT_STYLE) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, styleId);
  } catch {
    // Session change still dispatches below even if storage is unavailable.
  }
  if (styleId === DEFAULT_LYRICS_FONT_STYLE) {
    void removeAppSetting(STORAGE_KEY);
  } else {
    void setAppSetting(STORAGE_KEY, styleId);
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export async function hydrateLyricsFontStyle(): Promise<void> {
  const stored = await getAppSetting<string>(STORAGE_KEY);
  if (typeof stored === "string") {
    const styleId = normalizeLyricsFontStyle(stored);
    try {
      if (styleId === DEFAULT_LYRICS_FONT_STYLE) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, styleId);
    } catch {}
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } else {
    const local = getLyricsFontStyle();
    if (local !== DEFAULT_LYRICS_FONT_STYLE) {
      void setAppSetting(STORAGE_KEY, local);
    }
  }
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useLyricsFontStyle(): LyricsFontStyleId {
  return useSyncExternalStore(
    subscribe,
    getLyricsFontStyle,
    () => DEFAULT_LYRICS_FONT_STYLE,
  );
}
