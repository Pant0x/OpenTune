import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/lib/utils";
import { supabase } from "../../lib/supabaseClient";
import { signInWithOAuthPopup, cancelOAuthLogin, extractErrorMessage, isTauriEnvironment } from "../../lib/oauthService";
import { openUrl } from "@tauri-apps/plugin-opener";
import { GITHUB_PRIVACY_URL, GITHUB_TERMS_URL } from "../links";
import {
  generateRandomUsername,
  lookupLocalEmailForIdentifier,
  rememberUsernameEmail,
} from "../../lib/guestMode";
import {
  APP_LANGUAGES,
  setAppLanguage,
  useAppLanguage,
} from "../settings/accentAndLanguage";
import { useT } from "../settings/i18n";
import {
  CloseIcon,
  GoogleIcon,
  DiscordIcon,
  EyeIcon,
  EyeClosedIcon,
  GlobeIcon,
  ChevronDownIcon,
} from "@/ui/icons";
import { Loader } from "@/components/motion/loader";
import { WindowControlsButtons } from "./WindowControlsButtons";
import openTuneIcon from "../../../assets/img/icon.png";

interface AuthModalProps {
  isOpen: boolean;
  fullScreen?: boolean;
  forceOAuthUsername?: boolean;
  oauthHandle?: string;
  onSaveOAuthUsername?: (username: string) => Promise<void>;
  onContinueAsGuest?: () => void;
  onClose: () => void;
  onAuthSuccess?: () => void;
}

/** Global request to open the Connect / Auth modal (e.g. sidebar / guest restrictions). */
export const OPEN_AUTH_MODAL_EVENT = "opentune:open-auth";

export function requestAuthModal(): void {
  window.dispatchEvent(new Event(OPEN_AUTH_MODAL_EVENT));
}

function DiceIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="18" height="18" x="3" y="3" rx="3" />
      <path d="M8.5 8.5h.01" />
      <path d="M15.5 8.5h.01" />
      <path d="M12 12h.01" />
      <path d="M8.5 15.5h.01" />
      <path d="M15.5 15.5h.01" />
    </svg>
  );
}

async function resolveLoginEmail(identifier: string): Promise<string | null> {
  const trimmed = identifier.trim();
  if (!trimmed) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return trimmed;

  const cleanHandle = trimmed.replace(/^@+/, "");
  const localMatch = lookupLocalEmailForIdentifier(cleanHandle);
  if (localMatch) return localMatch;

  if (supabase) {
    try {
      const { data: rpcEmail } = await supabase.rpc("resolve_login_email", {
        identifier: cleanHandle,
      });
      if (typeof rpcEmail === "string" && rpcEmail.includes("@")) return rpcEmail;
    } catch {}

    try {
      const { data } = await supabase
        .from("profiles")
        .select("email")
        .or(`handle.ilike.${cleanHandle},username.ilike.${cleanHandle}`)
        .limit(1)
        .maybeSingle();
      if (data?.email) return String(data.email);
    } catch {}
  }

  return null;
}

