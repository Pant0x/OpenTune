import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { LyricLine, Lyrics } from "../../../datasource/types";
import type { DuetAlignment } from "../../pages/lyricsTiming";
import { cleanAdlibBrackets, isRtlText, parseLyricTokens, unmaskProfanity } from "../../pages/lyricsTiming";
import { computeEffectiveRates, getAudioEffectsState } from "../../settings/audioEffects";
import { isMobileDevice } from "../../platform";

const getCanvasDpr = () => {
  const raw = window.devicePixelRatio || 1;
  return isMobileDevice ? Math.min(raw, 1.5) : raw;
};

// =============================================================================
// LINER 1:1 CANVAS LYRICS ENGINE
// Replicated directly from Liner's renderer constants, cubic-bezier curves,
// sub-pixel bitmap cache, live split-canvas glow sweep, staggered scroll glide,
// oscillating wave music-note interlude, and top/bottom alpha + backdrop fog.
// =============================================================================

interface LinerToken {
  text: string;
  startMs: number;
  durationMs: number;
  background: boolean;
  space: boolean;
}

interface LinerLine {
  index: number;
  startMs: number;
  durationMs: number;
  endMs: number;
  nextStartMs: number;
  align: "start" | "center" | "end";
  rtl: boolean;
  instrumental: boolean;
  tokens: LinerToken[];
  subtitle: string | null;
}

interface PositionedToken {
  token: LinerToken;
  x: number;
  baseline: number;
  width: number;
}

interface SubtitleLine {
  text: string;
  x: number;
  baseline: number;
}

interface LineLayout {
  line: LinerLine;
  top: number;
  height: number;
  tokens: PositionedToken[];
  subtitle: SubtitleLine[];
}

interface DrawGlyphResult {
  opacity: number;
  solid: number;
  clear: number;
  glowRem: number;
}

interface InstrumentalWaveResult {
  opacity: number;
  shift: number;
  height: number;
  phaseMs: number;
}

