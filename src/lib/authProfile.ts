import { useEffect, useState } from "react";
import { supabase } from "./supabaseClient";
import { getAppSetting, setAppSetting, removeAppSetting } from "../internal/appSettings";
import { linkOAuthProviderBrowser, unlinkOAuthProvider } from "./oauthService";

export interface UserProfile {
  id: string;
  email: string | null;
  username: string;
  handle?: string;
  customUsernameSet?: boolean;
  needsUsernameOnboarding?: boolean;
  avatarUrl: string | null;
  provider: "google" | "discord" | "email" | "unknown";
  isGoogleConnected: boolean;
  isDiscordConnected: boolean;
  googleEmail?: string | null;
  discordHandle?: string | null;
  hasPassword?: boolean;
  createdAt?: string;
  lastSignInAt?: string;
}

export interface DeviceSessionInfo {
  label: string;
  signedInAt: string;
  isCurrent: boolean;
}

export interface SessionDetails {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  createdAt?: string;
  lastSignInAt?: string;
}

const LOCAL_PROFILE_KEY = "opentune_user_profile";
const LOCAL_HAS_PASSWORD_KEY = "opentune_has_password";
const PROFILE_CHANGE_EVENT = "opentune:profile-change";
let cachedProfileInMemory: UserProfile | null = null;

function readHasPasswordFlag(userId: string): boolean {
  try {
    return window.localStorage?.getItem(`${LOCAL_HAS_PASSWORD_KEY}:${userId}`) === "true";
  } catch {
    return false;
  }
}

function writeHasPasswordFlag(userId: string, value: boolean): void {
  try {
    if (value) {
      window.localStorage?.setItem(`${LOCAL_HAS_PASSWORD_KEY}:${userId}`, "true");
    } else {
      window.localStorage?.removeItem(`${LOCAL_HAS_PASSWORD_KEY}:${userId}`);
    }
  } catch {}
}

export function getCurrentDeviceInfo(signedInIso?: string): DeviceSessionInfo {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isTauri =
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

  let osName = "Web";
  if (/Windows/i.test(ua)) osName = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) osName = "macOS";
  else if (/Linux/i.test(ua)) osName = "Linux";

  const label = isTauri ? `${osName} - OpenTune` : `${osName} Browser - OpenTune`;
  const parsedDate = signedInIso ? new Date(signedInIso) : new Date();
  const formattedDate = Number.isNaN(parsedDate.getTime())
    ? "Recently"
    : parsedDate.toLocaleDateString(undefined, { month: "long", day: "numeric" });

  return {
    label,
    signedInAt: formattedDate,
    isCurrent: true,
  };
}

function cleanTag(v: unknown): string {
  return typeof v === "string" ? v.replace(/#0+$/g, "").trim() : "";
}

function extractDiscordHandle(
  discordData: Record<string, any>,
  meta: Record<string, any>,
): { usernameCandidate: string; globalName: string; fallbackHandle: string | null } {
  const globalName =
    cleanTag(discordData.custom_claims?.global_name) || cleanTag(discordData.full_name);
  const usernameCandidate =
    cleanTag(meta.discord_username) ||
    cleanTag(discordData.username) ||
    cleanTag(discordData.user_name) ||
    cleanTag(discordData.preferred_username) ||
    cleanTag(discordData.custom_claims?.username) ||
    (cleanTag(discordData.name) && cleanTag(discordData.name) !== globalName
      ? cleanTag(discordData.name)
      : "");
  const fallbackHandle =
    usernameCandidate ||
    cleanTag(discordData.name) ||
    cleanTag(discordData.full_name) ||
    globalName ||
    null;
  return { usernameCandidate, globalName, fallbackHandle };
}

export function getStoredProfile(): UserProfile | null {
  if (cachedProfileInMemory) return cachedProfileInMemory;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(LOCAL_PROFILE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as UserProfile;
        if (parsed.discordHandle) {
          parsed.discordHandle = cleanTag(parsed.discordHandle) || null;
        }
        if (parsed.handle) {
          parsed.handle = cleanTag(parsed.handle);
        }
        cachedProfileInMemory = parsed;
        return cachedProfileInMemory;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function saveStoredProfile(profile: UserProfile | null) {
  cachedProfileInMemory = profile;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (profile) {
        window.localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(profile));
      } else {
        window.localStorage.removeItem(LOCAL_PROFILE_KEY);
      }
    }
  } catch {}

  try {
    if (profile) {
      void setAppSetting(LOCAL_PROFILE_KEY, profile);
    } else {
      void removeAppSetting(LOCAL_PROFILE_KEY);
    }
    window.dispatchEvent(new Event(PROFILE_CHANGE_EVENT));
  } catch {}
}

