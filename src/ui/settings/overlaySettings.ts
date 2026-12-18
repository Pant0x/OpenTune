import { useSyncExternalStore } from "react";
import {
  hydrateLocalBooleanSetting,
  readLocalBooleanSetting,
  writeLocalBooleanSetting,
} from "../../internal/durableLocalSetting";
import { setAppSetting } from "../../internal/appSettings";

export type OverlayPosition = "top-left" | "top-middle" | "top-right";

export const OVERLAY_POSITIONS: Array<{ value: OverlayPosition; label: string }> = [
  { value: "top-left", label: "Top Left" },
  { value: "top-middle", label: "Top Middle" },
  { value: "top-right", label: "Top Right" },
];

const CHANGE_EVENT = "opentune-overlay-settings-change";
const POS_KEY = "opentune_overlay_position";
const SHORTCUT_KEY = "opentune_overlay_shortcut";
const AUTO_MINIMIZE_KEY = "opentune_overlay_auto_minimize";
const ALWAYS_TOP_KEY = "opentune_overlay_always_top";

export function readOverlayPosition(): OverlayPosition {
  try {
    const val = localStorage.getItem(POS_KEY);
    if (val === "top-left" || val === "top-middle" || val === "top-right") return val;
  } catch {}
  return "top-middle";
}

export function setOverlayPosition(position: OverlayPosition): void {
  try {
    localStorage.setItem(POS_KEY, position);
  } catch {}
  void setAppSetting(POS_KEY, position);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function readOverlayShortcut(): string {
  try {
    return localStorage.getItem(SHORTCUT_KEY) || "Alt + Shift + O";
  } catch {
    return "Alt + Shift + O";
  }
}

export function setOverlayShortcut(shortcut: string): void {
  try {
    localStorage.setItem(SHORTCUT_KEY, shortcut);
  } catch {}
  void setAppSetting(SHORTCUT_KEY, shortcut);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function readOverlayAutoShowOnMinimize(): boolean {
  return readLocalBooleanSetting(AUTO_MINIMIZE_KEY, false);
}

export function setOverlayAutoShowOnMinimize(enabled: boolean): void {
  writeLocalBooleanSetting(AUTO_MINIMIZE_KEY, enabled, CHANGE_EVENT);
}

export function readOverlayAlwaysOnTop(): boolean {
  return readLocalBooleanSetting(ALWAYS_TOP_KEY, true);
}

export function setOverlayAlwaysOnTop(enabled: boolean): void {
  writeLocalBooleanSetting(ALWAYS_TOP_KEY, enabled, CHANGE_EVENT);
}

export async function hydrateOverlaySettings(): Promise<void> {
  await Promise.all([
    hydrateLocalBooleanSetting(AUTO_MINIMIZE_KEY, false, CHANGE_EVENT),
    hydrateLocalBooleanSetting(ALWAYS_TOP_KEY, true, CHANGE_EVENT),
  ]);
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function useOverlayPosition(): OverlayPosition {
  return useSyncExternalStore(subscribe, readOverlayPosition, () => "top-middle");
}

export function useOverlayShortcut(): string {
  return useSyncExternalStore(subscribe, readOverlayShortcut, () => "Alt + Shift + O");
}

export function useOverlayAutoShowOnMinimize(): boolean {
  return useSyncExternalStore(subscribe, readOverlayAutoShowOnMinimize, () => false);
}

export function useOverlayAlwaysOnTop(): boolean {
  return useSyncExternalStore(subscribe, readOverlayAlwaysOnTop, () => true);
}
