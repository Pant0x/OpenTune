import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { playerUIStore } from "../../stores/playerUIStore";
import { MINI_CLOSE_REQUEST_EVENT } from "../../../player/miniBridge";
import {
  closeMiniWindow,
  openMiniWindow,
  repositionMiniWindow,
  syncMiniWindowAlwaysOnTop,
} from "../../miniWindow";
import {
  useOverlayAlwaysOnTop,
  useOverlayAutoShowOnMinimize,
  useOverlayPosition,
} from "../../settings/overlaySettings";

/**
 * Keeps the `isWaveMiniPlayerOpen` flag and the external mini OS Overlay window in lockstep.
 */
export function MiniWindowSync({ isOpen }: { isOpen: boolean }) {
  const position = useOverlayPosition();
  const alwaysOnTop = useOverlayAlwaysOnTop();
  const autoShowOnMinimize = useOverlayAutoShowOnMinimize();

  useEffect(() => {
    if (isOpen) {
      void openMiniWindow();
    } else {
      void closeMiniWindow();
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      void repositionMiniWindow(position);
    }
  }, [isOpen, position]);

  useEffect(() => {
    if (isOpen) {
      void syncMiniWindowAlwaysOnTop(alwaysOnTop);
    }
  }, [isOpen, alwaysOnTop]);

  // Toggle Desktop Overlay cleanly with Alt+Shift+O inside the window.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.code === "KeyO") {
        event.preventDefault();
        playerUIStore.setWaveMiniPlayerOpen(!playerUIStore.getState().isWaveMiniPlayerOpen);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Auto-show Overlay when main window minimizes, if enabled.
  useEffect(() => {
    if (!autoShowOnMinimize) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    const win = getCurrentWindow();
    void win
      .onResized(async () => {
        if (!active) return;
        try {
          if (await win.isMinimized()) {
            playerUIStore.setWaveMiniPlayerOpen(true);
          }
        } catch {}
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [autoShowOnMinimize]);

  useEffect(() => {
    const handleCloseRequest = () => {
      playerUIStore.setWaveMiniPlayerOpen(false);
    };
    window.addEventListener(MINI_CLOSE_REQUEST_EVENT, handleCloseRequest);
    return () => {
      window.removeEventListener(MINI_CLOSE_REQUEST_EVENT, handleCloseRequest);
    };
  }, []);

  return null;
}
