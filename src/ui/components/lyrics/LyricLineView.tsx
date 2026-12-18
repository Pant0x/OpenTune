/**
 * One lyric-line renderer for every surface (fullscreen lyrics, Now Playing song screen,
 * right-panel preview card, mini window).
 *
 * Extracted from LyricsView's SyncedLine: same karaoke sweep, same ad-lib token styling,
 * same empty-line beat dots — but props in, no stores, no controllers. Timing (rAF loop,
 * 250ms tick, static) and follow/scroll stay with each caller; this component only paints
 * the state it is given. Visual differences between surfaces are isolated in the `size`
 * variant so each surface keeps pixel parity with what it renders today.
 */

import { memo, useCallback, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { motion } from "motion/react";
import { LYRIC_LINE_SPRING } from "@/components/motion/player-animations";
import { cn } from "@/lib/utils";
import type { LyricWord } from "../../../datasource/types";
import {
  cleanAdlibBrackets,
  isRtlText,
  parseLyricTokens,
  unmaskProfanity,
  type DuetAlignment,
} from "../../pages/lyricsTiming";

export type LyricLineSize = "fullscreen" | "song" | "preview" | "mini";

export interface LyricDepthStyle {
  opacity?: number;
  filter?: string;
  transform?: string;
}

export interface LyricLineViewProps {
  index: number;
  /** Caller passes duet-processed display text; raw text when duet mode is off. */
  text: string;
  /** Optional real word/syllable timestamps (TTML, YRC, Enhanced LRC). */
  words?: LyricWord[];
  isActive: boolean;
  /**
   * 0..1 karaoke fill, painted as `--sweep`. Omitted when the parent paints the var itself
   * on every frame (fullscreen rAF loop) — the sweep *class* still comes from `sweepEnabled`.
   */
  sweep01?: number;
  /** Mini pop-highlights instead of sweeping; ad-lib lines never sweep anywhere. */
  sweepEnabled?: boolean;
  enableAdlibs?: boolean;
  /** Whole-line ad-lib treatment (bare "Woo") on top of parenthetical token splitting. */
  forceAdlibLine?: boolean;
  size?: LyricLineSize;
  alignment?: DuetAlignment;
  /** Fullscreen focal-plane style; other surfaces use their flat dim classes. */
  depthStyle?: LyricDepthStyle;
  reduceMotion?: boolean;
  translation?: string;
  tabbable?: boolean;
  onSeek?: (index: number) => void;
  onSyncLine?: (index: number) => void;
  onFocusLine?: (index: number) => void;
  register?: (index: number, element: HTMLElement | null) => void;
  /** Direct node access (Queue's rAF sweep writer). Composes with `register`. */
  elementRef?: (element: HTMLElement | null) => void;
  emptyStyle?: "dots" | "note";
  /** Extra classes on the row (Queue's enter animation). */
  className?: string;
}

const ADLIB_TOKEN_CLASS: Record<LyricLineSize, string> = {
  fullscreen: "text-[0.76em] italic font-normal tracking-normal opacity-70 mx-1.5 inline-block text-white/80",
  song: "text-[0.8em] italic font-medium opacity-60",
  preview: "text-[0.82em] italic font-medium opacity-60",
  mini: "text-[0.82em] font-medium italic opacity-60",
};

export interface CachedLyricWord {
  el: HTMLElement;
  start: number;
  end: number;
  tStart?: number;
  tEnd?: number;
  isAdlib?: boolean;
  state?: "sung" | "unsung" | "active";
}

function readCachedLyricWords(lineEl: HTMLElement): CachedLyricWord[] {
  const el = lineEl as HTMLElement & { __lyricWords?: CachedLyricWord[] };
  if (el.__lyricWords) return el.__lyricWords;

  const wordNodes = lineEl.querySelectorAll<HTMLElement>(".lyric-word");
  const words: CachedLyricWord[] = [];
  for (let i = 0; i < wordNodes.length; i++) {
    const wEl = wordNodes[i]!;
    const start = parseFloat(wEl.dataset.start || "0");
    const end = parseFloat(wEl.dataset.end || "1");
    const rawTStart = wEl.dataset.tstart;
    const rawTEnd = wEl.dataset.tend;
    const tStart = rawTStart !== undefined ? parseFloat(rawTStart) : undefined;
    const tEnd = rawTEnd !== undefined ? parseFloat(rawTEnd) : undefined;
    const isAdlib = wEl.dataset.adlib === "true";
    words.push({
      el: wEl,
      start,
      end,
      tStart: tStart !== undefined && Number.isFinite(tStart) ? tStart : undefined,
      tEnd: tEnd !== undefined && Number.isFinite(tEnd) ? tEnd : undefined,
      isAdlib,
      state: (wEl.dataset.state as CachedLyricWord["state"]) || undefined,
    });
  }
  el.__lyricWords = words;
  return words;
}

/**
 * Sweeps words sequentially across the active line at 60fps (snake karaoke).
 * Uses exact millisecond word/syllable timestamps when present, falling back to
 * normalized progress for line-synced LRC sources.
 */
export function updateLineWordsSweep(
  lineEl: HTMLElement,
  rawProgress: number,
  playbackTimeSec?: number,
): void {
  const progress = Math.min(1, Math.max(0, rawProgress));
  lineEl.style.setProperty("--sweep", `${(progress * 100).toFixed(2)}%`);

  const words = readCachedLyricWords(lineEl);

  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const hasExactTime = playbackTimeSec !== undefined && w.tStart !== undefined && w.tEnd !== undefined;

    if (w.isAdlib) {
      const adlibLit = !hasExactTime || playbackTimeSec! >= w.tStart! - 0.04;
      const nextState: "sung" | "unsung" = adlibLit ? "sung" : "unsung";
      const nextSweep = adlibLit ? "100%" : "0%";
      if (w.state !== nextState || w.el.dataset.state !== nextState) {
        w.state = nextState;
        w.el.dataset.state = nextState;
        w.el.style.setProperty("--w-sweep", nextSweep);
      }
      continue;
    }

    const cursor = hasExactTime ? playbackTimeSec! : progress;
    const spanStart = hasExactTime ? w.tStart! : w.start;
    const spanEnd = hasExactTime ? w.tEnd! : w.end;

    if (cursor >= spanEnd) {
      if (w.state !== "sung" || w.el.dataset.state !== "sung") {
        w.state = "sung";
        w.el.dataset.state = "sung";
        w.el.style.setProperty("--w-sweep", "100%");
      }
    } else if (cursor <= spanStart) {
      if (w.state !== "unsung" || w.el.dataset.state !== "unsung") {
        w.state = "unsung";
        w.el.dataset.state = "unsung";
        w.el.style.setProperty("--w-sweep", "0%");
      }
    } else {
      const frac = (cursor - spanStart) / Math.max(0.0001, spanEnd - spanStart);
      w.state = "active";
      if (w.el.dataset.state !== "active") {
        w.el.dataset.state = "active";
      }
      w.el.style.setProperty("--w-sweep", `${(frac * 100).toFixed(1)}%`);
    }
  }
}

