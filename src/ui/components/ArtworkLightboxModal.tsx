import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "motion/react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { TrackArtwork } from "./TrackArtwork";
import { cn } from "@/lib/utils";
import { CloseIcon, CopyIcon, DownloadIcon } from "@/ui/icons";
import { tauriFetch } from "../../datasource/youtube/tauriFetch";

interface ArtworkLightboxModalProps {
  isOpen: boolean;
  onClose: () => void;
  artworkUrl?: string;
}

/*
 * Spotify-style cover preview: the artwork enlarged over its own blurred wash, popped in with
 * a spring, and nothing else — no name or caption, the cover is the whole point. Esc, the
 * close button, or a click anywhere outside the artwork dismisses it.
 */
export function ArtworkLightboxModal({
  isOpen,
  onClose,
  artworkUrl,
}: ArtworkLightboxModalProps) {
  const [toast, setToast] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const reducedMotion = useReducedMotion();

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2500);
  };

  useEffect(() => {
    if (!isOpen) {
      setMenuPos(null);
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (menuPos) {
          setMenuPos(null);
        } else {
          onClose();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, menuPos, onClose]);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  if (!isOpen || !artworkUrl) return null;

  const copyToClipboard = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setMenuPos(null);
    try {
      await navigator.clipboard.writeText(artworkUrl);
      showToast("Image link copied to clipboard");
    } catch {
      showToast("Unable to copy to clipboard");
    }
  };

  const downloadArtwork = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setMenuPos(null);
    if (isDownloading) return;
    setIsDownloading(true);
    try {
      const response = await tauriFetch(artworkUrl, { timeoutMs: 15_000 }).catch(() => fetch(artworkUrl));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentType = response.headers.get("content-type") || "";
      const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
      const bytes = new Uint8Array(await response.arrayBuffer());
      const defaultName = `opentune-cover.${ext}`;

      try {
        const filePath = await save({
          defaultPath: defaultName,
          filters: [{ name: "Image", extensions: [ext, "jpg", "jpeg", "png", "webp"] }],
        });
        if (!filePath) return;
        await writeFile(filePath, bytes);
        showToast("Cover art saved");
      } catch {
        const blob = new Blob([bytes], { type: contentType || `image/${ext}` });
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = defaultName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(objectUrl);
        showToast("Cover art downloaded");
      }
    } catch {
      showToast("Failed to download cover art");
    } finally {
      setIsDownloading(false);
    }
  };

  const handleCoverContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 200;
    const menuHeight = 96;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 12);
    setMenuPos({ x: Math.max(8, x), y: Math.max(8, y) });
  };

  return createPortal(
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Cover art preview"
      onClick={() => {
        if (menuPos) {
          setMenuPos(null);
          return;
        }
        onClose();
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: reducedMotion ? 0 : 0.2 }}
      className="fixed inset-0 z-[300] flex items-center justify-center overflow-hidden bg-black/80 p-6 select-none cursor-pointer"
    >
      {/* Top action buttons */}
      <div className="absolute top-4 right-4 z-20 flex items-center gap-2">
        <button
          type="button"
          onClick={downloadArtwork}
          disabled={isDownloading}
          className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white/90 backdrop-blur transition-all hover:bg-white/20 hover:text-white hover:scale-105 active:scale-95 disabled:opacity-50 cursor-pointer border border-white/10"
          title="Download cover art"
          aria-label="Download cover art"
        >
          <DownloadIcon size={18} />
        </button>
        <button
          type="button"
          onClick={copyToClipboard}
          className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white/90 backdrop-blur transition-all hover:bg-white/20 hover:text-white hover:scale-105 active:scale-95 cursor-pointer border border-white/10"
          title="Copy image link"
          aria-label="Copy image link"
        >
          <CopyIcon size={18} />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white/90 backdrop-blur transition-all hover:bg-white/20 hover:text-white hover:scale-105 active:scale-95 cursor-pointer border border-white/10"
          title="Close preview"
          aria-label="Close preview"
        >
          <CloseIcon size={18} />
        </button>
      </div>

      <motion.div
        onClick={(e) => {
          e.stopPropagation();
          if (menuPos) setMenuPos(null);
        }}
        onContextMenu={handleCoverContextMenu}
        initial={reducedMotion ? false : { scale: 0.92, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 340, damping: 28 }}
        className={cn(
          "relative z-10 flex items-center justify-center overflow-hidden rounded-2xl",
          "size-[min(76vh,76vw,540px)] sm:size-[480px] md:size-[540px]",
          "shadow-[0_25px_80px_rgba(0,0,0,0.95)] bg-zinc-950 cursor-default",
        )}
      >
        <TrackArtwork
          className="size-full"
          artworkUrl={artworkUrl}
          iconSize={96}
          size={1600}
          loading="eager"
          preferProxy
        />
      </motion.div>

      {menuPos && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{ left: menuPos.x, top: menuPos.y }}
          className="fixed z-[320] min-w-[190px] rounded-xl border border-white/10 bg-[#1a1a1d]/95 p-1.5 text-sm text-white shadow-2xl backdrop-blur-xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={downloadArtwork}
            disabled={isDownloading}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-white transition-colors hover:bg-white/10 disabled:opacity-50 cursor-pointer"
          >
            <DownloadIcon size={15} />
            <span>Download cover art</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={copyToClipboard}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-white/90 transition-colors hover:bg-white/10 cursor-pointer"
          >
            <CopyIcon size={15} />
            <span>Copy image link</span>
          </button>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[310] rounded-full bg-white text-black px-5 py-2.5 text-xs font-bold shadow-2xl animate-in fade-in zoom-in duration-200">
          {toast}
        </div>
      )}
    </motion.div>,
    document.body,
  );
}