export function AuthModal({
  isOpen,
  fullScreen = false,
  forceOAuthUsername = false,
  oauthHandle,
  onSaveOAuthUsername,
  onContinueAsGuest,
  onClose,
  onAuthSuccess,
}: AuthModalProps) {
  const [mode, setMode] = useState<
    "signin" | "signup" | "verify-signup" | "forgot" | "forgot-otp" | "oauth-username"
  >(forceOAuthUsername ? "oauth-username" : "signin");
  const [identifier, setIdentifier] = useState("");
  const [email, setEmail] = useState("");
  const [otpTargetEmail, setOtpTargetEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [username, setUsername] = useState("");
  const [handleInput, setHandleInput] = useState("");
  const [handleTouched, setHandleTouched] = useState(false);
  const [oauthUsernameDraft, setOauthUsernameDraft] = useState(() => generateRandomUsername());
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const langMenuRef = useRef<HTMLDivElement>(null);
  const oauthAttemptRef = useRef(0);
  const modalRef = useRef<HTMLDivElement>(null);
  const appLanguage = useAppLanguage();
  const currentLangOption = APP_LANGUAGES.find((l) => l.code === appLanguage) ?? APP_LANGUAGES[0];
  const t = useT();
  const isOAuthWaiting = busy && (activeProvider === "google" || activeProvider === "discord");
  const isFormSubmitting = busy && !isOAuthWaiting;

  const cancelPendingOAuth = () => {
    oauthAttemptRef.current += 1;
    void cancelOAuthLogin();
    if (isOAuthWaiting) {
      setBusy(false);
      setActiveProvider(null);
    }
  };

  useEffect(() => {
    if (!langMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (langMenuRef.current && !langMenuRef.current.contains(e.target as Node)) {
        setLangMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [langMenuOpen]);

  useEffect(() => {
    if (forceOAuthUsername) {
      setMode("oauth-username");
      setOauthUsernameDraft((prev) => prev || generateRandomUsername());
    } else if (isOpen && mode === "oauth-username") {
      setMode("signin");
    }
  }, [forceOAuthUsername, isOpen]);

  // Reset transient feedback when opening
  useEffect(() => {
    if (isOpen) {
      setError(null);
      setInfo(null);
    }
  }, [isOpen]);

  // Focus trap
  useEffect(() => {
    if (!isOpen) return;
    const modal = modalRef.current;
    if (!modal) return;

    const focusableElements = modal.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    const firstElement = focusableElements[0] as HTMLElement | undefined;
    const lastElement = focusableElements[focusableElements.length - 1] as HTMLElement | undefined;

    firstElement?.focus();

    const handleTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      if (e.shiftKey) {
        if (document.activeElement === firstElement) {
          e.preventDefault();
          lastElement?.focus();
        }
      } else {
        if (document.activeElement === lastElement) {
          e.preventDefault();
          firstElement?.focus();
        }
      }
    };

    modal.addEventListener("keydown", handleTab);
    return () => modal.removeEventListener("keydown", handleTab);
  }, [isOpen, mode]);

  const handleDismiss = () => {
    cancelPendingOAuth();
    if (fullScreen && !forceOAuthUsername) {
      onContinueAsGuest?.();
      return;
    }
    if (forceOAuthUsername) return;
    onClose();
  };

  // Close on Escape (modal mode only)
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen && !busy && !fullScreen) {
        handleDismiss();
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [isOpen, busy, fullScreen]);

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  const switchMode = (nextMode: "signin" | "signup" | "forgot") => {
    cancelPendingOAuth();
    setMode(nextMode);
    setError(null);
    setInfo(null);
  };

  const handleRollSignupUsername = () => {
    const rolled = generateRandomUsername();
    setUsername(rolled);
    if (!handleTouched) {
      setHandleInput(rolled.toLowerCase());
    }
  };

  const handleOAuth = async (provider: "google" | "discord") => {
    if (!supabase) {
      setError("OpenTune Cloud authentication is not configured in this build.");
      return;
    }
    if (isOAuthWaiting) {
      cancelPendingOAuth();
    }
    const attemptId = ++oauthAttemptRef.current;
    setBusy(true);
    setActiveProvider(provider);
    setError(null);
    setInfo(null);

    try {
      await signInWithOAuthPopup(provider);
      if (oauthAttemptRef.current !== attemptId) return;
      onAuthSuccess?.();
      if (!fullScreen) {
        onClose();
      }
    } catch (err) {
      if (oauthAttemptRef.current !== attemptId) return;
      const msg = extractErrorMessage(err, `${provider} sign-in failed`);
      if (/cancel/i.test(msg)) {
        return;
      }
      setError(msg);
    } finally {
      if (oauthAttemptRef.current === attemptId) {
        setBusy(false);
        setActiveProvider(null);
      }
    }
  };

  const handleOAuthUsernameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = oauthUsernameDraft.trim();
    if (chosen.length < 2) {
      setError("Username must be at least 2 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (onSaveOAuthUsername) {
        await onSaveOAuthUsername(chosen);
      }
      onAuthSuccess?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save username.");
    } finally {
      setBusy(false);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) {
      setError("OpenTune Cloud authentication is not configured in this build.");
      return;
    }

    if (mode === "forgot") {
      const targetEmail = await resolveLoginEmail(identifier);
      if (!targetEmail) {
        setError("Enter a valid email or a known username on this device.");
        return;
      }
      setBusy(true);
      setActiveProvider("email");
      setError(null);
      setInfo(null);
      try {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(targetEmail);
        if (resetError) throw resetError;
        setOtpTargetEmail(targetEmail);
        setOtpCode("");
        setPassword("");
        setConfirmPassword("");
        setMode("forgot-otp");
        setInfo(`Verification code sent to ${targetEmail}.`);
      } catch (err) {
        setError(extractErrorMessage(err, "Could not send password reset code."));
      } finally {
        setBusy(false);
        setActiveProvider(null);
      }
      return;
    }

    if (mode === "forgot-otp") {
      const code = otpCode.trim();
      if (!code) {
        setError("Please enter the verification code from your email.");
        return;
      }
      if (password.length < 8) {
        setError("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
      setBusy(true);
      setActiveProvider("email");
      setError(null);
      setInfo(null);
      try {
        const { error: verifyError } = await supabase.auth.verifyOtp({
          email: otpTargetEmail,
          token: code,
          type: "recovery",
        });
        if (verifyError) throw verifyError;

        const { error: updateError } = await supabase.auth.updateUser({
          password,
          data: { has_password: true },
        });
        if (updateError) throw updateError;

        onAuthSuccess?.();
        onClose();
      } catch (err) {
        setError(extractErrorMessage(err, "Invalid or expired verification code."));
      } finally {
        setBusy(false);
        setActiveProvider(null);
      }
      return;
    }

    if (mode === "verify-signup") {
      const code = otpCode.trim();
      if (!code) {
        setError("Please enter the verification code from your email.");
        return;
      }
      setBusy(true);
      setActiveProvider("email");
      setError(null);
      setInfo(null);
      try {
        const { error: verifyError } = await supabase.auth.verifyOtp({
          email: otpTargetEmail,
          token: code,
          type: "signup",
        });
        if (verifyError) throw verifyError;
        onAuthSuccess?.();
        onClose();
      } catch (err) {
        setError(extractErrorMessage(err, "Invalid or expired verification code."));
      } finally {
        setBusy(false);
        setActiveProvider(null);
      }
      return;
    }

    if (mode === "signup") {
      const cleanUsername = username.trim();
      const cleanHandle = (handleInput || cleanUsername)
        .trim()
        .replace(/^@+/, "")
        .toLowerCase()
        .replace(/[^a-z0-9_.-]/g, "");
      const trimmedEmail = email.trim();

      if (cleanUsername.length < 2) {
        setError("Please enter a username (at least 2 characters).");
        return;
      }
      if (cleanHandle.length < 2) {
        setError("Please enter a valid @handle.");
        return;
      }
      if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setError("Please enter a valid email address.");
        return;
      }
      if (password.length < 8) {
        setError("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }

      setBusy(true);
      setActiveProvider("email");
      setError(null);
      setInfo(null);

      try {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: trimmedEmail,
          password,
          options: {
            data: {
              username: cleanUsername,
              display_name: cleanUsername,
              preferred_username: cleanHandle,
              handle: cleanHandle,
              has_password: true,
              custom_username_set: true,
            },
          },
        });
        if (signUpError) throw signUpError;

        if (data.user?.identities && data.user.identities.length === 0) {
          throw new Error("This email is already registered. Please sign in instead.");
        }

        rememberUsernameEmail(cleanUsername, cleanHandle, trimmedEmail);

        if (data.session) {
          onAuthSuccess?.();
          onClose();
          return;
        }

        setOtpTargetEmail(trimmedEmail);
        setOtpCode("");
        setMode("verify-signup");
        setInfo(`Verification code sent to ${trimmedEmail}.`);
        setConfirmPassword("");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Sign up failed.");
      } finally {
        setBusy(false);
        setActiveProvider(null);
      }
      return;
    }

    // mode === "signin" (supports Email OR Username/@handle)
    const loginEmail = await resolveLoginEmail(identifier);
    if (!loginEmail) {
      setError("Could not find an account for that email or username.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setBusy(true);
    setActiveProvider("email");
    setError(null);
    setInfo(null);

    try {
      const { data, error: signInError } = await supabase.auth.signInWithPassword({
        email: loginEmail,
        password,
      });
      if (signInError) throw signInError;

      const meta = data.user?.user_metadata || {};
      rememberUsernameEmail(
        String(meta.username || meta.display_name || ""),
        String(meta.preferred_username || meta.handle || ""),
        loginEmail,
      );

      onAuthSuccess?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setBusy(false);
      setActiveProvider(null);
    }
  };

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <motion.div
        ref={modalRef}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        className={cn(
          "fixed inset-0 z-[200] flex items-center justify-center",
          fullScreen
            ? "bg-[#050506] p-0"
            : "bg-black/80 p-3 sm:p-6 backdrop-blur-md",
        )}
        onClick={fullScreen || busy ? undefined : handleDismiss}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
      >
        <motion.div
          initial={{ opacity: 0, scale: fullScreen ? 1 : 0.97, y: fullScreen ? 0 : 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: fullScreen ? 1 : 0.97, y: fullScreen ? 0 : 12 }}
          transition={{ type: "spring", stiffness: 360, damping: 32 }}
          className={cn(
            "relative grid w-full grid-cols-1 overflow-hidden bg-[#050506] md:grid-cols-[1.08fr_1fr]",
            fullScreen
              ? "h-full min-h-screen rounded-none border-0"
              : "max-w-[920px] rounded-3xl border border-white/10 shadow-2xl md:min-h-[560px]",
          )}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Close button (hidden in fullscreen launch mode) */}
          {fullScreen ? (
            <div className="pointer-events-none fixed top-0 inset-x-0 z-[220] flex h-[var(--titlebar-height)] items-stretch justify-end">
              <div
                data-tauri-drag-region=""
                className="pointer-events-auto flex-1 cursor-default"
                aria-label="Drag window"
              />
              <div data-tauri-drag-region="none" className="pointer-events-auto flex items-stretch">
                <WindowControlsButtons className="h-full" />
              </div>
            </div>
          ) : (
            !forceOAuthUsername && (
              <button
                type="button"
                className="absolute top-4 right-4 z-30 flex size-8 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 cursor-pointer"
                onClick={handleDismiss}
                disabled={busy}
                aria-label="Close"
              >
                <CloseIcon size={17} />
              </button>
            )
          )}

          {/* Left Visual Branding Panel */}
          <div className="relative hidden flex-col justify-between overflow-hidden bg-[#040405] p-7 md:flex border-r border-white/[0.06]">
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full opacity-35"
              preserveAspectRatio="xMidYMid slice"
              viewBox="0 0 420 560"
            >
              <defs>
                <pattern id="opentune-dots" width="6" height="6" patternUnits="userSpaceOnUse">
                  <circle cx="1.5" cy="1.5" r="1" fill="#ffffff" fillOpacity="0.48" />
                </pattern>
                <linearGradient id="opentune-fade-right" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="white" stopOpacity="1" />
                  <stop offset="68%" stopColor="white" stopOpacity="0.65" />
                  <stop offset="100%" stopColor="white" stopOpacity="0" />
                </linearGradient>
                <mask id="opentune-dot-mask">
                  <rect width="420" height="560" fill="url(#opentune-fade-right)" />
                </mask>
              </defs>
              <g mask="url(#opentune-dot-mask)">
                <path d="M-30 90 L95 40 L95 480 L-30 530 Z" fill="url(#opentune-dots)" />
                <path d="M115 170 L240 120 L240 430 L115 480 Z" fill="url(#opentune-dots)" />
                <path d="M260 60 L375 15 L375 350 L260 395 Z" fill="url(#opentune-dots)" />
              </g>
            </svg>

            {/* Top-left OpenTune emblem */}
            <div className="relative z-10 flex items-center gap-2.5">
              <img
                src={openTuneIcon}
                alt="OpenTune"
                className="size-7 rounded-lg object-contain select-none"
              />
              <span className="text-base font-black tracking-[0.06em] uppercase text-white">
                OPEN<span className="text-primary">TUNE</span>
              </span>
            </div>

            {/* Bottom-left language selector + Forgot password / Continue as guest links */}
            <div className="relative z-10 flex flex-col gap-4">
              {mode !== "oauth-username" && (
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <button
                    type="button"
                    disabled={isFormSubmitting}
                    onClick={() => switchMode("forgot")}
                    className="text-zinc-400 transition-colors hover:text-white cursor-pointer"
                  >
                    {t("auth.forgotPassword")}
                  </button>
                  {onContinueAsGuest && (
                    <button
                      type="button"
                      disabled={isFormSubmitting}
                      onClick={() => {
                        cancelPendingOAuth();
                        onContinueAsGuest();
                      }}
                      className="text-zinc-400 transition-colors hover:text-white cursor-pointer"
                    >
                      {t("auth.continueGuest")}
                    </button>
                  )}
                </div>
              )}

              <div className="relative flex items-center" ref={langMenuRef}>
                <button
                  type="button"
                  onClick={() => setLangMenuOpen((open) => !open)}
                  aria-haspopup="listbox"
                  aria-expanded={langMenuOpen}
                  className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/[0.09] hover:border-white/20 cursor-pointer"
                >
                  <GlobeIcon size={14} className="text-zinc-400" />
                  <span>{currentLangOption.label}</span>
                  <ChevronDownIcon
                    size={13}
                    className={cn("text-zinc-500 transition-transform", langMenuOpen && "rotate-180")}
                  />
                </button>

                {langMenuOpen && (
                  <div
                    role="listbox"
                    aria-label={t("settings.language")}
                    className="absolute bottom-full left-0 z-30 mb-2 max-h-60 w-52 overflow-y-auto rounded-xl border border-white/12 bg-[#141418] p-1 shadow-2xl"
                  >
                    {APP_LANGUAGES.map((lang) => {
                      const selected = lang.code === appLanguage;
                      return (
                        <button
                          key={lang.code}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            setAppLanguage(lang.code);
                            setLangMenuOpen(false);
                          }}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer",
                            selected
                              ? "bg-primary/20 text-white font-semibold"
                              : "text-zinc-300 hover:bg-white/[0.08] hover:text-white",
                          )}
                        >
                          <span className="inline-flex items-center gap-2 truncate">
                            <span>{lang.flag}</span>
                            <span className="truncate">{lang.label}</span>
                          </span>
                          {selected && <span className="text-[11px] text-primary">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Form Panel */}
          <div className="relative flex flex-col justify-between bg-[#060608] px-6 py-8 sm:px-10 sm:py-9">
            <div className="my-auto mx-auto w-full max-w-[360px]">
              {/* Mobile logo */}
              <div className="mb-5 flex items-center gap-2 md:hidden">
                <img src={openTuneIcon} alt="OpenTune" className="size-6 rounded-md object-contain" />
                <span className="text-sm font-black uppercase tracking-wider text-white">
                  OPEN<span className="text-primary">TUNE</span>
                </span>
              </div>

              {/* Heading */}
              <div className="mb-6">
                <h2 id="auth-modal-title" className="text-[22px] font-bold tracking-tight text-white">
                  {mode === "oauth-username"
                    ? t("auth.chooseUsernameTitle")
                    : mode === "signin"
                      ? t("auth.signInTitle")
                      : mode === "signup"
                        ? t("auth.signUpTitle")
                        : mode === "verify-signup"
                          ? t("auth.verifyTitle")
                          : t("auth.forgotTitle")}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                  {mode === "oauth-username"
                    ? t("auth.chooseUsernameSub")
                    : mode === "signin"
                      ? t("auth.signInSub")
                      : mode === "signup"
                        ? t("auth.signUpSub")
                        : mode === "verify-signup"
                          ? t("auth.verifySub")
                          : mode === "forgot-otp"
                            ? t("auth.forgotOtpSub")
                            : t("auth.forgotSub")}
                </p>
              </div>

              {/* Error Banner */}
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -5 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mb-4 rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-xs text-red-300"
                >
                  {error}
                </motion.div>
              )}

              {/* Info Banner */}
              {info && (
                <motion.div
                  initial={{ opacity: 0, y: -5 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mb-4 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-300"
                >
                  {info}
                </motion.div>
              )}

              {mode === "oauth-username" ? (
                <form onSubmit={(e) => void handleOAuthUsernameSubmit(e)} className="flex flex-col gap-3.5">
                  {oauthHandle && (
                    <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#121215] px-3.5 py-2.5 text-xs">
                      <span className="text-zinc-400">{t("auth.yourHandle")}</span>
                      <span className="font-semibold text-white">@{oauthHandle}</span>
                    </div>
                  )}

                  <div>
                    <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                      {t("auth.username")}
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        value={oauthUsernameDraft}
                        onChange={(e) => setOauthUsernameDraft(e.target.value)}
                        placeholder="Enter username"
                        maxLength={64}
                        required
                        disabled={busy}
                        className="w-full rounded-xl border border-white/10 bg-[#121215] pl-3.5 pr-10 py-2.5 text-xs text-white placeholder:text-zinc-600 outline-none transition-colors focus:border-white/30"
                      />
                      <button
                        type="button"
                        onClick={() => setOauthUsernameDraft(generateRandomUsername())}
                        title="Generate random username"
                        aria-label="Generate random username"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white transition cursor-pointer"
                      >
                        <DiceIcon size={15} />
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isFormSubmitting}
                    className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-2.5 text-xs font-semibold text-primary-foreground transition-all hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    {busy ? <Loader variant="spinner" size={14} /> : null}
                    <span>{t("auth.continueToOpenTune")}</span>
                  </button>
                </form>
              ) : (
                <>
                  {/* Side-by-side OAuth Buttons (Sign in & Sign up) */}
                  {(mode === "signin" || mode === "signup") && (
                    <>
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={isFormSubmitting}
                          onClick={() => void handleOAuth("google")}
                          className="flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#141417] px-3 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#1c1c21] disabled:opacity-50 cursor-pointer"
                        >
                          {busy && activeProvider === "google" ? (
                            <Loader variant="spinner" size={15} />
                          ) : (
                            <GoogleIcon size={15} />
                          )}
                          <span>Google</span>
                        </button>

                        <button
                          type="button"
                          disabled={isFormSubmitting}
                          onClick={() => void handleOAuth("discord")}
                          className="flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#141417] px-3 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#1c1c21] disabled:opacity-50 cursor-pointer"
                        >
                          {busy && activeProvider === "discord" ? (
                            <Loader variant="spinner" size={15} />
                          ) : (
                            <DiscordIcon size={15} />
                          )}
                          <span>Discord</span>
                        </button>
                      </div>

                      {isOAuthWaiting && (
                        <div className="mt-2.5 flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-[11px] text-zinc-300">
                          <span className="truncate">{t("auth.waitingBrowser")}</span>
                          <button
                            type="button"
                            onClick={cancelPendingOAuth}
                            className="shrink-0 font-semibold text-white hover:underline cursor-pointer"
                          >
                            {t("auth.cancel")}
                          </button>
                        </div>
                      )}

                      <div className="my-4 flex items-center gap-3 text-[11px] text-zinc-500">
                        <span className="h-px flex-1 bg-white/10" />
                        <span>{t("auth.or")}</span>
                        <span className="h-px flex-1 bg-white/10" />
                      </div>
                    </>
                  )}

                  {/* Form */}
                  <form onSubmit={(e) => void handleFormSubmit(e)} className="flex flex-col gap-3">
                    {mode === "signup" && (
                      <>
                        <div>
                          <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                            {t("auth.username")}
                          </label>
                          <div className="relative">
                            <input
                              type="text"
                              value={username}
                              onChange={(e) => {
                                const val = e.target.value;
                                setUsername(val);
                                if (!handleTouched) {
                                  setHandleInput(
                                    val.toLowerCase().replace(/[^a-z0-9_.-]/g, ""),
                                  );
                                }
                              }}
                              placeholder="Choose a username"
                              disabled={busy}
                              required
                              maxLength={64}
                              className="w-full rounded-xl border border-white/10 bg-[#121215] pl-3.5 pr-10 py-2.5 text-xs text-white placeholder:text-zinc-600 outline-none transition-colors focus:border-white/30"
                            />
                            <button
                              type="button"
                              onClick={handleRollSignupUsername}
                              title="Generate random username"
                              aria-label="Generate random username"
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white transition cursor-pointer"
                            >
                              <DiceIcon size={15} />
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                            {t("auth.handle")}
                          </label>
                          <div className="flex items-center rounded-xl border border-white/10 bg-[#121215] px-3.5 focus-within:border-white/30">
                            <span className="text-xs font-semibold text-zinc-500 mr-1">@</span>
                            <input
                              type="text"
                              value={handleInput}
                              onChange={(e) => {
                                setHandleTouched(true);
                                setHandleInput(
                                  e.target.value.replace(/^@+/, "").toLowerCase().replace(/[^a-z0-9_.-]/g, ""),
                                );
                              }}
                              placeholder="handle"
                              disabled={busy}
                              required
                              maxLength={32}
                              className="w-full bg-transparent py-2.5 text-xs text-white placeholder:text-zinc-600 outline-none"
                            />
                          </div>
                        </div>
                      </>
                    )}

                    {(mode === "forgot-otp" || mode === "verify-signup") && (
                      <>
                        <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#121215] px-3.5 py-2 text-xs">
                          <span className="truncate text-zinc-400">{otpTargetEmail}</span>
                          <button
                            type="button"
                            disabled={isFormSubmitting}
                            onClick={async () => {
                              if (!supabase || !otpTargetEmail) return;
                              setError(null);
                              setInfo(null);
                              try {
                                if (mode === "verify-signup") {
                                  const { error: resendErr } = await supabase.auth.resend({
                                    type: "signup",
                                    email: otpTargetEmail,
                                  });
                                  if (resendErr) throw resendErr;
                                } else {
                                  const { error: resetErr } = await supabase.auth.resetPasswordForEmail(otpTargetEmail);
                                  if (resetErr) throw resetErr;
                                }
                                setInfo(`Verification code resent to ${otpTargetEmail}.`);
                              } catch (err) {
                                setError(extractErrorMessage(err, "Could not resend code."));
                              }
                            }}
                            className="shrink-0 font-semibold text-white hover:underline cursor-pointer"
                          >
                            {t("auth.resendCode")}
                          </button>
                        </div>

                        <div>
                          <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                            {t("auth.otpCode")}
                          </label>
                          <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value)}
                            placeholder="123456"
                            disabled={isFormSubmitting}
                            required
                            maxLength={12}
                            className="w-full rounded-xl border border-white/10 bg-[#121215] px-3.5 py-2.5 text-xs tracking-[0.18em] text-white placeholder:text-zinc-600 outline-none transition-colors focus:border-white/30"
                          />
                        </div>
                      </>
                    )}

                    {mode === "signup" ? (
                      <div>
                        <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                          {t("auth.email")}
                        </label>
                        <input
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="you@example.com"
                          disabled={isFormSubmitting}
                          required
                          className="w-full rounded-xl border border-white/10 bg-[#121215] px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 outline-none transition-colors focus:border-white/30"
                        />
                      </div>
                    ) : (mode === "signin" || mode === "forgot") ? (
                      <div>
                        <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                          {t("auth.emailOrUsername")}
                        </label>
                        <input
                          type="text"
                          value={identifier}
                          onChange={(e) => setIdentifier(e.target.value)}
                          placeholder="you@example.com or @handle"
                          disabled={isFormSubmitting}
                          required
                          className="w-full rounded-xl border border-white/10 bg-[#121215] px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 outline-none transition-colors focus:border-white/30"
                        />
                      </div>
                    ) : null}

                    {(mode === "signin" || mode === "signup" || mode === "forgot-otp") && (
                      <div>
                        <div className="mb-1.5 flex items-center justify-between">
                          <label className="text-[11px] font-medium text-zinc-400">
                            {mode === "forgot-otp" ? t("auth.newPassword") : t("auth.password")}
                          </label>
                          {mode === "signin" && (
                            <button
                              type="button"
                              disabled={isFormSubmitting}
                              onClick={() => switchMode("forgot")}
                              className="text-[11px] text-zinc-400 transition-colors hover:text-white cursor-pointer"
                            >
                              {t("auth.forgotPassword")}
                            </button>
                          )}
                        </div>
                        <div className="relative">
                          <input
                            type={showPassword ? "text" : "password"}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={mode === "signup" || mode === "forgot-otp" ? "At least 8 characters" : "Your password"}
                            disabled={busy}
                            required
                            minLength={8}
                            className="w-full rounded-xl border border-white/10 bg-[#121215] pl-3.5 pr-9 py-2.5 text-xs text-white placeholder:text-zinc-600 outline-none transition-colors focus:border-white/30"
                          />
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={() => setShowPassword((prev) => !prev)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 transition-colors hover:text-zinc-200 cursor-pointer"
                            aria-label={showPassword ? "Hide password" : "Show password"}
                          >
                            {showPassword ? <EyeClosedIcon size={15} /> : <EyeIcon size={15} />}
                          </button>
                        </div>
                      </div>
                    )}

                    {(mode === "signup" || mode === "forgot-otp") && (
                      <div>
                        <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                          {t("auth.confirmPassword")}
                        </label>
                        <div className="relative">
                          <input
                            type={showConfirmPassword ? "text" : "password"}
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            placeholder="Repeat your password"
                            disabled={busy}
                            required
                            minLength={8}
                            className="w-full rounded-xl border border-white/10 bg-[#121215] pl-3.5 pr-9 py-2.5 text-xs text-white placeholder:text-zinc-600 outline-none transition-colors focus:border-white/30"
                          />
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={() => setShowConfirmPassword((prev) => !prev)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 transition-colors hover:text-zinc-200 cursor-pointer"
                            aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                          >
                            {showConfirmPassword ? <EyeClosedIcon size={15} /> : <EyeIcon size={15} />}
                          </button>
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={isFormSubmitting}
                      className={cn(
                        "mt-2 flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-semibold transition-all cursor-pointer",
                        "bg-primary text-primary-foreground hover:opacity-90 active:scale-[0.99] disabled:opacity-50",
                      )}
                    >
                      {busy && activeProvider === "email" ? (
                        <Loader variant="spinner" size={14} />
                      ) : null}
                      <span>
                        {mode === "signin"
                          ? t("auth.signIn")
                          : mode === "signup"
                            ? t("auth.createAccount")
                            : mode === "verify-signup"
                              ? t("auth.verifyAndCreate")
                              : mode === "forgot-otp"
                                ? t("auth.resetPasswordAction")
                                : t("auth.sendResetCode")}
                      </span>
                    </button>
                  </form>

                  {/* Mode Toggle & Mobile Guest/Forgot Links */}
                  <div className="mt-4 flex flex-col items-center gap-2 text-center">
                    {mode === "signin" && (
                      <button
                        type="button"
                        disabled={isFormSubmitting}
                        onClick={() => switchMode("signup")}
                        className="text-xs font-medium text-zinc-300 transition-colors hover:text-white cursor-pointer"
                      >
                        {t("auth.createAccount")}
                      </button>
                    )}
                    {mode === "signup" && (
                      <button
                        type="button"
                        disabled={isFormSubmitting}
                        onClick={() => switchMode("signin")}
                        className="text-xs text-zinc-400 transition-colors hover:text-white cursor-pointer"
                      >
                        {t("auth.alreadyHaveAccount")} <span className="font-medium text-white">{t("auth.signIn")}</span>
                      </button>
                    )}
                    {(mode === "forgot" || mode === "forgot-otp" || mode === "verify-signup") && (
                      <button
                        type="button"
                        disabled={isFormSubmitting}
                        onClick={() => switchMode("signin")}
                        className="text-xs text-zinc-400 transition-colors hover:text-white cursor-pointer"
                      >
                        {t("auth.backTo")} <span className="font-medium text-white">{t("auth.signIn")}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isFormSubmitting}
                      onClick={() => {
                        cancelPendingOAuth();
                        if (onContinueAsGuest) onContinueAsGuest();
                        else handleDismiss();
                      }}
                      className="text-[11px] text-zinc-500 transition-colors hover:text-zinc-300 cursor-pointer md:hidden"
                    >
                      {t("auth.continueGuest")}
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Bottom Legal Note */}
            <p className="mt-6 text-center text-[10px] text-zinc-500">
              {t("auth.legalPrefix")}{" "}
              <button
                type="button"
                onClick={() => {
                  if (isTauriEnvironment()) void openUrl(GITHUB_TERMS_URL);
                  else window.open(GITHUB_TERMS_URL, "_blank", "noopener,noreferrer");
                }}
                className="text-zinc-300 underline-offset-2 hover:text-white hover:underline cursor-pointer"
              >
                {t("auth.terms")}
              </button>{" "}
              {t("auth.and")}{" "}
              <button
                type="button"
                onClick={() => {
                  if (isTauriEnvironment()) void openUrl(GITHUB_PRIVACY_URL);
                  else window.open(GITHUB_PRIVACY_URL, "_blank", "noopener,noreferrer");
                }}
                className="text-zinc-300 underline-offset-2 hover:text-white hover:underline cursor-pointer"
              >
                {t("auth.privacy")}
              </button>
              .
            </p>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