/**
 * Sets all words in a line to sung (100%) or unsung (0%) state.
 */
export function setLineSweepState(lineEl: HTMLElement, state: "sung" | "unsung"): void {
  lineEl.style.setProperty("--sweep", state === "sung" ? "100%" : "0%");
  const words = readCachedLyricWords(lineEl);

  const sweepVal = state === "sung" ? "100%" : "0%";
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    w.state = state;
    w.el.dataset.state = state;
    w.el.style.setProperty("--w-sweep", sweepVal);
  }
}

function areLyricLinePropsEqual(prev: LyricLineViewProps, next: LyricLineViewProps): boolean {
  return (
    prev.index === next.index &&
    prev.text === next.text &&
    prev.words === next.words &&
    prev.isActive === next.isActive &&
    prev.sweep01 === next.sweep01 &&
    prev.sweepEnabled === next.sweepEnabled &&
    prev.enableAdlibs === next.enableAdlibs &&
    prev.forceAdlibLine === next.forceAdlibLine &&
    prev.size === next.size &&
    prev.alignment === next.alignment &&
    prev.reduceMotion === next.reduceMotion &&
    prev.translation === next.translation &&
    prev.tabbable === next.tabbable &&
    prev.emptyStyle === next.emptyStyle &&
    prev.className === next.className &&
    prev.depthStyle?.opacity === next.depthStyle?.opacity &&
    prev.depthStyle?.filter === next.depthStyle?.filter &&
    prev.depthStyle?.transform === next.depthStyle?.transform
  );
}

