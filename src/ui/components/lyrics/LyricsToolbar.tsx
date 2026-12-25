import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { cn } from "@/lib/utils";
import type { Lyrics, LyricsAlternative, LyricsSyncLevel, Track } from "../../../datasource/types";
import { buildGeniusSearchUrl } from "../../../services/GeniusService";
import { RefreshIcon } from "@/ui/icons";

const LINER_ICON_BTN =
  "w-[26px] h-[26px] min-w-[26px] min-h-[26px] max-h-[26px] rounded-[8px] flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 active:scale-95 transition-all border-none bg-transparent cursor-pointer shrink-0";

function SyncLevelBars({ kind }: { kind: LyricsSyncLevel }) {
  const bar = (x: number, y: number, w: number, bright: boolean) => (
    <rect
      key={`${x}-${y}`}
      x={x}
      y={y}
      width={w}
      height={2}
      rx={1}
      fill="currentColor"
      opacity={bright ? 1 : 0.4}
    />
  );
  const middle =
    kind === "plain"
      ? [bar(1, 7, 14, false)]
      : kind === "line"
        ? [bar(1, 7, 14, true)]
        : kind === "word"
          ? [bar(1, 7, 4, true), bar(6.5, 7, 3.5, true), bar(11.5, 7, 3.5, false)]
          : [bar(1, 7, 2.5, true), bar(4.5, 7, 2.5, true), bar(8, 7, 2.5, false), bar(11.5, 7, 3.5, false)];

  return (
    <svg viewBox="0 0 16 16" width={12} height={12} aria-hidden="true">
      {bar(1, 2, 14, false)}
      {middle}
      {bar(1, 12, 9, false)}
    </svg>
  );
}

function GeniusGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d="M0 6.827c0 2.164.79 4.133 2.167 5.51.393.393.786.59 1.18.983h.195c.197 0 .196-.196.196-.196-.393-.787-.588-1.77-.588-2.754 0-2.164.982-4.329 2.36-5.706V1.518c0-.197-.197-.196-.197-.196h-2.95C.789 2.896 0 4.664 0 6.827zm2.559 12.59c2.36 2.164 5.31 3.343 8.851 3.343 7.082 0 12.59-5.702 12.59-12.586 0-3.344-1.378-6.492-3.542-8.656h-.196c0-.197-.196 0-.196 0 .59 1.574.983 3.147.983 4.918 0 7.278-5.902 13.373-13.377 13.373-1.77 0-3.344-.393-4.917-.983-.197 0-.196.199-.196.395zm5.9-11.998c0 .59.395 1.178.788 1.571h.392c3.54 1.18 4.722-.193 4.722-1.767V5.056c0-.196.196-.196.196-.196h.787c.197 0 .196-.196.196-.196-.196-1.18-.784-2.358-1.571-3.342h-2.363c0-.197-.196 0-.196.196v2.95c0 1.574-1.18 2.754-2.754 2.951 0-.197-.196 0-.196 0z" />
    </svg>
  );
}

