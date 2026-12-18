import { useSyncExternalStore } from "react";
import {
  hydrateLocalBooleanSetting,
  readLocalBooleanSetting,
  writeLocalBooleanSetting,
} from "../../internal/durableLocalSetting";
import { getAppSetting, removeAppSetting, setAppSetting } from "../../internal/appSettings";

const STORAGE_KEY = "discord-presence-enabled";
const ARTIST_HEADER_KEY = "discord-rpc-artist-header";
const ARTIST_AVATAR_KEY = "discord-rpc-artist-avatar";
const SHOW_TIMESTAMPS_KEY = "discord-rpc-show-timestamps";
const SHOW_BUTTON_KEY = "discord-rpc-show-button";
const CUSTOM_CLIENT_ID_KEY = "discord-rpc-custom-client-id";
const CHANGE_EVENT = "discord-settings-change";

function readDiscordPresenceEnabled() {
  return readLocalBooleanSetting(STORAGE_KEY, true);
}

function readDiscordArtistHeader() {
  return readLocalBooleanSetting(ARTIST_HEADER_KEY, true);
}

function readDiscordArtistAvatar() {
  return readLocalBooleanSetting(ARTIST_AVATAR_KEY, true);
}

function readDiscordShowTimestamps() {
  return readLocalBooleanSetting(SHOW_TIMESTAMPS_KEY, true);
}

function readDiscordShowButton() {
  return readLocalBooleanSetting(SHOW_BUTTON_KEY, true);
}

export function getDiscordCustomClientId(): string {
  if (typeof window === "undefined") return "";
  try {
    return (window.localStorage.getItem(CUSTOM_CLIENT_ID_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setDiscordCustomClientId(clientId: string): void {
  const clean = clientId.replace(/\D/g, "").slice(0, 24);
  if (typeof window !== "undefined") {
    try {
      if (clean) {
        window.localStorage.setItem(CUSTOM_CLIENT_ID_KEY, clean);
      } else {
        window.localStorage.removeItem(CUSTOM_CLIENT_ID_KEY);
      }
    } catch {}
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
  if (clean) {
    void setAppSetting(CUSTOM_CLIENT_ID_KEY, clean);
  } else {
    void removeAppSetting(CUSTOM_CLIENT_ID_KEY);
  }
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);

  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function setDiscordPresenceEnabled(enabled: boolean) {
  writeLocalBooleanSetting(STORAGE_KEY, enabled, CHANGE_EVENT);
}

export function getDiscordPresenceEnabled() {
  return readDiscordPresenceEnabled();
}

export function setDiscordArtistHeader(enabled: boolean) {
  writeLocalBooleanSetting(ARTIST_HEADER_KEY, enabled, CHANGE_EVENT);
}

export function getDiscordArtistHeader() {
  return readDiscordArtistHeader();
}

export function setDiscordArtistAvatar(enabled: boolean) {
  writeLocalBooleanSetting(ARTIST_AVATAR_KEY, enabled, CHANGE_EVENT);
}

export function getDiscordArtistAvatar() {
  return readDiscordArtistAvatar();
}

export function setDiscordShowTimestamps(enabled: boolean) {
  writeLocalBooleanSetting(SHOW_TIMESTAMPS_KEY, enabled, CHANGE_EVENT);
}

export function getDiscordShowTimestamps() {
  return readDiscordShowTimestamps();
}

export function setDiscordShowButton(enabled: boolean) {
  writeLocalBooleanSetting(SHOW_BUTTON_KEY, enabled, CHANGE_EVENT);
}

export function getDiscordShowButton() {
  return readDiscordShowButton();
}

export async function hydrateDiscordSettings() {
  await Promise.all([
    hydrateLocalBooleanSetting(STORAGE_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(ARTIST_HEADER_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(ARTIST_AVATAR_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(SHOW_TIMESTAMPS_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(SHOW_BUTTON_KEY, true, CHANGE_EVENT),
    getAppSetting<string>(CUSTOM_CLIENT_ID_KEY).then((val) => {
      if (typeof val === "string" && typeof window !== "undefined") {
        try {
          if (val.trim()) window.localStorage.setItem(CUSTOM_CLIENT_ID_KEY, val.trim());
        } catch {}
      }
    }),
  ]);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

export function useDiscordPresenceEnabled() {
  return useSyncExternalStore(subscribe, readDiscordPresenceEnabled, () => true);
}

export function useDiscordArtistHeader() {
  return useSyncExternalStore(subscribe, readDiscordArtistHeader, () => true);
}

export function useDiscordArtistAvatar() {
  return useSyncExternalStore(subscribe, readDiscordArtistAvatar, () => true);
}

export function useDiscordShowTimestamps() {
  return useSyncExternalStore(subscribe, readDiscordShowTimestamps, () => true);
}

export function useDiscordShowButton() {
  return useSyncExternalStore(subscribe, readDiscordShowButton, () => true);
}

export function useDiscordCustomClientId() {
  return useSyncExternalStore(subscribe, getDiscordCustomClientId, () => "");
}
