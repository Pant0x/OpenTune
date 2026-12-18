import { useSyncExternalStore } from "react";
import { getStoredProfile } from "./authProfile";

const GUEST_EVENT = "opentune:guest-mode-change";
const USERNAME_EMAIL_MAP_KEY = "opentune_username_email_map_v1";
const OPEN_AUTH_EVENT = "opentune:open-auth";

let guestSessionActive = false;

export function isGuestModeActive(): boolean {
  return guestSessionActive && !getStoredProfile();
}

export function enterGuestMode(): void {
  guestSessionActive = true;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(GUEST_EVENT));
  }
}

export function exitGuestMode(): void {
  if (!guestSessionActive) return;
  guestSessionActive = false;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(GUEST_EVENT));
  }
}

function subscribeGuest(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(GUEST_EVENT, cb);
  window.addEventListener("opentune:profile-change", cb);
  return () => {
    window.removeEventListener(GUEST_EVENT, cb);
    window.removeEventListener("opentune:profile-change", cb);
  };
}

export function useGuestMode(): boolean {
  return useSyncExternalStore(subscribeGuest, isGuestModeActive, () => false);
}

/** True when no OpenTune account is signed in (including Guest Mode). */
export function isGuestRestricted(): boolean {
  if (typeof window === "undefined") return false;
  return !getStoredProfile();
}

export function promptAccountSignIn(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(OPEN_AUTH_EVENT));
}

export function rememberUsernameEmail(username: string, handle: string, email: string): void {
  if (typeof window === "undefined" || !email) return;
  try {
    const raw = window.localStorage?.getItem(USERNAME_EMAIL_MAP_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    const cleanEmail = email.trim().toLowerCase();
    const uKey = username.trim().toLowerCase();
    const hKey = handle.trim().replace(/^@+/, "").toLowerCase();
    if (uKey) map[uKey] = cleanEmail;
    if (hKey) map[hKey] = cleanEmail;
    window.localStorage?.setItem(USERNAME_EMAIL_MAP_KEY, JSON.stringify(map));
  } catch {}
}

export function lookupLocalEmailForIdentifier(identifier: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const clean = identifier.trim().replace(/^@+/, "").toLowerCase();
    if (!clean) return null;
    const raw = window.localStorage?.getItem(USERNAME_EMAIL_MAP_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, string>;
    return map[clean] ?? null;
  } catch {
    return null;
  }
}

const ADJECTIVES = [
  "Velvet",
  "Neon",
  "Midnight",
  "Solar",
  "Silent",
  "Cosmic",
  "Lunar",
  "Arctic",
  "Silver",
  "Crimson",
  "Sonic",
  "Vivid",
  "Hollow",
  "Hyper",
  "Liquid",
  "Shadow",
  "Lucid",
  "Prism",
];

const NOUNS = [
  "Pulse",
  "Wave",
  "Drift",
  "Echo",
  "Vibe",
  "Tempo",
  "Static",
  "Chord",
  "Signal",
  "Synth",
  "Nova",
  "Aura",
  "Beat",
  "Haze",
  "Tone",
  "Track",
  "Rift",
  "Loop",
];

export function generateRandomUsername(): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)] ?? "Sonic";
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)] ?? "Wave";
  const num = Math.floor(10 + Math.random() * 89);
  return `${adj}${noun}${num}`;
}
