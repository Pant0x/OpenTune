import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { Switch } from "@/components/motion/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RangeSlider } from "@/components/motion/range-slider";
import {
  MAX_CROSSFADE_SEC,
  setCrossfadeSec,
  setGaplessEnabled,
  useCrossfadeSec,
  useGaplessEnabled,
} from "../settings/playbackTransitions";
import {
  setSessionRestoreEnabled,
  useSessionRestoreEnabled,
} from "../settings/sessionRestore";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/motion/select";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BugIcon,
  CloseIcon,
  DiscordIcon,
  DownloadIcon,
  FolderIcon,
  FolderOpenIcon,
  GitHubIcon,
  GoogleIcon,
  KeyIcon,
  LockIcon,
  LogFileIcon,
  LogoutIcon,
  MailIcon,
  MusicNoteIcon,
  PaletteIcon,
  PlayIcon,
  QueuePanelIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
  UserIcon,
  YouTubeMusicIcon,
} from "@/ui/icons";
import { motion } from "motion/react";
import { Loader } from "@/components/motion/loader";
import { cn } from "@/lib/utils";
import appIcon from "../../../assets/img/icon.png";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";
import { playerUIStore, usePlayerUIState } from "../stores/playerUIStore";
import {
  setThemePreference,
  useThemePreference,
  type ThemePreference,
} from "../settings/theme";
import {
  ACCENT_PRESETS,
  APP_LANGUAGES,
  setAccentId,
  setAppLanguage,
  useAccentId,
  useAppLanguage,
  type AppLanguageCode,
} from "../settings/accentAndLanguage";
import { useT, type TranslationKey } from "../settings/i18n";
import {
  setAskYouTubeSignIn,
  setAutoplaySimilar,
  setDefaultPlaybackContext,
  setDiscordDownloadButton,
  setDiscordStatusDisplay,
  setDoubleClickTrackAction,
  setPauseOnDeviceChange,
  setSidebarOnlyPinned,
  setSignOutDownloadsPolicy,
  setVolumeHoldMode,
  setVolumeStepPercent,
  useAskYouTubeSignIn,
  useAutoplaySimilar,
  useDefaultPlaybackContext,
  useDiscordDownloadButton,
  useDiscordStatusDisplay,
  useDoubleClickTrackAction,
  usePauseOnDeviceChange,
  useSidebarOnlyPinned,
  useSignOutDownloadsPolicy,
  useVolumeHoldMode,
  useVolumeStepPercent,
  type DefaultPlaybackContext,
  type DiscordStatusDisplay,
  type DoubleClickTrackAction,
  type SignOutDownloadsPolicy,
  type VolumeHoldMode,
  type VolumeStepPercent,
} from "../settings/playbackPreferences";
import {
  OVERLAY_POSITIONS,
  setOverlayAlwaysOnTop,
  setOverlayAutoShowOnMinimize,
  setOverlayPosition,
  useOverlayAlwaysOnTop,
  useOverlayAutoShowOnMinimize,
  useOverlayPosition,
  useOverlayShortcut,
  type OverlayPosition,
} from "../settings/overlaySettings";
import {
  setMainWindowGeometryPersistenceEnabled,
  useMainWindowGeometryPersistenceEnabled,
} from "../settings/mainWindowGeometry";
import {
  setLyricsAdlibsMode,
  setLyricsDuetMode,
  useLyricsAdlibsMode,
  useLyricsDuetMode,
} from "../settings/lyricsEnhancements";
import { setDownloadLocation, useDownloadLocation } from "../settings/downloadLocation";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { isTauriEnvironment, extractErrorMessage } from "../../lib/oauthService";
import {
  checkForUpdates,
  getUpdateFailureMessage,
  getInstalledVersion,
  installUpdate,
  type UpdateInfo,
  type UpdateInstallProgress,
} from "../../internal/updateChecker";
import {
  clearCache,
  DEFAULT_CACHE_SIZE_GB,
  getCacheStats,
  setCacheMaxBytes,
  type CacheStats,
} from "../../internal/cache";
import type { LibraryController, LibraryState } from "../../player/LibraryController";
import {
  getAutostartEnabled,
  setAutostartEnabled,
} from "../settings/autostart";
import {
  RENDER_EFFECTS,
  setEffectDisabled,
  setPotatoPcMode,
  useEffectDisabled,
  usePotatoPcMode,
} from "../settings/renderEffects";
import { AuthModal } from "../components/AuthModal";
import { getCurrentDeviceInfo, useAuthProfile } from "../../lib/authProfile";
import { useUserStatus } from "../../lib/userStatus";
import { ExternalLinkButton } from "../components/ExternalLinkButton";
import { UserStatusBadge } from "../components/UserStatusBadge";
import {
  AUTO_LYRICS_SOURCE,
  setPreferredLyricsSourceId,
  usePreferredLyricsSourceId,
} from "../../internal/lyricsSourcePreference";
import { LYRICS_SOURCES } from "../../datasource/youtube/lyricsSources";
import {
  LYRICS_FONT_SCALES,
  setLyricsFontScale,
  useLyricsFontScale,
} from "../settings/lyricsFontScale";
import {
  TRANSLATION_LANGUAGES,
  TRANSLATION_OFF,
  getLanguageLabel,
  setLyricsTranslationLang,
  useLyricsTranslationLang,
} from "../settings/lyricsTranslation";
import {
  setToolbarItemVisible,
  TOOLBAR_ITEMS,
  useToolbarItemVisible,
} from "../settings/toolbarItems";
import { setMinimizeToTray, useMinimizeToTray } from "../settings/tray";
import {
  SIDEBAR_MODES,
  setSidebarMode,
  useSidebarMode,
  type SidebarMode,
} from "../settings/sidebarMode";
import {
  setAuthenticatedStreaming,
  setYouTubeHistorySync,
  setYouTubeLibrarySync,
  setYouTubeLikesSync,
  setYouTubeScrobbling,
  useAuthenticatedStreaming,
  useYouTubeHistorySync,
  useYouTubeLibrarySync,
  useYouTubeLikesSync,
  useYouTubeScrobbling,
} from "../settings/youtubeAccount";
import {
  useAudioEngineMode,
} from "../settings/audioEngine";
import {
  listOutputDevices,
  setOutputDevice,
  SYSTEM_DEFAULT_DEVICE,
  useOutputDevice,
  type OutputDevice,
} from "../settings/audioOutputDevice";

import {
  captureKeyboardShortcut,
  formatKeyboardShortcut,
  KEYBOARD_SHORTCUT_ACTIONS,
  resetKeyboardShortcuts,
  setKeyboardShortcut,
  useKeyboardShortcuts,
  type KeyboardShortcutAction,
} from "../settings/keyboardShortcuts";
import { open } from "@tauri-apps/plugin-dialog";
import { useLocalMusicFolder, setLocalMusicFolder } from "../../player/localFilesManager";
import { DiscordRpcService } from "../../player/DiscordRPC";
import {
  setDiscordArtistAvatar,
  setDiscordArtistHeader,
  setDiscordShowButton,
  setDiscordShowTimestamps,
  useDiscordArtistAvatar,
  useDiscordPresenceEnabled,
  useDiscordShowButton,
  useDiscordShowTimestamps,
} from "../settings/discord";
import { openUrl } from "@tauri-apps/plugin-opener";
import { GITHUB_NEW_ISSUE_URL, GITHUB_REPOSITORY_URL } from "../links";
import { AccountAvatar, AccountSwitcher, AddGoogleAccountButton, GoogleAccountSwitcher } from "../components/AccountSwitcher";
import {
  AUDIO_QUALITY_LABELS,
  setDownloadQuality,
  setStreamingQuality,
  useDownloadQuality,
  useStreamingQuality,
  type AudioQuality,
} from "../../internal/audioQuality";
import {
  getOfflineMaxBytes,
  removeAllDownloads,
  setOfflineMaxBytes,
  useOfflineState,
} from "../../player/offlineStore";




/*
 * Label + description pair used by every settings row.
 *
 * `flex flex-col` is the load-bearing part: both children are inline elements, so without a
 * block/flex wrapper the description runs straight on from the label ("Scrobble playsSend
 * now playing updates...") — the CSS Modules used to stack them and the Tailwind migration
 * dropped it.
 */
const SETTING_LABEL =
  "flex flex-col gap-0.5 text-sm text-muted-foreground [&>strong]:text-sm [&>strong]:font-medium [&>strong]:text-foreground";

/** Section card. One shape for every group so the page reads as a single system. */
const SETTINGS_CARD = "flex flex-col gap-5 rounded-2xl bg-card/50 p-6";

/**
 * How long ago YouTube last answered as this account, in words.
 *
 * Deliberately visible rather than internal: with no telemetry, this one line is what turns
 * "liking songs stopped working" into a report somebody can act on.
 */
