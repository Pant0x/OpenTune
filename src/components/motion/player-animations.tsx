import { useEffect, useRef } from "react";
import { AnimatePresence, motion, type Transition } from "motion/react";
import gsap from "gsap";
import lottie, { type AnimationItem } from "lottie-web";
import { cn } from "@/lib/utils";

export const PLAYER_SHELL_SPRING: Transition = {
  type: "spring",
  stiffness: 320,
  damping: 32,
};

export const LYRIC_LINE_SPRING: Transition = {
  type: "spring",
  stiffness: 260,
  damping: 26,
};

// =============================================================================
// 1. AMBIENT CROSSFADING ALBUM BACKDROP (motion/react AnimatePresence)
// =============================================================================

export interface AmbientBackdropProps {
  coverUrl?: string | null;
  reduceMotion?: boolean;
  className?: string;
  imageClassName?: string;
  showScrim?: boolean;
}

export function AmbientBackdrop({
  coverUrl,
  reduceMotion = false,
  className,
  imageClassName,
  showScrim = true,
}: AmbientBackdropProps) {
  if (!coverUrl) {
    return (
      <div className={cn("pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-zinc-950", className)}>
        {showScrim && (
          <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-black/50 to-black/85" />
        )}
      </div>
    );
  }

  return (
    <div
      className={cn("pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-zinc-950", className)}
      aria-hidden="true"
    >
      {reduceMotion ? (
        <img
          src={coverUrl}
          alt=""
          className={cn("h-full w-full object-cover opacity-45 scale-125 blur-3xl saturate-150", imageClassName)}
          loading="lazy"
          decoding="async"
        />
      ) : (
        <AnimatePresence mode="sync">
          <motion.img
            key={coverUrl}
            src={coverUrl}
            alt=""
            initial={{ opacity: 0, scale: 1.15 }}
            animate={{ opacity: 0.45, scale: 1.25 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1.1, ease: "easeInOut" }}
            className={cn("absolute inset-0 h-full w-full object-cover blur-3xl saturate-150", imageClassName)}
            loading="lazy"
            decoding="async"
          />
        </AnimatePresence>
      )}
      {showScrim && (
        <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-black/50 to-black/85" />
      )}
    </div>
  );
}

// =============================================================================
// 2. SHARED-ELEMENT MINI-PLAYER <-> FULLSCREEN SHELL (layoutId)
// =============================================================================

export interface PlayerShellProps {
  expanded: boolean;
  coverUrl?: string;
  title: string;
  subtitle?: string;
  onToggle: () => void;
  reduceMotion?: boolean;
}

export function PlayerShell({
  expanded,
  coverUrl,
  title,
  subtitle,
  onToggle,
  reduceMotion = false,
}: PlayerShellProps) {
  const layoutIds = reduceMotion
    ? { container: undefined, cover: undefined, title: undefined }
    : { container: "player-container", cover: "player-cover", title: "player-title" };

  return expanded ? (
    <motion.div
      layoutId={layoutIds.container}
      transition={PLAYER_SHELL_SPRING}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-zinc-900/90 p-8 backdrop-blur-2xl"
    >
      {coverUrl && (
        <motion.img
          layoutId={layoutIds.cover}
          src={coverUrl}
          alt={title}
          transition={PLAYER_SHELL_SPRING}
          onClick={onToggle}
          className="h-72 w-72 cursor-pointer rounded-2xl object-cover shadow-2xl"
        />
      )}
      <motion.h2
        layoutId={layoutIds.title}
        transition={PLAYER_SHELL_SPRING}
        className="mt-6 text-2xl font-semibold text-white"
      >
        {title}
      </motion.h2>
      {subtitle && <p className="mt-1 text-sm text-white/70">{subtitle}</p>}
    </motion.div>
  ) : (
    <motion.div
      layoutId={layoutIds.container}
      transition={PLAYER_SHELL_SPRING}
      onClick={onToggle}
      className="fixed bottom-4 left-4 right-4 z-40 flex cursor-pointer items-center gap-3 rounded-2xl bg-zinc-900/85 p-3 backdrop-blur-xl"
    >
      {coverUrl && (
        <motion.img
          layoutId={layoutIds.cover}
          src={coverUrl}
          alt={title}
          transition={PLAYER_SHELL_SPRING}
          className="h-12 w-12 rounded-lg object-cover"
        />
      )}
      <div className="min-w-0 flex-1">
        <motion.span
          layoutId={layoutIds.title}
          transition={PLAYER_SHELL_SPRING}
          className="block truncate text-sm font-medium text-white"
        >
          {title}
        </motion.span>
        {subtitle && <span className="block truncate text-xs text-white/60">{subtitle}</span>}
      </div>
    </motion.div>
  );
}

