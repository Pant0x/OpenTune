import { useSyncExternalStore } from "react";
import { getAppSetting, setAppSetting } from "../internal/appSettings";

export type UserPresenceStatus = "online" | "idle" | "dnd" | "invisible";

export const USER_STATUS_OPTIONS: Array<{
  value: UserPresenceStatus;
  label: string;
  description: string;
  color: string;
}> = [
  {
    value: "online",
    label: "Online",
    description: "Active and visible to friends",
    color: "#23a55a",
  },
  {
    value: "idle",
    label: "Idle",
    description: "Away from the keyboard",
    color: "#f0b232",
  },
  {
    value: "dnd",
    label: "Do Not Disturb",
    description: "Show unavailable status badge",
    color: "#f23f43",
  },
  {
    value: "invisible",
    label: "Invisible",
    description: "You will appear offline to friends",
    color: "#80848e",
  },
];

const STORAGE_KEY = "opentune:user-status:v1";
const CHANGED_EVENT = "opentune:user-status:changed";

const VALID_STATUSES = new Set<UserPresenceStatus>(["online", "idle", "dnd", "invisible"]);
const IDLE_AFTER_MS = 5 * 60 * 1000;

function normalizeStatus(raw: unknown): UserPresenceStatus | null {
  return typeof raw === "string" && VALID_STATUSES.has(raw as UserPresenceStatus)
    ? (raw as UserPresenceStatus)
    : null;
}

let cachedManualStatus: UserPresenceStatus | null = null;
let autoIdle = false;
let idleTimer: number | null = null;
let activityStarted = false;

function emitStatusChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: getUserStatus() }));
  }
}

function computeEffectiveStatus(manual: UserPresenceStatus): UserPresenceStatus {
  // Manual DND/Invisible are sticky. Manual Idle is sticky.
  // Auto-idle only applies when user chose Online and is actually inactive.
  if (manual === "online" && autoIdle) return "idle";
  return manual;
}

export function getManualUserStatus(): UserPresenceStatus {
  if (cachedManualStatus) return cachedManualStatus;
  if (typeof localStorage !== "undefined") {
    try {
      const parsed = normalizeStatus(localStorage.getItem(STORAGE_KEY));
      if (parsed) {
        cachedManualStatus = parsed;
        return parsed;
      }
    } catch {}
  }
  cachedManualStatus = "online";
  return cachedManualStatus;
}

export function getUserStatus(): UserPresenceStatus {
  return computeEffectiveStatus(getManualUserStatus());
}

export function setUserStatus(
  status: UserPresenceStatus,
  options?: { skipCloudDirty?: boolean },
): void {
  const valid = normalizeStatus(status) ?? "online";
  cachedManualStatus = valid;
  // If user explicitly picks a status, clear auto-idle flag; auto-idle will reapply only when Online.
  autoIdle = false;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, valid);
    } catch {}
  }
  void setAppSetting(STORAGE_KEY, valid);
  startIdleDetection();
  emitStatusChanged();
  if (!options?.skipCloudDirty && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("opentune:cloud-dirty", { detail: { kind: "library" } }));
  }
}

export async function hydrateUserStatus(): Promise<void> {
  try {
    const stored = await getAppSetting<unknown>(STORAGE_KEY);
    const valid = normalizeStatus(stored);
    if (valid && valid !== cachedManualStatus) {
      cachedManualStatus = valid;
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(STORAGE_KEY, valid);
        } catch {}
      }
      startIdleDetection();
      emitStatusChanged();
    }
  } catch {}
}

function clearIdleTimer(): void {
  if (idleTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleTimer(): void {
  clearIdleTimer();
  if (typeof window === "undefined") return;
  const manual = getManualUserStatus();
  if (manual !== "online") return;
  idleTimer = window.setTimeout(() => {
    if (getManualUserStatus() !== "online") return;
    if (!autoIdle) {
      autoIdle = true;
      emitStatusChanged();
    }
  }, IDLE_AFTER_MS);
}

function markActivity(): void {
  const manual = getManualUserStatus();
  if (manual !== "online") {
    autoIdle = false;
    clearIdleTimer();
    return;
  }
  const wasAutoIdle = autoIdle;
  autoIdle = false;
  scheduleIdleTimer();
  if (wasAutoIdle) emitStatusChanged();
}

function handleVisibility(): void {
  if (typeof document === "undefined") return;
  if (document.visibilityState === "hidden") {
    // Hidden counts as inactivity candidate; let timer run, but also mark idle sooner? keep timer simple.
    return;
  }
  markActivity();
}

export function startIdleDetection(): void {
  if (typeof window === "undefined" || activityStarted) {
    scheduleIdleTimer();
    return;
  }
  activityStarted = true;
  const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "pointerdown"];
  for (const name of events) window.addEventListener(name, markActivity, { passive: true });
  document.addEventListener("visibilitychange", handleVisibility);
  window.addEventListener("focus", markActivity);
  scheduleIdleTimer();
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  startIdleDetection();
  const handler = () => listener();
  window.addEventListener(CHANGED_EVENT, handler);
  return () => window.removeEventListener(CHANGED_EVENT, handler);
}

export function useUserStatus(): [UserPresenceStatus, (status: UserPresenceStatus) => void] {
  const status = useSyncExternalStore(subscribe, getUserStatus, getUserStatus);
  return [status, setUserStatus];
}

if (typeof window !== "undefined") {
  startIdleDetection();
}
