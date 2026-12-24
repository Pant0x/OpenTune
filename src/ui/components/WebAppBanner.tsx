import { useEffect, useState } from "react";
import { CloseIcon, DownloadIcon } from "@/ui/icons";
import { OPENTUNE_RELEASES_URL } from "../../datasource/youtube/links";
import { isTauriEnvironment } from "../../lib/oauthService";

const DISMISSED_KEY = "opentune:web-banner-dismissed:v1";

interface WebAppBannerProps {
  /** Deep link (opentune://...) matching the currently opened track, album, artist, playlist, or profile. */
  deepLink: string;
}

export function WebAppBanner({ deepLink }: WebAppBannerProps) {
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    if (isTauriEnvironment()) return;
    try {
      setDismissed(sessionStorage.getItem(DISMISSED_KEY) === "1");
    } catch {
      setDismissed(false);
    }
  }, []);

  if (isTauriEnvironment() || dismissed) return null;

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISSED_KEY, "1");
    } catch {
      // Ignore sessionStorage errors.
    }
  };

  return (
    <div
      role="region"
      aria-label="OpenTune desktop app banner"
      className="flex h-10 w-full shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-zinc-950/95 px-3 text-xs text-foreground backdrop-blur-md"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <img
          src="/icon.png"
          alt="OpenTune"
          className="size-5 shrink-0 rounded-md object-cover"
        />
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-semibold text-white">
            Listen on the OpenTune app
          </span>
          <span className="hidden truncate text-zinc-400 sm:inline">
            Native audio, offline downloads &amp; Discord Rich Presence
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <a
          href={deepLink || "opentune://home"}
          className="inline-flex h-7 items-center rounded-full border border-white/15 bg-white/10 px-3 text-[11px] font-semibold text-white transition-colors hover:bg-white/20"
        >
          Open in App
        </a>
        <a
          href={OPENTUNE_RELEASES_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-7 items-center gap-1 rounded-full bg-primary px-3 text-[11px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <DownloadIcon size={12} aria-hidden="true" />
          <span>Get App</span>
        </a>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss banner"
          title="Dismiss"
          className="flex size-7 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <CloseIcon size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
