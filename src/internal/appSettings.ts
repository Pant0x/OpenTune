import { invoke } from "@tauri-apps/api/core";
import { logInternalWarn } from "./logging";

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
  try {
    await invoke("app_settings_clear");
  } catch (error) {
    logInternalWarn("appSettings.clear failed", {
      error: getInvokeErrorMessage(error),
    });
    throw error;
  }
}