interface Typography {
  family: string;
  size: number;
  weight: number;
  lineHeight: number;
  paddingY: number;
  paddingX: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const ax = 3 * x1 - 3 * x2 + 1;
  const bx = 3 * x2 - 6 * x1;
  const cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1;
  const by = 3 * y2 - 6 * y1;
  const cy = 3 * y1;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const solveT = (x: number) => {
    let t = x;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(t) - x;
      const d = slopeX(t);
      if (Math.abs(err) < 1e-5 || Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    if (t >= 0 && t <= 1 && Math.abs(sampleX(t) - x) < 1e-4) return t;
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 20; i++) {
      if (sampleX(t) < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };
  return (x: number) => {
    const t = clamp01(x);
    return t === 0 || t === 1 ? t : sampleY(solveT(t));
  };
}

// Liner exact easing curves
const EASE_GLIDE = cubicBezier(0.86, 0, 0.2, 1);
const EASE_OUT_EXPO = cubicBezier(0.22, 1, 0.36, 1);
const EASE_STANDARD = cubicBezier(0.25, 0.1, 0.25, 1);
const EASE_IN_QUAD = cubicBezier(0.42, 0, 1, 1);
const EASE_SINE_IO = cubicBezier(0.42, 0, 0.58, 1);

// Liner instrumental music-note wave constants
const NOTE_SVG_PATH =
  "M10 21q-1.65 0-2.825-1.175T6 17t1.175-2.825T10 13q.575 0 1.063.138t.937.412V4q0-.425.288-.712T13 3h4q.425 0 .713.288T18 4v2q0 .425-.288.713T17 7h-3v10q0 1.65-1.175 2.825T10 21";
const NOTE_BASE_Y = 4;
const NOTE_WAVE_Y = 3;
const NOTE_PERIOD_MS = 1250;
const NOTE_CURVES: Array<[number, number, number]> = [
  [1, 5, -1],
  [10, 14, 1],
  [18, 22, -1],
  [26, 30, 1],
];
let cachedNotePath: Path2D | null = null;
function getNotePath(): Path2D {
  return (cachedNotePath ??= new Path2D(NOTE_SVG_PATH));
}

function noteWaveFactor(phaseMs: number): number {
  const t = EASE_SINE_IO(((phaseMs % NOTE_PERIOD_MS) + NOTE_PERIOD_MS) % NOTE_PERIOD_MS / NOTE_PERIOD_MS);
  return 1 - 2 * (t < 0.5 ? t * 2 : 2 - t * 2);
}

function makeNoteWaveClipPath(state: InstrumentalWaveResult): Path2D {
  const shiftY = state.shift * 24;
  const waveAmp = noteWaveFactor(state.phaseMs);
  const yAt = (v: number) => NOTE_BASE_Y + (v - NOTE_BASE_Y) * state.height + shiftY;
  const p = new Path2D();
  p.moveTo(-4, yAt(NOTE_WAVE_Y));
  for (const [cx, x, sign] of NOTE_CURVES) {
    p.quadraticCurveTo(cx, yAt(NOTE_WAVE_Y + sign * waveAmp), x, yAt(NOTE_WAVE_Y));
  }
  p.lineTo(30, 30 + shiftY);
  p.lineTo(-4, 30 + shiftY);
  p.closePath();
  p.rect(-4, 3.9 + shiftY, 34, 30);
  return p;
}

// Liner sweep + decay constants
const FADE_AFTER_END_MS = 500;
const END_PAD_MS = 50;
const RESET_HYSTERESIS_MS = 200;
const LEAD_IN_RATIO = 0.1;
const SWEEP_SPAN_RATIO = 1.6;
const SWEEP_START_OFFSET = -0.2;
const SOLID_DONE = 1.4;
const SWEEP_FEATHER = 0.1;
const INSTANT_FADE_MS = 330;
const PREWARM_MS = 2000;
const GLOW_MIN_DURATION_MS = 1500;
const GLOW_SPAN_MULT = 1.2;
const GLOW_MIN_DECAY_MS = 1200;
const GLOW_MAX_REM = 0.8;

const lineFadeStarts = new WeakMap<LinerLine, number>();

function lineReleaseMs(line: LinerLine): number {
  return Math.max(line.nextStartMs, line.endMs + END_PAD_MS);
}

function elapsedSinceRelease(line: LinerLine, timeMs: number, frameNow: number): number | null {
  const release = lineReleaseMs(line);
  if (timeMs < release) {
    if (timeMs < release - RESET_HYSTERESIS_MS) lineFadeStarts.delete(line);
    return null;
  }
  const since = timeMs - release;
  const anchor = lineFadeStarts.get(line) ?? frameNow - since;
  lineFadeStarts.set(line, anchor);
  return Math.max(since, frameNow - anchor);
}

function lineFadeOpacity(line: LinerLine, timeMs: number, frameNow: number): number {
  const elapsed = elapsedSinceRelease(line, timeMs, frameNow);
  if (elapsed === null) return 1;
  return 1 - EASE_STANDARD(clamp01(elapsed / FADE_AFTER_END_MS));
}

function isLineFadingOut(line: LinerLine, timeMs: number, frameNow: number): boolean {
  const elapsed = elapsedSinceRelease(line, timeMs, frameNow);
  return elapsed !== null && elapsed < 550;
}

function isLineInActiveWindow(line: LinerLine, timeMs: number): boolean {
  return timeMs + PREWARM_MS >= line.startMs && timeMs < lineReleaseMs(line);
}

function tokenGlowRem(token: LinerToken, elapsedMs: number): number {
  if (token.durationMs <= GLOW_MIN_DURATION_MS) return 0;
  const span = Math.max(token.durationMs * GLOW_SPAN_MULT, GLOW_MIN_DECAY_MS);
  return elapsedMs >= span ? 0 : GLOW_MAX_REM * (1 - EASE_STANDARD(elapsedMs / span));
}

function evalTokenDrawState(
  token: LinerToken,
  line: LinerLine,
  timeMs: number,
  frameNow: number,
): DrawGlyphResult | null {
  const release = lineReleaseMs(line);
  if (timeMs < token.startMs || token.startMs > release) return null;
  const elapsed = timeMs - token.startMs;
  if (timeMs >= release) {
    const op = lineFadeOpacity(line, timeMs, frameNow);
    return op <= 0 ? null : { opacity: op, solid: SOLID_DONE, clear: SOLID_DONE, glowRem: 0 };
  }
  if (token.durationMs <= 0) {
    return {
      opacity: EASE_STANDARD(clamp01(elapsed / INSTANT_FADE_MS)),
      solid: SOLID_DONE,
      clear: SOLID_DONE,
      glowRem: 0,
    };
  }
  const span = token.durationMs * SWEEP_SPAN_RATIO;
  const solid = SWEEP_START_OFFSET + 1.6 * Math.min(elapsed + token.durationMs * LEAD_IN_RATIO, span) / span;
  return {
    opacity: 1,
    solid,
    clear: solid + SWEEP_FEATHER,
    glowRem: tokenGlowRem(token, elapsed),
  };
}

function tokenActiveWindowMs(token: LinerToken): number {
  if (token.durationMs <= 0) return INSTANT_FADE_MS;
  const span = token.durationMs * SWEEP_SPAN_RATIO;
  return token.durationMs <= GLOW_MIN_DURATION_MS
    ? span
    : Math.max(span, token.durationMs * GLOW_SPAN_MULT, GLOW_MIN_DECAY_MS);
}

function isLineAnimating(line: LinerLine, timeMs: number, frameNow: number): boolean {
  const fading = isLineFadingOut(line, timeMs, frameNow);
  if (timeMs >= lineReleaseMs(line)) return fading;
  if (!isLineInActiveWindow(line, timeMs)) return false;
  if (line.instrumental) return true;
  return line.tokens.some(
    (tok) => !tok.space && timeMs >= tok.startMs - 50 && timeMs <= tok.startMs + tokenActiveWindowMs(tok) + 50,
  );
}

function evalInstrumentalState(line: LinerLine, timeMs: number, frameNow: number): InstrumentalWaveResult | null {
  const elapsed = timeMs - line.startMs;
  const dur = Math.max(line.durationMs, 1);
  if (timeMs >= lineReleaseMs(line)) {
    const op = lineFadeOpacity(line, timeMs, frameNow);
    return op <= 0 ? null : { opacity: op, shift: 0, height: 1.2, phaseMs: 0 };
  }
  if (!isLineInActiveWindow(line, timeMs)) return null;
  const prog = clamp01(elapsed / dur);
  return {
    opacity: elapsed < 0 ? 1 : EASE_STANDARD(clamp01(elapsed / 150)),
    shift: 0.78 - 0.82 * prog,
    height: 1.2 - 1.1999 * EASE_IN_QUAD(prog),
    phaseMs: elapsed,
  };
}

// Offscreen scratch canvas for gradient-masked glow composition
let glowCanvas: HTMLCanvasElement | null = null;
let glowCtx: CanvasRenderingContext2D | null = null;
function getGlowCtx(w: number, h: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (!glowCanvas) {
    glowCanvas = document.createElement("canvas");
    glowCtx = glowCanvas.getContext("2d");
  }
  if (!glowCtx) return null;
  if (glowCanvas.width < w) glowCanvas.width = w;
  if (glowCanvas.height < h) glowCanvas.height = h;
  return glowCtx;
}

let noteCanvas: HTMLCanvasElement | null = null;
function getNoteMaskCtx(sizePx: number): CanvasRenderingContext2D | null {
  noteCanvas ??= document.createElement("canvas");
  if (noteCanvas.width !== sizePx || noteCanvas.height !== sizePx) {
    noteCanvas.width = sizePx;
    noteCanvas.height = sizePx;
  }
  const ctx = noteCanvas.getContext("2d");
  ctx?.setTransform(1, 0, 0, 1, 0, 0);
  ctx?.clearRect(0, 0, sizePx, sizePx);
  return ctx;
}

function whiteAlpha(a: number): string {
  return `rgba(255, 255, 255, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

function makeSweepFillStyle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  rtl: boolean,
  draw: DrawGlyphResult,
): string | CanvasGradient {
  if (draw.solid >= 1) return whiteAlpha(draw.opacity);
  const safeW = Math.max(1, width);
  const startX = rtl ? x + safeW : x;
  const endX = rtl ? x : x + safeW;
  const grad = ctx.createLinearGradient(startX, y, endX, y);
  const solidStop = draw.solid;
  const clearStop = draw.clear + 1 / safeW;
  const alphaAt = (pos: number) =>
    draw.opacity * Math.max(0, Math.min(1, (clearStop - pos) / Math.max(1e-6, clearStop - solidStop)));
  grad.addColorStop(0, whiteAlpha(alphaAt(0)));
  if (solidStop > 0 && solidStop < 1) grad.addColorStop(solidStop, whiteAlpha(alphaAt(solidStop)));
  if (clearStop > 0 && clearStop < 1) grad.addColorStop(clearStop, whiteAlpha(0));
  grad.addColorStop(1, whiteAlpha(alphaAt(1)));
  return grad;
}

function drawGlowingGradientToken(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  rtl: boolean,
  tok: PositionedToken,
  draw: DrawGlyphResult,
  baselineY: number,
  blurPx: number,
): boolean {
  const padX = 16;
  const padTop = 48;
  const padBottom = 24;
  const ox = Math.floor((tok.x - padX) * dpr) / dpr;
  const oy = Math.round((baselineY - padTop) * dpr) / dpr;
  const relX = tok.x - ox;
  const relY = baselineY - oy;
  const cw = relX + Math.max(1, tok.width) + padX;
  const ch = relY + padBottom;
  const pw = Math.max(1, Math.ceil(cw * dpr));
  const ph = Math.max(1, Math.ceil(ch * dpr));
  const scratch = getGlowCtx(pw, ph);
  if (!scratch || !glowCanvas) return false;
  scratch.setTransform(dpr, 0, 0, dpr, 0, 0);
  scratch.clearRect(0, 0, pw / dpr, ph / dpr);
  scratch.font = ctx.font;
  scratch.direction = ctx.direction;
  scratch.textAlign = "left";
  scratch.textBaseline = "alphabetic";
  scratch.fillStyle = makeSweepFillStyle(scratch, relX, relY, tok.width, rtl, draw);
  scratch.fillText(tok.token.text, relX, relY);
  ctx.save();
  ctx.shadowColor = whiteAlpha(1);
  if (blurPx >= 1) {
    ctx.shadowBlur = blurPx;
  }
  ctx.drawImage(glowCanvas, 0, 0, pw, ph, ox, oy, pw / dpr, ph / dpr);
  ctx.restore();
  return true;
}

function drawToken(
  ctx: CanvasRenderingContext2D,
  top: number,
  rtl: boolean,
  baseAlpha: number,
  remPx: number,
  dpr: number,
  posTok: PositionedToken,
  draw: DrawGlyphResult | null,
): void {
  const y = Math.round((top + posTok.baseline) * dpr) / dpr;
  const text = posTok.token.text;
  ctx.fillStyle = whiteAlpha(baseAlpha);
  ctx.fillText(text, posTok.x, y);
  if (!draw || draw.opacity <= 0 || draw.clear <= 0) return;

  if (!isMobileDevice && draw.glowRem >= 0.04) {
    const blur = Math.min(24, draw.glowRem * remPx * dpr);
    if (draw.solid < 1 && drawGlowingGradientToken(ctx, dpr, rtl, posTok, draw, y, blur)) return;
    ctx.save();
    ctx.fillStyle = makeSweepFillStyle(ctx, posTok.x, y, posTok.width, rtl, draw);
    if (blur >= 1) {
      ctx.shadowColor = whiteAlpha(1);
      ctx.shadowBlur = blur;
    }
    ctx.fillText(text, posTok.x, y);
    ctx.restore();
  } else {
    ctx.fillStyle = makeSweepFillStyle(ctx, posTok.x, y, posTok.width, rtl, draw);
    ctx.fillText(text, posTok.x, y);
  }
}

function drawInstrumentalLine(
  ctx: CanvasRenderingContext2D,
  layout: LineLayout,
  top: number,
  timeMs: number,
  typo: Typography,
  frameLeft: number,
  frameWidth: number,
  dpr: number,
  frameNow: number,
): void {
  const size = typo.size;
  const scale = size / 24;
  const boxW = (size * 4) / 3;
  const offsetX = (boxW - size) / 2;
  const x =
    layout.line.align === "end"
      ? frameLeft + frameWidth + size / 3 - boxW + offsetX
      : layout.line.align === "center"
        ? frameLeft + (frameWidth - size) / 2 + offsetX
        : frameLeft - size / 3 + offsetX;
  const y = top + typo.paddingY;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = whiteAlpha(0.3);
  ctx.fill(getNotePath());
  ctx.restore();

  const wave = evalInstrumentalState(layout.line, timeMs, frameNow);
  if (!wave) return;
  const pad = 15 * scale;
  const maskCtx = getNoteMaskCtx(Math.ceil((size + pad * 2) * dpr));
  if (maskCtx && noteCanvas) {
    maskCtx.save();
    maskCtx.scale(dpr, dpr);
    maskCtx.translate(pad, pad);
    maskCtx.scale(scale, scale);
    maskCtx.clip(makeNoteWaveClipPath(wave));
    maskCtx.fillStyle = whiteAlpha(1);
    maskCtx.fill(getNotePath());
    maskCtx.restore();

    ctx.save();
    ctx.globalAlpha = wave.opacity;
    ctx.shadowColor = whiteAlpha(0.6);
    ctx.shadowBlur = 5 * scale * 2 * dpr;
    ctx.drawImage(noteCanvas, x - pad, y - pad, size + pad * 2, size + pad * 2);
    ctx.restore();
  }
}

function mainFont(t: Typography): string {
  return `${t.weight} ${t.size}px ${t.family}`;
}

function bgFont(t: Typography): string {
  return `500 ${t.size * 0.75}px ${t.family}`;
}

function subFont(t: Typography): string {
  return `${t.weight} ${t.size * 0.8}px ${t.family}`;
}

function tokenizeLineTextFallback(text: string, startMs: number): LinerToken[] {
  const parts = text.match(/\s+|\S+/gu) ?? [];
  let idx = 0;
  return parts.map((part) => {
    if (/^\s+$/u.test(part)) {
      return { text: part, startMs: 0, durationMs: 0, background: false, space: true };
    }
    const t: LinerToken = {
      text: part,
      startMs: startMs + idx * 50,
      durationMs: 0,
      background: false,
      space: false,
    };
    idx += 1;
    return t;
  });
}

function buildLinerLines(
  lines: LyricLine[],
  duetAlignments?: DuetAlignment[],
  translations?: string[] | null,
  enableAdlibs = true,
): LinerLine[] {
  const out: LinerLine[] = [];

  lines.forEach((line, i) => {
    const startMs = Math.round((line.startTimeSec ?? 0) * 1000);
    const nextStartMs =
      lines[i + 1]?.startTimeSec !== undefined ? Math.round(lines[i + 1]!.startTimeSec! * 1000) : Infinity;
    const rawEndMs =
      line.endTimeSec !== undefined
        ? Math.round(line.endTimeSec * 1000)
        : Number.isFinite(nextStartMs)
          ? nextStartMs
          : startMs + 3000;
    const endMs = Math.max(startMs, rawEndMs);
    const cleaned = unmaskProfanity(line.text ?? "").trim();
    const isEmptyInstrumental = cleaned === "" || cleaned === "♪";
    const rtl = isRtlText(cleaned);
    const alignRaw = duetAlignments?.[i];
    const align: "start" | "center" | "end" =
      alignRaw === "right" ? "end" : alignRaw === "center" ? "center" : "start";

    let tokens: LinerToken[] = [];
    if (!isEmptyInstrumental) {
      if (line.words && line.words.length > 0) {
        const hasMain = line.words.some((w) => !w.isAdlib);
        for (let wIdx = 0; wIdx < line.words.length; wIdx++) {
          const w = line.words[wIdx]!;
          const isBg = Boolean(w.isAdlib && enableAdlibs && hasMain);
          const safeWord = unmaskProfanity(isBg ? cleanAdlibBrackets(w.text) || w.text : w.text);
          const wStartMs = Math.round(w.startTimeSec * 1000);
          const wDurMs = Math.max(0, Math.round((w.endTimeSec - w.startTimeSec) * 1000));
          const subParts = safeWord.match(/\s+|\S+/gu) ?? [];
          const nonSpaceLen = subParts.reduce((s, p) => (/^\s+$/u.test(p) ? s : s + p.length), 0);
          let charOff = 0;
          for (const sub of subParts) {
            if (/^\s+$/u.test(sub)) {
              tokens.push({ text: sub, startMs: 0, durationMs: 0, background: isBg, space: true });
            } else {
              const sMs = nonSpaceLen > 0 ? wStartMs + Math.round((wDurMs * charOff) / nonSpaceLen) : wStartMs;
              charOff += sub.length;
              const eMs = nonSpaceLen > 0 ? wStartMs + Math.round((wDurMs * charOff) / nonSpaceLen) : wStartMs + wDurMs;
              tokens.push({
                text: sub,
                startMs: sMs,
                durationMs: Math.max(0, eMs - sMs),
                background: isBg,
                space: false,
              });
            }
          }
          // Preserve single space between adjacent word objects unless this word ends with space or next begins with space or is sub-word syllable
          const nextW = line.words[wIdx + 1];
          if (
            nextW &&
            safeWord &&
            !/\s$/u.test(safeWord) &&
            !/^\s/u.test(nextW.text) &&
            !isBg &&
            Boolean(nextW.isAdlib) === isBg
          ) {
            // Only insert implicit space when the TTML didn't join syllables manually (OpenTune parseTtmlLyrics puts spaces in words or word spans)
          }
        }
      } else if (enableAdlibs) {
        const parsedTokens = parseLyricTokens(cleaned);
        const hasMain = parsedTokens.some((t) => t.type === "main" && /\S/.test(t.text));
        let wordOffset = 0;
        for (const seg of parsedTokens) {
          const isBg = seg.type === "adlib" && hasMain;
          const textVal = isBg ? cleanAdlibBrackets(seg.text) || seg.text : seg.text;
          const subParts = textVal.match(/\s+|\S+/gu) ?? [];
          for (const part of subParts) {
            if (/^\s+$/u.test(part)) {
              tokens.push({ text: part, startMs: 0, durationMs: 0, background: isBg, space: true });
            } else {
              tokens.push({
                text: part,
                startMs: startMs + wordOffset * 50,
                durationMs: 0,
                background: isBg,
                space: false,
              });
              wordOffset += 1;
            }
          }
        }
      } else {
        tokens = tokenizeLineTextFallback(cleaned, startMs);
      }
    }

    out.push({
      index: i,
      startMs,
      durationMs: Math.max(0, endMs - startMs),
      endMs,
      nextStartMs,
      align,
      rtl,
      instrumental: isEmptyInstrumental,
      tokens,
      subtitle: translations?.[i]?.trim() || null,
    });
  });

  // Insert an instrumental pulsing wave note ONLY if song intro before first vocal exceeds 3.0s
  if (out.length > 0 && !out[0]!.instrumental && out[0]!.startMs >= 3000) {
    out.unshift({
      index: -1,
      startMs: 0,
      durationMs: out[0]!.startMs,
      endMs: out[0]!.startMs,
      nextStartMs: out[0]!.startMs,
      align: "start",
      rtl: false,
      instrumental: true,
      tokens: [],
      subtitle: null,
    });
  }

  return out;
}

class FontMeasure {
  private widths = new Map<string, number>();
  private metrics = new Map<string, TextMetrics>();
  constructor(private ctx: CanvasRenderingContext2D) {}

  private hg(font: string): TextMetrics {
    let m = this.metrics.get(font);
    if (!m) {
      this.ctx.font = font;
      m = this.ctx.measureText("Hg");
      this.metrics.set(font, m);
    }
    return m;
  }

  width(font: string, text: string): number {
    const key = `${font}\0${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.ctx.font = font;
      w = this.ctx.measureText(text).width;
      this.widths.set(key, w);
    }
    return w;
  }

  ascent(font: string): number {
    return this.hg(font).fontBoundingBoxAscent || 24;
  }

  descent(font: string): number {
    return this.hg(font).fontBoundingBoxDescent || 6;
  }
}

function alignX(align: "start" | "center" | "end", lineWidth: number, containerWidth: number): number {
  if (align === "start") return 0;
  if (lineWidth > containerWidth) return (containerWidth - lineWidth) / 2;
  if (align === "end") return containerWidth - lineWidth;
  return (containerWidth - lineWidth) / 2;
}

function groupNonSpaceTokens(tokens: LinerToken[]) {
  const runs: Array<{ background: boolean; tokens: LinerToken[] } | LinerToken> = [];
  let current: { background: boolean; tokens: LinerToken[] } | null = null;
  for (const tok of tokens) {
    if (tok.space) {
      current = null;
      runs.push(tok);
    } else {
      if (!current || current.background !== tok.background) {
        current = { background: tok.background, tokens: [] };
        runs.push(current);
      }
      current.tokens.push(tok);
    }
  }
  return runs;
}

function layoutTokens(
  line: LinerLine,
  tokens: LinerToken[],
  font: string,
  measure: FontMeasure,
  frameLeft: number,
  frameWidth: number,
  baselineForRow: (row: number) => number,
): { tokens: PositionedToken[]; rows: number } {
  const clusters: Array<{ width: number; inkWidth: number; breakAfter: boolean; tokens: LinerToken[] }> = [];
  let pendingSpace = "";
  for (const run of groupNonSpaceTokens(tokens)) {
    if ("text" in run) {
      pendingSpace += run.text;
      continue;
    }
    if (clusters.length > 0 && pendingSpace) {
      clusters.push({
        width: measure.width(font, " "),
        inkWidth: 0,
        breakAfter: true,
        tokens: [],
      });
    }
    pendingSpace = "";
    const w = run.tokens.reduce((sum, t) => sum + measure.width(font, t.text), 0);
    clusters.push({ width: w, inkWidth: w, breakAfter: false, tokens: run.tokens });
  }

  const phrases: number[][] = [];
  let cur: number[] = [];
  clusters.forEach((c, idx) => {
    cur.push(idx);
    if (c.breakAfter) {
      phrases.push(cur);
      cur = [];
    }
  });
  if (cur.length > 0) phrases.push(cur);

  const phraseWidth = (indices: number[]) =>
    indices.reduce((sum, i, pos) => sum + (pos === indices.length - 1 ? clusters[i]!.inkWidth : clusters[i]!.width), 0);

  const placed: Array<{ index: number; row: number; x: number }> = [];
  let row = 0;
  let x = 0;
  for (const phrase of phrases) {
    if (x > 0 && x + phraseWidth(phrase) > frameWidth) {
      row += 1;
      x = 0;
    }
    for (const idx of phrase) {
      const cl = clusters[idx]!;
      if (x > 0 && x + cl.inkWidth > frameWidth) {
        row += 1;
        x = 0;
      }
      placed.push({ index: idx, row, x });
      x += cl.width;
    }
  }

  const rowWidths: number[] = [];
  for (const item of placed) {
    const right = item.x + clusters[item.index]!.inkWidth;
    rowWidths[item.row] = Math.max(rowWidths[item.row] ?? 0, right);
  }

  const effAlign: "start" | "center" | "end" = line.rtl && line.align === "start" ? "end" : line.align;
  const out: PositionedToken[] = [];
  for (const item of placed) {
    const cl = clusters[item.index]!;
    const rw = rowWidths[item.row] ?? 0;
    const rowX = frameLeft + alignX(effAlign, rw, frameWidth);
    let cursor = item.x;
    for (const tok of cl.tokens) {
      const w = measure.width(font, tok.text);
      const tx = line.rtl ? rw - cursor - w : cursor;
      out.push({ token: tok, x: rowX + tx, baseline: baselineForRow(item.row), width: w });
      cursor += w;
    }
  }
  return { tokens: out, rows: rowWidths.length || (placed.length > 0 ? 1 : 0) };
}

function layoutSubtitle(
  line: LinerLine,
  measure: FontMeasure,
  typo: Typography,
  frameLeft: number,
  frameWidth: number,
  startY: number,
): { items: SubtitleLine[]; rows: number } {
  if (!line.subtitle) return { items: [], rows: 0 };
  const font = subFont(typo);
  const parts = line.subtitle.match(/\S+\s*/g) ?? [];
  const pieces = parts.map((p) => ({
    text: p,
    width: measure.width(font, p),
    inkWidth: measure.width(font, p.trimEnd()),
  }));

  const placed: Array<{ index: number; row: number; x: number }> = [];
  let row = 0;
  let x = 0;
  pieces.forEach((p, idx) => {
    if (x > 0 && x + p.inkWidth > frameWidth) {
      row += 1;
      x = 0;
    }
    placed.push({ index: idx, row, x });
    x += p.width;
  });

  const rowWidths: number[] = [];
  for (const item of placed) {
    const right = item.x + pieces[item.index]!.inkWidth;
    rowWidths[item.row] = Math.max(rowWidths[item.row] ?? 0, right);
  }

  const effAlign: "start" | "center" | "end" = line.rtl && line.align === "start" ? "end" : line.align;
  const subRowH = typo.size * 0.8 * 1.3;
  return {
    items: placed.map((item) => {
      const p = pieces[item.index]!;
      const rw = rowWidths[item.row] ?? 0;
      const drawX = item.x;
      const rx = line.rtl ? rw - drawX - p.inkWidth : drawX;
      return {
        text: p.text.trimEnd(),
        x: frameLeft + alignX(effAlign, rw, frameWidth) + rx,
        baseline: startY + item.row * subRowH + subRowH * 0.78,
      };
    }),
    rows: rowWidths.length,
  };
}

class ScrollMotion {
  position = 0;
  max = 0;
  glides: Array<{ delta: number; startedAt: number; anchor: number }> = [];
  wheelTarget: number | null = null;

