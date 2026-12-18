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

function normalizeStatus(raw: unknown): UserPresenceStatus | null {
  return typeof raw === "string" && VALID_STATUSES.has(raw as UserPresenceStatus)
    ? (raw as UserPresenceStatus)
    : null;
}

let cachedStatus: UserPresenceStatus | null = null;

export function getUserStatus(): UserPresenceStatus {
  if (cachedStatus) return cachedStatus;
  if (typeof localStorage !== "undefined") {
    try {
      const parsed = normalizeStatus(localStorage.getItem(STORAGE_KEY));
      if (parsed) {
        cachedStatus = parsed;
        return parsed;
      }
    } catch {}
  }
  cachedStatus = "online";
  return cachedStatus;
}

export function setUserStatus(status: UserPresenceStatus): void {
  const valid = normalizeStatus(status) ?? "online";
  cachedStatus = valid;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, valid);
    } catch {}
  }
  void setAppSetting(STORAGE_KEY, valid);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: valid }));
  }
}

export async function hydrateUserStatus(): Promise<void> {
  try {
    const stored = await getAppSetting<unknown>(STORAGE_KEY);
    const valid = normalizeStatus(stored);
    if (valid && valid !== cachedStatus) {
      cachedStatus = valid;
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(STORAGE_KEY, valid);
        } catch {}
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: valid }));
      }
    }
  } catch {}
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => listener();
  window.addEventListener(CHANGED_EVENT, handler);
  return () => window.removeEventListener(CHANGED_EVENT, handler);
}

export function useUserStatus(): [UserPresenceStatus, (status: UserPresenceStatus) => void] {
  const status = useSyncExternalStore(subscribe, getUserStatus, getUserStatus);
  return [status, setUserStatus];
}