function formatSessionAge(confirmedAt: number | null): string {
  if (confirmedAt === null) return "not yet";
  const minutes = Math.floor((Date.now() - confirmedAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"} ago`;
}

/**
 * The ten-band equaliser.
 *
 * A component of its own rather than a run of `SettingRow`s because the bands are one control,
 * not eleven: they share a scale, a reset and a set of presets, and reading one slider only
 * means anything next to its neighbours.


/**
 * Which sound card the Rust engine writes to.
 *
 * Only the Rust engine opens one itself — the IFrame and native paths play through the webview
 * and follow whatever the OS default routes to, same as any other browser tab.
 */
function OutputDeviceSetting() {
  const selected = useOutputDevice();
  const [devices, setDevices] = useState<OutputDevice[]>([]);

  useEffect(() => {
    let cancelled = false;
    listOutputDevices()
      .then((found) => {
        if (!cancelled) setDevices(found);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <SettingRow
      title="Audio output device"
      description="Choose where OpenTune plays audio."
    >
      {(labelId) => (
        <Select
          className="w-60"
          value={selected ?? SYSTEM_DEFAULT_DEVICE}
          onValueChange={(value) => {
            setOutputDevice(value === SYSTEM_DEFAULT_DEVICE ? null : value);
          }}
        >
          <SelectTrigger aria-labelledby={labelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SYSTEM_DEFAULT_DEVICE}>System default</SelectItem>
            {devices.map((device) => (
              <SelectItem key={device.id} value={device.id}>
                {device.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </SettingRow>
  );
}



/**
 * One settings row: label and description on the left, control on the right.
 *
 * The wrapper is a `div`, not a `label`, because the controls are now buttons
 * (`role="switch"`, `role="listbox"`) rather than native inputs — a button inside a label
 * gets its activation swallowed by the label's own click forwarding. The association is made
 * explicitly instead, via `aria-labelledby` on the control, so screen readers still announce
 * the row title when the control takes focus.
 */
function SettingRow({
  title,
  description,
  disabled,
  children,
}: {
  title: string;
  description?: ReactNode;
  disabled?: boolean;
  /** Receives the id of the row title so the control can point `aria-labelledby` at it. */
  children: (labelId: string) => ReactNode;
}) {
  const labelId = useId();
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-6 py-2.5",
        disabled && "pointer-events-none opacity-50",
      )}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="text-sm font-medium text-foreground">
          {title}
        </span>
        {description ? (
          <span className="text-sm text-muted-foreground">{description}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2 pt-0.5">{children(labelId)}</span>
    </div>
  );
}

/**
 * The Motion & performance card's contents.
 *
 * One switch for the blunt version, and a Manage disclosure for the eleven behind it. The
 * individual switches are a debugging instrument — you flip one, watch the GPU, flip it back —
 * and eleven of them sitting open in Settings read as eleven decisions the user has to make.
 */
function PotatoPcSettings() {
  const potatoPcMode = usePotatoPcMode();
  const [isManaging, setIsManaging] = useState(false);
  const panelId = useId();

  return (
    <>
      <SettingRow
        title="Potato PC"
        description="Turns off animations, blur, shadows and the ambient artwork, and switches to opaque surfaces. Manage picks them off one at a time."
      >
        {(labelId) => (
          <>
            <button
              type="button"
              onClick={() => setIsManaging((current) => !current)}
              aria-expanded={isManaging}
              aria-controls={panelId}
              className="rounded-full px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {isManaging ? "Done" : "Manage"}
            </button>
            <Switch
              checked={potatoPcMode}
              onCheckedChange={setPotatoPcMode}
              aria-labelledby={labelId}
            />
          </>
        )}
      </SettingRow>

      {isManaging && (
        <div id={panelId} className="flex flex-col">
          <p className="pb-1 pt-2 text-sm text-muted-foreground">
            One switch per effect. Turn them off one at a time to find which one your machine is
            paying for.
          </p>
          {RENDER_EFFECTS.map((effect) => (
            <RenderEffectToggle key={effect.id} effect={effect} />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Same reason as `ToolbarItemToggle`: one subscription per row.
 *
 * The switch reads as "effect on", the store as "effect disabled" — inverted here rather than
 * in the store, because the attribute the CSS matches on is a list of what is *off*, and an
 * empty list has to mean "nothing disabled" for a fresh install to look normal.
 */
function RenderEffectToggle({ effect }: { effect: (typeof RENDER_EFFECTS)[number] }) {
  const disabled = useEffectDisabled(effect.id);
  return (
    <SettingToggle
      title={effect.label}
      description={effect.description}
      checked={!disabled}
      onCheckedChange={(checked) => setEffectDisabled(effect.id, !checked)}
    />
  );
}

/** Its own component so each row can hold its own subscription rather than one per item here. */
function ToolbarItemToggle({ item }: { item: (typeof TOOLBAR_ITEMS)[number] }) {
  const visible = useToolbarItemVisible(item.id);
  return (
    <SettingToggle
      title={item.label}
      description={item.description}
      checked={visible}
      onCheckedChange={(checked) => setToolbarItemVisible(item.id, checked)}
    />
  );
}

/** The common case: a row whose only control is a switch. */
function SettingToggle({
  title,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  title: string;
  description?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <SettingRow title={title} description={description} disabled={disabled}>
      {(labelId) => (
        <Switch
          checked={checked}
          onCheckedChange={onCheckedChange}
          disabled={disabled}
          aria-labelledby={labelId}
        />
      )}
    </SettingRow>
  );
}

/**
 * Header for a settings card: icon, title and description on the left, status on the right.
 *
 * The four cards each rolled their own, and three of them put the status chip immediately
 * after the description inside a plain `flex gap-3` — so "Signed out" read as part of the
 * sentence rather than as the card's state. `justify-between` plus a `min-w-0 flex-1` text
 * column is what actually pins it to the right edge and truncates instead of overflowing.
 */
function SettingsCardHeader({
  title,
  titleId,
  description,
  icon,
  status,
}: {
  title: string;
  titleId: string;
  description: ReactNode;
  icon?: ReactNode;
  /** Right-aligned state, e.g. "Connected". */
  status?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      {icon ? (
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
          {icon}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h2 id={titleId} className="text-lg font-semibold text-foreground">
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {status ? <span className="shrink-0 text-sm">{status}</span> : null}
    </div>
  );
}

/** Settings navigation tabs grouped by category. */
type SettingsTab =
  | "account"
  | "playback"
  | "shortcuts"
  | "appearance"
  | "window"
  | "youtube"
  | "discord"
  | "system"
  | "about"
  | "docs"
  | "support";

interface SettingsTabItem {
  id: SettingsTab;
  label: string;
  description: string;
  icon: typeof UserIcon;
  keywords: string[];
}

const SETTINGS_GROUPS: Array<{
  category: string;
  items: SettingsTabItem[];
}> = [
  {
    category: "Account",
    items: [
      {
        id: "account",
        label: "Account",
        description: "Email, password, sign-in & devices",
        icon: UserIcon,
        keywords: ["account", "profile", "email", "password", "google", "discord", "devices", "delete"],
      },
    ],
  },
  {
    category: "Player",
    items: [
      {
        id: "playback",
        label: "Playback",
        description: "Queue, quality, output & crossfade",
        icon: PlayIcon,
        keywords: ["playback", "audio", "output", "quality", "gapless", "crossfade", "autoplay", "hidden", "blocked"],
      },
      {
        id: "shortcuts",
        label: "Shortcuts",
        description: "Keyboard bindings & volume keys",
        icon: KeyIcon,
        keywords: ["shortcuts", "keyboard", "hotkeys", "bindings", "volume", "overlay", "global"],
      },
    ],
  },
  {
    category: "Interface",
    items: [
      {
        id: "appearance",
        label: "Appearance",
        description: "Language, theme, accent, lyrics & system",
        icon: PaletteIcon,
        keywords: ["appearance", "theme", "language", "arabic", "accent", "dark", "light", "lyrics", "system", "tray"],
      },
      {
        id: "window",
        label: "Overlay",
        description: "Floating desktop mini player overlay",
        icon: QueuePanelIcon,
        keywords: ["overlay", "mini", "floating", "top", "shortcut", "minimize"],
      },
    ],
  },
  {
    category: "Integrations",
    items: [
      {
        id: "youtube",
        label: "YouTube",
        description: "Optional library, likes & history sync",
        icon: YouTubeMusicIcon,
        keywords: ["youtube", "yt", "library", "likes", "history", "scrobble", "sync", "playlists", "channel"],
      },
      {
        id: "discord",
        label: "Discord RPC",
        description: "Rich Presence, artwork & profile buttons",
        icon: DiscordIcon,
        keywords: ["discord", "rpc", "presence", "status", "listening", "artist", "avatar", "client id", "share"],
      },
    ],
  },
  {
    category: "Application",
    items: [
      {
        id: "system",
        label: "Cache & Storage",
        description: "Storage breakdown, downloads & cache",
        icon: DownloadIcon,
        keywords: ["cache", "storage", "downloads", "local", "files", "folder", "reset"],
      },
      {
        id: "about",
        label: "About",
        description: "Version, updates & links",
        icon: SettingsIcon,
        keywords: ["about", "version", "update", "github", "discord"],
      },
    ],
  },
  {
    category: "Help",
    items: [
      {
        id: "docs",
        label: "Docs",
        description: "Sign-in APIs, sync & RPC guide",
        icon: LogFileIcon,
        keywords: ["docs", "api", "supabase", "oauth", "discord", "youtube", "help", "guide"],
      },
      {
        id: "support",
        label: "Support",
        description: "Logs, issues & reset",
        icon: BugIcon,
        keywords: ["support", "logs", "bug", "issue", "reset", "delete data", "troubleshooting"],
      },
    ],
  },
];

interface SettingsPageProps {
  libraryController: LibraryController;
  libraryState: LibraryState;
  onRestartOnboarding: () => void;
  onSignIn: () => Promise<void>;
  onDeleteAllAppData: () => Promise<void>;
  onNavigateBack?: () => void;
  onNavigateProfile?: () => void;
  autoCheckUpdates?: boolean;
}

export function SettingsPage({
  libraryController,
  libraryState,
  onRestartOnboarding: _onRestartOnboarding,
  onSignIn: _onSignIn,
  onDeleteAllAppData,
  onNavigateBack,
  onNavigateProfile,
  autoCheckUpdates,
}: SettingsPageProps) {
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [cacheSizeGb, setCacheSizeGb] = useState(DEFAULT_CACHE_SIZE_GB.toString());
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [installedVersion, setInstalledVersion] = useState<string | null>(null);
  const [updateResult, setUpdateResult] = useState<UpdateInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState<
    "idle" | "checking" | "installing" | "current" | "error"
  >("idle");
  const [updateProgress, setUpdateProgress] = useState<UpdateInstallProgress | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [autostartEnabled, setAutostartEnabledState] = useState(false);
  const [autostartLoading, setAutostartLoading] = useState(true);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  const [logOpening, setLogOpening] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [resetSettingsConfirming, setResetSettingsConfirming] = useState(false);
  const [resetSettingsBusy, setResetSettingsBusy] = useState(false);
  const [resetSettingsError, setResetSettingsError] = useState<string | null>(null);
  // OpenTune Cloud identity and YouTube session state.
  const {
    profile: cloudProfile,
    sessionDetails,
    signOut: signOutCloud,
    updateEmail,
    verifyEmailChangeOtp,
    sendPasswordResetOtp,
    verifyPasswordResetOtp,
    linkProvider,
    unlinkProvider,
    deleteAccount,
  } = useAuthProfile();

  const [settingsSearchQuery, setSettingsSearchQuery] = useState("");
  const [isSettingPassword, setIsSettingPassword] = useState(false);
  const [passwordOtpSent, setPasswordOtpSent] = useState(false);
  const [passwordOtpCode, setPasswordOtpCode] = useState("");
  const [newPasswordInput, setNewPasswordInput] = useState("");
  const [confirmPasswordInput, setConfirmPasswordInput] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [isEditingEmail, setIsEditingEmail] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [pendingEmailTarget, setPendingEmailTarget] = useState<string | null>(null);
  const [emailOtpCode, setEmailOtpCode] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [providerBusy, setProviderBusy] = useState<"google" | "discord" | null>(null);
  const [providerFeedback, setProviderFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null);

  const [syncingYouTube, setSyncingYouTube] = useState(false);

  const handleSignOutAll = async () => {
    try {
      await libraryController.cancelSignIn().catch(() => {});
      await libraryController.signOut();
    } catch (err) {
      console.error("Sign out error:", err);
    }
  };

  const [activeTab, setActiveTab] = useState<SettingsTab>("account");
  const t = useT();
  const TAB_LABEL_KEYS: Partial<Record<SettingsTab, TranslationKey>> = {
    account: "settings.tabAccount",
    playback: "settings.tabPlayback",
    shortcuts: "settings.tabShortcuts",
    appearance: "settings.tabAppearance",
    window: "settings.tabOverlay",
    youtube: "settings.tabYouTube",
    discord: "settings.tabDiscord",
    system: "settings.tabStorage",
    about: "settings.tabAbout",
  };
  const CAT_LABEL_KEYS: Record<string, TranslationKey> = {
    Account: "settings.catAccount",
    Player: "settings.catPlayer",
    Interface: "settings.catInterface",
    Integrations: "settings.catIntegrations",
    Application: "settings.catApplication",
  };
  const playerUIState = usePlayerUIState();
  const themePreference = useThemePreference();
  const accentId = useAccentId();
  const appLanguage = useAppLanguage();
  const rememberWindowGeometry = useMainWindowGeometryPersistenceEnabled();
  const autoplaySimilar = useAutoplaySimilar();
  const doubleClickTrackAction = useDoubleClickTrackAction();
  const defaultPlaybackContext = useDefaultPlaybackContext();
  const pauseOnDeviceChange = usePauseOnDeviceChange();
  const volumeHoldMode = useVolumeHoldMode();
  const volumeStepPercent = useVolumeStepPercent();
  const sidebarOnlyPinned = useSidebarOnlyPinned();
  const askYouTubeSignIn = useAskYouTubeSignIn();
  const signOutDownloadsPolicy = useSignOutDownloadsPolicy();
  const discordStatusDisplay = useDiscordStatusDisplay();
  const discordDownloadButton = useDiscordDownloadButton();
  const overlayPosition = useOverlayPosition();
  const overlayShortcut = useOverlayShortcut();
  const overlayAutoShowOnMinimize = useOverlayAutoShowOnMinimize();
  const overlayAlwaysOnTop = useOverlayAlwaysOnTop();
  const lyricsDuetMode = useLyricsDuetMode();
  const lyricsAdlibsMode = useLyricsAdlibsMode();
  const [shortcutScope, setShortcutScope] = useState<"main" | "overlay" | "global">("main");
  const [shortcutSearch, setShortcutSearch] = useState("");
  const [managingBlockedArtists, setManagingBlockedArtists] = useState(false);
  const [blockedArtists, setBlockedArtists] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("amber_blocked_artists");
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    void getAppSetting<string[]>("amber_blocked_artists").then((stored) => {
      if (Array.isArray(stored)) {
        setBlockedArtists(stored);
      }
    });
  }, []);
  const handleUnblockArtist = (artistName: string) => {
    const next = blockedArtists.filter((item) => item !== artistName);
    setBlockedArtists(next);
    try {
      localStorage.setItem("amber_blocked_artists", JSON.stringify(next));
    } catch {}
    void setAppSetting("amber_blocked_artists", next);
  };
  const [listeningShortcut, setListeningShortcut] = useState<KeyboardShortcutAction | null>(null);
  const keyboardShortcuts = useKeyboardShortcuts();
  const sidebarMode = useSidebarMode();
  const authenticatedStreaming = useAuthenticatedStreaming();
  const youtubeScrobbling = useYouTubeScrobbling();
  const youtubeLibrarySync = useYouTubeLibrarySync();
  const youtubeLikesSync = useYouTubeLikesSync();
  const youtubeHistorySync = useYouTubeHistorySync();
  const preferredLyricsSource = usePreferredLyricsSourceId();
  const lyricsFontScale = useLyricsFontScale();
  const lyricsTranslationLang = useLyricsTranslationLang();
  const crossfadeSec = useCrossfadeSec();
  const gaplessEnabled = useGaplessEnabled();
  const downloadLocation = useDownloadLocation();
  const [browsingDownloadLocation, setBrowsingDownloadLocation] = useState(false);
  const sessionRestoreEnabled = useSessionRestoreEnabled();
  const minimizeToTray = useMinimizeToTray();
  const audioEngineMode = useAudioEngineMode();
  void audioEngineMode;
  const offlineState = useOfflineState();
  const streamingQuality = useStreamingQuality();
  const downloadQuality = useDownloadQuality();
  const [offlineMaxGb, setOfflineMaxGb] = useState(
    () => getOfflineMaxBytes() / 1024 ** 3,
  );
  const [clearingDownloads, setClearingDownloads] = useState(false);
  const discordPresenceEnabled = useDiscordPresenceEnabled();
  const discordArtistAvatar = useDiscordArtistAvatar();
  const discordShowTimestamps = useDiscordShowTimestamps();
  const discordShowButton = useDiscordShowButton();

  const localMusicFolder = useLocalMusicFolder();
  const [userStatus] = useUserStatus();
  const account = libraryState.library?.account;
  const isSignedIn = Boolean(account && account.name !== "Local")
    && libraryState.status !== "signed-out"
    && libraryState.sessionConfirmedAt !== null;
  const authBusy = libraryState.status === "authorizing"
    || (!isSignedIn && (libraryState.status === "restoring" || libraryState.status === "loading"));

  const handleToggleOAuthProvider = async (provider: "google" | "discord", currentlyConnected: boolean) => {
    if (!cloudProfile) {
      setIsAuthModalOpen(true);
      return;
    }
    setProviderBusy(provider);
    setProviderFeedback(null);
    try {
      if (currentlyConnected) {
        await unlinkProvider(provider);
        setProviderFeedback({
          type: "ok",
          text: `${provider === "google" ? "Google" : "Discord"} disconnected from your account.`,
        });
      } else {
        await linkProvider(provider);
        setProviderFeedback({
          type: "ok",
          text: `${provider === "google" ? "Google" : "Discord"} connected to your account.`,
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: "err",
        text: err instanceof Error ? err.message : `Could not update ${provider} connection.`,
      });
    } finally {
      setProviderBusy(null);
    }
  };

  const handleSendPasswordOtp = async () => {
    if (!cloudProfile?.email) {
      setPasswordFeedback({ type: "err", text: "Attach an email address to your account first." });
      return;
    }
    setPasswordBusy(true);
    setPasswordFeedback(null);
    try {
      await sendPasswordResetOtp(cloudProfile.email);
      setPasswordOtpSent(true);
      setPasswordOtpCode("");
      setPasswordFeedback({
        type: "ok",
        text: `Verification code sent to ${cloudProfile.email}.`,
      });
    } catch (err) {
      setPasswordFeedback({
        type: "err",
        text: extractErrorMessage(err, "Failed to send verification code."),
      });
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordFeedback(null);
    if (!cloudProfile?.email) {
      setPasswordFeedback({ type: "err", text: "Attach an email address first." });
      return;
    }
    if (!passwordOtpCode.trim()) {
      setPasswordFeedback({ type: "err", text: "Enter the verification code sent to your email." });
      return;
    }
    if (newPasswordInput.length < 8) {
      setPasswordFeedback({ type: "err", text: "Password must be at least 8 characters." });
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordFeedback({ type: "err", text: "Passwords do not match." });
      return;
    }
    setPasswordBusy(true);
    try {
      await verifyPasswordResetOtp(cloudProfile.email, passwordOtpCode, newPasswordInput);
      setPasswordFeedback({ type: "ok", text: "Password updated successfully." });
      setPasswordOtpCode("");
      setNewPasswordInput("");
      setConfirmPasswordInput("");
      setPasswordOtpSent(false);
      setIsSettingPassword(false);
    } catch (err) {
      setPasswordFeedback({
        type: "err",
        text: extractErrorMessage(err, "Invalid code or failed to update password."),
      });
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailFeedback(null);
    setEmailBusy(true);
    try {
      if (!pendingEmailTarget) {
        const trimmed = emailInput.trim();
        await updateEmail(trimmed);
        setPendingEmailTarget(trimmed);
        setEmailOtpCode("");
        setEmailFeedback({
          type: "ok",
          text: `Verification code sent to ${trimmed}. Enter it below to confirm.`,
        });
      } else {
        await verifyEmailChangeOtp(pendingEmailTarget, emailOtpCode);
        setEmailFeedback({ type: "ok", text: `Email updated to ${pendingEmailTarget}.` });
        setPendingEmailTarget(null);
        setEmailOtpCode("");
        setIsEditingEmail(false);
      }
    } catch (err) {
      setEmailFeedback({
        type: "err",
        text: extractErrorMessage(err, "Failed to update email."),
      });
    } finally {
      setEmailBusy(false);
    }
  };

  const handleDeleteCloudAccount = async () => {
    if (!confirmDeleteAccount) {
      setConfirmDeleteAccount(true);
      return;
    }
    setDeletingAccount(true);
    setDeleteAccountError(null);
    try {
      await deleteAccount();
      setConfirmDeleteAccount(false);
    } catch (err) {
      setDeleteAccountError(err instanceof Error ? err.message : "Could not delete account.");
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleSyncYouTubeNow = async () => {
    if (!isSignedIn) return;
    setSyncingYouTube(true);
    try {
      await libraryController.refresh({ background: true, suppressFailure: true });
    } finally {
      setSyncingYouTube(false);
    }
  };

  const deviceInfo = getCurrentDeviceInfo(sessionDetails?.lastSignInAt || cloudProfile?.lastSignInAt || cloudProfile?.createdAt);
  const memberSinceLabel = (() => {
    const rawDate = cloudProfile?.createdAt || sessionDetails?.createdAt;
    if (!rawDate) return "Member";
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) return "Member";
    return `in OpenTune since ${parsed.toLocaleDateString(undefined, { month: "long", year: "numeric" })}`;
  })();

  const normalizedSettingsSearch = settingsSearchQuery.trim().toLowerCase();
  const filteredSettingsGroups = SETTINGS_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (!normalizedSettingsSearch) return true;
      return (
        item.label.toLowerCase().includes(normalizedSettingsSearch)
        || item.description.toLowerCase().includes(normalizedSettingsSearch)
        || group.category.toLowerCase().includes(normalizedSettingsSearch)
        || item.keywords.some((kw) => kw.includes(normalizedSettingsSearch))
      );
    }),
  })).filter((group) => group.items.length > 0);

  useEffect(() => {
    let active = true;
    void getCacheStats()
      .then((stats) => {
        if (!active) return;
        setCacheStats(stats);
        setCacheSizeGb((stats.maxBytes / 1024 ** 3).toString());
      })
      .catch(() => {
        if (active) setCacheError("Unable to load cache settings.");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void getInstalledVersion()
      .then((version) => {
        if (active) setInstalledVersion(version);
      })
      .catch(() => {
        if (active) setInstalledVersion("Unknown");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!resetSettingsConfirming) return undefined;
    const timeout = window.setTimeout(() => setResetSettingsConfirming(false), 4000);
    return () => window.clearTimeout(timeout);
  }, [resetSettingsConfirming]);

  const handleCheckForUpdates = async () => {
    setUpdateStatus("checking");
    setUpdateResult(null);
    setUpdateError(null);
    setUpdateProgress(null);
    try {
      const update = await checkForUpdates();
      setUpdateResult(update);
      setUpdateStatus(update ? "idle" : "current");
    } catch (error) {
      setUpdateError(getUpdateFailureMessage(error));
      setUpdateStatus("error");
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateResult) return;
    setUpdateStatus("installing");
    setUpdateError(null);
    try {
      await installUpdate(updateResult, setUpdateProgress);
    } catch (err) {
      setUpdateError(
        err instanceof Error
          ? err.message
          : "Unable to install the update. You can download it directly from GitHub.",
      );
      setUpdateStatus("error");
    }
  };

  useEffect(() => {
    if (autoCheckUpdates === true) {
      setActiveTab("about");
      void handleCheckForUpdates();
    }
  }, [autoCheckUpdates]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const unlistenPromise = listen("tray-check-for-updates", () => {
      setActiveTab("about");
      void handleCheckForUpdates();
    });
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    let active = true;
    void getAutostartEnabled()
      .then((enabled) => {
        if (active) setAutostartEnabledState(enabled);
      })
      .catch(() => {
        if (active) setAutostartError("Unable to load the startup setting.");
      })
      .finally(() => {
        if (active) setAutostartLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAutostartChange = async (enabled: boolean) => {
    setAutostartLoading(true);
    setAutostartError(null);
    try {
      await setAutostartEnabled(enabled);
      setAutostartEnabledState(enabled);
    } catch {
      setAutostartError("Unable to update the startup setting.");
    } finally {
      setAutostartLoading(false);
    }
  };

  const handleOpenLog = async () => {
    setLogOpening(true);
    setLogError(null);
    try {
      await invoke("open_current_log");
    } catch {
      setLogError("Unable to open the log file.");
    } finally {
      setLogOpening(false);
    }
  };

  const saveCacheSize = async () => {
    const sizeGb = Number(cacheSizeGb);
    if (!Number.isFinite(sizeGb) || sizeGb < 0.25 || sizeGb > 64) {
      setCacheError("Cache size must be between 0.25 GB and 64 GB.");
      return;
    }

    setCacheBusy(true);
    setCacheError(null);
    try {
      setCacheStats(await setCacheMaxBytes(Math.round(sizeGb * 1024 ** 3)));
    } catch {
      setCacheError("Unable to save the cache size.");
    } finally {
      setCacheBusy(false);
    }
  };

  const handleClearCache = async () => {
    setCacheBusy(true);
    setCacheError(null);
    try {
      setCacheStats(await clearCache());
    } catch {
      setCacheError("Unable to clear cached content.");
    } finally {
      setCacheBusy(false);
    }
  };

  const handleClearAllSettings = async () => {
    setResetSettingsError(null);
    if (!resetSettingsConfirming) {
      setResetSettingsConfirming(true);
      return;
    }

    setResetSettingsBusy(true);
    try {
      await onDeleteAllAppData();
      await relaunch().catch(() => {
        window.location.reload();
      });
    } catch {
      setResetSettingsError("Unable to delete all app data.");
      setResetSettingsBusy(false);
      setResetSettingsConfirming(false);
    }
  };

  const handleBrowseDownloadLocation = async () => {
    setBrowsingDownloadLocation(true);
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "Choose download folder",
      });
      if (typeof selected !== "string") return;
      setDownloadLocation(selected);
    } catch {
      // silent - user cancelled
    } finally {
      setBrowsingDownloadLocation(false);
    }
  };

  const handleShortcutCapture = (
    event: KeyboardEvent<HTMLButtonElement>,
    action: KeyboardShortcutAction,
  ) => {
    if (listeningShortcut !== action) return;

    event.preventDefault();
    event.stopPropagation();

    if (event.code === "Escape") {
      setListeningShortcut(null);
      return;
    }

    const shortcut = captureKeyboardShortcut(event.nativeEvent);
    if (!shortcut) return;

    setKeyboardShortcut(action, shortcut);
    setListeningShortcut(null);
  };

  useEffect(() => {
    if (!listeningShortcut) return undefined;

    const handleShortcutKeyDown = (event: globalThis.KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();

      if (event.code === "Escape") {
        setListeningShortcut(null);
        return;
      }

      const shortcut = captureKeyboardShortcut(event);
      if (!shortcut) return;

      setKeyboardShortcut(listeningShortcut, shortcut);
      setListeningShortcut(null);
    };

    window.addEventListener("keydown", handleShortcutKeyDown, true);
    return () => window.removeEventListener("keydown", handleShortcutKeyDown, true);
  }, [listeningShortcut]);

  const formatBytes = (bytes: number) => {
    if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-7">
      <header className="sticky -top-1 z-30 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 -mx-4 px-4 pt-2 pb-4 bg-background/95 backdrop-blur-md border-b border-border/40 shadow-xs">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-3">
            {onNavigateBack && (
              <button
                type="button"
                onClick={onNavigateBack}
                className="flex size-9 items-center justify-center rounded-full bg-card hover:bg-card/80 border border-border/50 text-foreground transition-all hover:scale-105 active:scale-95 cursor-pointer shadow-xs"
                title="Go back"
                aria-label="Go back"
              >
                <ArrowLeftIcon size={18} />
              </button>
            )}
            <h1>{t("settings.title")}</h1>
          </div>
          <p className="text-sm text-muted-foreground">
            {t("settings.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ExternalLinkButton
            icon={<BugIcon size={16} aria-hidden="true" />}
            label={t("settings.reportIssue")}
            url={GITHUB_NEW_ISSUE_URL}
          />
        </div>
      </header>

      {/* Grouped sidebar navigation matching Image 3: search at top, categorized tabs, pinned profile pill */}
      <div className="flex min-h-0 flex-1 items-start gap-8">
        <aside className="sticky top-20 flex w-60 shrink-0 flex-col gap-4 rounded-2xl bg-card/30 p-3 border border-border/30">
          {/* Search settings... */}
          <div className="relative">
            <SearchIcon
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              value={settingsSearchQuery}
              onChange={(e) => setSettingsSearchQuery(e.target.value)}
              placeholder={t("settings.searchPlaceholder")}
              aria-label={t("settings.searchPlaceholder")}
              className="w-full rounded-xl border border-border/40 bg-background/60 pl-8 pr-7 py-2 text-xs text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-primary/60"
            />
            {settingsSearchQuery && (
              <button
                type="button"
                onClick={() => setSettingsSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label="Clear search"
              >
                <CloseIcon size={13} />
              </button>
            )}
          </div>

          <nav
            className="flex flex-col gap-3.5 max-h-[60vh] overflow-y-auto pr-0.5"
            role="tablist"
            aria-label="Settings categories"
          >
            {filteredSettingsGroups.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                No settings match "{settingsSearchQuery}".
              </p>
            ) : (
              filteredSettingsGroups.map((group) => (
                <div key={group.category} className="flex flex-col gap-0.5">
                  <span className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground/75">
                    {CAT_LABEL_KEYS[group.category] ? t(CAT_LABEL_KEYS[group.category]) : group.category}
                  </span>
                  {group.items.map((tab) => {
                    const Icon = tab.icon;
                    const isActive = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => setActiveTab(tab.id)}
                        className={cn(
                          "group/tab relative flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors cursor-pointer",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isActive
                            ? "text-foreground"
                            : "text-muted-foreground hover:bg-card/60 hover:text-foreground",
                        )}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="settings-tab-active"
                            transition={{ type: "spring", stiffness: 520, damping: 42 }}
                            className="absolute inset-0 -z-10 rounded-xl bg-card shadow-2xs"
                          />
                        )}
                        <Icon
                          size={16}
                          className={cn(
                            "shrink-0 transition-colors",
                            tab.id === "youtube" && isActive
                              ? "text-[#FF0000]"
                              : tab.id === "discord" && isActive
                                ? "text-[#5865F2]"
                                : isActive
                                  ? "text-foreground"
                                  : "text-muted-foreground",
                          )}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {TAB_LABEL_KEYS[tab.id] ? t(TAB_LABEL_KEYS[tab.id]!) : tab.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </nav>

          {/* Bottom-left pinned profile card */}
          <div className="mt-1 flex items-center justify-between gap-2.5 border-t border-border/30 pt-3 px-1">
            <button
              type="button"
              onClick={() => (cloudProfile ? setActiveTab("account") : setIsAuthModalOpen(true))}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left rounded-lg p-1 -m-1 transition-colors hover:bg-card/50 cursor-pointer"
            >
              <div className="relative shrink-0">
                <AccountAvatar
                  artworkUrl={cloudProfile?.avatarUrl ?? (isSignedIn ? account?.artworkUrl : undefined)}
                  className="size-8 rounded-lg"
                  iconSize={16}
                />
                {cloudProfile && (
                  <UserStatusBadge
                    status={userStatus}
                    size={12}
                    cutoutColor="#09090b"
                    className="absolute -bottom-0.5 -right-0.5"
                  />
                )}
              </div>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-xs font-semibold text-foreground">
                  {cloudProfile?.username || account?.name || "Guest User"}
                </span>
                <span className="truncate text-[11px] text-muted-foreground">
                  {cloudProfile?.handle ? `@${cloudProfile.handle}` : cloudProfile ? "OpenTune Cloud" : "Sign in"}
                </span>
              </div>
            </button>
            {cloudProfile ? (
              <button
                type="button"
                onClick={() => void signOutCloud()}
                title="Sign out"
                aria-label="Sign out"
                className="grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-card hover:text-foreground cursor-pointer"
              >
                <LogoutIcon size={14} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsAuthModalOpen(true)}
                className="shrink-0 rounded-lg bg-primary/15 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/25 transition-colors cursor-pointer"
              >
                Sign in
              </button>
            )}
          </div>
        </aside>

        <div className="flex min-h-0 w-full min-w-0 max-w-2xl flex-1 flex-col">

      {activeTab === "account" && (
        <div className="flex flex-col gap-6" role="tabpanel" aria-label="Account settings">
          {/* Account Page Title */}
          <div className="flex flex-col gap-1">
            <h2 className="text-xl font-bold tracking-tight text-foreground" id="account-settings-title">
              Account
            </h2>
            <p className="text-sm text-muted-foreground">
              Your email, password and the devices signed in to OpenTune.
            </p>
          </div>

          {/* User Identity Row matching Image 3 */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <div className="relative shrink-0">
                <AccountAvatar
                  artworkUrl={cloudProfile?.avatarUrl ?? undefined}
                  className="size-16 rounded-2xl ring-1 ring-border/50"
                  iconSize={30}
                />
                {cloudProfile && (
                  <UserStatusBadge
                    status={userStatus}
                    size={16}
                    cutoutColor="#09090b"
                    className="absolute -bottom-0.5 -right-0.5"
                  />
                )}
              </div>

              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-lg font-bold text-foreground">
                  {cloudProfile?.username || "Guest User"}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {cloudProfile
                    ? `@${cloudProfile.handle || cloudProfile.username.toLowerCase().replace(/[^a-z0-9_.-]/g, "")} · ${memberSinceLabel}`
                    : "Not signed in · Account sign-in is optional"}
                </span>
              </div>
            </div>

            {cloudProfile ? (
              <div className="flex items-center gap-2">
                {onNavigateProfile && (
                  <button
                    className="flex items-center gap-1.5 rounded-full border border-border/60 bg-card/60 px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-card cursor-pointer"
                    type="button"
                    onClick={onNavigateProfile}
                  >
                    <UserIcon size={13} />
                    Profile
                  </button>
                )}
                <button
                  className="flex items-center gap-1.5 rounded-full border border-border/60 px-3.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 cursor-pointer"
                  type="button"
                  onClick={() => void signOutCloud()}
                >
                  <LogoutIcon size={13} />
                  Sign out
                </button>
              </div>
            ) : (
              <button
                className="flex items-center gap-2 rounded-full bg-[#e6f9d2] px-5 py-2 text-xs font-semibold text-[#09090b] shadow-sm transition-all hover:bg-[#daf3bf] cursor-pointer"
                type="button"
                onClick={() => setIsAuthModalOpen(true)}
              >
                Sign in / Create account
              </button>
            )}
          </div>

          {/* Sign-in section (Image 3 layout: Email, Password, Google, Discord) */}
          <section className="flex flex-col gap-2.5" aria-labelledby="account-signin-heading">
            <h3 id="account-signin-heading" className="text-sm font-semibold text-foreground">
              Sign-in
            </h3>

            <div className="overflow-hidden rounded-2xl border border-border/40 bg-card/45 divide-y divide-border/30">
              {/* Email row */}
              <div className="flex flex-col gap-3 px-4 py-3.5">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60 text-muted-foreground">
                      <MailIcon size={16} />
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <span className="text-sm font-medium text-foreground">Email</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {cloudProfile?.email
                          ? cloudProfile.email
                          : "No email linked · sign in or set one via OTP"}
                      </span>
                    </div>
                  </div>
                  {cloudProfile && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmailInput(cloudProfile.email || "");
                        setPendingEmailTarget(null);
                        setEmailOtpCode("");
                        setEmailFeedback(null);
                        setIsEditingEmail((prev) => !prev);
                      }}
                      className="shrink-0 rounded-full border border-border/50 bg-background/50 px-3.5 py-1 text-xs font-medium text-foreground hover:bg-card cursor-pointer"
                    >
                      {isEditingEmail ? "Cancel" : cloudProfile.email ? "Change" : "Set"}
                    </button>
                  )}
                </div>

                {isEditingEmail && cloudProfile && (
                  <form onSubmit={(e) => void handleSaveEmail(e)} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pl-12">
                    {!pendingEmailTarget ? (
                      <>
                        <input
                          type="email"
                          value={emailInput}
                          onChange={(e) => setEmailInput(e.target.value)}
                          placeholder="new@example.com"
                          required
                          className="flex-1 rounded-lg border border-border/60 bg-background/70 px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                        />
                        <button
                          type="submit"
                          disabled={emailBusy}
                          className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50 cursor-pointer"
                        >
                          {emailBusy ? "Sending..." : "Send OTP"}
                        </button>
                      </>
                    ) : (
                      <>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={emailOtpCode}
                          onChange={(e) => setEmailOtpCode(e.target.value)}
                          placeholder={`Code sent to ${pendingEmailTarget}`}
                          required
                          maxLength={12}
                          className="flex-1 rounded-lg border border-border/60 bg-background/70 px-3 py-1.5 text-xs tracking-widest text-foreground outline-none focus:border-primary"
                        />
                        <button
                          type="button"
                          disabled={emailBusy}
                          onClick={() => void updateEmail(pendingEmailTarget)}
                          className="rounded-lg border border-border/50 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          Resend
                        </button>
                        <button
                          type="submit"
                          disabled={emailBusy}
                          className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50 cursor-pointer"
                        >
                          {emailBusy ? "Verifying..." : "Verify & Save"}
                        </button>
                      </>
                    )}
                  </form>
                )}
                {emailFeedback && (
                  <p className={cn("pl-12 text-xs", emailFeedback.type === "ok" ? "text-emerald-400" : "text-destructive")}>
                    {emailFeedback.text}
                  </p>
                )}
              </div>

              {/* Password row */}
              <div className="flex flex-col gap-3 px-4 py-3.5">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60 text-muted-foreground">
                      <LockIcon size={16} />
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <span className="text-sm font-medium text-foreground">Password</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {!cloudProfile
                          ? "Sign in to set an account password"
                          : cloudProfile.hasPassword
                            ? "Password configured · you can sign in with email"
                            : "Not set · verify via email OTP to set one"}
                      </span>
                    </div>
                  </div>
                  {cloudProfile && (
                    <button
                      type="button"
                      onClick={() => {
                        setPasswordFeedback(null);
                        setPasswordOtpSent(false);
                        setPasswordOtpCode("");
                        setNewPasswordInput("");
                        setConfirmPasswordInput("");
                        setIsSettingPassword((prev) => !prev);
                      }}
                      className="shrink-0 rounded-full border border-border/50 bg-background/50 px-3.5 py-1 text-xs font-medium text-foreground hover:bg-card cursor-pointer"
                    >
                      {isSettingPassword ? "Cancel" : cloudProfile.hasPassword ? "Change" : "Set"}
                    </button>
                  )}
                </div>

                {isSettingPassword && cloudProfile && (
                  !passwordOtpSent ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 pl-12">
                      <span className="text-xs text-muted-foreground">
                        {cloudProfile.email
                          ? `Send a verification code to ${cloudProfile.email} to update your password.`
                          : "Attach an email address above first."}
                      </span>
                      {cloudProfile.email && (
                        <button
                          type="button"
                          disabled={passwordBusy}
                          onClick={() => void handleSendPasswordOtp()}
                          className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50 cursor-pointer"
                        >
                          {passwordBusy ? "Sending..." : "Send OTP code"}
                        </button>
                      )}
                    </div>
                  ) : (
                    <form onSubmit={(e) => void handleSavePassword(e)} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pl-12">
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={passwordOtpCode}
                        onChange={(e) => setPasswordOtpCode(e.target.value)}
                        placeholder="OTP code"
                        required
                        maxLength={12}
                        className="sm:w-28 rounded-lg border border-border/60 bg-background/70 px-3 py-1.5 text-xs tracking-widest text-foreground outline-none focus:border-primary"
                      />
                      <input
                        type="password"
                        value={newPasswordInput}
                        onChange={(e) => setNewPasswordInput(e.target.value)}
                        placeholder="New password (min 8 chars)"
                        minLength={8}
                        required
                        className="flex-1 rounded-lg border border-border/60 bg-background/70 px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                      />
                      <input
                        type="password"
                        value={confirmPasswordInput}
                        onChange={(e) => setConfirmPasswordInput(e.target.value)}
                        placeholder="Confirm password"
                        minLength={8}
                        required
                        className="flex-1 rounded-lg border border-border/60 bg-background/70 px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                      />
                      <button
                        type="button"
                        disabled={passwordBusy}
                        onClick={() => void handleSendPasswordOtp()}
                        className="rounded-lg border border-border/50 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        Resend
                      </button>
                      <button
                        type="submit"
                        disabled={passwordBusy}
                        className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50 cursor-pointer"
                      >
                        {passwordBusy ? "Saving..." : "Verify & Save"}
                      </button>
                    </form>
                  )
                )}
                {passwordFeedback && (
                  <p className={cn("pl-12 text-xs", passwordFeedback.type === "ok" ? "text-emerald-400" : "text-destructive")}>
                    {passwordFeedback.text}
                  </p>
                )}
              </div>

              {/* Google row */}
              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60">
                    <GoogleIcon size={16} />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-medium text-foreground">Google</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {cloudProfile?.isGoogleConnected
                        ? cloudProfile.googleEmail || "Connected"
                        : "Not connected"}
                    </span>
                  </div>
                </div>
                <Switch
                  checked={Boolean(cloudProfile?.isGoogleConnected)}
                  disabled={providerBusy !== null}
                  onCheckedChange={() =>
                    void handleToggleOAuthProvider("google", Boolean(cloudProfile?.isGoogleConnected))
                  }
                  aria-label="Connect Google account"
                />
              </div>

              {/* Discord row */}
              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60 text-foreground">
                    <DiscordIcon size={16} />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-medium text-foreground">Discord</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {cloudProfile?.isDiscordConnected
                        ? cloudProfile.hasPassword || cloudProfile.isGoogleConnected
                          ? `@${(cloudProfile.discordHandle || cloudProfile.handle || cloudProfile.username).replace(/#0+$/g, "")} · Connected`
                          : `@${(cloudProfile.discordHandle || cloudProfile.handle || cloudProfile.username).replace(/#0+$/g, "")} · your only way to sign in`
                        : "Not connected"}
                    </span>
                  </div>
                </div>
                <Switch
                  checked={Boolean(cloudProfile?.isDiscordConnected)}
                  disabled={providerBusy !== null}
                  onCheckedChange={() =>
                    void handleToggleOAuthProvider("discord", Boolean(cloudProfile?.isDiscordConnected))
                  }
                  aria-label="Connect Discord account"
                />
              </div>
            </div>

            {providerFeedback && (
              <p className={cn("text-xs px-1", providerFeedback.type === "ok" ? "text-emerald-400" : "text-amber-300")}>
                {providerFeedback.text}
              </p>
            )}
          </section>

          {/* Devices section (Image 3) */}
          <section className="flex flex-col gap-2.5" aria-labelledby="account-devices-heading">
            <h3 id="account-devices-heading" className="text-sm font-semibold text-foreground">
              Devices
            </h3>
            <div className="overflow-hidden rounded-2xl border border-border/40 bg-card/45">
              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60 text-muted-foreground">
                    <QueuePanelIcon size={16} />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-medium text-foreground">{deviceInfo.label}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      This device · signed in {deviceInfo.signedInAt}
                    </span>
                  </div>
                </div>
                <span className="shrink-0 text-xs font-medium text-muted-foreground">Now</span>
              </div>
            </div>
          </section>

          {/* Delete account link (Image 3) */}
          {cloudProfile && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={deletingAccount}
                  onClick={() => void handleDeleteCloudAccount()}
                  className="w-fit text-xs font-medium text-red-400 transition-colors hover:text-red-300 cursor-pointer disabled:opacity-50"
                >
                  {deletingAccount
                    ? "Deleting account..."
                    : confirmDeleteAccount
                      ? "Click again to confirm account deletion"
                      : "Delete account..."}
                </button>
                {confirmDeleteAccount && !deletingAccount && (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteAccount(false)}
                    className="text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
              {deleteAccountError && (
                <p className="text-xs text-destructive">{deleteAccountError}</p>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === "youtube" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="YouTube integration settings">
          <div className="flex flex-col gap-1">
            <h2 id="ytmusic-settings-title" className="text-xl font-bold tracking-tight text-foreground">
              YouTube
            </h2>
            <p className="text-sm text-muted-foreground">
              Sign in to your YouTube account to sync playlists, likes &amp; history, and prevent playback errors.
            </p>
          </div>

          <section className="rounded-2xl border border-border/40 bg-card/55 p-4" aria-labelledby="ytmusic-settings-title">
            {isSignedIn ? (
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <AccountAvatar
                    artworkUrl={account?.artworkUrl}
                    className="size-12 shrink-0 ring-1 ring-border/60"
                    iconSize={24}
                  />
                  <div className="flex min-w-0 flex-col">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-foreground">
                        {account?.name || "YouTube Account"}
                      </span>
                      <span className="rounded-full bg-emerald-500/15 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                        Active
                      </span>
                    </div>
                    <span className="truncate text-xs text-muted-foreground">
                      Session active ({formatSessionAge(libraryState.sessionConfirmedAt)}) · {libraryState.library?.playlists.length ?? 0} playlists · {libraryState.library?.likedSongs.length ?? 0} liked songs
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    className="flex items-center gap-1.5 rounded-full border border-border/60 px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                    type="button"
                    disabled={authBusy || syncingYouTube}
                    onClick={() => void handleSyncYouTubeNow()}
                  >
                    <RefreshIcon size={13} className={syncingYouTube ? "animate-spin" : ""} />
                    {syncingYouTube ? "Syncing" : "Sync now"}
                  </button>
                  <button
                    className="flex items-center gap-1.5 rounded-full border border-border/60 px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                    type="button"
                    disabled={authBusy}
                    onClick={() => void libraryController.signIn()}
                  >
                    Switch
                  </button>
                  <button
                    className="flex items-center gap-1.5 rounded-full border border-border/60 px-3.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50 cursor-pointer"
                    type="button"
                    disabled={authBusy}
                    onClick={() => void handleSignOutAll()}
                  >
                    Sign out
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-background/60 text-muted-foreground">
                    <YouTubeMusicIcon size={20} />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <strong className="text-sm font-semibold text-foreground">Not signed in</strong>
                    <span className="text-xs text-muted-foreground">
                      Sign in to keep YouTube playback working and optionally sync library, likes &amp; history.
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {libraryState.status === "authorizing" && (
                    <button
                      type="button"
                      onClick={() => void libraryController.cancelSignIn()}
                      className="shrink-0 rounded-full border border-border/60 px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-white/10 hover:text-foreground transition cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void libraryController.signIn()}
                    className="shrink-0 rounded-full bg-primary px-5 py-2 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 transition cursor-pointer disabled:opacity-50"
                  >
                    {authBusy ? "Connecting…" : "Sign in"}
                  </button>
                </div>
              </div>
            )}
            {libraryState.error && <p className="mt-2 text-xs text-destructive">{libraryState.error}</p>}
          </section>

          <section className="flex flex-col gap-2.5" aria-labelledby="ytmusic-playback-heading">
            <h3 id="ytmusic-playback-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Playback
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingToggle
                title="Play through your account"
                description="Request YouTube audio with your signed-in account so streams are not blocked."
                checked={authenticatedStreaming}
                onCheckedChange={setAuthenticatedStreaming}
              />

              <SettingToggle
                title="Ask to sign in"
                description="Show the sign-in prompt when YouTube blocks playback instead of skipping the track."
                checked={askYouTubeSignIn}
                onCheckedChange={setAskYouTubeSignIn}
              />

              <SettingToggle
                title="Sync library"
                description="Show playlists and albums from your YouTube account in the library next to local playlists."
                checked={youtubeLibrarySync}
                onCheckedChange={(enabled) => {
                  setYouTubeLibrarySync(enabled);
                  if (isSignedIn) void libraryController.refresh({ background: true, suppressFailure: true });
                }}
              />

              <SettingToggle
                title="Sync liked songs"
                description="Keep your YouTube Music Liked Songs collection synced inside OpenTune."
                checked={youtubeLikesSync}
                onCheckedChange={(enabled) => {
                  setYouTubeLikesSync(enabled);
                  if (isSignedIn) void libraryController.refresh({ background: true, suppressFailure: true });
                }}
              />

              <SettingToggle
                title="Sync listening history"
                description="Merge your YouTube Music recently played tracks into OpenTune's History page."
                checked={youtubeHistorySync}
                onCheckedChange={(enabled) => {
                  setYouTubeHistorySync(enabled);
                  if (isSignedIn) void libraryController.refresh({ background: true, suppressFailure: true });
                }}
              />

              <SettingToggle
                title="Report plays to YouTube history"
                description="Send playback progress to YouTube Music so plays count toward recommendations."
                checked={youtubeScrobbling}
                onCheckedChange={(enabled) => {
                  setYouTubeScrobbling(enabled);
                  setAuthenticatedStreaming(enabled);
                }}
              />
            </div>
          </section>

          <section className="flex flex-col gap-2.5" aria-labelledby="ytmusic-account-heading">
            <h3 id="ytmusic-account-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Account
            </h3>
            <div className={SETTINGS_CARD}>
              {isSignedIn ? (
                <div className="flex flex-col gap-3">
                  <GoogleAccountSwitcher
                    libraryController={libraryController}
                    showSingle
                    allowRemove
                    label="Google Accounts"
                  />
                  <AddGoogleAccountButton disabled={authBusy} onClick={() => void libraryController.signIn()} />
                  <AccountSwitcher libraryController={libraryController} showSingle label="Channel" />
                </div>
              ) : (
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60 text-muted-foreground">
                      <LogoutIcon size={16} />
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <strong className="text-sm font-medium text-foreground">YouTube session status</strong>
                      <span className="text-xs text-muted-foreground">
                        Sign in above to switch Google channels or manage YouTube sync.
                      </span>
                    </div>
                  </div>
                  <span className="text-xs font-medium text-muted-foreground">Optional</span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {activeTab === "discord" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="Discord RPC settings">
          <section className="rounded-2xl border border-border/40 bg-card/55 p-4" aria-labelledby="discord-rpc-preview-title">
            <h2 id="discord-rpc-preview-title" className="sr-only">
              Discord Rich Presence (RPC)
            </h2>
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <img
                  src={appIcon}
                  alt="OpenTune"
                  className="size-12 shrink-0 rounded-xl object-cover bg-background/60 p-1 ring-1 ring-border/40"
                />
                <div className="flex min-w-0 flex-col">
                  <strong className="text-sm font-semibold text-foreground">Discord app</strong>
                  <span className="truncate text-xs text-muted-foreground">
                    {discordPresenceEnabled
                      ? cloudProfile?.username
                        ? `Rich Presence is on as ${cloudProfile.username}`
                        : "Rich Presence is on"
                      : "Rich Presence is turned off"}
                  </span>
                </div>
              </div>
              <Switch
                checked={discordPresenceEnabled}
                onCheckedChange={(enabled) => void DiscordRpcService.setEnabled(enabled)}
                aria-label="Enable Discord Rich Presence"
              />
            </div>
          </section>

          {/* Preview Card */}
          <div className="rounded-2xl border border-white/10 bg-[#111214] p-4 shadow-lg">
            <div className="mb-2.5 flex items-center justify-between text-[11px] font-semibold text-zinc-300">
              <span>
                {discordStatusDisplay === "song"
                  ? "Listening to Song Title"
                  : discordStatusDisplay === "app"
                    ? "Listening to OpenTune"
                    : "Listening to Artist Name"}
              </span>
              <span className="text-zinc-500">•••</span>
            </div>
            <div className="flex items-center gap-3.5">
              <div className="relative size-16 shrink-0">
                <div className="size-16 rounded-lg bg-white/[0.06] border border-white/10 flex flex-col items-center justify-center gap-1 text-zinc-400">
                  <MusicNoteIcon size={20} />
                  <span className="text-[9px] font-semibold uppercase tracking-wider text-zinc-400">Cover</span>
                </div>
                <span
                  className="absolute -bottom-1 -right-1 flex size-6 items-center justify-center rounded-full border-2 border-[#111214] bg-[#232428] text-zinc-200"
                  title={discordArtistAvatar ? "Artist avatar" : "OpenTune badge"}
                >
                  {discordArtistAvatar ? (
                    <UserIcon size={12} />
                  ) : (
                    <img src={appIcon} alt="OpenTune" className="size-3.5 rounded-full object-cover" />
                  )}
                </span>
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-bold text-white">Song Title</span>
                <span className="truncate text-xs text-zinc-300">Artist Name</span>
                <span className="truncate text-xs text-zinc-400">Album Name</span>
                {discordShowTimestamps && (
                  <span className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-[#23a55a]">
                    <MusicNoteIcon size={12} />
                    <span>0:03</span>
                  </span>
                )}
              </div>
            </div>
            {(discordShowButton || discordDownloadButton) && (
              <div className="mt-3 flex flex-wrap gap-2 pt-2.5 border-t border-white/10">
                {discordShowButton && (
                  <div className="flex-1 rounded-lg bg-[#2b2d31] py-1.5 text-center text-xs font-medium text-zinc-200">
                    Listen in OpenTune
                  </div>
                )}
                {discordDownloadButton && (
                  <div className="flex-1 rounded-lg bg-[#2b2d31] py-1.5 text-center text-xs font-medium text-zinc-200">
                    Download OpenTune
                  </div>
                )}
              </div>
            )}
          </div>

          <section className="flex flex-col gap-2.5" aria-labelledby="discord-display-heading">
            <h3 id="discord-display-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Display
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingRow
                title="Status line"
                description="Choose what appears in Discord's 'Listening to...' status header."
                disabled={!discordPresenceEnabled}
              >
                {(labelId) => (
                  <Select
                    className="w-44"
                    value={discordStatusDisplay}
                    onValueChange={(value) => {
                      const next = value as DiscordStatusDisplay;
                      setDiscordStatusDisplay(next);
                      setDiscordArtistHeader(next === "artist");
                      void DiscordRpcService.refreshFromSettings();
                    }}
                  >
                    <SelectTrigger aria-labelledby={labelId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="artist">Artist</SelectItem>
                      <SelectItem value="song">Song title</SelectItem>
                      <SelectItem value="app">OpenTune</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </SettingRow>

              <SettingToggle
                title="Playback timeline"
                description="Display interactive progress bar with elapsed and remaining track time."
                checked={discordShowTimestamps}
                disabled={!discordPresenceEnabled}
                onCheckedChange={(enabled) => {
                  setDiscordShowTimestamps(enabled);
                  void DiscordRpcService.refreshFromSettings();
                }}
              />

              <SettingToggle
                title="Artist photo badge"
                description="Display the artist photo in a small circular badge on the bottom corner."
                checked={discordArtistAvatar}
                disabled={!discordPresenceEnabled}
                onCheckedChange={(enabled) => {
                  setDiscordArtistAvatar(enabled);
                  void DiscordRpcService.refreshFromSettings();
                }}
              />
            </div>
          </section>

          <section className="flex flex-col gap-2.5" aria-labelledby="discord-buttons-heading">
            <h3 id="discord-buttons-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Profile buttons
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingToggle
                title="“Listen on OpenTune” button"
                description="Add an interactive button linking to the song on OpenTune."
                checked={discordShowButton}
                disabled={!discordPresenceEnabled}
                onCheckedChange={(enabled) => {
                  setDiscordShowButton(enabled);
                  void DiscordRpcService.refreshFromSettings();
                }}
              />

              <SettingToggle
                title="“Download OpenTune” button"
                description="Add a secondary button on your Discord profile card linking to OpenTune releases."
                checked={discordDownloadButton}
                disabled={!discordPresenceEnabled}
                onCheckedChange={(enabled) => {
                  setDiscordDownloadButton(enabled);
                  void DiscordRpcService.refreshFromSettings();
                }}
              />
            </div>
          </section>
        </div>
      )}

      {activeTab === "about" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="About settings">
          <section
            className="relative overflow-hidden rounded-3xl border border-border/40 bg-gradient-to-br from-card/90 via-card/70 to-background/95 p-7 shadow-xl"
            aria-labelledby="about-settings-title"
          >
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-3.5">
                  <img
                    src={appIcon}
                    alt="OpenTune"
                    className="size-14 rounded-2xl object-cover bg-background/70 p-1.5 ring-1 ring-white/10 shadow-md"
                  />
                  <div className="flex flex-col">
                    <h2 id="about-settings-title" className="text-2xl font-bold tracking-tight text-foreground">
                      OpenTune
                    </h2>
                    <span className="text-xs font-medium text-muted-foreground">
                      OpenTune Desktop (native)
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-0.5">
                  <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
                    <span className="size-2 rounded-full bg-emerald-400" />
                    <span>
                      {installedVersion
                        ? installedVersion === "Unknown"
                          ? "Installed"
                          : `v${installedVersion}`
                        : "Loading..."}
                    </span>
                  </span>
                </div>
              </div>

              <button
                className="flex items-center justify-center gap-2 rounded-full border border-white/15 bg-white/10 px-5 py-2.5 text-xs font-semibold text-foreground shadow-sm transition-colors hover:bg-white/15 disabled:opacity-50 cursor-pointer"
                type="button"
                disabled={updateStatus === "checking"}
                onClick={() => void handleCheckForUpdates()}
              >
                <RefreshIcon size={15} className={updateStatus === "checking" ? "animate-spin" : ""} />
                <span>{updateStatus === "checking" ? "Checking..." : "Check for updates"}</span>
              </button>
            </div>

            {updateResult && (
              <div className="mt-5 rounded-2xl border border-primary/40 bg-primary/5 p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground">
                      v{updateResult.version}
                    </span>
                    <span className="text-xs font-semibold text-foreground">
                      {updateResult.releaseTitle || `OpenTune v${updateResult.version}`}
                    </span>
                  </div>
                  {updateResult.publishedAt && (
                    <span className="text-[11px] text-muted-foreground">
                      Released: {new Date(updateResult.publishedAt).toLocaleDateString()}
                    </span>
                  )}
                </div>

                {updateResult.downloadAssetName && (
                  <div className="flex items-center justify-between text-xs text-muted-foreground bg-card/60 px-3 py-2 rounded-xl border border-border/40">
                    <span className="truncate font-mono">{updateResult.downloadAssetName}</span>
                    {updateResult.downloadAssetSize && (
                      <span className="shrink-0 font-medium ml-2">
                        {(updateResult.downloadAssetSize / (1024 * 1024)).toFixed(1)} MB
                      </span>
                    )}
                  </div>
                )}

                {updateResult.releaseNotes && (
                  <div className="max-h-40 overflow-y-auto rounded-xl bg-card/80 p-3 text-xs text-muted-foreground font-sans leading-relaxed border border-border/40 whitespace-pre-wrap select-text">
                    {updateResult.releaseNotes}
                  </div>
                )}

                {updateStatus === "installing" && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 font-medium text-foreground">
                        <Loader variant="spinner" size={13} />
                        {updateProgress?.percent !== undefined && updateProgress.percent >= 100
                          ? "Installing and restarting OpenTune..."
                          : `Downloading update...`}
                      </span>
                      <span className="font-bold text-primary">{updateProgress?.percent ?? 0}%</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-card border border-border/40">
                      <div
                        className="h-full bg-gradient-to-r from-primary to-emerald-400 transition-all duration-200"
                        style={{ width: `${updateProgress?.percent ?? 0}%` }}
                      />
                    </div>
                    {updateProgress?.downloadedBytes !== undefined && updateProgress.totalBytes && (
                      <div className="flex justify-between text-[11px] text-muted-foreground">
                        <span>{(updateProgress.downloadedBytes / (1024 * 1024)).toFixed(1)} MB</span>
                        <span>of {(updateProgress.totalBytes / (1024 * 1024)).toFixed(1)} MB</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  {updateResult.canInstall && (
                    <button
                      className="rounded-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs px-5 py-2 transition shadow-md disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                      type="button"
                      disabled={updateStatus === "installing"}
                      onClick={() => void handleInstallUpdate()}
                    >
                      {updateStatus === "installing" ? (
                        <>
                          <Loader variant="spinner" size={13} />
                          <span>Installing...</span>
                        </>
                      ) : (
                        <span>Download &amp; Install Update</span>
                      )}
                    </button>
                  )}
                  <ExternalLinkButton
                    label="View on GitHub"
                    url={updateResult.releaseUrl}
                    className="px-4 py-2"
                  />
                </div>
              </div>
            )}
            {updateStatus === "current" && (
              <div className="mt-4 flex items-center gap-2 text-xs text-emerald-400 font-medium bg-emerald-500/10 px-3 py-2 rounded-xl border border-emerald-500/20">
                <span>✓</span>
                <span>You are up to date! You are using the latest version of OpenTune.</span>
              </div>
            )}
            {updateStatus === "error" && (
              <p className="mt-4 text-xs text-destructive bg-destructive/10 px-3 py-2 rounded-xl border border-destructive/20">
                {updateError}
              </p>
            )}
          </section>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => void openUrl(GITHUB_REPOSITORY_URL)}
              className="flex items-center justify-between gap-3 rounded-2xl border border-border/40 bg-card/50 px-5 py-4 text-left transition-colors hover:bg-card cursor-pointer"
            >
              <div className="flex items-center gap-3">
                <GitHubIcon size={20} className="text-foreground" />
                <div className="flex flex-col">
                  <strong className="text-sm font-semibold text-foreground">GitHub</strong>
                  <span className="text-xs text-muted-foreground">Source code &amp; releases</span>
                </div>
              </div>
              <ArrowUpRightIcon size={15} className="text-muted-foreground" />
            </button>

            <button
              type="button"
              onClick={() => void openUrl(GITHUB_NEW_ISSUE_URL)}
              className="flex items-center justify-between gap-3 rounded-2xl border border-border/40 bg-card/50 px-5 py-4 text-left transition-colors hover:bg-card cursor-pointer"
            >
              <div className="flex items-center gap-3">
                <BugIcon size={20} className="text-foreground" />
                <div className="flex flex-col">
                  <strong className="text-sm font-semibold text-foreground">Report an issue</strong>
                  <span className="text-xs text-muted-foreground">Send feedback or bug reports</span>
                </div>
              </div>
              <ArrowUpRightIcon size={15} className="text-muted-foreground" />
            </button>
          </div>
        </div>
      )}

      {activeTab === "docs" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="Documentation settings">
          <section className={SETTINGS_CARD} aria-labelledby="docs-apis-title">
            <SettingsCardHeader
              title="Sign-In & Integration APIs"
              titleId="docs-apis-title"
              icon={<LogFileIcon size={18} aria-hidden="true" />}
              description="Where each authentication and sync service in OpenTune comes from."
            />

            <div className="flex flex-col gap-3 text-xs text-muted-foreground leading-relaxed">
              <div className="rounded-xl border border-border/40 bg-background/30 p-3.5">
                <strong className="block text-sm text-foreground mb-1">1. OpenTune Account (Email, Google, Discord)</strong>
                Powered by <strong className="text-foreground">Supabase Auth</strong> (<code className="rounded bg-card px-1">VITE_SUPABASE_URL</code> + <code className="rounded bg-card px-1">VITE_SUPABASE_ANON_KEY</code> in <code className="rounded bg-card px-1">.env</code>). Google and Discord OAuth providers are configured inside your Supabase Dashboard with loopback redirect <code className="rounded bg-card px-1">http://localhost:8000/callback</code>.
              </div>
              <div className="rounded-xl border border-border/40 bg-background/30 p-3.5">
                <strong className="block text-sm text-foreground mb-1">2. YouTube Music Sync (Optional, No API Key Needed)</strong>
                Uses a private local Tauri WebView login to <code className="rounded bg-card px-1">music.youtube.com</code> and stores encrypted cookies in your OS keychain to optionally sync Library, Liked Songs, and Listening History.
              </div>
              <div className="rounded-xl border border-border/40 bg-background/30 p-3.5">
                <strong className="block text-sm text-foreground mb-1">3. Discord Rich Presence (Standalone App)</strong>
                Connects locally over Discord IPC using your Discord Developer Portal Application ID. Upload your logo asset under key <code className="rounded bg-card px-1">opentune-logo</code> or set a custom Application ID in Integrations &gt; Discord RPC.
              </div>
              <div className="rounded-xl border border-border/40 bg-background/30 p-3.5">
                <strong className="block text-sm text-foreground mb-1">4. Free Public Music Catalogs (No Key Needed)</strong>
                LRCLIB (synced lyrics), Deezer Public API (search &amp; previews), iTunes Search (artwork &amp; metadata), MusicBrainz + Cover Art Archive (canonical MBIDs &amp; front covers), plus <code className="rounded bg-card px-1">youtubei.js</code>/<code className="rounded bg-card px-1">googlevideo</code> and native Rust <code className="rounded bg-card px-1">lofty</code> audio tags run automatically out of the box.
              </div>
            </div>
          </section>
        </div>
      )}

      {activeTab === "support" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="Support settings">
          <section className={SETTINGS_CARD} aria-labelledby="support-trouble-title">
            <SettingsCardHeader
              title="Support & Troubleshooting"
              titleId="support-trouble-title"
              icon={<BugIcon size={18} aria-hidden="true" />}
              description="Inspect logs, report issues on GitHub, or reset local application state."
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                <strong>Application log</strong>
                <span>Open the current log file for sharing or troubleshooting.</span>
              </span>
              <button
                className="flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-card disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring cursor-pointer"
                type="button"
                disabled={logOpening}
                onClick={() => void handleOpenLog()}
              >
                <LogFileIcon size={18} />
                {logOpening ? "Opening..." : "Open log"}
              </button>
            </div>

            {logError && <p className="text-sm text-destructive">{logError}</p>}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                <strong>GitHub Issues</strong>
                <span>Open a bug report or feature request on Pant0x/OpenTune.</span>
              </span>
              <ExternalLinkButton
                icon={<BugIcon size={16} aria-hidden="true" />}
                label="Report an issue"
                url={GITHUB_NEW_ISSUE_URL}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border/30">
              <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                <strong>Delete all app data</strong>
                <span>Reset settings, cache, account, queue, tabs, onboarding, and local data.</span>
              </span>
              <button
                className="flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring cursor-pointer"
                type="button"
                disabled={resetSettingsBusy}
                onClick={() => void handleClearAllSettings()}
              >
                <TrashIcon size={18} />
                {resetSettingsBusy
                  ? "Deleting..."
                  : resetSettingsConfirming
                    ? "Press again to confirm"
                    : "Delete everything"}
              </button>
            </div>

            {resetSettingsError && <p className="text-sm text-destructive">{resetSettingsError}</p>}
          </section>
        </div>
      )}

      {activeTab === "system" && (() => {
        const cacheUsed = cacheStats?.usedBytes ?? 0;
        const offlineUsed = offlineState.usedBytes;
        const totalUsed = cacheUsed + offlineUsed;
        const totalUsedMb = totalUsed / (1024 * 1024);
        const offlineMb = offlineUsed / (1024 * 1024);
        const cacheMb = cacheUsed / (1024 * 1024);
        const offlinePct = totalUsed > 0 ? Math.max(4, Math.round((offlineUsed / totalUsed) * 100)) : 0;
        const cachePct = totalUsed > 0 ? Math.max(4, 100 - offlinePct) : 0;
        const downloadLimitGb = Math.round(offlineMaxGb);
        const cacheLimitGb = Number(cacheSizeGb) || 64;

        return (
          <div className="flex flex-col gap-5" role="tabpanel" aria-label="Cache and storage settings">
            {/* Storage Breakdown Summary Bar */}
            <section className={SETTINGS_CARD} aria-labelledby="storage-summary-title">
              <div className="flex items-baseline justify-between gap-4">
                <div className="flex items-baseline gap-1.5">
                  <span id="storage-summary-title" className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                    {totalUsedMb.toFixed(1)}
                  </span>
                  <span className="text-xs font-medium text-muted-foreground">MB used</span>
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {Object.keys(offlineState.entries).length} offline · {cacheStats?.entryCount ?? 0} cached items
                </span>
              </div>

              <div className="h-2.5 w-full overflow-hidden rounded-full bg-background/70 flex gap-0.5">
                {offlineUsed > 0 && (
                  <div
                    className="h-full rounded-l-full bg-foreground transition-all"
                    style={{ width: `${Math.min(100, Math.max(6, Math.round((offlinePct / 100) * 32)))}%` }}
                  />
                )}
                {cacheUsed > 0 && (
                  <div
                    className="h-full bg-zinc-400/75 transition-all"
                    style={{ width: `${Math.min(100, Math.max(10, Math.round((cachePct / 100) * 48)))}%` }}
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-5 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-2">
                  <span className="size-2 rounded-full bg-foreground" />
                  <span>Your music {offlineMb.toFixed(1)} MB</span>
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="size-2 rounded-full bg-zinc-400/75" />
                  <span>Cache {cacheMb.toFixed(1)} MB</span>
                </span>
              </div>
            </section>

            {/* Downloads Group */}
            <section className="flex flex-col gap-2.5" aria-labelledby="library-downloads-heading">
              <div className="flex items-center justify-between px-1">
                <h3 id="library-downloads-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Downloads
                </h3>
                <button
                  type="button"
                  onClick={() => void handleBrowseDownloadLocation()}
                  title="Choose downloads folder"
                  className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <FolderOpenIcon size={15} />
                </button>
              </div>

              <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
                <div className="flex flex-wrap items-center justify-between gap-4 py-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60 text-muted-foreground">
                      <DownloadIcon size={16} />
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <strong className="text-sm font-medium text-foreground">Offline songs</strong>
                      <span className="text-xs text-muted-foreground">
                        {Object.keys(offlineState.entries).length > 0
                          ? `${Object.keys(offlineState.entries).length} songs saved for offline listening`
                          : "No songs downloaded yet."}
                        {offlineState.downloadingId
                          ? offlineState.progress !== null
                            ? ` · downloading ${offlineState.progress}%`
                            : " · downloading"
                          : ""}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-border/40 bg-background/60 px-3 py-1 text-xs font-semibold tabular-nums text-foreground">
                      {formatBytes(offlineState.usedBytes)}
                    </span>
                    <button
                      className="rounded-full border border-destructive/30 px-3 py-1 text-xs font-semibold text-destructive hover:bg-destructive/10 disabled:opacity-40 cursor-pointer"
                      type="button"
                      disabled={clearingDownloads || Object.keys(offlineState.entries).length === 0}
                      onClick={() => {
                        setClearingDownloads(true);
                        void removeAllDownloads().finally(() => setClearingDownloads(false));
                      }}
                    >
                      {clearingDownloads ? "Removing..." : "Remove all"}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 py-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/60 text-muted-foreground">
                      <FolderIcon size={16} />
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <strong className="text-sm font-medium text-foreground">Imported files</strong>
                      <span className="truncate text-xs text-muted-foreground">
                        {localMusicFolder ? localMusicFolder : "Audio files from your computer appear in On this device."}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      className="rounded-full border border-border/50 bg-background/60 px-3.5 py-1 text-xs font-semibold text-foreground hover:bg-card cursor-pointer"
                      type="button"
                      onClick={async () => {
                        try {
                          const selected = await open({ directory: true, multiple: false, title: "Select Local Music Folder" });
                          if (selected && typeof selected === "string") {
                            setLocalMusicFolder(selected);
                          }
                        } catch (e) {
                          console.error(e);
                        }
                      }}
                    >
                      {localMusicFolder ? "Change" : "Choose folder"}
                    </button>
                    {localMusicFolder && (
                      <button
                        className="rounded-full border border-destructive/30 px-3 py-1 text-xs font-semibold text-destructive hover:bg-destructive/10 cursor-pointer"
                        type="button"
                        onClick={() => setLocalMusicFolder(null)}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <SettingRow
                  title="Space for downloads"
                  description="Maximum disk space reserved for downloaded tracks."
                >
                  {() => (
                    <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                      {[
                        { label: "2 GB", gb: 2 },
                        { label: "5 GB", gb: 5 },
                        { label: "20 GB", gb: 20 },
                        { label: "No limit", gb: 512 },
                      ].map((opt) => {
                        const active = opt.gb === 512 ? downloadLimitGb >= 500 : downloadLimitGb === opt.gb;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => {
                              setOfflineMaxGb(opt.gb);
                              setOfflineMaxBytes(opt.gb * 1024 ** 3);
                            }}
                            className={cn(
                              "rounded-lg px-2.5 py-1 font-medium transition-colors cursor-pointer",
                              active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </SettingRow>

                <SettingRow
                  title="Downloads when you sign out"
                  description="Choose what happens to downloaded tracks on sign-out."
                >
                  {() => (
                    <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                      {(["ask", "remove", "keep"] as SignOutDownloadsPolicy[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setSignOutDownloadsPolicy(mode)}
                          className={cn(
                            "rounded-lg px-3 py-1 font-medium capitalize transition-colors cursor-pointer",
                            signOutDownloadsPolicy === mode
                              ? "bg-card text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  )}
                </SettingRow>

                <div className="flex flex-wrap items-center justify-between gap-4 py-3">
                  <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                    <strong>Download location</strong>
                    <span className="truncate text-xs text-muted-foreground font-mono">{downloadLocation}</span>
                  </span>
                  <button
                    className="flex items-center gap-1.5 rounded-full border border-border/50 bg-background/60 px-3.5 py-1 text-xs font-semibold text-foreground hover:bg-card disabled:opacity-50 cursor-pointer"
                    type="button"
                    disabled={browsingDownloadLocation}
                    onClick={() => void handleBrowseDownloadLocation()}
                  >
                    <FolderOpenIcon size={14} />
                    {browsingDownloadLocation ? "Choosing..." : "Browse"}
                  </button>
                </div>
              </div>
            </section>

            {/* Cache Group */}
            <section className="flex flex-col gap-2.5" aria-labelledby="library-cache-heading">
              <div className="flex items-center justify-between px-1">
                <h3 id="library-cache-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Cache
                </h3>
                <button
                  type="button"
                  disabled={cacheBusy}
                  onClick={() => void handleClearCache()}
                  className="text-xs font-medium text-muted-foreground hover:text-destructive transition-colors cursor-pointer disabled:opacity-40"
                >
                  Clear cache
                </button>
              </div>

              <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
                <div className="flex flex-wrap items-center justify-between gap-4 py-3">
                  <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                    <strong>Songs, lyrics and artwork</strong>
                    <span>Saved while you listen. OpenTune gets them again when needed.</span>
                  </span>
                  <span className="rounded-full border border-border/40 bg-background/60 px-3 py-1 text-xs font-semibold tabular-nums text-foreground">
                    {cacheStats ? formatBytes(cacheStats.usedBytes) : "Loading…"}
                  </span>
                </div>

                <SettingRow
                  title="Maximum cache size"
                  description="Oldest cached tracks are trimmed automatically when full."
                >
                  {() => (
                    <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                      {[
                        { label: "1 GB", gb: 1 },
                        { label: "3 GB", gb: 3 },
                        { label: "10 GB", gb: 10 },
                        { label: "No limit", gb: 64 },
                      ].map((opt) => {
                        const active = Math.abs(cacheLimitGb - opt.gb) < 0.1;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            disabled={cacheBusy}
                            onClick={() => {
                              setCacheSizeGb(String(opt.gb));
                              setCacheBusy(true);
                              setCacheError(null);
                              void setCacheMaxBytes(Math.round(opt.gb * 1024 ** 3))
                                .then(setCacheStats)
                                .catch(() => setCacheError("Unable to save the cache size."))
                                .finally(() => setCacheBusy(false));
                            }}
                            className={cn(
                              "rounded-lg px-2.5 py-1 font-medium transition-colors cursor-pointer disabled:opacity-50",
                              active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </SettingRow>

                <div className="flex flex-wrap items-center justify-between gap-4 py-3">
                  <span className="text-xs text-muted-foreground">Custom cache limit</span>
                  <div className="flex items-center gap-2">
                    <span className="flex w-20 items-center gap-1 rounded-lg bg-background px-2 py-1 text-xs text-foreground border border-border/40">
                      <input
                        className="w-full min-w-0 bg-transparent tabular-nums outline-none text-right font-medium"
                        type="number"
                        min="0.25"
                        max="64"
                        step="0.25"
                        value={cacheSizeGb}
                        disabled={cacheBusy}
                        onChange={(event) => setCacheSizeGb(event.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void saveCacheSize();
                        }}
                      />
                      <span className="shrink-0 text-[11px] text-muted-foreground">GB</span>
                    </span>
                    <button
                      className="rounded-lg border border-border/40 bg-background/60 px-3 py-1 text-xs font-semibold text-foreground hover:bg-card disabled:opacity-50 cursor-pointer"
                      type="button"
                      disabled={cacheBusy}
                      onClick={() => void saveCacheSize()}
                    >
                      Save
                    </button>
                  </div>
                </div>
              </div>
              {cacheError && <p className="text-xs text-destructive px-1">{cacheError}</p>}
            </section>

            {/* Troubleshooting */}
            <section className={SETTINGS_CARD} aria-labelledby="library-trouble-title">
              <SettingsCardHeader
                title="Troubleshooting"
                titleId="library-trouble-title"
                icon={<BugIcon size={18} aria-hidden="true" />}
                description="Diagnostics, logs, and local reset."
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                  <strong>Application log</strong>
                  <span>Open the current log file for sharing or troubleshooting.</span>
                </span>
                <button
                  className="flex items-center gap-2 rounded-full border border-border/50 px-4 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-card disabled:opacity-50 cursor-pointer"
                  type="button"
                  disabled={logOpening}
                  onClick={() => void handleOpenLog()}
                >
                  <LogFileIcon size={15} />
                  {logOpening ? "Opening..." : "Open log"}
                </button>
              </div>
              {logError && <p className="text-xs text-destructive">{logError}</p>}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border/30">
                <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                  <strong>Delete all app data</strong>
                  <span>Reset settings, cache, account, queue, tabs, onboarding, and local data.</span>
                </span>
                <button
                  className="flex items-center gap-2 rounded-full border border-destructive/30 px-4 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50 cursor-pointer"
                  type="button"
                  disabled={resetSettingsBusy}
                  onClick={() => void handleClearAllSettings()}
                >
                  <TrashIcon size={15} />
                  {resetSettingsBusy
                    ? "Deleting..."
                    : resetSettingsConfirming
                      ? "Press again to confirm"
                      : "Delete everything"}
                </button>
              </div>
              {resetSettingsError && <p className="text-xs text-destructive">{resetSettingsError}</p>}
            </section>
          </div>
        );
      })()}

      {activeTab === "shortcuts" && (() => {
        const normalizedFilter = shortcutSearch.trim().toLowerCase();
        const overlayItems = [
          { id: "overlay-toggle", label: "Toggle Overlay", keys: overlayShortcut.split("+").map((s) => s.trim()) },
          { id: "overlay-play", label: "Play / Pause", keys: ["Space"] },
          { id: "overlay-next", label: "Next Track", keys: ["Right"] },
          { id: "overlay-prev", label: "Previous Track", keys: ["Left"] },
        ];
        const globalItems = [
          { id: "global-play", label: "Media Play / Pause", keys: ["MediaPlayPause"] },
          { id: "global-next", label: "Media Next Track", keys: ["MediaNextTrack"] },
          { id: "global-prev", label: "Media Previous Track", keys: ["MediaPreviousTrack"] },
          { id: "global-stop", label: "Media Stop", keys: ["MediaStop"] },
          { id: "global-overlay", label: "Show / Hide Overlay", keys: overlayShortcut.split("+").map((s) => s.trim()) },
        ];
        const filteredMain = KEYBOARD_SHORTCUT_ACTIONS.filter((a) =>
          !normalizedFilter || a.label.toLowerCase().includes(normalizedFilter) || a.description.toLowerCase().includes(normalizedFilter),
        );
        const filteredOverlay = overlayItems.filter((a) =>
          !normalizedFilter || a.label.toLowerCase().includes(normalizedFilter),
        );
        const filteredGlobal = globalItems.filter((a) =>
          !normalizedFilter || a.label.toLowerCase().includes(normalizedFilter),
        );

        return (
          <div className="flex flex-col gap-5" role="tabpanel" aria-label="Keyboard shortcut settings">
            {/* Header Controls: Scope tabs + search + Reset defaults */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-xl border border-border/40 bg-card/55 p-1 text-xs">
                {[
                  { id: "main" as const, label: "Main App", count: KEYBOARD_SHORTCUT_ACTIONS.length },
                  { id: "overlay" as const, label: "Overlay", count: overlayItems.length },
                  { id: "global" as const, label: "Global", count: globalItems.length },
                ].map((scope) => (
                  <button
                    key={scope.id}
                    type="button"
                    onClick={() => setShortcutScope(scope.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors cursor-pointer",
                      shortcutScope === scope.id
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span>{scope.label}</span>
                    <span className="text-[10px] text-muted-foreground">{scope.count}</span>
                  </button>
                ))}
              </div>

              <div className="relative flex-1 min-w-44">
                <SearchIcon size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={shortcutSearch}
                  onChange={(e) => setShortcutSearch(e.target.value)}
                  placeholder="Search shortcuts..."
                  className="w-full rounded-xl border border-border/40 bg-card/55 py-1.5 pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-primary"
                />
              </div>

              <button
                type="button"
                onClick={resetKeyboardShortcuts}
                className="rounded-xl border border-border/40 bg-card/55 px-3.5 py-1.5 text-xs font-medium text-foreground hover:bg-card cursor-pointer"
              >
                Reset defaults
              </button>
            </div>

            {/* Keybind Cards Grid */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {shortcutScope === "main" &&
                filteredMain.map((shortcutAction) => {
                  const shortcut = keyboardShortcuts[shortcutAction.id];
                  const isListening = listeningShortcut === shortcutAction.id;
                  const formatted = formatKeyboardShortcut(shortcut);
                  const keyParts = formatted && formatted !== "Not set"
                    ? formatted.split("+").map((p) => p.trim()).filter(Boolean)
                    : ["Not set"];

                  return (
                    <div
                      key={shortcutAction.id}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-border/40 bg-card/50 px-4 py-3"
                    >
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-xs font-semibold text-foreground">{shortcutAction.label}</span>
                        <span className="text-[11px] text-muted-foreground">Main App</span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-pressed={isListening}
                          onClick={() => setListeningShortcut(shortcutAction.id)}
                          onKeyDown={(event) => handleShortcutCapture(event, shortcutAction.id)}
                          onBlur={() => {
                            if (isListening) setListeningShortcut(null);
                          }}
                          title="Click to rebind shortcut"
                          className="inline-flex items-center gap-1 cursor-pointer"
                        >
                          {isListening ? (
                            <kbd className="rounded-lg border border-primary bg-primary/15 px-2.5 py-1 text-[11px] font-semibold text-primary">
                              Press key…
                            </kbd>
                          ) : (
                            keyParts.map((part, idx) => (
                              <kbd
                                key={idx}
                                className="rounded-lg border border-border/50 bg-background/70 px-2 py-1 text-[11px] font-semibold text-foreground hover:border-foreground/40"
                              >
                                {part}
                              </kbd>
                            ))
                          )}
                        </button>
                        {shortcut && (
                          <button
                            type="button"
                            onClick={() => setKeyboardShortcut(shortcutAction.id, null)}
                            title="Clear shortcut"
                            className="p-1 text-muted-foreground hover:text-destructive cursor-pointer"
                          >
                            <CloseIcon size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

              {shortcutScope === "overlay" &&
                filteredOverlay.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-border/40 bg-card/50 px-4 py-3"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-xs font-semibold text-foreground">{item.label}</span>
                      <span className="text-[11px] text-muted-foreground">Overlay</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded-lg border border-border/50 bg-background/70 px-2 py-1 text-[11px] font-semibold text-foreground"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}

              {shortcutScope === "global" &&
                filteredGlobal.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-border/40 bg-card/50 px-4 py-3"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-xs font-semibold text-foreground">{item.label}</span>
                      <span className="text-[11px] text-muted-foreground">Global</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded-lg border border-border/50 bg-background/70 px-2 py-1 text-[11px] font-semibold text-foreground"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
            </div>

            {/* Volume hotkeys section */}
            <section className="flex flex-col gap-2.5 pt-2" aria-labelledby="volume-hotkeys-heading">
              <h3 id="volume-hotkeys-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
                Volume hotkeys
              </h3>
              <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
                <SettingRow
                  title="When the key is held"
                  description="Keep changing the volume while a volume key is held, or change it once per press."
                >
                  {() => (
                    <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                      {[
                        { id: "continuous" as VolumeHoldMode, label: "Keep changing" },
                        { id: "single" as VolumeHoldMode, label: "Once per press" },
                      ].map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setVolumeHoldMode(mode.id)}
                          className={cn(
                            "rounded-lg px-3 py-1 font-medium transition-colors cursor-pointer",
                            volumeHoldMode === mode.id
                              ? "bg-card text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                  )}
                </SettingRow>

                <SettingRow
                  title="Volume step"
                  description="How much one press of a volume key changes the volume."
                >
                  {() => (
                    <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                      {([1, 2, 5, 10] as VolumeStepPercent[]).map((step) => (
                        <button
                          key={step}
                          type="button"
                          onClick={() => setVolumeStepPercent(step)}
                          className={cn(
                            "rounded-lg px-3 py-1 font-medium tabular-nums transition-colors cursor-pointer",
                            volumeStepPercent === step
                              ? "bg-card text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {step}%
                        </button>
                      ))}
                    </div>
                  )}
                </SettingRow>
              </div>
            </section>
          </div>
        );
      })()}

      {activeTab === "window" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="Overlay settings">
          <section className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")} aria-labelledby="overlay-settings-title">
            <h2 id="overlay-settings-title" className="sr-only">
              Desktop Overlay
            </h2>

            <SettingToggle
              title="Enable overlay"
              description="Show a floating miniature player above other windows."
              checked={playerUIState.isWaveMiniPlayerOpen}
              onCheckedChange={(enabled) => {
                playerUIStore.setWaveMiniPlayerOpen(enabled);
                if (!enabled && overlayAutoShowOnMinimize) {
                  setOverlayAutoShowOnMinimize(false);
                }
              }}
            />

            <SettingRow
              title="Position"
              description="Choose where the overlay appears on your desktop."
            >
              {() => (
                <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                  {OVERLAY_POSITIONS.map((pos) => (
                    <button
                      key={pos.value}
                      type="button"
                      onClick={() => setOverlayPosition(pos.value as OverlayPosition)}
                      className={cn(
                        "rounded-lg px-3 py-1.5 font-medium transition-colors cursor-pointer",
                        overlayPosition === pos.value
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {pos.label}
                    </button>
                  ))}
                </div>
              )}
            </SettingRow>

            <SettingRow
              title="Global shortcut"
              description="Toggle the desktop overlay from anywhere inside OpenTune."
            >
              {() => (
                <span className="rounded-xl border border-border/40 bg-background/60 px-3.5 py-1.5 text-xs font-semibold text-foreground">
                  {overlayShortcut}
                </span>
              )}
            </SettingRow>

            <SettingToggle
              title="Auto-show on minimize"
              description="Automatically show the overlay when OpenTune is minimized."
              checked={overlayAutoShowOnMinimize}
              onCheckedChange={setOverlayAutoShowOnMinimize}
            />

            <SettingToggle
              title="Always on top"
              description="Keep the overlay floating above other windows."
              checked={overlayAlwaysOnTop}
              onCheckedChange={setOverlayAlwaysOnTop}
            />
          </section>
        </div>
      )}

      {activeTab === "playback" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="Playback settings">
          {/* Main Playback Card matching Liner */}
          <section className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")} aria-labelledby="playback-main-title">
            <h2 id="playback-main-title" className="sr-only">
              Playback
            </h2>

            <div className="flex flex-col gap-3 py-3">
              <div className="flex items-center justify-between gap-4">
                <span className={cn(SETTING_LABEL, "min-w-0 flex-1")}>
                  <strong>Hidden from recommendations</strong>
                  <span>
                    {blockedArtists.length > 0
                      ? `${blockedArtists.length} hidden artist${blockedArtists.length === 1 ? "" : "s"}`
                      : "Songs and artists you asked OpenTune not to recommend"}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setManagingBlockedArtists((prev) => !prev)}
                  className="rounded-xl border border-border/40 bg-background/60 px-3.5 py-1.5 text-xs font-semibold text-foreground hover:bg-card cursor-pointer"
                >
                  {managingBlockedArtists ? "Done" : "Manage"}
                </button>
              </div>

              {managingBlockedArtists && (
                <div className="rounded-xl border border-border/40 bg-background/40 p-3 flex flex-col gap-2">
                  {blockedArtists.length === 0 ? (
                    <span className="text-xs text-muted-foreground text-center py-2">
                      No hidden artists yet. Block an artist from their artist page to hide them from recommendations.
                    </span>
                  ) : (
                    blockedArtists.map((artist) => (
                      <div key={artist} className="flex items-center justify-between gap-2 rounded-lg bg-card/60 px-3 py-1.5 text-xs">
                        <span className="truncate font-medium capitalize text-foreground">{artist}</span>
                        <button
                          type="button"
                          onClick={() => handleUnblockArtist(artist)}
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                          title="Unhide artist"
                        >
                          <CloseIcon size={13} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            <SettingToggle
              title="Autoplay similar tracks"
              description="Automatically add similar songs when your queue ends."
              checked={autoplaySimilar}
              onCheckedChange={setAutoplaySimilar}
            />

            <SettingRow
              title="Double-click on track"
              description="Choose what happens when you double-click a song card."
            >
              {() => (
                <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                  {[
                    { id: "play" as DoubleClickTrackAction, label: "Play instantly" },
                    { id: "queue" as DoubleClickTrackAction, label: "Add to queue" },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setDoubleClickTrackAction(opt.id)}
                      className={cn(
                        "rounded-lg px-3 py-1 font-medium transition-colors cursor-pointer",
                        doubleClickTrackAction === opt.id
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </SettingRow>

            <SettingRow
              title="Default playback context"
              description="Restore your last queue on startup or start empty."
            >
              {() => (
                <div className="inline-flex rounded-xl border border-border/40 bg-background/60 p-0.5 text-xs">
                  {[
                    { id: "resume" as DefaultPlaybackContext, label: "Resume last queue" },
                    { id: "empty" as DefaultPlaybackContext, label: "Start empty" },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setDefaultPlaybackContext(opt.id);
                        setSessionRestoreEnabled(opt.id === "resume");
                      }}
                      className={cn(
                        "rounded-lg px-3 py-1 font-medium transition-colors cursor-pointer",
                        (sessionRestoreEnabled ? opt.id === "resume" : defaultPlaybackContext === opt.id)
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </SettingRow>

            <OutputDeviceSetting />

            <SettingToggle
              title="Pause on device change"
              description="Automatically pause playback when the audio output device changes."
              checked={pauseOnDeviceChange}
              onCheckedChange={setPauseOnDeviceChange}
            />
          </section>

          {/* Audio Quality Section (Moved from Cache & Storage) */}
          <section className="flex flex-col gap-2.5" aria-labelledby="playback-quality-title">
            <h3 id="playback-quality-title" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Quality
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingRow
                title="Streaming quality"
                description="Bitrate picked when songs play over the network."
              >
                {(labelId) => (
                  <Select
                    className="w-52"
                    value={streamingQuality}
                    onValueChange={(value) => setStreamingQuality(value as AudioQuality)}
                  >
                    <SelectTrigger aria-labelledby={labelId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(AUDIO_QUALITY_LABELS) as AudioQuality[]).map((quality) => (
                        <SelectItem key={quality} value={quality}>
                          {AUDIO_QUALITY_LABELS[quality]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </SettingRow>

              <SettingRow
                title="Download quality"
                description="Bitrate saved for offline listening."
              >
                {(labelId) => (
                  <Select
                    className="w-52"
                    value={downloadQuality}
                    onValueChange={(value) => setDownloadQuality(value as AudioQuality)}
                  >
                    <SelectTrigger aria-labelledby={labelId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(AUDIO_QUALITY_LABELS) as AudioQuality[]).map((quality) => (
                        <SelectItem key={quality} value={quality}>
                          {AUDIO_QUALITY_LABELS[quality]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </SettingRow>
            </div>
          </section>

          {/* Transitions Section */}
          <section className="flex flex-col gap-2.5" aria-labelledby="playback-settings-title">
            <h3 id="playback-settings-title" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Transitions
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingToggle
                title="Gapless playback"
                description="Preload the next track while the current one plays so albums flow seamlessly."
                checked={gaplessEnabled}
                onCheckedChange={setGaplessEnabled}
              />

              <SettingRow
                title="Crossfade"
                description={
                  crossfadeSec > 0
                    ? `Overlap each track with the next by ${crossfadeSec} second${crossfadeSec === 1 ? "" : "s"}.`
                    : "Off. Slide to overlap the end of each track with the start of the next."
                }
              >
                {(labelId) => (
                  <span className="flex items-center gap-3">
                    <RangeSlider
                      className="w-40"
                      value={crossfadeSec}
                      min={0}
                      max={MAX_CROSSFADE_SEC}
                      step={1}
                      onValueChange={setCrossfadeSec}
                      aria-label="Crossfade length in seconds"
                    />
                    <span
                      id={labelId}
                      className="w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground"
                    >
                      {crossfadeSec > 0 ? `${crossfadeSec}s` : "Off"}
                    </span>
                  </span>
                )}
              </SettingRow>
            </div>
          </section>
        </div>
      )}

      {activeTab === "appearance" && (
        <div className="flex flex-col gap-5" role="tabpanel" aria-label="Appearance settings">
          {/* Primary Appearance Card matching Liner */}
          <section className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")} aria-labelledby="appearance-main-title">
            <h2 id="appearance-main-title" className="sr-only">
              Appearance
            </h2>

            <SettingRow
              title={t("settings.language")}
              description={t("settings.languageDesc")}
            >
              {(labelId) => (
                <Select
                  className="w-48"
                  value={appLanguage}
                  onValueChange={(value) => setAppLanguage(value as AppLanguageCode)}
                >
                  <SelectTrigger aria-labelledby={labelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {APP_LANGUAGES.map((lang) => (
                      <SelectItem key={lang.code} value={lang.code}>
                        <span className="inline-flex items-center gap-2">
                          <span>{lang.flag}</span>
                          <span>{lang.label}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </SettingRow>

            <SettingRow
              title={t("settings.theme")}
              description={t("settings.themeDesc")}
            >
              {() => (
                <Tabs
                  value={themePreference === "system" || themePreference === "light" || themePreference === "dark" ? themePreference : "dark"}
                  onValueChange={(val) => setThemePreference(val as ThemePreference)}
                  variant="segment"
                >
                  <TabsList>
                    <TabsTrigger value="system">{t("settings.themeSystem")}</TabsTrigger>
                    <TabsTrigger value="light">{t("settings.themeLight")}</TabsTrigger>
                    <TabsTrigger value="dark">{t("settings.themeDark")}</TabsTrigger>
                  </TabsList>
                </Tabs>
              )}
            </SettingRow>

            <SettingRow
              title={t("settings.accent")}
              description={t("settings.accentDesc")}
            >
              {() => (
                <div className="flex flex-wrap items-center gap-2">
                  {ACCENT_PRESETS.map((preset) => {
                    const selected = accentId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        title={preset.label}
                        onClick={() => setAccentId(preset.id)}
                        className={cn(
                          "size-5 rounded-full transition-transform hover:scale-110 cursor-pointer",
                          selected && "ring-2 ring-white ring-offset-2 ring-offset-card scale-110",
                        )}
                        style={{ backgroundColor: preset.primary }}
                        aria-label={preset.label}
                      />
                    );
                  })}
                </div>
              )}
            </SettingRow>

            <SettingToggle
              title="Remember window size and position"
              description="Reopen the window at the size and place you left it."
              checked={rememberWindowGeometry}
              onCheckedChange={setMainWindowGeometryPersistenceEnabled}
            />
          </section>

          {/* Sidebar Card — only real existing sidebar controls */}
          <section className="flex flex-col gap-2.5" aria-labelledby="appearance-sidebar-heading">
            <h3 id="appearance-sidebar-heading" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Sidebar
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingRow
                title="Library sidebar"
                description="How much room the playlist rail takes on screen."
              >
                {() => (
                  <Select
                    className="w-48"
                    value={sidebarMode}
                    onValueChange={(value) => setSidebarMode(value as SidebarMode)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SIDEBAR_MODES.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </SettingRow>

              <SettingToggle
                title="Only pinned playlists"
                description="Show only the playlists you pinned. Liked songs always stay."
                checked={sidebarOnlyPinned}
                onCheckedChange={setSidebarOnlyPinned}
              />
            </div>
          </section>

          {/* Lyrics Section (Moved to Appearance) */}
          <section className="flex flex-col gap-2.5" aria-labelledby="library-lyrics-title">
            <h3 id="library-lyrics-title" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              Lyrics
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingRow
                title="Translate lyrics"
                description="Show a translation under each line via Google Translate."
              >
                {(labelId) => (
                  <Select
                    className="w-48"
                    value={lyricsTranslationLang}
                    onValueChange={setLyricsTranslationLang}
                  >
                    <SelectTrigger aria-labelledby={labelId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={TRANSLATION_OFF}>Off</SelectItem>
                      {TRANSLATION_LANGUAGES.map((code) => (
                        <SelectItem key={code} value={code}>
                          {getLanguageLabel(code)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </SettingRow>

              <SettingRow
                title="Lyrics text size"
                description="Scale the synced lyrics screen text."
              >
                {(labelId) => (
                  <Select
                    className="w-48"
                    value={String(lyricsFontScale)}
                    onValueChange={(value) => setLyricsFontScale(Number(value))}
                  >
                    <SelectTrigger aria-labelledby={labelId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LYRICS_FONT_SCALES.map((option) => (
                        <SelectItem key={option.value} value={String(option.value)}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </SettingRow>

              <SettingRow
                title="Preferred lyrics source"
                description="Tried first when a song opens; other sources run automatically if not found."
              >
                {(labelId) => (
                  <Select
                    className="w-48"
                    value={preferredLyricsSource}
                    onValueChange={setPreferredLyricsSourceId}
                  >
                    <SelectTrigger aria-labelledby={labelId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={AUTO_LYRICS_SOURCE}>Automatic</SelectItem>
                      {LYRICS_SOURCES.map((source) => (
                        <SelectItem key={source.id} value={source.id}>
                          {source.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </SettingRow>

              <SettingToggle
                title="Duet vocal separation"
                description="Align lead vocals left and featured artists right in duets."
                checked={lyricsDuetMode}
                onCheckedChange={setLyricsDuetMode}
              />

              <SettingToggle
                title="Separate parenthetical ad-libs"
                description="Render backing vocals and ad-libs in secondary italic style."
                checked={lyricsAdlibsMode}
                onCheckedChange={setLyricsAdlibsMode}
              />
            </div>
          </section>

          {/* System Section (Moved to Appearance) */}
          <section className="flex flex-col gap-2.5" aria-labelledby="library-system-title">
            <h3 id="library-system-title" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
              System
            </h3>
            <div className={cn(SETTINGS_CARD, "divide-y divide-border/30 gap-0 py-2")}>
              <SettingToggle
                title="Launch at startup"
                description="Start OpenTune automatically when your computer starts."
                checked={autostartEnabled}
                disabled={autostartLoading}
                onCheckedChange={(checked) => void handleAutostartChange(checked)}
              />
              {autostartError && <p className="py-2 text-xs text-destructive">{autostartError}</p>}

              <SettingToggle
                title="Minimize to tray"
                description="Closing the window hides OpenTune to the system tray and keeps playing."
                checked={minimizeToTray}
                onCheckedChange={setMinimizeToTray}
              />

              {TOOLBAR_ITEMS.filter((item) => item.id !== "ytmusic" && item.id !== "github").map((item) => (
                <ToolbarItemToggle key={item.id} item={item} />
              ))}

              <PotatoPcSettings />
            </div>
          </section>
        </div>
      )}

        </div>
      </div>

      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
      />
    </main>
  );
}