  setMax(nextMax: number) {
    this.max = Math.max(0, nextMax);
    this.position = this.clamp(this.position);
    if (this.wheelTarget !== null) this.wheelTarget = this.clamp(this.wheelTarget);
  }

  jumpTo(y: number) {
    this.position = this.clamp(y);
    this.glides = [];
    this.wheelTarget = null;
  }

  glideTo(y: number, anchor: number, now: number) {
    const target = this.clamp(y);
    this.wheelTarget = null;
    const delta = target - this.position;
    if (Math.abs(delta) > 2) {
      this.glides.push({ delta, startedAt: now, anchor });
    }
    this.position = target;
  }

  wheel(dy: number) {
    this.wheelTarget = this.clamp((this.wheelTarget ?? this.position) + dy);
  }

  isWheelMoving(): boolean {
    return this.wheelTarget !== null && Math.abs(this.wheelTarget - this.position) >= 0.5;
  }

  step(now: number, dtMs: number) {
    this.glides = this.glides.filter((g) => now - g.startedAt < 1900);
    if (this.wheelTarget === null) return;
    const diff = this.wheelTarget - this.position;
    if (Math.abs(diff) < 0.5) {
      this.position = this.wheelTarget;
      return;
    }
    this.position += diff * (1 - Math.exp(-dtMs / 70));
  }

