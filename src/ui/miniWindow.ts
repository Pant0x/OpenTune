/**
 * Main-window side ownership of the mini player OS window.
 *
 * The mini player is a real second window ("mini", serving mini.html) — not an overlay inside
 * the main window. This module opens it on demand, focuses it when asked to open again, and
 * closes it. Playback state flows through the player-layer mini bridge; this file only moves
 * the window itself.
 */

import { WebviewWindow, getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { LogicalPosition, LogicalSize, currentMonitor } from "@tauri-apps/api/window";
import { MINI_WINDOW_LABEL } from "../mini/protocol";
import { logInternalError } from "../internal/logging";
import {
  readOverlayAlwaysOnTop,
  readOverlayPosition,
  type OverlayPosition,
} from "./settings/overlaySettings";

export async function getMiniWindow(): Promise<WebviewWindow | null> {
  try {
    const all = await getAllWebviewWindows();
    return all.find((window) => window.label === MINI_WINDOW_LABEL) ?? null;
  } catch {
    return null;
  }
}

async function placeMiniWindow(mini: WebviewWindow, pos: OverlayPosition): Promise<void> {
  try {
    const monitor = await currentMonitor();
    const scale = monitor?.scaleFactor ?? 1;
    const size = monitor?.size;
    if (!size) return;
    const screenWidth = size.width / scale;
    const margin = 20;
    const winWidth = 440;
    const x =
      pos === "top-left"
        ? margin
        : pos === "top-right"
          ? Math.max(margin, screenWidth - winWidth - margin)
          : Math.max(margin, Math.round((screenWidth - winWidth) / 2));
    await mini.setPosition(new LogicalPosition(x, margin));
  } catch (error) {
    logInternalError("miniWindow.position failed", error);
  }
}

export async function repositionMiniWindow(pos = readOverlayPosition()): Promise<void> {
  const existing = await getMiniWindow();
  if (existing) {
    await placeMiniWindow(existing, pos);
  }
}

export async function syncMiniWindowAlwaysOnTop(alwaysOnTop = readOverlayAlwaysOnTop()): Promise<void> {
  try {
    const existing = await getMiniWindow();
    if (existing) {
      await existing.setAlwaysOnTop(alwaysOnTop);
    }
  } catch {}
}

export async function openMiniWindow(): Promise<void> {
  try {
    const alwaysOnTop = readOverlayAlwaysOnTop();
    const pos = readOverlayPosition();
    const existing = await getMiniWindow();
    if (existing) {
      try {
        await existing.setAlwaysOnTop(alwaysOnTop);
        await placeMiniWindow(existing, pos);
        await existing.setFocus();
      } catch {}
      return;
    }

    const mini = new WebviewWindow(MINI_WINDOW_LABEL, {
      url: "mini.html",
      title: "OpenTune Overlay",
      decorations: false,
      transparent: true,
      shadow: true,
      alwaysOnTop,
      skipTaskbar: true,
      resizable: false,
      minWidth: 380,
      minHeight: 82,
      width: 440,
      height: 82,
    });

    await placeMiniWindow(mini, pos);
  } catch (error) {
    logInternalError("miniWindow.open failed", error);
  }
}

export async function closeMiniWindow(): Promise<void> {
  try {
    const existing = await getMiniWindow();
    await existing?.close();
  } catch (error) {
    logInternalError("miniWindow.close failed", error);
  }
}

export async function setMiniWindowSize(width: number, height: number): Promise<void> {
  try {
    const existing = await getMiniWindow();
    await existing?.setSize(new LogicalSize(width, height));
  } catch {
    // The window resizes itself from the inside; this is only the main side asking.
  }
}
