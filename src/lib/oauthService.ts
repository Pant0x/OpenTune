import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { supabase } from "./supabaseClient";

export function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

export interface OAuthCallbackPayload {
  code?: string;
  accessToken?: string;
  refreshToken?: string;
  providerToken?: string;
  error?: string;
}

export function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (typeof rec.error_description === "string" && rec.error_description) {
      return rec.error_description;
    }
    if (typeof rec.message === "string" && rec.message) {
      return rec.message;
    }
    if (typeof rec.error === "string" && rec.error) {
      return rec.error;
    }
  }
  return fallback;
}

/**
 * Cancels any pending OAuth listener in the background (e.g. if the user cancels or closes modal).
 */
export async function cancelOAuthLogin(): Promise<void> {
  if (isTauriEnvironment()) {
    try {
      await invoke("cancel_oauth_listener");
    } catch {}
  }
}

/**
 * Initiates an OAuth sign-in flow (Google or Discord) via the user's default web browser
 * (Brave, Chrome, Edge, etc.) using RFC 8252 local loopback callback, exactly like Spotify,
 * Discord, and VS Code.
 */
export async function signInWithOAuthBrowser(provider: "google" | "discord"): Promise<void> {
  if (!supabase) {
    throw new Error("OpenTune Cloud authentication is not configured in this build.");
  }

  if (isTauriEnvironment()) {
    // 1. Prepare local loopback listener on an available port (e.g. 8000 or dynamic)
    const port = await invoke<number>("prepare_oauth_listener");
    const callbackUrl = `http://localhost:${port}/callback`;

    try {
      // 2. Obtain Supabase OAuth authorization URL targeting our local loopback
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: callbackUrl,
          skipBrowserRedirect: true,
          scopes: provider === "discord" ? "identify email" : undefined,
          queryParams: { source: "desktop" },
        },
      });

      if (error) throw error;
      if (!data?.url) throw new Error("Could not retrieve authentication URL.");

      // 3. Open user's default browser (e.g. Brave, Chrome, Edge)
      await openUrl(data.url);

      // 4. Await the callback from the browser
      const payload = await invoke<OAuthCallbackPayload>("wait_for_oauth_callback");

      if (payload.error) {
        throw new Error(payload.error);
      }

      // 5. Exchange code or save session
      const code = payload.code || ((payload as unknown) as Record<string, string>).code;
      const accessToken = payload.accessToken || ((payload as unknown) as Record<string, string>).access_token;
      const refreshToken = payload.refreshToken || ((payload as unknown) as Record<string, string>).refresh_token;

      if (code) {
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
        if (exchangeError) throw exchangeError;
      } else if (accessToken) {
        const { error: setSessionError } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken || "",
        });
        if (setSessionError) throw setSessionError;
      } else {
        throw new Error(payload.error || "No authentication tokens or authorization code received.");
      }

      // 6. Refresh active session
      await supabase.auth.getSession();
    } catch (err) {
      await cancelOAuthLogin();
      throw new Error(extractErrorMessage(err, `${provider} sign-in failed`));
    }
  } else {
    // Web fallback
    try {
      sessionStorage.setItem("opentune_oauth_origin", "web");
      localStorage.setItem("opentune_oauth_origin", "web");
    } catch {}
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/?source=web`,
      },
    });
    if (error) throw error;
  }
}

// Backward-compatible alias
export const signInWithOAuthPopup = signInWithOAuthBrowser;

/**
 * Links an additional OAuth provider (Google or Discord) to the currently signed-in
 * Supabase user via the browser loopback flow on desktop or redirect on web.
 */
export async function linkOAuthProviderBrowser(provider: "google" | "discord"): Promise<void> {
  if (!supabase) {
    throw new Error("OpenTune Cloud authentication is not configured in this build.");
  }

  if (isTauriEnvironment()) {
    const port = await invoke<number>("prepare_oauth_listener");
    const callbackUrl = `http://localhost:${port}/callback`;

    try {
      const { data, error } = await supabase.auth.linkIdentity({
        provider,
        options: {
          redirectTo: callbackUrl,
          skipBrowserRedirect: true,
          scopes: provider === "discord" ? "identify email" : undefined,
          queryParams: { source: "desktop" },
        },
      });

      if (error) throw error;
      if (!data?.url) throw new Error("Could not retrieve account linking URL.");

      await openUrl(data.url);

      const payload = await invoke<OAuthCallbackPayload>("wait_for_oauth_callback");
      if (payload.error) {
        throw new Error(payload.error);
      }

      const code = payload.code || ((payload as unknown) as Record<string, string>).code;
      const accessToken = payload.accessToken || ((payload as unknown) as Record<string, string>).access_token;
      const refreshToken = payload.refreshToken || ((payload as unknown) as Record<string, string>).refresh_token;

      if (code) {
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
        if (exchangeError) throw exchangeError;
      } else if (accessToken) {
        const { error: setSessionError } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken || "",
        });
        if (setSessionError) throw setSessionError;
      } else {
        throw new Error(payload.error || "No linking tokens or authorization code received.");
      }

      await supabase.auth.getSession();
    } catch (err) {
      await cancelOAuthLogin();
      const msg = extractErrorMessage(err, `Failed to link ${provider}`);
      if (/manual linking/i.test(msg)) {
        throw new Error(
          "Enable 'Manual Linking' in Supabase Authentication settings to link multiple OAuth providers.",
        );
      }
      throw new Error(msg);
    }
  } else {
    try {
      sessionStorage.setItem("opentune_oauth_origin", "web");
      localStorage.setItem("opentune_oauth_origin", "web");
    } catch {}
    const { error } = await supabase.auth.linkIdentity({
      provider,
      options: {
        redirectTo: `${window.location.origin}/?source=web`,
      },
    });
    if (error) throw error;
  }
}

/**
 * Unlinks an OAuth identity from the currently signed-in Supabase user.
 */
export async function unlinkOAuthProvider(provider: "google" | "discord"): Promise<void> {
  if (!supabase) {
    throw new Error("OpenTune Cloud authentication is not configured in this build.");
  }

  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;

  const identities = session?.user?.identities ?? [];
  const target = identities.find((identity) => identity.provider === provider);
  if (!target) {
    throw new Error(`${provider} is not linked to this account.`);
  }
  if (identities.length <= 1) {
    throw new Error("Set a password or link another sign-in method before disconnecting your only sign-in method.");
  }

  const { error } = await supabase.auth.unlinkIdentity(target);
  if (error) {
    if (/manual linking/i.test(error.message)) {
      throw new Error("Enable 'Manual Linking' in Supabase Authentication settings to unlink providers.");
    }
    throw error;
  }
}

/**
 * No-op helper for backwards compatibility.
 */
export async function handleOAuthPopupRedirect(): Promise<boolean> {
  return false;
}