  offsetFor(lineIdx: number, now: number): number {
    let offset = 0;
    for (const g of this.glides) {
      const dist = Math.abs(lineIdx - g.anchor);
      const dur =
        (lineIdx - g.anchor < 0 && g.delta >= 0) || (lineIdx - g.anchor > 0 && g.delta < 0)
          ? 750 + Math.min(dist, 6) * 20
          : 750 + Math.log(dist + 2) * 80 + (dist + 1) * 20;
      const prog = clamp01((now - g.startedAt) / dur);
      offset += g.delta * (1 - EASE_GLIDE(prog));
    }
    return offset;
  }

  isMoving(): boolean {
    return this.glides.length > 0 || this.isWheelMoving();
  }

  atTop(): boolean {
    return this.position <= 4;
  }

  atBottom(): boolean {
    return this.max - this.position <= 4;
  }

  private clamp(y: number): number {
    return Math.min(this.max, Math.max(0, y));
  }
}

class BitmapCache {
  private bitmaps = new Map<number, { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; key: string }>();
  private seen = new Set<number>();

  begin() {
    this.seen = new Set();
  }

  keep(idx: number) {
    this.seen.add(idx);
  }

  get(
    idx: number,
    key: string,
    width: number,
    height: number,
    dpr: number,
    paint: (ctx: CanvasRenderingContext2D, topOffset: number) => void,
  ): HTMLCanvasElement | null {
    this.seen.add(idx);
    const pw = Math.max(1, Math.ceil(width * dpr));
    const ph = Math.max(1, Math.ceil((height + 48) * dpr));
    let entry = this.bitmaps.get(idx);
    if (!entry) {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      entry = { canvas, ctx, key: "" };
      this.bitmaps.set(idx, entry);
    }
    const sameSize = entry.canvas.width === pw && entry.canvas.height === ph;
    if (sameSize && entry.key === key) return entry.canvas;
    if (!sameSize) {
      entry.canvas.width = pw;
      entry.canvas.height = ph;
    }
    entry.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    entry.ctx.clearRect(0, 0, width, height + 48);
    entry.ctx.textAlign = "left";
    entry.ctx.textBaseline = "alphabetic";
    paint(entry.ctx, 24);
    entry.key = key;
    return entry.canvas;
  }

