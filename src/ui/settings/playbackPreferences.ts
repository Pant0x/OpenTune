import { useSyncExternalStore } from "react";
import {
  hydrateLocalBooleanSetting,
  readLocalBooleanSetting,
  writeLocalBooleanSetting,
} from "../../internal/durableLocalSetting";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";

const EVENT_NAME = "opentune-playback-prefs-change";

const KEYS = {
  autoplaySimilar: "opentune_autoplay_similar",
  doubleClickAction: "opentune_double_click_action",
  defaultContext: "opentune_default_playback_context",
  pauseOnDeviceChange: "opentune_pause_on_device_change",
  volumeHoldMode: "opentune_volume_hold_mode",
  volumeStep: "opentune_volume_step_pct",
  onlyPinnedPlaylists: "opentune_sidebar_only_pinned",
  askYouTubeSignIn: "opentune_yt_ask_signin",
  signOutDownloadsAction: "opentune_signout_downloads_action",
  discordStatusDisplay: "opentune_discord_status_display",
  discordDownloadButton: "opentune_discord_download_btn",
} as const;

export type DoubleClickTrackAction = "play" | "queue";
export type DefaultPlaybackContext = "resume" | "empty";
export type VolumeHoldMode = "continuous" | "single";
export type VolumeStepPercent = 1 | 2 | 5 | 10;
export type SignOutDownloadsPolicy = "ask" | "remove" | "keep";
export type DiscordStatusDisplay = "artist" | "song" | "app";

function readString<T extends string>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return (raw.replace(/^"|"$/g, "") as T) || fallback;
  } catch {
    return fallback;
  }
}

function writeString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
  void setAppSetting(key, value);
  window.dispatchEvent(new Event(EVENT_NAME));
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT_NAME, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT_NAME, cb);
    window.removeEventListener("storage", cb);
  };
}

export function readAutoplaySimilar(): boolean {
  return readLocalBooleanSetting(KEYS.autoplaySimilar, true);
}
export function useAutoplaySimilar(): boolean {
  return useSyncExternalStore(
    subscribe,
    readAutoplaySimilar,
    () => true,
  );
}
export function setAutoplaySimilar(enabled: boolean): void {
  writeLocalBooleanSetting(KEYS.autoplaySimilar, enabled, EVENT_NAME);
}

export function useDoubleClickTrackAction(): DoubleClickTrackAction {
  return useSyncExternalStore(
    subscribe,
    () => readString<DoubleClickTrackAction>(KEYS.doubleClickAction, "play"),
    () => "play",
  );
}
export function setDoubleClickTrackAction(action: DoubleClickTrackAction): void {
  writeString(KEYS.doubleClickAction, action);
}

export function useDefaultPlaybackContext(): DefaultPlaybackContext {
  return useSyncExternalStore(
    subscribe,
    () => readString<DefaultPlaybackContext>(KEYS.defaultContext, "resume"),
    () => "resume",
  );
}
export function setDefaultPlaybackContext(ctx: DefaultPlaybackContext): void {
  writeString(KEYS.defaultContext, ctx);
}

export function usePauseOnDeviceChange(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => readLocalBooleanSetting(KEYS.pauseOnDeviceChange, true),
    () => true,
  );
}
export function setPauseOnDeviceChange(enabled: boolean): void {
  writeLocalBooleanSetting(KEYS.pauseOnDeviceChange, enabled, EVENT_NAME);
}

export function useVolumeHoldMode(): VolumeHoldMode {
  return useSyncExternalStore(
    subscribe,
    () => readString<VolumeHoldMode>(KEYS.volumeHoldMode, "continuous"),
    () => "continuous",
  );
}
export function setVolumeHoldMode(mode: VolumeHoldMode): void {
  writeString(KEYS.volumeHoldMode, mode);
}

export function useVolumeStepPercent(): VolumeStepPercent {
  return useSyncExternalStore(
    subscribe,
    () => {
      const n = Number(readString(KEYS.volumeStep, "5"));
      return n === 1 || n === 2 || n === 5 || n === 10 ? n : 5;
    },
    () => 5,
  );
}
export function setVolumeStepPercent(pct: VolumeStepPercent): void {
  writeString(KEYS.volumeStep, String(pct));
}

export function useSidebarOnlyPinned(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => readLocalBooleanSetting(KEYS.onlyPinnedPlaylists, false),
    () => false,
  );
}
export function setSidebarOnlyPinned(enabled: boolean): void {
  writeLocalBooleanSetting(KEYS.onlyPinnedPlaylists, enabled, EVENT_NAME);
}

export function useAskYouTubeSignIn(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => readLocalBooleanSetting(KEYS.askYouTubeSignIn, true),
    () => true,
  );
}
export function setAskYouTubeSignIn(enabled: boolean): void {
  writeLocalBooleanSetting(KEYS.askYouTubeSignIn, enabled, EVENT_NAME);
}

export function useSignOutDownloadsPolicy(): SignOutDownloadsPolicy {
  return useSyncExternalStore(
    subscribe,
    () => readString<SignOutDownloadsPolicy>(KEYS.signOutDownloadsAction, "keep"),
    () => "keep",
  );
}
export function setSignOutDownloadsPolicy(policy: SignOutDownloadsPolicy): void {
  writeString(KEYS.signOutDownloadsAction, policy);
}

export function useDiscordStatusDisplay(): DiscordStatusDisplay {
  return useSyncExternalStore(
    subscribe,
    () => readString<DiscordStatusDisplay>(KEYS.discordStatusDisplay, "artist"),
    () => "artist",
  );
}
export function setDiscordStatusDisplay(mode: DiscordStatusDisplay): void {
  writeString(KEYS.discordStatusDisplay, mode);
}

export function useDiscordDownloadButton(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => readLocalBooleanSetting(KEYS.discordDownloadButton, false),
    () => false,
  );
}
export function setDiscordDownloadButton(enabled: boolean): void {
  writeLocalBooleanSetting(KEYS.discordDownloadButton, enabled, EVENT_NAME);
}

export async function hydratePlaybackPreferences(): Promise<void> {
  await Promise.all([
    hydrateLocalBooleanSetting(KEYS.autoplaySimilar, true, EVENT_NAME),
    hydrateLocalBooleanSetting(KEYS.pauseOnDeviceChange, true, EVENT_NAME),
    hydrateLocalBooleanSetting(KEYS.onlyPinnedPlaylists, false, EVENT_NAME),
    hydrateLocalBooleanSetting(KEYS.askYouTubeSignIn, true, EVENT_NAME),
    hydrateLocalBooleanSetting(KEYS.discordDownloadButton, false, EVENT_NAME),
    getAppSetting(KEYS.volumeStep).catch(() => null),
  ]);
}