function ClockGlyph({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={2} className={className} aria-hidden="true">
      <circle cx={12} cy={12} r={9} />
      <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WarningGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PillDivider() {
  return <div aria-hidden="true" className="w-px h-[14px] bg-white/15 mx-[1px]" />;
}

function formatOffsetLabel(offsetMs: number): string {
  if (offsetMs === 0) return "0.0s";
  const sign = offsetMs > 0 ? "+" : "";
  return Math.abs(offsetMs) % 100 === 0
    ? `${sign}${(offsetMs / 1000).toFixed(1)}s`
    : `${sign}${(offsetMs / 1000).toFixed(2)}s`;
}

const SYNC_LEVEL_NAMES: Record<LyricsSyncLevel, string> = {
  plain: "Plain",
  line: "Line",
  word: "Word",
  syllable: "Syllable",
};

interface LyricsToolbarProps {
  track: Track;
  lyrics: Lyrics | null;
  hasLyrics: boolean;
  isSynced: boolean;
  offsetSec: number;
  onSetOffsetSec: (nextSec: number) => void;
  onSelectProvider?: (alt: LyricsAlternative) => void;
  onRefreshLyrics?: () => void;
  className?: string;
}

export function LyricsToolbar({
  track,
  lyrics,
  hasLyrics,
  isSynced,
  offsetSec,
  onSetOffsetSec,
  onSelectProvider,
  onRefreshLyrics,
  className,
}: LyricsToolbarProps) {
  const providers: LyricsAlternative[] = lyrics?.alternatives && lyrics.alternatives.length > 0
    ? lyrics.alternatives
    : lyrics && (lyrics.lines?.length ?? 0) > 0
      ? [
          {
            sourceId: lyrics.sourceId || "auto",
            sourceLabel: lyrics.sourceLabel || "Auto",
            syncLevel: lyrics.isWordSynced ? "word" : isSynced ? "line" : "plain",
            lines: lyrics.lines,
            timing: lyrics.timing,
            isWordSynced: lyrics.isWordSynced,
            autoIntroOffsetSec: lyrics.autoIntroOffsetSec,
          },
        ]
      : [];

  const activeIdx = Math.max(
    0,
    providers.findIndex((p) => p.sourceId === lyrics?.sourceId),
  );
  const currentProvider = providers[activeIdx];
  const count = providers.length;
  const canSwitchProvider = count > 1 && Boolean(onSelectProvider);

  const [providerOpen, setProviderOpen] = useState(false);
  const providerRef = useRef<HTMLDivElement>(null);

  const [offsetOpen, setOffsetOpen] = useState(false);
  const [unit, setUnit] = useState<"ms" | "s">("ms");
  const offsetMs = Math.round(offsetSec * 1000);
  const [inputVal, setInputVal] = useState(String(offsetMs));
  const inputFocusedRef = useRef(false);
  const offsetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!inputFocusedRef.current) {
      setInputVal(String(unit === "ms" ? offsetMs : offsetMs / 1000));
    }
  }, [offsetMs, unit]);

  useEffect(() => {
    if (!providerOpen && !offsetOpen) return;
    const onDown = (e: MouseEvent) => {
      if (providerOpen && providerRef.current && !providerRef.current.contains(e.target as Node)) {
        setProviderOpen(false);
      }
      if (offsetOpen && offsetRef.current && !offsetRef.current.contains(e.target as Node)) {
        setOffsetOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setProviderOpen(false);
        setOffsetOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [providerOpen, offsetOpen]);

  const adjustOffsetMs = (deltaMs: number) => {
    const nextMs = Math.max(-60_000, Math.min(60_000, offsetMs + deltaMs));
    onSetOffsetSec(nextMs / 1000);
  };

  const handleOpenGenius = (e: React.MouseEvent) => {
    e.stopPropagation();
    const url = buildGeniusSearchUrl(track.artist, track.title);
    void openUrl(url).catch(() => {
      if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    });
  };

  const cycleProvider = (dir: -1 | 1, e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.blur();
    if (!canSwitchProvider || !onSelectProvider) return;
    const next = providers[(activeIdx + dir + count) % count];
    if (next) onSelectProvider(next);
  };

  const segments: Array<{ key: string; node: React.ReactNode }> = [];

  if (count > +!hasLyrics && currentProvider) {
    segments.push({
      key: "provider",
      node: (
        <div ref={providerRef} className="relative inline-flex h-[26px] items-center gap-[2px] text-white select-none">
          {canSwitchProvider && (
            <button
              type="button"
              onClick={(e) => cycleProvider(-1, e)}
              aria-label="Previous lyrics provider"
              className={LINER_ICON_BTN}
            >
              <span className="text-xs leading-none">‹</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => canSwitchProvider && setProviderOpen((v) => !v)}
            aria-haspopup={canSwitchProvider ? "listbox" : undefined}
            aria-expanded={canSwitchProvider ? providerOpen : undefined}
            className={cn(
              "flex h-[26px] items-center gap-1 sm:gap-[6px] rounded-[8px] border-none bg-transparent px-1 sm:px-[8px] text-[12px] font-[500] text-white transition-all",
              canSwitchProvider ? "cursor-pointer hover:bg-white/10" : "cursor-default",
            )}
            title={
              hasLyrics
                ? `${currentProvider.sourceLabel} (${SYNC_LEVEL_NAMES[currentProvider.syncLevel]})`
                : currentProvider.sourceLabel
            }
          >
            {hasLyrics && (
              <span className="flex shrink-0 items-center text-white/70">
                <SyncLevelBars kind={currentProvider.syncLevel} />
              </span>
            )}
            <span className="max-w-[78px] sm:max-w-[130px] truncate">{currentProvider.sourceLabel}</span>
            {canSwitchProvider && (
              <span className="font-mono text-[10px] text-white/50">
                {activeIdx + 1}/{count}
              </span>
            )}
          </button>
          {canSwitchProvider && (
            <button
              type="button"
              onClick={(e) => cycleProvider(1, e)}
              aria-label="Next lyrics provider"
              className={LINER_ICON_BTN}
            >
              <span className="text-xs leading-none">›</span>
            </button>
          )}
          <AnimatePresence>
            {providerOpen && canSwitchProvider && onSelectProvider && (
              <motion.div
                role="listbox"
                initial={{ opacity: 0, scale: 0.95, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: -4 }}
                transition={{ duration: 0.12, ease: "easeOut" }}
                className="absolute top-full left-0 z-50 mt-[6px] flex min-w-[180px] flex-col gap-[2px] rounded-[12px] border border-white/15 bg-black/85 p-[4px] text-white backdrop-blur-2xl shadow-2xl"
              >
                {providers.map((prov, idx) => {
                  const selected = prov.sourceId === currentProvider.sourceId;
                  return (
                    <button
                      key={prov.sourceId}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectProvider(prov);
                        setProviderOpen(false);
                      }}
                      className={cn(
                        "flex w-full cursor-pointer items-center justify-between gap-[8px] rounded-[8px] border-none px-[8px] py-[6px] text-left text-[12px] transition-colors",
                        selected
                          ? "bg-white/15 font-[500] text-white"
                          : "bg-transparent font-[400] text-white/70 hover:bg-white/10 hover:text-white",
                      )}
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <SyncLevelBars kind={prov.syncLevel} />
                        <span className="truncate">{prov.sourceLabel}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-white/45">
                        {selected ? "✓" : idx + 1}
                      </span>
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      ),
    });
  }

  if (track.source !== "local" && (track.title || track.artist)) {
    segments.push({
      key: "genius",
      node: (
        <button
          type="button"
          onClick={handleOpenGenius}
          aria-label="Search on Genius"
          title="Search on Genius"
          className={LINER_ICON_BTN}
        >
          <GeniusGlyph size={13} />
        </button>
      ),
    });
  }

  if (hasLyrics && isSynced) {
    segments.push({
      key: "offset",
      node: (
        <div ref={offsetRef} className="relative inline-flex items-center pointer-events-auto select-none">
          <div className="inline-flex items-center h-[26px] min-h-[26px] max-h-[26px] gap-[2px] text-white">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                adjustOffsetMs(-100);
              }}
              aria-label="Earlier (-0.1s)"
              title="Earlier (-0.1s)"
              className={LINER_ICON_BTN}
            >
              <span className="text-sm leading-none">−</span>
            </button>
            <button
              type="button"
              onClick={() => setOffsetOpen((v) => !v)}
              className={cn(
                "flex items-center gap-[4px] h-[26px] px-[6px] rounded-[8px] text-[12px] font-mono transition-all border-none bg-transparent hover:bg-white/10 cursor-pointer",
                offsetMs === 0 ? "text-white/80 font-[500]" : "text-white font-[600]",
              )}
              title="Adjust lyrics timing offset"
            >
              <ClockGlyph size={12} className={offsetMs === 0 ? "text-white/50" : "text-white"} />
              <span className="tabular-nums">{formatOffsetLabel(offsetMs)}</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                adjustOffsetMs(100);
              }}
              aria-label="Later (+0.1s)"
              title="Later (+0.1s)"
              className={LINER_ICON_BTN}
            >
              <span className="text-sm leading-none">+</span>
            </button>
          </div>

          <AnimatePresence>
            {offsetOpen && (
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: -4 }}
                transition={{ duration: 0.12, ease: "easeOut" }}
                className="absolute top-full right-0 mt-[6px] w-[260px] rounded-[12px] border border-white/15 bg-black/85 backdrop-blur-2xl p-[12px] z-50 flex flex-col gap-[10px] text-white shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-[6px]">
                    <ClockGlyph size={14} className="text-white" />
                    <span className="text-[12px] font-[600] text-white">Lyrics sync</span>
                  </div>
                  {offsetMs !== 0 && (
                    <button
                      type="button"
                      onClick={() => onSetOffsetSec(0)}
                      className="inline-flex items-center gap-[4px] px-[6px] py-[2px] rounded-[8px] text-[11px] font-[500] text-white/70 hover:text-white hover:bg-white/10 border-none bg-transparent cursor-pointer transition-colors"
                    >
                      <RefreshIcon size={11} />
                      <span>Reset</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-[6px] bg-white/[0.06] rounded-lg p-[4px]">
                  <button
                    type="button"
                    onClick={() => adjustOffsetMs(unit === "ms" ? -50 : -100)}
                    aria-label="Decrease offset"
                    className={LINER_ICON_BTN}
                  >
                    <span className="text-sm leading-none">−</span>
                  </button>
                  <div className="flex-1 flex items-center justify-center min-w-0">
                    <input
                      type="text"
                      value={inputVal}
                      onFocus={() => {
                        inputFocusedRef.current = true;
                      }}
                      onBlur={() => {
                        inputFocusedRef.current = false;
                        setInputVal(String(unit === "ms" ? offsetMs : offsetMs / 1000));
                      }}
                      onChange={(e) => {
                        setInputVal(e.target.value);
                        const parsed = parseFloat(e.target.value);
                        if (!Number.isNaN(parsed)) {
                          const ms = Math.round(unit === "ms" ? parsed : parsed * 1000);
                          if (ms >= -60_000 && ms <= 60_000) {
                            onSetOffsetSec(ms / 1000);
                          }
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          adjustOffsetMs(unit === "ms" ? 50 : 100);
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          adjustOffsetMs(unit === "ms" ? -50 : -100);
                        } else if (e.key === "Enter") {
                          e.currentTarget.blur();
                        }
                      }}
                      placeholder="0"
                      className="w-full text-center text-[13px] font-mono font-[600] text-white bg-transparent border-none outline-none p-0"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => adjustOffsetMs(unit === "ms" ? 50 : 100)}
                    aria-label="Increase offset"
                    className={LINER_ICON_BTN}
                  >
                    <span className="text-sm leading-none">+</span>
                  </button>
                  <div className="flex items-center bg-white/10 rounded-[6px] p-[2px] shrink-0">
                    <button
                      type="button"
                      onClick={() => setUnit("ms")}
                      className={cn(
                        "px-[5px] py-[2px] text-[10px] font-mono rounded-[4px] border-none cursor-pointer transition-all",
                        unit === "ms"
                          ? "bg-white/20 text-white font-[600]"
                          : "bg-transparent text-white/50 hover:text-white/80",
                      )}
                    >
                      ms
                    </button>
                    <button
                      type="button"
                      onClick={() => setUnit("s")}
                      className={cn(
                        "px-[5px] py-[2px] text-[10px] font-mono rounded-[4px] border-none cursor-pointer transition-all",
                        unit === "s"
                          ? "bg-white/20 text-white font-[600]"
                          : "bg-transparent text-white/50 hover:text-white/80",
                      )}
                    >
                      s
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-[6px]">
                  <div className="flex items-center justify-between text-[10px] font-[500] text-white/50 px-[2px]">
                    <span>Earlier (-)</span>
                    <span>Later (+)</span>
                  </div>
                  <div className="grid grid-cols-4 gap-[4px]">
                    {[-1000, -500, -200, -100].map((ms) => (
                      <button
                        key={ms}
                        type="button"
                        onClick={() => adjustOffsetMs(ms)}
                        className="py-[4px] text-[11px] font-mono rounded-[6px] bg-white/[0.08] hover:bg-white/15 text-white/70 hover:text-white transition-all active:scale-95 text-center border-none cursor-pointer"
                      >
                        {ms / 1000}s
                      </button>
                    ))}
                    {[100, 200, 500, 1000].map((ms) => (
                      <button
                        key={ms}
                        type="button"
                        onClick={() => adjustOffsetMs(ms)}
                        className="py-[4px] text-[11px] font-mono rounded-[6px] bg-white/[0.08] hover:bg-white/15 text-white/70 hover:text-white transition-all active:scale-95 text-center border-none cursor-pointer"
                      >
                        +{ms / 1000}s
                      </button>
                    ))}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      ),
    });
  }

  if (hasLyrics && onRefreshLyrics) {
    segments.push({
      key: "refresh",
      node: (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.blur();
            onRefreshLyrics();
          }}
          aria-label="Reload or try another lyrics match"
          title="Wrong lyrics? Re-fetch sources"
          className={LINER_ICON_BTN}
        >
          <WarningGlyph size={13} />
        </button>
      ),
    });
  }

  if (segments.length === 0) return null;

  return (
    <div
      className={cn(
        "pointer-events-auto inline-flex items-center rounded-full bg-black/55 backdrop-blur-2xl border border-white/12 px-1.5 py-0.5 text-white/85 shadow-[0_8px_30px_rgba(0,0,0,0.45)]",
        className,
      )}
    >
      {segments.map((seg, i) => (
        <div key={seg.key} className="inline-flex items-center">
          {i > 0 && <PillDivider />}
          {seg.node}
        </div>
      ))}
    </div>
  );
}