  end() {
    for (const idx of this.bitmaps.keys()) {
      if (!this.seen.has(idx)) this.bitmaps.delete(idx);
    }
  }

  clear() {
    this.bitmaps.clear();
  }
}

export interface LinerLyricsCanvasProps {
  lyrics: Lyrics;
  isPlaying: boolean;
  getPlaybackTimeSec: () => number;
  effectiveIntroOffsetSec?: number;
  offsetSec: number;
  fontFamily?: string;
  fontScale?: number;
  duetAlignments?: DuetAlignment[];
  translations?: string[] | null;
  enableAdlibs?: boolean;
  reduceMotion?: boolean;
  onSeekLine?: (originalLineIndex: number) => void;
  onSyncLine?: (originalLineIndex: number) => void;
  className?: string;
}

export function LinerLyricsCanvas({
  lyrics,
  isPlaying,
  getPlaybackTimeSec,
  effectiveIntroOffsetSec = 0,
  offsetSec,
  fontFamily = "Montserrat, 'Segoe UI', Tahoma, system-ui, sans-serif",
  fontScale = 1,
  duetAlignments,
  translations,
  enableAdlibs = true,
  reduceMotion = false,
  onSeekLine,
  onSyncLine,
  className,
}: LinerLyricsCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);
  const wheelResumeRef = useRef<number | null>(null);
  const [edges, setEdges] = useState({ atTop: true, atBottom: false });
  const [hoverLineStart, setHoverLineStart] = useState<boolean>(false);

  const propsRef = useRef({
    isPlaying,
    getPlaybackTimeSec,
    effectiveIntroOffsetSec,
    offsetSec,
    reduceMotion,
    onSeekLine,
    onSyncLine,
  });
  propsRef.current = {
    isPlaying,
    getPlaybackTimeSec,
    effectiveIntroOffsetSec,
    offsetSec,
    reduceMotion,
    onSeekLine,
    onSyncLine,
  };

  const linerLines = useMemo(
    () => buildLinerLines(lyrics.lines, duetAlignments, translations, enableAdlibs),
    [lyrics.lines, duetAlignments, translations, enableAdlibs],
  );
  const isTimed = lyrics.timing === "synced";
  const shiftMs = useMemo(
    () => (lyrics.isWordSynced || linerLines.some((l) => l.tokens.some((t) => t.durationMs > 0)) ? 150 : 115),
    [lyrics.isWordSynced, linerLines],
  );

  const engineRef = useRef<{
    setLines: (
      lines: LinerLine[],
      timed: boolean,
      shiftMs: number,
      typo: Typography,
      resetScroll: boolean,
    ) => void;
    follow: () => void;
    wheel: (dy: number) => void;
    poke: () => void;
    lineAtY: (y: number) => LinerLine | null;
  } | null>(null);
  const prevRawLinesRef = useRef<Lyrics["lines"] | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    const stage = stageRef.current;
    const canvas = mainCanvasRef.current;
    const liveCanvas = liveCanvasRef.current;
    if (!host || !stage || !canvas || !liveCanvas) return;

    const ctx = canvas.getContext("2d");
    const liveCtx = liveCanvas.getContext("2d");
    if (!ctx || !liveCtx) return;

    const motion = new ScrollMotion();
    const cache = new BitmapCache();
    let measure = new FontMeasure(ctx);