export const LyricLineView = memo(function LyricLineView({
  index,
  text,
  words,
  isActive,
  sweep01,
  sweepEnabled = true,
  enableAdlibs = true,
  forceAdlibLine = false,
  size = "fullscreen",
  alignment = "left",
  depthStyle,
  reduceMotion = false,
  translation,
  tabbable = false,
  onSeek,
  onSyncLine,
  onFocusLine,
  register,
  elementRef,
  emptyStyle = "dots",
  className,
}: LyricLineViewProps) {
  const rowElRef = useRef<HTMLElement | null>(null);
  const attach = useCallback(
    (element: HTMLElement | null) => {
      rowElRef.current = element;
      register?.(index, element);
      elementRef?.(element);
    },
    [index, register, elementRef],
  );

  const cleanedText = useMemo(() => unmaskProfanity(text), [text]);

  const tokens = useMemo(() => {
    if (!enableAdlibs) return [{ type: "main" as const, text: cleanedText }];
    return parseLyricTokens(cleanedText);
  }, [cleanedText, enableAdlibs]);

  const isShortAdlib = cleanedText.trim().split(/\s+/).length <= 2 && cleanedText.trim().length <= 15;
  const adlibLine = forceAdlibLine
    || (isShortAdlib && tokens.length > 0 && tokens.every((token) => token.type === "adlib"));

  const isArabic = isRtlText(cleanedText);
  const sweeps = sweepEnabled && isActive && !reduceMotion;
  const sweepStyle = sweeps && sweep01 !== undefined
    ? ({ "--sweep": `${(Math.min(1, Math.max(0, sweep01)) * 100).toFixed(2)}%` } as CSSProperties)
    : undefined;

  const alignClass = cn(
    alignment === "right" && "self-end text-end origin-right",
    alignment === "center" && "self-center text-center origin-center",
    (!alignment || alignment === "left") && "self-start text-start origin-left",
  );

  // Split tokens into snake-wipe word/syllable items using real timestamps when available
  type WordItem = {
    id: string;
    text: string;
    isWord: boolean;
    start: number;
    end: number;
    tStart?: number;
    tEnd?: number;
  };

  const wordTokens = useMemo(() => {
    if (!cleanedText.trim()) return [];

    if (words && words.length > 0) {
      const firstT = words[0]!.startTimeSec;
      const lastT = Math.max(firstT + 0.1, words.reduce((max, w) => Math.max(max, w.endTimeSec), firstT));
      const totalSpan = lastT - firstT;

      const groups: Array<{ type: "main" | "adlib"; items: WordItem[] }> = [];
      let currentGroupType: "main" | "adlib" | null = null;
      let currentItems: WordItem[] = [];

      const flushGroup = () => {
        if (currentGroupType !== null && currentItems.length > 0) {
          groups.push({ type: currentGroupType, items: currentItems });
          currentItems = [];
        }
      };

      words.forEach((word, wIdx) => {
        const groupType: "main" | "adlib" = word.isAdlib && enableAdlibs ? "adlib" : "main";
        if (groupType !== currentGroupType) {
          flushGroup();
          currentGroupType = groupType;
        }
        const safeText = unmaskProfanity(word.text);
        const parts = safeText.match(/(\S+|\s+)/g) || [];
        const nonSpaceChars = parts.reduce((sum, p) => (/\S/.test(p) ? sum + p.length : sum), 0);
        const wordDur = Math.max(0.02, word.endTimeSec - word.startTimeSec);
        let charAcc = 0;

        parts.forEach((part, pIdx) => {
          const isWord = /\S/.test(part);
          if (!isWord) {
            currentItems.push({
              id: `w-${wIdx}-${pIdx}`,
              text: part,
              isWord: false,
              start: 0,
              end: 0,
            });
            return;
          }
          const subStartSec = nonSpaceChars > 0
            ? word.startTimeSec + (charAcc / nonSpaceChars) * wordDur
            : word.startTimeSec;
          charAcc += part.length;
          const subEndSec = nonSpaceChars > 0
            ? word.startTimeSec + (charAcc / nonSpaceChars) * wordDur
            : word.endTimeSec;
          currentItems.push({
            id: `w-${wIdx}-${pIdx}`,
            text: part,
            isWord: true,
            start: Math.min(1, Math.max(0, (subStartSec - firstT) / totalSpan)),
            end: Math.min(1, Math.max(0, (subEndSec - firstT) / totalSpan)),
            tStart: subStartSec,
            tEnd: subEndSec,
          });
        });
      });

      flushGroup();
      if (groups.length > 0) return groups;
    }

    const hasMainTokens = tokens.some((t) => t.type === "main" && /\S/.test(t.text));

    let totalChars = 0;
    for (const token of tokens) {
      // If line has main vocal words, only main tokens count towards character timing!
      // Ad-libs play concurrently in the background and shouldn't rob time from main lyrics.
      if (hasMainTokens && token.type === "adlib") continue;
      const matches = token.text.match(/\S+/g);
      if (matches) {
        for (const m of matches) {
          totalChars += m.length;
        }
      }
    }
    if (totalChars === 0) totalChars = 1;

    let accumulatedChars = 0;
    return tokens.map((token, tIdx) => {
      const parts = token.text.match(/(\S+|\s+)/g) || [token.text];
      const items: WordItem[] = parts.map((part, pIdx) => {
        const isWord = /\S/.test(part);
        if (!isWord) {
          return {
            id: `${tIdx}-${pIdx}`,
            text: part,
            isWord: false,
            start: 0,
            end: 0,
          };
        }
        if (hasMainTokens && token.type === "adlib") {
          // Ad-libs pop on all at once at their relative onset position in the line
          const adlibOnset = Math.min(0.92, Math.max(0.15, accumulatedChars / totalChars));
          return {
            id: `${tIdx}-${pIdx}`,
            text: part,
            isWord: true,
            start: adlibOnset,
            end: 1,
          };
        }
        const start = accumulatedChars / totalChars;
        accumulatedChars += part.length;
        const end = accumulatedChars / totalChars;
        return {
          id: `${tIdx}-${pIdx}`,
          text: part,
          isWord: true,
          start,
          end,
        };
      });
      return {
        type: token.type,
        items,
      };
    });
  }, [cleanedText, tokens, words, enableAdlibs]);

  useLayoutEffect(() => {
    const el = rowElRef.current as (HTMLElement & { __lyricWords?: CachedLyricWord[] }) | null;
    if (el) {
      el.__lyricWords = undefined;
    }
  }, [wordTokens]);

  // An empty LRC line is a real instrumental beat, not junk.
  if (!cleanedText.trim()) {
    if (emptyStyle === "dots") {
      return (
        <div
          ref={attach}
          aria-hidden="true"
          className={cn(
            "flex items-center gap-1.5 py-1",
            alignment === "right" && "self-end justify-end",
            alignment === "center" && "self-center justify-center",
            alignment === "left" && "self-start justify-start",
          )}
          style={depthStyle ? { opacity: depthStyle.opacity } : undefined}
        >
          {[0, 1, 2].map((dot) => (
            <span
              key={dot}
              className={cn(
                "size-2 rounded-full bg-foreground/60",
                isActive && !reduceMotion && "animate-pulse",
              )}
              style={isActive ? { animationDelay: `${dot * 180}ms` } : undefined}
            />
          ))}
        </div>
      );
    }
    return (
      <p ref={attach} aria-hidden="true" className="opacity-60">
        <span aria-hidden="true">♪</span>
      </p>
    );
  }

  const tokenNodes = wordTokens.length > 0 ? (
    wordTokens.map((group, gIdx) => {
      const content = group.items.map((item) => {
        if (!item.isWord) {
          return <span key={item.id} className="whitespace-pre">{item.text}</span>;
        }

        let state: "sung" | "unsung" | "active" = "unsung";
        let wordSweepStyle: CSSProperties | undefined;

        if (sweep01 !== undefined && sweeps) {
          if (sweep01 >= item.end) {
            state = "sung";
            wordSweepStyle = { "--w-sweep": "100%" } as CSSProperties;
          } else if (sweep01 <= item.start) {
            state = "unsung";
            wordSweepStyle = { "--w-sweep": "0%" } as CSSProperties;
          } else {
            state = "active";
            const frac = (sweep01 - item.start) / Math.max(0.0001, item.end - item.start);
            wordSweepStyle = { "--w-sweep": `${(frac * 100).toFixed(1)}%` } as CSSProperties;
          }
        }

        return (
          <span
            key={item.id}
            className="lyric-word inline-block"
            data-start={item.start.toFixed(4)}
            data-end={item.end.toFixed(4)}
            data-tstart={item.tStart !== undefined ? item.tStart.toFixed(4) : undefined}
            data-tend={item.tEnd !== undefined ? item.tEnd.toFixed(4) : undefined}
            data-state={state}
            style={wordSweepStyle}
          >
            {item.text}
          </span>
        );
      });

      if (group.type === "adlib") {
        const isWholeLineAdlib = !tokens.some((t) => t.type === "main" && /\S/.test(t.text));

        const adlibContent = group.items.map((item) => {
          if (!item.isWord) {
            return <span key={item.id} className="whitespace-pre">{item.text}</span>;
          }
          const cleanText = cleanAdlibBrackets(item.text) || item.text;

          // When the line is active, ad-libs are 100% lit up all at once across all characters
          const state: "sung" | "unsung" = isActive ? "sung" : "unsung";
          const wordSweepStyle: CSSProperties = {
            "--w-sweep": isActive ? "100%" : "0%",
          } as CSSProperties;

          return (
            <span
              key={item.id}
              className="lyric-word inline-block"
              data-start={item.start.toFixed(4)}
              data-end={item.end.toFixed(4)}
              data-tstart={item.tStart !== undefined ? item.tStart.toFixed(4) : undefined}
              data-tend={item.tEnd !== undefined ? item.tEnd.toFixed(4) : undefined}
              data-state={state}
              data-adlib="true"
              style={wordSweepStyle}
            >
              {cleanText}
            </span>
          );
        });

        return (
          <span
            key={gIdx}
            className={cn(
              !isWholeLineAdlib && ADLIB_TOKEN_CLASS[size],
              !isWholeLineAdlib && isActive && "text-white/95 opacity-90 font-semibold",
              isWholeLineAdlib && "inline",
            )}
          >
            {adlibContent}
          </span>
        );
      }
      return <span key={gIdx}>{content}</span>;
    })
  ) : (
    <span aria-hidden="true">♪</span>
  );

  const translationNode = translation ? (
    <span className="mt-1 block text-[0.62em] font-medium leading-snug text-muted-foreground">
      {translation}
    </span>
  ) : null;

  if (size === "fullscreen") {
    const activeFilter = isActive ? "blur(0px)" : (depthStyle?.filter && depthStyle.filter !== "none" ? depthStyle.filter : "blur(0px)");
    const activeOpacity = isActive ? 1 : (depthStyle?.opacity ?? 0.55);
    return (
      <motion.button
        ref={attach}
        type="button"
        dir={isArabic ? "rtl" : "ltr"}
        tabIndex={tabbable ? 0 : -1}
        aria-current={isActive ? "true" : undefined}
        onFocus={() => onFocusLine?.(index)}
        initial={false}
        animate={{
          scale: reduceMotion ? 1 : (isActive ? 1.035 : 0.985),
          opacity: activeOpacity,
          filter: reduceMotion ? "blur(0px)" : activeFilter,
        }}
        whileHover={!isActive && !reduceMotion ? { opacity: 0.95, scale: 1, filter: "blur(0px)" } : undefined}
        transition={reduceMotion ? { duration: 0 } : LYRIC_LINE_SPRING}
        className={cn(
          "group relative text-pretty font-bold leading-[1.16] tracking-[-0.035em] max-w-full synced-line lyrics-lyricsContent-lyric will-change-[transform,opacity,filter]",
          alignClass,
          isArabic && "font-arabic tracking-normal font-black leading-snug",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
          isActive && "is-active lyrics-lyricsContent-active",
          sweeps ? "lyric-sweep font-black" : "text-foreground font-semibold",
          adlibLine && !isActive && "italic",
        )}
        style={sweepStyle}
        onClick={(e) => {
          e.stopPropagation();
          if (e.shiftKey && onSyncLine) {
            onSyncLine(index);
          } else {
            onSeek?.(index);
          }
        }}
        title="Click to jump to line (Shift+Click to sync to current playback time)"
      >
        {tokenNodes}
        {translationNode}
      </motion.button>
    );
  }

  if (size === "song") {
    return (
      <motion.button
        ref={attach}
        type="button"
        dir={isArabic ? "rtl" : "ltr"}
        initial={false}
        animate={
          reduceMotion
            ? { scale: 1, opacity: isActive ? 1 : 0.6, filter: "blur(0px)" }
            : {
                scale: isActive ? 1.04 : 0.96,
                opacity: isActive ? 1 : (adlibLine ? 0.32 : 0.42),
                filter: isActive ? "blur(0px)" : "blur(1.2px)",
              }
        }
        whileHover={!isActive && !reduceMotion ? { opacity: 0.9, scale: 1.01, filter: "blur(0px)" } : undefined}
        transition={reduceMotion ? { duration: 0 } : LYRIC_LINE_SPRING}
        onClick={(e) => {
          e.stopPropagation();
          if (e.shiftKey && onSyncLine) {
            onSyncLine(index);
          } else {
            onSeek?.(index);
          }
        }}
        title="Click to jump to line (Shift+Click to sync to current playback time)"
        style={sweepStyle}
        className={cn(
          "cursor-pointer font-bold leading-snug tracking-tight select-text text-2xl sm:text-3xl lg:text-[34px] origin-center max-w-[92%] mx-auto block will-change-[transform,opacity,filter]",
          isArabic && "font-arabic tracking-normal font-black leading-snug",
          isActive && "lyric-sweep text-white [text-shadow:0_0_12px_rgba(255,255,255,0.4)]",
          isActive && adlibLine && "italic",
          !isActive && !adlibLine && "text-white",
          !isActive && adlibLine && "text-white italic font-medium",
        )}
      >
        {tokenNodes}
      </motion.button>
    );
  }

  if (size === "preview") {
    const rowClass = cn(
      "transition-all duration-300 leading-normal select-text w-full will-change-[transform,opacity,filter] preview-lyric-row",
      isArabic
        ? "font-arabic tracking-normal font-bold text-right origin-right"
        : "text-left origin-left",
      isActive && !adlibLine && cn(
        "is-active lyrics-lyricsContent-active font-bold text-sm sm:text-base text-foreground scale-[1.02]",
        isArabic ? "origin-right" : "origin-left",
      ),
      isActive && adlibLine && cn(
        "text-foreground text-xs sm:text-sm italic font-bold scale-[1.01]",
        isArabic ? "origin-right" : "origin-left",
      ),
      !isActive && !adlibLine && "text-muted-foreground/75 font-semibold text-xs sm:text-sm hover:text-foreground hover:!filter-none hover:!scale-100 transition-all",
      !isActive && adlibLine && "text-muted-foreground/50 text-[11px] sm:text-xs italic font-semibold hover:text-foreground hover:!filter-none transition-all",
      sweeps && "lyric-sweep font-bold",
      className,
    );
    const previewStyle: CSSProperties = {
      ...(sweepStyle ?? {}),
      opacity: isActive ? 1 : depthStyle?.opacity,
      filter: isActive ? "none" : depthStyle?.filter,
      transform: isActive ? "scale(1.03) translateZ(0)" : depthStyle?.transform,
    };
    if (onSeek) {
      return (
        <button
          ref={attach}
          type="button"
          dir={isArabic ? "rtl" : "ltr"}
          onClick={(e) => {
            e.stopPropagation();
            onSeek(index);
          }}
          style={previewStyle}
          className={cn(rowClass, "cursor-pointer block focus-visible:outline-none")}
        >
          {tokenNodes}
        </button>
      );
    }
    return (
      <p ref={attach} dir={isArabic ? "rtl" : "ltr"} style={previewStyle} className={rowClass}>
        {tokenNodes}
      </p>
    );
  }

  // mini
  return (
    <p
      ref={attach}
      data-line-index={index}
      onClick={() => onSeek?.(index)}
      className={cn(
        "cursor-pointer rounded-lg px-2 py-1 text-sm font-semibold transition-all duration-300",
        isActive && !adlibLine && "scale-105 font-bold text-white [text-shadow:0_0_12px_rgba(255,255,255,0.7)]",
        isActive && adlibLine && "scale-105 font-bold italic text-white",
        !isActive && !adlibLine && "text-muted-foreground/45 hover:text-white/80",
        !isActive && adlibLine && "text-[13px] font-medium italic text-white/35",
      )}
    >
      {tokenNodes}
    </p>
  );
}, areLyricLinePropsEqual);
