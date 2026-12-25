import { useSyncExternalStore } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";
import { logInternalError, logInternalInfo, logInternalWarn } from "../../internal/logging";
import { isTauriEnvironment } from "../../lib/oauthService";
import { isLinux, isTilingWindowManager, subscribeTilingWindowManager } from "../platform";
import {
  useForceWindowControls,
  useNativeWindowControls,
  useWindowsStyleWindowControls,
} from "../settings/windowControls";

const WINDOW_BUTTON_BASE =
  "flex items-center justify-center text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function useShowCustomWindowControls(): boolean {
  const nativeWindowControls = useNativeWindowControls();
  const forceWindowControls = useForceWindowControls();
  const tilingWindowManager = useSyncExternalStore(
    subscribeTilingWindowManager,
    isTilingWindowManager,
    () => false,
  );
  const isMobileOs =
    typeof navigator !== "undefined" &&
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  return (
    !isMobileOs &&
    isTauriEnvironment() &&
    !nativeWindowControls &&
    (!isLinux || !tilingWindowManager || forceWindowControls)
  );
}

export function WindowControlsButtons({ className }: { className?: string }) {
  const appWindow = isTauriEnvironment() ? getCurrentWindow() : null;
  const windowsStyleWindowControls = useWindowsStyleWindowControls();
  const showCustomWindowControls = useShowCustomWindowControls();

  if (!showCustomWindowControls) return null;

  const handleMinimize = async () => {
    if (!appWindow) return;
    try {
      if (await appWindow.isFullscreen()) {
        await appWindow.setFullscreen(false);
        await new Promise((resolve) => window.setTimeout(resolve, 250));
      }
      await appWindow.minimize();
    } catch (error) {
      logInternalError("WindowControls.minimize failed", error);
    }
  };

  const handleToggleMaximize = async () => {
    if (!appWindow) return;
    try {
      const isMax = await appWindow.isMaximized();
      if (isMax) {
        await appWindow.unmaximize();
      } else {
        await appWindow.maximize();
      }
    } catch (error) {
      logInternalError("WindowControls.maximize failed", error);
      try {
        await appWindow.toggleMaximize();
      } catch (fallbackError) {
        logInternalError("WindowControls.toggleMaximize fallback failed", fallbackError);
      }
    }
  };

  const handleClose = () => {
    logInternalInfo("WindowControls.close clicked");
    try {
      window.dispatchEvent(new Event("beforeunload"));
    } catch {}
    void invoke("quit_app")
      .then(() => {
        logInternalInfo("WindowControls.close quit_app invoked");
      })
      .catch((error) => {
        logInternalError("WindowControls.close quit_app failed", error);
        logInternalWarn("WindowControls.close fallback to appWindow.close");
        if (appWindow) void appWindow.close();
      });
  };

  return (
    <div
      className={cn(
        "flex shrink-0 items-center",
        windowsStyleWindowControls ? "gap-0" : "gap-1.5 px-3",
        className,
      )}
      aria-label="Window controls"
    >
      <button
        type="button"
        aria-label="Minimize"
        className={cn(
          WINDOW_BUTTON_BASE,
          windowsStyleWindowControls
            ? "h-full w-12 hover:bg-card"
            : "size-3 rounded-full bg-muted-foreground/40 hover:bg-muted-foreground",
        )}
        onClick={() => void handleMinimize()}
      >
        {windowsStyleWindowControls && <span aria-hidden="true">&#8211;</span>}
      </button>
      <button
        type="button"
        aria-label="Maximize"
        className={cn(
          WINDOW_BUTTON_BASE,
          windowsStyleWindowControls
            ? "h-full w-12 hover:bg-card"
            : "size-3 rounded-full bg-muted-foreground/40 hover:bg-muted-foreground",
        )}
        onClick={() => void handleToggleMaximize()}
      >
        {windowsStyleWindowControls && <span aria-hidden="true">□</span>}
      </button>
      <button
        type="button"
        aria-label="Close"
        className={cn(
          WINDOW_BUTTON_BASE,
          windowsStyleWindowControls
            ? "h-full w-12 hover:bg-destructive hover:text-destructive-foreground"
            : "size-3 rounded-full bg-muted-foreground/40 hover:bg-primary",
        )}
        onClick={handleClose}
      >
        {windowsStyleWindowControls && <span aria-hidden="true">&#10005;</span>}
      </button>
    </div>
  );
}