    let width = 0;
    let height = 0;
    let dpr = getCanvasDpr();
    let lines: LinerLine[] = [];
    let layouts: LineLayout[] = [];
    let timed = true;
    let sceneShiftMs = 150;
    let version = 0;
    let typography: Typography = {
      family: fontFamily,
      size: 32 * fontScale,
      weight: 600,
      lineHeight: 44.8 * fontScale,
      paddingY: 20 * fontScale,
      paddingX: 8,
    };

    let following = true;
    let lastSignature = "";
    let committed: number[] = [];
    let pinnedIdx: number | null = null;
    let lastFollowTimeMs = Number.NaN;
    let forcedFollow = true;
    let liveShown = false;
    liveCanvas.style.visibility = "hidden";

    // Edge fog animation
    let topFog = { from: 0, to: 0, startedAt: 0 };
    let botFog = { from: 0.26, to: 0.26, startedAt: 0 };
    let prevEdges = "";

    // Interpolated playback clock between polls scaled by active speed (prevents drift on slowed/sped tracks)
    let clockInterp: { mediaMs: number; frameMs: number } | null = null;
    let lastReturnedTimeMs = Number.NaN;
    const readTimeMs = () => {
      const p = propsRef.current;
      const mediaMs = (p.getPlaybackTimeSec() + p.effectiveIntroOffsetSec + p.offsetSec) * 1000;
      const frameNow = performance.now();
      if (!p.isPlaying) {
        clockInterp = { mediaMs, frameMs: frameNow };
        lastReturnedTimeMs = mediaMs;
        return mediaMs;
      }
      if (
        !clockInterp ||
        Math.abs(clockInterp.mediaMs - mediaMs) > 250 ||
        (!Number.isNaN(lastReturnedTimeMs) && mediaMs < lastReturnedTimeMs - 40)
      ) {
        clockInterp = { mediaMs, frameMs: frameNow };
        lastReturnedTimeMs = mediaMs;
        return mediaMs;
      }
      if (clockInterp.mediaMs !== mediaMs) {
        clockInterp = { mediaMs, frameMs: frameNow };
      }
      const { sinkSpeed } = computeEffectiveRates(getAudioEffectsState());
      const elapsedScaledMs = Math.max(frameNow - clockInterp.frameMs, 0) * sinkSpeed;
      const nextMs = mediaMs + Math.min(elapsedScaledMs, 120 * Math.max(1, sinkSpeed));
      if (!Number.isNaN(lastReturnedTimeMs) && Math.abs(nextMs - lastReturnedTimeMs) < 250) {
        lastReturnedTimeMs = Math.max(lastReturnedTimeMs, nextMs);
      } else {
        lastReturnedTimeMs = nextMs;
      }
      return lastReturnedTimeMs;
    };

    const frameBounds = () => {
      const left = 24 + typography.paddingX;
      return { left, width: Math.max(1, width - left * 2), top: 32 };
    };

    const relayout = () => {
      version += 1;
      const frame = frameBounds();
      if (width <= 0) {
        layouts = [];
        return;
      }
      let y = frame.top;
      const mFont = mainFont(typography);
      const bFont = bgFont(typography);
      const mAscent = Math.round(measure.ascent(mFont));
      const mDescent = Math.round(measure.descent(mFont));
      const baselineOffset = Math.floor((typography.lineHeight - mAscent - mDescent) / 2) + mAscent;
      const baselineFor = (row: number) => typography.paddingY + row * typography.lineHeight + baselineOffset;

      layouts = lines.map((line) => {
        if (line.instrumental) {
          const item: LineLayout = {
            line,
            top: y,
            height: typography.paddingY * 2 + typography.size,
            tokens: [],
            subtitle: [],
          };
          y += item.height;
          return item;
        }
        const mainRes = layoutTokens(
          line,
          line.tokens.filter((t) => t.space || !t.background),
          mFont,
          measure,
          frame.left,
          frame.width,
          baselineFor,
        );
        const bgRes = layoutTokens(
          line,
          line.tokens.filter((t) => t.space || t.background),
          bFont,
          measure,
          frame.left,
          frame.width,
          (r) => baselineFor(mainRes.rows + r),
        );
        const contentH = typography.paddingY + (mainRes.rows + bgRes.rows) * typography.lineHeight;
        const subRes = layoutSubtitle(line, measure, typography, frame.left, frame.width, contentH + 8);
        const totalH =
          contentH +
          (subRes.rows > 0 ? 8 + subRes.rows * typography.size * 0.8 * 1.3 : 0) +
          typography.paddingY;
        const item: LineLayout = {
          line,
          top: y,
          height: totalH,
          tokens: [...mainRes.tokens, ...bgRes.tokens],
          subtitle: subRes.items,
        };
        y += item.height;
        return item;
      });
    };

    const computeMaxScroll = () => {
      const last = layouts[layouts.length - 1];
      if (!last) return 0;
      const bottom = last.top + last.height;
      const extra = Math.max(
        last.top + last.height / 2 + height * 0.63 - bottom,
        height - bottom,
        height * 0.63 - last.height / 2,
        0,
      );
      return Math.max(0, bottom + Math.ceil(extra) - height);
    };

    const followScroll = (animNow: number | null) => {
      if (!timed || layouts.length === 0) return;
      const t = readTimeMs() + sceneShiftMs + 500;
      const jump = Number.isNaN(lastFollowTimeMs) || Math.abs(t - lastFollowTimeMs) > 500;
      lastFollowTimeMs = t;

      const preActive: number[] = [];
      layouts.forEach(({ line }, idx) => {
        if (t >= line.startMs - 540 && (t < line.nextStartMs || t < line.endMs)) preActive.push(idx);
      });
      if (preActive.length === 0) preActive.push(0);

      const visible = preActive.filter((idx, k) => t < layouts[idx]!.line.endMs - 500 || k === preActive.length - 1);
      const exactMatches = visible.filter((idx) => {
        const l = layouts[idx]!.line;
        return l.startMs <= t && t < l.endMs;
      });
      const pastStarts = visible.filter((idx) => layouts[idx]!.line.startMs <= t);
      const anchor =
        exactMatches[exactMatches.length - 1] ??
        pastStarts[pastStarts.length - 1] ??
        visible[0]!;

      const needCommit = visible.some((idx) => !committed.includes(idx) && t >= layouts[idx]!.line.startMs);
      const needUnpin =
        pinnedIdx !== null &&
        pinnedIdx !== anchor &&
        (!visible.includes(pinnedIdx) || t >= layouts[pinnedIdx]!.line.endMs);

      if (!forcedFollow && !jump && !needCommit && !needUnpin) return;
      forcedFollow = false;
      committed = visible;

      const first = layouts[visible[0]!]!;
      const last = layouts[visible[visible.length - 1]!]!;
      const anc = layouts[anchor]!;
      const overflows = last.top + last.height - first.top > height;
      pinnedIdx = overflows ? anchor : null;

      let targetTop =
        visible.reduce((sum, idx) => sum + layouts[idx]!.top + layouts[idx]!.height / 2, 0) / visible.length -
        height * 0.37;
      targetTop = Math.max(targetTop, last.top + last.height - height);
      targetTop = Math.min(targetTop, last.top);
      targetTop = Math.min(targetTop, first.top);
      targetTop = Math.max(targetTop, anc.top + anc.height - height);
      targetTop = Math.min(targetTop, anc.top);

      if (animNow === null || propsRef.current.reduceMotion) {
        motion.jumpTo(targetTop);
      } else {
        motion.glideTo(targetTop, visible[visible.length - 1] ?? 0, animNow);
      }
    };