// =============================================================================
// 3. SYNCED LYRICS SPRING FOCUS (Scale + Opacity + Blur)
// =============================================================================

export interface LyricLineProps {
  text: string;
  isActive: boolean;
  onClick: () => void;
  reduceMotion?: boolean;
  className?: string;
}

export function LyricLine({
  text,
  isActive,
  onClick,
  reduceMotion = false,
  className,
}: LyricLineProps) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      initial={false}
      animate={
        reduceMotion
          ? { scale: 1, opacity: isActive ? 1 : 0.45, filter: "blur(0px)" }
          : {
              scale: isActive ? 1.04 : 0.96,
              opacity: isActive ? 1 : 0.38,
              filter: isActive ? "blur(0px)" : "blur(1.2px)",
            }
      }
      transition={reduceMotion ? { duration: 0 } : LYRIC_LINE_SPRING}
      className={cn(
        "block origin-left text-left text-3xl font-bold leading-snug text-white cursor-pointer",
        className,
      )}
    >
      {text}
    </motion.button>
  );
}

// =============================================================================
// 4. LIVE PLAYING EQUALIZER BARS
// =============================================================================

const BAR_DELAYS = [0, 0.15, 0.3, 0.1];

export interface EqualizerBarsProps {
  isPlaying: boolean;
  reduceMotion?: boolean;
  className?: string;
  barClassName?: string;
}

export function EqualizerBars({
  isPlaying,
  reduceMotion = false,
  className,
  barClassName,
}: EqualizerBarsProps) {
  const active = isPlaying && !reduceMotion;

  return (
    <div className={cn("flex h-4 items-end gap-[2px]", className)} aria-hidden="true">
      <style>{`
        @keyframes opentune-eq-bounce {
          0%, 100% { transform: scaleY(0.28); }
          25% { transform: scaleY(1); }
          50% { transform: scaleY(0.42); }
          75% { transform: scaleY(0.84); }
        }
      `}</style>
      {BAR_DELAYS.map((delay, i) => (
        <span
          key={i}
          className={cn("block h-full w-1 origin-bottom rounded-full bg-emerald-400", barClassName)}
          style={
            active
              ? {
                  animation: `opentune-eq-bounce 0.85s ease-in-out ${delay}s infinite`,
                }
              : {
                  transform: `scaleY(${isPlaying ? 0.65 : 0.28})`,
                }
          }
        />
      ))}
    </div>
  );
}

// =============================================================================
// 5. GSAP SMART MARQUEE (Scrolls Only Long Overflowing Song Titles)
// =============================================================================

export interface MarqueeTitleProps {
  text: string;
  reduceMotion?: boolean;
  className?: string;
  textClassName?: string;
  title?: string;
}

export function MarqueeTitle({
  text,
  reduceMotion = false,
  className,
  textClassName,
  title,
}: MarqueeTitleProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const el = textRef.current;
    if (!wrap || !el) return;

    let tl: gsap.core.Timeline | null = null;

    const rebuild = () => {
      if (tl) {
        tl.kill();
        tl = null;
      }
      gsap.killTweensOf(el);
      gsap.set(el, { x: 0 });

      if (reduceMotion) return;

      const overflow = el.scrollWidth - wrap.clientWidth;
      if (overflow <= 4) return;

      tl = gsap.timeline({ repeat: -1, repeatDelay: 1.5, delay: 1 });
      tl.to(el, {
        x: -overflow - 8,
        duration: Math.max(3, overflow / 35),
        ease: "none",
      }).to(el, {
        x: 0,
        duration: 0.8,
        ease: "power2.out",
        delay: 1.2,
      });
    };

    rebuild();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(rebuild);
      observer.observe(wrap);
      observer.observe(el);
    }

    return () => {
      observer?.disconnect();
      tl?.kill();
      gsap.killTweensOf(el);
    };
  }, [text, reduceMotion]);

  return (
    <div
      ref={wrapRef}
      title={title ?? text}
      className={cn("w-full overflow-hidden whitespace-nowrap", className)}
    >
      <span
        ref={textRef}
        className={cn(
          "inline-block font-medium text-foreground",
          reduceMotion && "max-w-full truncate",
          textClassName,
        )}
      >
        {text}
      </span>
    </div>
  );
}

