import { invoke } from "@tauri-apps/api/core";
import { logInternalWarn } from "./logging";

function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

const WEB_SETTING_PREFIX = "opentune:setting:";

function readWebSetting<T>(key: string): T | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`${WEB_SETTING_PREFIX}${key}`);
    if (raw === null) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeWebSetting<T>(key: string, value: T): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(`${WEB_SETTING_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in browser mode.
  }
}

function removeWebSetting(key: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(`${WEB_SETTING_PREFIX}${key}`);
  } catch {
    // Ignore.
  }
}

function clearWebSettings(): void {
  try {
    if (typeof localStorage === "undefined") return;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(WEB_SETTING_PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch {
    // Ignore.
  }
}

function getInvokeErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;

    try {
      return JSON.stringify(error);
    } catch {
      return Object.prototype.toString.call(error);
    }
  }
  return String(error);
}

let cachedSettings: Record<string, unknown> | null = null;
let preloadPromise: Promise<Record<string, unknown> | null> | null = null;

export async function preloadAppSettings(): Promise<Record<string, unknown> | null> {
  if (cachedSettings) return cachedSettings;
  if (!isTauriEnvironment()) {
    const out: Record<string, unknown> = {};
    try {
      if (typeof localStorage !== "undefined") {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k?.startsWith(WEB_SETTING_PREFIX)) {
            const raw = localStorage.getItem(k);
            if (raw !== null) {
              try {
                out[k.slice(WEB_SETTING_PREFIX.length)] = JSON.parse(raw);
              } catch {}
            }
          }
        }
      }
    } catch {}
    cachedSettings = out;
    return cachedSettings;
  }
  if (preloadPromise) return preloadPromise;
  preloadPromise = (async () => {
    try {
      const all = await invoke<Record<string, unknown>>("app_settings_get_all");
      cachedSettings = all && typeof all === "object" ? all : {};
      return cachedSettings;
    } catch (error) {
      // Older desktop builds may not have the bulk command yet; fall back to per-key reads.
      logInternalWarn("appSettings.preload failed", {
        error: getInvokeErrorMessage(error),
      });
      return null;
    } finally {
      preloadPromise = null;
    }
  })();
  return preloadPromise;
}

export function getCachedAppSetting<T>(key: string): T | null | undefined {
  if (!cachedSettings) return undefined;
  return (key in cachedSettings ? (cachedSettings[key] as T) : null);
}

export async function getAppSetting<T>(key: string): Promise<T | null> {
  const cached = getCachedAppSetting<T>(key);
  if (cached !== undefined) return cached;
  if (!isTauriEnvironment()) {
    return readWebSetting<T>(key);
  }
  try {
    return await invoke<T | null>("app_setting_get", { key });
  } catch (error) {
    logInternalWarn("appSetting.get failed", {
      key,
      error: getInvokeErrorMessage(error),
    });
    return null;
  }
}

export async function setAppSetting<T>(key: string, value: T): Promise<void> {
  if (cachedSettings) cachedSettings[key] = value as unknown;
  if (!isTauriEnvironment()) {
    writeWebSetting(key, value);
    return;
  }
  try {
    await invoke("app_setting_set", { key, value });
  } catch (error) {
    logInternalWarn("appSetting.set failed", {
      key,
      error: getInvokeErrorMessage(error),
    });
  }
}

export async function removeAppSetting(key: string): Promise<void> {
  if (cachedSettings) delete cachedSettings[key];
  if (!isTauriEnvironment()) {
    removeWebSetting(key);
    return;
  }
  try {
    await invoke("app_setting_remove", { key });
  } catch (error) {
    logInternalWarn("appSetting.remove failed", {
      key,
      error: getInvokeErrorMessage(error),
    });
  }
}

export async function clearAppSettings(): Promise<void> {
  cachedSettings = {};
  if (!isTauriEnvironment()) {
    clearWebSettings();
    return;
  }
  try {
    await invoke("app_settings_clear");
  } catch (error) {
    logInternalWarn("appSettings.clear failed", {
      error: getInvokeErrorMessage(error),
    });
    throw error;
  }
}
