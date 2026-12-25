import { useEffect } from "react";
import { playerController } from "../player/playerStore";
import { getVideoArtworkFallback } from "../datasource/youtube/artwork";

interface AndroidMediaBridgeApi {
  updatePlayback: (
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    isPlaying: boolean,
    durationMs: number,
    positionMs: number,
  ) => void;
}

declare global {
  interface Window {
    OpenTuneMedia?: AndroidMediaBridgeApi;
    __opentuneMediaAction?: (action: string) => void;
  }
}

/**
 * Syncs OpenTune playback state to:
 * 1) Android native foreground MediaPlaybackService + notification media widget (keeps audio alive in background)
 * 2) Standard Web MediaSession API (lock screen / Bluetooth / headphone controls on all platforms)
 */
export function AndroidMediaSessionBridge() {
  useEffect(() => {
    const handleAction = (action: string) => {
      if (action.startsWith("seek:")) {
        const sec = Number(action.slice(5));
        if (Number.isFinite(sec) && sec >= 0) {
          void playerController.seekTo(sec);
        }
        return;
      }
      switch (action) {
        case "play":
          void playerController.play();
          break;
        case "pause":
          void playerController.pause();
          break;
        case "next":
          void playerController.skipToNext();
          break;
        case "prev":
          void playerController.skipToPrevious();
          break;
        case "toggle":
          void playerController.togglePlayPause();
          break;
      }
    };

    window.__opentuneMediaAction = handleAction;

    if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
      try {
        navigator.mediaSession.setActionHandler("play", () => handleAction("play"));
        navigator.mediaSession.setActionHandler("pause", () => handleAction("pause"));
        navigator.mediaSession.setActionHandler("nexttrack", () => handleAction("next"));
        navigator.mediaSession.setActionHandler("previoustrack", () => handleAction("prev"));
        navigator.mediaSession.setActionHandler("seekto", (details) => {
          if (typeof details.seekTime === "number") {
            void playerController.seekTo(details.seekTime);
          }
        });
      } catch {
        // Ignore unsupported handlers
      }
    }

    let lastKey = "";
    let hasActivatedOnce = false;
    const pushState = () => {
      const state = playerController.getState();
      const track = state.currentTrack;
      if (!track) return;

      const isPlaying = state.status === "playing";
      const isLoading = state.status === "loading";
      if (isPlaying || isLoading) hasActivatedOnce = true;
      if (!hasActivatedOnce) return;
      const artwork = track.artworkUrl || (track.id ? getVideoArtworkFallback(track.id) : "") || "";
      const durationMs = Math.max(0, Math.round((playerController.getDuration() || track.durationSec || 0) * 1000));
      const positionMs = Math.max(0, Math.round((playerController.getCurrentTime() || 0) * 1000));

      const key = `${track.id}|${isPlaying}|${artwork}|${Math.floor(positionMs / 2000)}`;
      if (key === lastKey) return;
      lastKey = key;

      try {
        window.OpenTuneMedia?.updatePlayback(
          track.title || "OpenTune",
          track.artist || "",
          track.album || "",
          artwork,
          isPlaying,
          durationMs,
          positionMs,
        );
      } catch {
        // Ignore bridge errors
      }

      if (typeof navigator !== "undefined" && "mediaSession" in navigator && typeof MediaMetadata !== "undefined") {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title || "OpenTune",
            artist: track.artist || "",
            album: track.album || "",
            artwork: artwork ? [{ src: artwork, sizes: "512x512", type: "image/jpeg" }] : [],
          });
          navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
        } catch {
          // Ignore
        }
      }
    };

    pushState();
    const unsub = playerController.subscribe(pushState);
    const interval = window.setInterval(pushState, 3000);

    return () => {
      unsub();
      window.clearInterval(interval);
      if (window.__opentuneMediaAction === handleAction) {
        delete window.__opentuneMediaAction;
      }
    };
  }, []);

  return null;
}
