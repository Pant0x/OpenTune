import { invoke } from "@tauri-apps/api/core";
import { clearArtworkCache } from "./artworkCache";
import { logInternalWarn } from "./logging";

function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

export const DEFAULT_CACHE_SIZE_GB = 64;

export interface CacheStats {
  maxBytes: number;
  usedBytes: number;
  entryCount: number;
}

interface CacheWriteResult {
  changed: boolean;
}

const webMemoryCache = new Map<string, string>();
let webCacheMaxBytes = DEFAULT_CACHE_SIZE_GB * 1024 * 1024 * 1024;

function getWebCacheStats(): CacheStats {
  let usedBytes = 0;
  for (const val of webMemoryCache.values()) {
    usedBytes += val.length * 2;
  }
  return { maxBytes: webCacheMaxBytes, usedBytes, entryCount: webMemoryCache.size };
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  if (!isTauriEnvironment()) {
    const raw = webMemoryCache.get(key);
    if (raw === undefined) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  try {
    const value = await invoke<string | null>("cache_get", { key });
    return value === null ? null : JSON.parse(value) as T;
  } catch (error) {
    logInternalWarn("cache.get failed", {
      key,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function setCachedJson<T>(key: string, value: T): Promise<boolean> {
  if (!isTauriEnvironment()) {
    try {
      const next = JSON.stringify(value);
      const changed = webMemoryCache.get(key) !== next;
      if (webMemoryCache.size > 400) {
        const firstKey = webMemoryCache.keys().next().value;
        if (firstKey !== undefined) webMemoryCache.delete(firstKey);
      }
      webMemoryCache.set(key, next);
      return changed;
    } catch {
      return false;
    }
  }
  try {
    const result = await invoke<CacheWriteResult>("cache_set", {
      key,
      value: JSON.stringify(value),
    });
    return result.changed;
  } catch (error) {
    logInternalWarn("cache.set failed", {
      key,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export function getCacheStats(): Promise<CacheStats> {
  if (!isTauriEnvironment()) return Promise.resolve(getWebCacheStats());
  return invoke<CacheStats>("cache_stats");
}

export function setCacheMaxBytes(maxBytes: number): Promise<CacheStats> {
  if (!isTauriEnvironment()) {
    webCacheMaxBytes = maxBytes;
    return Promise.resolve(getWebCacheStats());
  }
  return invoke<CacheStats>("cache_set_max_bytes", { maxBytes });
}

export function clearCache(): Promise<CacheStats> {
  // The in-memory artwork map holds object URLs; clearing the on-disk cache without it
  // would leave the UI serving blobs the user just asked to delete.
  clearArtworkCache();
  if (!isTauriEnvironment()) {
    webMemoryCache.clear();
    return Promise.resolve(getWebCacheStats());
  }
  return invoke<CacheStats>("cache_clear");
}