    const fogVal = (seg: { from: number; to: number; startedAt: number }, now: number) => {
      const p = clamp01((now - seg.startedAt) / 450);
      return seg.from + (seg.to - seg.from) * EASE_OUT_EXPO(p);
    };

    const paintLineBitmap = (item: LineLayout, timeMs: number, frameNow: number) => {
      const frame = frameBounds();
      return cache.get(
        item.line.index + 10,
        item.line.instrumental || isLineAnimating(item.line, timeMs, frameNow)
          ? `live:${frameNow}`
          : `still:${version}:${timed ? (timeMs >= lineReleaseMs(item.line) ? "done" : String(item.line.tokens.filter((tk) => tk.startMs <= timeMs).length)) : "static"}`,
        width,
        item.height,
        dpr,
        (c, topPad) => {
          if (item.line.instrumental) {
            drawInstrumentalLine(c, item, topPad, timeMs, typography, frame.left, frame.width, dpr, frameNow);
            return;
          }
          c.direction = item.line.rtl ? "rtl" : "ltr";
          // layoutTokens/layoutSubtitle already compute exact left-edge x for RTL tokens,
          // so textAlign must stay "left" (WebKitGTK flips "start" to right-aligned on rtl).
          c.textAlign = "left";
          c.textBaseline = "alphabetic";
          const mFont = mainFont(typography);
          const bFont = bgFont(typography);
          let curFont = "";
          const activeBase = timed ? 0.3 : 0.85;
          for (const posTok of item.tokens) {
            const isBg = posTok.token.background;
            const nextFont = isBg ? bFont : mFont;
            if (nextFont !== curFont) {
              curFont = nextFont;
              c.font = nextFont;
            }
            const draw = timed ? evalTokenDrawState(posTok.token, item.line, timeMs, frameNow) : null;
            drawToken(c, topPad, item.line.rtl, isBg ? activeBase * 0.78 : activeBase, 16, dpr, posTok, draw);
          }
          if (item.subtitle.length > 0) {
            c.font = subFont(typography);
            c.fillStyle = whiteAlpha(0.6);
            for (const sub of item.subtitle) {
              c.fillText(sub.text, sub.x, Math.round((topPad + sub.baseline) * dpr) / dpr);
            }
          }
        },
      );
    };

    let rafId: number | null = null;
    let pollId: number | null = null;
    let lastFrame = 0;

    const poke = () => {
      if (pollId !== null) {
        window.clearTimeout(pollId);
        pollId = null;
      }
      if (rafId === null) {
        rafId = requestAnimationFrame(onFrame);
      }
    };