export function useAuthProfile() {
  const [profile, setProfile] = useState<UserProfile | null>(() => getStoredProfile());
  const [sessionDetails, setSessionDetails] = useState<SessionDetails | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;

    // 1. Immediately hydrate from durable appSettings on disk
    void getAppSetting<UserProfile>(LOCAL_PROFILE_KEY).then((diskProfile) => {
      if (diskProfile && mounted) {
        cachedProfileInMemory = diskProfile;
        setProfile((current) => current || diskProfile);
        try {
          if (typeof window !== "undefined" && window.localStorage) {
            window.localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(diskProfile));
          }
        } catch {}
      }
    });

    async function syncSession() {
      if (!supabase) {
        if (mounted) setLoading(false);
        return;
      }

      try {
        const { data: { session }, error } = await supabase.auth.getSession();
        if (error) {
          console.warn("[auth] getSession error:", error);
          if (mounted) setLoading(false);
          return;
        }

        if (session) {
          if (mounted) {
            setSessionDetails({
              accessToken: session.access_token,
              refreshToken: session.refresh_token,
              expiresAt: session.expires_at,
              createdAt: session.user?.created_at,
              lastSignInAt: session.user?.last_sign_in_at,
            });
          }
        }

        if (session?.user) {
          const user = session.user;
          const provider =
            (user.app_metadata?.provider as "google" | "discord" | "email") ||
            (user.identities?.[0]?.provider as "google" | "discord" | "email") ||
            (user.email ? "email" : "unknown");

          const stored = getStoredProfile();
          const meta = user.user_metadata || {};
          const identityData = (user.identities?.[0]?.identity_data || {}) as Record<string, any>;

          const username =
            stored?.username ||
            meta.username ||
            meta.display_name ||
            meta.full_name ||
            meta.name ||
            identityData.full_name ||
            identityData.name ||
            user.email?.split("@")[0] ||
            "User";

          const avatarUrl =
            stored?.avatarUrl ||
            meta.avatar_url ||
            meta.picture ||
            identityData.avatar_url ||
            identityData.picture ||
            null;

          const identities = user.identities || [];
          const googleIdentity = identities.find((i) => i.provider === "google");
          const discordIdentity = identities.find((i) => i.provider === "discord");
          const isGoogleConnected = provider === "google" || Boolean(googleIdentity);
          const isDiscordConnected = provider === "discord" || Boolean(discordIdentity);

          const googleData = (googleIdentity?.identity_data || {}) as Record<string, any>;
          const discordData = (discordIdentity?.identity_data || {}) as Record<string, any>;

          const {
            usernameCandidate: discordUsernameCandidate,
            globalName: discordGlobalName,
            fallbackHandle: resolvedDiscordHandle,
          } = extractDiscordHandle(discordData, meta);

          const rawHandle =
            discordUsernameCandidate ||
            cleanTag(meta.preferred_username) ||
            cleanTag(meta.user_name) ||
            cleanTag(googleData.email?.split("@")[0]) ||
            cleanTag(identityData.username) ||
            cleanTag(identityData.user_name) ||
            cleanTag(discordData.name) ||
            discordGlobalName ||
            username;
          const handle = String(rawHandle || "user")
            .toLowerCase()
            .replace(/^@+/, "")
            .replace(/[^a-z0-9_.-]/g, "") || "user";

          const isOAuthAccount = provider === "google" || provider === "discord";
          const customUsernameSet = Boolean(meta.custom_username_set || stored?.customUsernameSet);
          const needsUsernameOnboarding = isOAuthAccount && !customUsernameSet;

          const hasPassword =
            provider === "email" ||
            identities.some((i) => i.provider === "email") ||
            Boolean(meta.has_password) ||
            readHasPasswordFlag(user.id);

          const userProf: UserProfile = {
            id: user.id,
            email: user.email ?? null,
            username,
            handle,
            customUsernameSet,
            needsUsernameOnboarding,
            avatarUrl,
            provider,
            isGoogleConnected,
            isDiscordConnected,
            googleEmail: googleData.email || (provider === "google" ? user.email ?? null : null),
            discordHandle:
              resolvedDiscordHandle || (provider === "discord" ? rawHandle : null),
            hasPassword,
            createdAt: user.created_at,
            lastSignInAt: user.last_sign_in_at,
          };

          if (mounted) {
            setProfile(userProf);
            saveStoredProfile(userProf);
            setLoading(false);
          }
        } else {
          // If Supabase session is not immediately ready on boot (or offline), do NOT wipe profile
          if (mounted) setLoading(false);
        }
      } catch (err) {
        console.error("[auth] Failed to sync profile:", err);
        if (mounted) setLoading(false);
      }
    }

    void syncSession();

    const handleProfileChange = () => {
      setProfile(getStoredProfile());
    };
    window.addEventListener(PROFILE_CHANGE_EVENT, handleProfileChange);

    if (supabase) {
      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === "SIGNED_OUT") {
          // User explicitly signed out
          setProfile(null);
          saveStoredProfile(null);
          setLoading(false);
        } else if (session?.user) {
          void syncSession();
        }
      });

      return () => {
        mounted = false;
        window.removeEventListener(PROFILE_CHANGE_EVENT, handleProfileChange);
        subscription.unsubscribe();
      };
    }

    return () => {
      mounted = false;
      window.removeEventListener(PROFILE_CHANGE_EVENT, handleProfileChange);
    };
  }, []);

  const updateUsername = async (newUsername: string) => {
    if (!newUsername.trim()) throw new Error("Username cannot be empty");
    const trimmed = newUsername.trim();

    if (profile) {
      const updated = {
        ...profile,
        username: trimmed,
        customUsernameSet: true,
        needsUsernameOnboarding: false,
      };
      setProfile(updated);
      saveStoredProfile(updated);
    }

    if (supabase) {
      try {
        const { error } = await supabase.auth.updateUser({
          data: {
            username: trimmed,
            display_name: trimmed,
            custom_username_set: true,
          },
        });
        if (error) console.warn("[auth] updateUser username error:", error);
      } catch (err) {
        console.warn("[auth] updateUser username error:", err);
      }
    }
  };

  const updateAvatarUrl = async (newAvatarUrl: string) => {
    const trimmed = newAvatarUrl.trim();

    if (profile) {
      const updated = { ...profile, avatarUrl: trimmed };
      setProfile(updated);
      saveStoredProfile(updated);
    }

    if (supabase) {
      try {
        const { error } = await supabase.auth.updateUser({
          data: {
            avatar_url: trimmed,
            picture: trimmed,
          },
        });
        if (error) console.warn("[auth] updateUser avatar error:", error);
      } catch (err) {
        console.warn("[auth] updateUser avatar error:", err);
      }
    }
  };

  const resetPassword = async (email?: string) => {
    if (!supabase) throw new Error("Authentication service is unavailable");
    const targetEmail = (email || profile?.email || "").trim();
    if (!targetEmail) throw new Error("Please provide a valid email address");
    const { error } = await supabase.auth.resetPasswordForEmail(targetEmail);
    if (error) throw error;
  };

  const sendPasswordResetOtp = resetPassword;

  const verifyPasswordResetOtp = async (email: string, token: string, newPassword: string) => {
    if (!supabase) throw new Error("Authentication service is unavailable");
    const targetEmail = email.trim();
    const cleanToken = token.trim();
    if (!targetEmail) throw new Error("Please provide a valid email address");
    if (!cleanToken) throw new Error("Please enter the verification code from your email");
    if (!newPassword || newPassword.length < 8) {
      throw new Error("Password must be at least 8 characters long");
    }

    const { error: verifyError } = await supabase.auth.verifyOtp({
      email: targetEmail,
      token: cleanToken,
      type: "recovery",
    });
    if (verifyError) throw verifyError;

    const { data, error: updateError } = await supabase.auth.updateUser({
      password: newPassword,
      data: { has_password: true },
    });
    if (updateError) throw updateError;

    const userId = data.user?.id || profile?.id;
    if (userId) {
      writeHasPasswordFlag(userId, true);
    }
    if (profile) {
      const updated = { ...profile, hasPassword: true };
      setProfile(updated);
      saveStoredProfile(updated);
    }
  };

  const updatePassword = async (newPassword: string) => {
    if (!supabase) throw new Error("Authentication service is unavailable");
    if (!newPassword || newPassword.length < 8) {
      throw new Error("Password must be at least 8 characters long");
    }
    const { error } = await supabase.auth.updateUser({
      password: newPassword,
      data: { has_password: true },
    });
    if (error) throw error;
    if (profile) {
      writeHasPasswordFlag(profile.id, true);
      const updated = { ...profile, hasPassword: true };
      setProfile(updated);
      saveStoredProfile(updated);
    }
  };

  const updateEmail = async (newEmail: string) => {
    if (!supabase) throw new Error("Authentication service is unavailable");
    const trimmed = newEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      throw new Error("Please enter a valid email address");
    }
    const { error } = await supabase.auth.updateUser({ email: trimmed });
    if (error) throw error;
  };

  const verifyEmailChangeOtp = async (newEmail: string, token: string) => {
    if (!supabase) throw new Error("Authentication service is unavailable");
    const trimmed = newEmail.trim();
    const cleanToken = token.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      throw new Error("Please enter a valid email address");
    }
    if (!cleanToken) {
      throw new Error("Please enter the verification code sent to your email");
    }
    const { error } = await supabase.auth.verifyOtp({
      email: trimmed,
      token: cleanToken,
      type: "email_change",
    });
    if (error) throw error;
    if (profile) {
      const updated = { ...profile, email: trimmed };
      setProfile(updated);
      saveStoredProfile(updated);
    }
  };

  const linkProvider = async (provider: "google" | "discord") => {
    await linkOAuthProviderBrowser(provider);
    await syncSessionSafe();
  };

  const unlinkProvider = async (provider: "google" | "discord") => {
    await unlinkOAuthProvider(provider);
    await syncSessionSafe();
  };

  const syncSessionSafe = async () => {
    if (!supabase) return;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        const user = session.user;
        const identities = user.identities || [];
        const googleIdentity = identities.find((i) => i.provider === "google");
        const discordIdentity = identities.find((i) => i.provider === "discord");
        const googleData = (googleIdentity?.identity_data || {}) as Record<string, any>;
        const discordData = (discordIdentity?.identity_data || {}) as Record<string, any>;
        const stored = getStoredProfile();
        if (stored) {
          const { fallbackHandle } = extractDiscordHandle(discordData, user.user_metadata || {});
          const updated: UserProfile = {
            ...stored,
            email: user.email ?? stored.email,
            isGoogleConnected: stored.provider === "google" || Boolean(googleIdentity),
            isDiscordConnected: stored.provider === "discord" || Boolean(discordIdentity),
            googleEmail: googleData.email || stored.googleEmail || null,
            discordHandle:
              fallbackHandle ||
              cleanTag(stored.discordHandle) ||
              null,
            hasPassword:
              stored.hasPassword ||
              identities.some((i) => i.provider === "email") ||
              readHasPasswordFlag(user.id),
          };
          setProfile(updated);
          saveStoredProfile(updated);
        }
        setSessionDetails({
          accessToken: session.access_token,
          refreshToken: session.refresh_token,
          expiresAt: session.expires_at,
          createdAt: user.created_at,
          lastSignInAt: user.last_sign_in_at,
        });
      }
    } catch {}
  };

  const refreshSession = async () => {
    await syncSessionSafe();
  };

  const signOut = async () => {
    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch {}
    }
    setProfile(null);
    setSessionDetails(null);
    saveStoredProfile(null);
  };

  const deleteAccount = async () => {
    if (supabase) {
      try {
        // Best-effort RPC for deployments that expose a self-delete user function
        await supabase.rpc("delete_user");
      } catch {}
      try {
        await supabase.auth.signOut();
      } catch {}
    }
    if (profile?.id) {
      writeHasPasswordFlag(profile.id, false);
    }
    setProfile(null);
    setSessionDetails(null);
    saveStoredProfile(null);
  };

  return {
    profile,
    sessionDetails,
    loading,
    updateUsername,
    updateAvatarUrl,
    updateEmail,
    verifyEmailChangeOtp,
    resetPassword,
    sendPasswordResetOtp,
    verifyPasswordResetOtp,
    updatePassword,
    linkProvider,
    unlinkProvider,
    refreshSession,
    signOut,
    deleteAccount,
  };
}