// =============================================================================
// 6. LOTTIE VECTOR ANIMATION (lottie-web)
// =============================================================================

function makeBarLayer(index: number, xPos: number, phaseShift: number) {
  const mid = 40 + ((index * 17 + phaseShift) % 55);
  return {
    ddd: 0,
    ind: index + 1,
    ty: 4,
    nm: `Bar${index + 1}`,
    sr: 1,
    ks: {
      o: { a: 0, k: 90 },
      r: { a: 0, k: 0 },
      p: { a: 0, k: [xPos, 28, 0] },
      a: { a: 0, k: [0, 0, 0] },
      s: {
        a: 1,
        k: [
          {
            i: { x: [0.4], y: [1] },
            o: { x: [0.6], y: [0] },
            t: 0,
            s: [100, mid, 100],
          },
          {
            i: { x: [0.4], y: [1] },
            o: { x: [0.6], y: [0] },
            t: 14,
            s: [100, 100, 100],
          },
          {
            i: { x: [0.4], y: [1] },
            o: { x: [0.6], y: [0] },
            t: 28,
            s: [100, 28, 100],
          },
          {
            t: 36,
            s: [100, mid, 100],
          },
        ],
      },
    },
    ao: 0,
    shapes: [
      {
        ty: "gr",
        it: [
          {
            ty: "rc",
            d: 1,
            s: { a: 0, k: [4, 22] },
            p: { a: 0, k: [0, -11] },
            r: { a: 0, k: 2 },
            nm: "Rect",
          },
          {
            ty: "fl",
            c: { a: 0, k: [0.35, 0.85, 0.65, 1] },
            o: { a: 0, k: 100 },
            r: 1,
            nm: "Fill",
          },
          {
            ty: "tr",
            p: { a: 0, k: [0, 0] },
            a: { a: 0, k: [0, 0] },
            s: { a: 0, k: [100, 100] },
            r: { a: 0, k: 0 },
            o: { a: 0, k: [100] },
          },
        ],
        nm: "Group",
      },
    ],
    ip: 0,
    op: 36,
    st: 0,
    bm: 0,
  };
}

export const PULSE_WAVE_LOTTIE_DATA: Record<string, unknown> = {
  v: "5.7.4",
  fr: 30,
  ip: 0,
  op: 36,
  w: 36,
  h: 32,
  nm: "OpenTunePulseWave",
  ddd: 0,
  assets: [],
  layers: [
    makeBarLayer(0, 7, 10),
    makeBarLayer(1, 14, 35),
    makeBarLayer(2, 21, 5),
    makeBarLayer(3, 28, 25),
  ],
};

export interface LottieAnimationProps {
  animationData?: Record<string, unknown>;
  loop?: boolean;
  autoplay?: boolean;
  reduceMotion?: boolean;
  className?: string;
}

export function LottieAnimation({
  animationData = PULSE_WAVE_LOTTIE_DATA,
  loop = true,
  autoplay = true,
  reduceMotion = false,
  className,
}: LottieAnimationProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const container = containerRef.current;
    if (!container) return;

    let anim: AnimationItem | null = null;
    try {
      anim = lottie.loadAnimation({
        container,
        renderer: "svg",
        loop: loop && !reduceMotion,
        autoplay: autoplay && !reduceMotion,
        animationData,
      });
      if (reduceMotion) {
        anim.goToAndStop(14, true);
      }
    } catch {
      // Fallback safely without breaking UI if SVG renderer is constrained.
    }

    return () => {
      anim?.destroy();
    };
  }, [animationData, autoplay, loop, reduceMotion]);

  return <div ref={containerRef} className={cn("inline-flex items-center justify-center", className)} aria-hidden="true" />;
}