    const onFrame = (frameNow: number) => {
      rafId = null;
      const dt = lastFrame === 0 ? 16 : Math.min(100, frameNow - lastFrame);
      lastFrame = frameNow;

      if (following) followScroll(frameNow);
      motion.step(frameNow, dt);

      const atTop = motion.atTop();
      const atBottom = motion.atBottom();
      const edgeKey = `${atTop}:${atBottom}`;
      if (edgeKey !== prevEdges) {
        prevEdges = edgeKey;
        const nextTop = atTop ? 0 : 0.22;
        const nextBot = atBottom ? 0 : 0.26;
        if (topFog.to !== nextTop) topFog = { from: fogVal(topFog, frameNow), to: nextTop, startedAt: frameNow };
        if (botFog.to !== nextBot) botFog = { from: fogVal(botFog, frameNow), to: nextBot, startedAt: frameNow };
        setEdges({ atTop, atBottom });
      }

      const timeMs = readTimeMs() + sceneShiftMs;
      const frame = frameBounds();
      void frame;

      const visibleRows: Array<{
        idx: number;
        layout: LineLayout;
        top: number;
        live: boolean;
        fading: boolean;
        moving: boolean;
        key: string;
      }> = [];

      layouts.forEach((layout, idx) => {
        const glideOff = propsRef.current.reduceMotion ? 0 : motion.offsetFor(idx, frameNow);
        const top = layout.top - motion.position + glideOff;
        if (top + layout.height + 24 < 0 || top - 24 > height) return;
        const live = timed && !propsRef.current.reduceMotion && isLineAnimating(layout.line, timeMs, frameNow);
        const moving = glideOff !== 0 || motion.isWheelMoving();
        const key = live
          ? `live:${frameNow}`
          : `still:${version}:${timed ? (timeMs >= lineReleaseMs(layout.line) ? "done" : String(layout.line.tokens.filter((tk) => tk.startMs <= timeMs).length)) : "static"}`;
        visibleRows.push({
          idx,
          layout,
          top: moving ? top : Math.round(top * dpr) / dpr,
          live,
          fading: live && timeMs >= lineReleaseMs(layout.line),
          moving,
          key,
        });
      });

      const fogMoving = frameNow - topFog.startedAt < 450 || frameNow - botFog.startedAt < 450;
      const topInset = fogVal(topFog, frameNow) * height;
      const botInset = height - fogVal(botFog, frameNow) * height;
      const canSplitLive =
        !fogMoving &&
        !visibleRows.some((r) => r.moving) &&
        visibleRows.filter((r) => r.live).every((r) => r.top - 24 >= topInset && r.top + r.layout.height + 24 <= botInset);

      const staticRows = canSplitLive ? visibleRows.filter((r) => !r.live) : visibleRows;
      const sig =
        (canSplitLive ? "split|" : "full|") +
        staticRows.map((r) => `${r.idx}@${r.top.toFixed(2)}#${r.key}`).join("|");

      cache.begin();
      for (const r of visibleRows) cache.keep(r.layout.line.index + 10);

      if ((sig !== lastSignature || fogMoving) && width > 0 && height > 0) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.imageSmoothingEnabled = true;
        for (const r of staticRows) {
          const bmp = paintLineBitmap(r.layout, timeMs, frameNow);
          if (bmp) ctx.drawImage(bmp, 0, r.top - 24, bmp.width / dpr, bmp.height / dpr);
        }

        // Dynamic top & bottom Liner destination-out alpha mask
        const tH = fogVal(topFog, frameNow) * height;
        const bH = fogVal(botFog, frameNow) * height;
        ctx.save();
        ctx.globalCompositeOperation = "destination-out";
        if (tH > 0.5) {
          const g = ctx.createLinearGradient(0, 0, 0, tH);
          g.addColorStop(0, "rgba(0,0,0,1)");
          g.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, width, tH);
        }
        if (bH > 0.5) {
          const g = ctx.createLinearGradient(0, height - bH, 0, height);
          g.addColorStop(0, "rgba(0,0,0,0)");
          g.addColorStop(1, "rgba(0,0,0,1)");
          ctx.fillStyle = g;
          ctx.fillRect(0, height - bH, width, bH);
        }
        ctx.restore();
      }
      lastSignature = sig;

      if (canSplitLive) {
        const liveRows = visibleRows.filter((r) => r.live);
        if (liveRows.length === 0) {
          if (liveShown) {
            liveShown = false;
            liveCanvas.style.visibility = "hidden";
          }
        } else {
          const minTop = Math.floor(Math.min(...liveRows.map((r) => r.top - 24)) * dpr) / dpr;
          const maxBot = Math.ceil(Math.max(...liveRows.map((r) => r.top + r.layout.height + 24)) * dpr) / dpr;
          const lw = Math.max(1, Math.round(width * dpr));
          const lh = Math.max(1, Math.round((maxBot - minTop) * dpr));
          if (liveCanvas.width !== lw) liveCanvas.width = lw;
          if (liveCanvas.height !== lh) liveCanvas.height = lh;
          const cssH = `${maxBot - minTop}px`;
          const cssT = `translateY(${minTop}px)`;
          if (liveCanvas.style.height !== cssH) liveCanvas.style.height = cssH;
          if (liveCanvas.style.transform !== cssT) liveCanvas.style.transform = cssT;
          liveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          liveCtx.clearRect(0, 0, width, maxBot - minTop);
          for (const r of liveRows) {
            const bmp = paintLineBitmap(r.layout, timeMs, frameNow);
            if (bmp) liveCtx.drawImage(bmp, 0, r.top - minTop - 24, bmp.width / dpr, bmp.height / dpr);
          }
          if (!liveShown) {
            liveShown = true;
            liveCanvas.style.visibility = "visible";
          }
        }
      } else if (liveShown) {
        liveShown = false;
        liveCanvas.style.visibility = "hidden";
      }

      cache.end();

      const hasAnyLive = visibleRows.some((r) => r.live);
      const hasAnyFading = visibleRows.some((r) => r.fading);
      if (motion.isMoving() || fogMoving || hasAnyFading || (propsRef.current.isPlaying && hasAnyLive)) {
        rafId = requestAnimationFrame(onFrame);
      } else if (propsRef.current.isPlaying && timed) {
        pollId = window.setTimeout(() => {
          pollId = null;
          poke();
        }, 50);
      }
    };

    const resize = () => {
      dpr = getCanvasDpr();
      const rect = host.getBoundingClientRect();
      const leftPx = Math.round(rect.left * dpr);
      const topPx = Math.round(rect.top * dpr);
      const w = (Math.round(rect.right * dpr) - leftPx) / dpr;
      const h = (Math.round(rect.bottom * dpr) - topPx) / dpr;
      const subPx = leftPx / dpr - rect.left;
      const subPy = topPx / dpr - rect.top;
      stage.style.width = `${w}px`;
      stage.style.height = `${h}px`;
      stage.style.transform = `translate(${subPx}px, ${subPy}px)`;
      const sizeChanged = w !== width || h !== height;
      width = w;
      height = h;
      if (w > 0 && h > 0 && sizeChanged) {
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
        relayout();
        lastSignature = "";
        motion.setMax(computeMaxScroll());
        forcedFollow = true;
        if (following) followScroll(null);
      }
      poke();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();
    let lastPollMediaSec = Number.NaN;
    const resyncPoll = window.setInterval(() => {
      const p = propsRef.current;
      const currSec = p.getPlaybackTimeSec();
      if (p.isPlaying || motion.isMoving() || currSec !== lastPollMediaSec) {
        lastPollMediaSec = currSec;
        poke();
      }
    }, 250);

    const onFontsLoaded = () => {
      measure = new FontMeasure(ctx);
      relayout();
      lastSignature = "";
      motion.setMax(computeMaxScroll());
      poke();
    };
    document.fonts?.addEventListener("loadingdone", onFontsLoaded);

    engineRef.current = {
      setLines: (nextLines, nextTimed, nextShiftMs, nextTypo, resetScroll) => {
        lines = nextLines;
        timed = nextTimed;
        sceneShiftMs = nextShiftMs;
        typography = nextTypo;
        relayout();
        motion.setMax(computeMaxScroll());
        if (resetScroll) {
          motion.jumpTo(0);
          committed = [];
          pinnedIdx = null;
          lastFollowTimeMs = Number.NaN;
          lastReturnedTimeMs = Number.NaN;
          clockInterp = null;
          following = true;
        }
        forcedFollow = true;
        lastSignature = "";
        poke();
      },
      follow: () => {
        following = true;
        forcedFollow = true;
        poke();
      },
      wheel: (dy: number) => {
        following = false;
        motion.wheel(dy);
        poke();
      },
      poke,
      lineAtY: (y: number) => {
        if (!timed) return null;
        const pos = y + motion.position;
        const hit = layouts.find((item) => pos >= item.top && pos < item.top + item.height);
        return hit && hit.line.index >= 0 ? hit.line : null;
      },
    };

    return () => {
      engineRef.current = null;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (pollId !== null) window.clearTimeout(pollId);
      window.clearInterval(resyncPoll);
      ro.disconnect();
      document.fonts?.removeEventListener("loadingdone", onFontsLoaded);
      cache.clear();
    };
  }, []);

  useEffect(() => {
    const resetScroll = prevRawLinesRef.current !== lyrics.lines;
    prevRawLinesRef.current = lyrics.lines;
    engineRef.current?.setLines(
      linerLines,
      isTimed,
      shiftMs,
      {
        family: fontFamily,
        size: 32 * fontScale,
        weight: 600,
        lineHeight: 44.8 * fontScale,
        paddingY: 20 * fontScale,
        paddingX: 8,
      },
      resetScroll,
    );
  }, [linerLines, lyrics.lines, isTimed, shiftMs, fontFamily, fontScale]);

  useEffect(() => {
    engineRef.current?.poke();
  }, [isPlaying, offsetSec, effectiveIntroOffsetSec, reduceMotion]);

  useEffect(
    () => () => {
      if (wheelResumeRef.current !== null) window.clearTimeout(wheelResumeRef.current);
    },
    [],
  );

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const step = e.deltaMode === 1 ? 40 : 1;
    engineRef.current?.wheel(e.deltaY * step);
    if (wheelResumeRef.current !== null) window.clearTimeout(wheelResumeRef.current);
    wheelResumeRef.current = window.setTimeout(() => {
      wheelResumeRef.current = null;
      engineRef.current?.follow();
    }, 6000);
  };

  return (
    <div ref={hostRef} className={cn("relative flex flex-1 flex-col w-full h-full min-h-0 select-none", className)}>
      <div ref={stageRef} className="absolute top-0 left-0">
        <canvas
          ref={mainCanvasRef}
          aria-hidden="true"
          onWheel={handleWheel}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const hit = engineRef.current?.lineAtY(e.clientY - rect.top) ?? null;
            setHoverLineStart(Boolean(hit));
          }}
          onMouseLeave={() => setHoverLineStart(false)}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const hit = engineRef.current?.lineAtY(e.clientY - rect.top);
            if (!hit) return;
            if (wheelResumeRef.current !== null) {
              window.clearTimeout(wheelResumeRef.current);
              wheelResumeRef.current = null;
            }
            if (e.shiftKey && propsRef.current.onSyncLine) {
              propsRef.current.onSyncLine(hit.index);
            } else {
              propsRef.current.onSeekLine?.(hit.index);
            }
            engineRef.current?.follow();
          }}
          style={{ cursor: hoverLineStart ? "pointer" : "default" }}
          className="absolute inset-0 block h-full w-full"
        />
        <canvas
          ref={liveCanvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 w-full"
        />
      </div>

      {/* Top & bottom dynamic blur fog overlays matching Liner 1:1 */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 h-[18%] backdrop-blur-[4px] transition-opacity duration-[450ms] ease-[cubic-bezier(0.22,1,0.36,1)] [mask-image:linear-gradient(to_bottom,black,transparent)]",
          edges.atTop ? "opacity-0" : "opacity-100",
        )}
      />
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 h-[26%] backdrop-blur-[4px] transition-opacity duration-[450ms] ease-[cubic-bezier(0.22,1,0.36,1)] [mask-image:linear-gradient(to_top,black,transparent)]",
          edges.atBottom ? "opacity-0" : "opacity-100",
        )}
      />
    </div>
  );
}
