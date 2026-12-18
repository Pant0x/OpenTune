/**
 * Equalizer & Speed/Pitch/Reverb bottom-bar popovers (ported 1:1 from Liner's EQ + XR DSP UI).
 */

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/motion/tooltip";
import {
  CheckIcon,
  CloseIcon,
  PlaybackSpeedIcon,
  PlusIcon,
  Tuning2Icon,
} from "@/ui/icons";
import {
  EQ_FREQUENCIES,
  EQ_FREQUENCY_LABELS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESETS,
  type EqPresetCategory,
  MAX_CUSTOM_EQ_PRESETS,
  PITCH_MAX,
  PITCH_MIN,
  PITCH_STEP,
  REVERB_MAX,
  REVERB_MIN,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_STEP,
  clampEqGain,
  deleteCustomEqPreset,
  findMatchingCustomPreset,
  findMatchingEqPreset,
  isEqActiveEffect,
  isSpeedPitchActiveEffect,
  saveCustomEqPreset,
  setEffectsPlaybackRate,
  setEqBandGain,
  setEqGains,
  setIsEqEnabled,
  setIsPitchLinked,
  setIsReverbEnabled,
  setKeepSpeedAcrossTracks,
  setPitchSemitones,
  setReverbLevel,
  useAudioEffects,
} from "../../settings/audioEffects";

const SPEED_PRESETS = [
  { label: "x0.8", value: 0.8, title: "Slowed (0.8x)" },
  { label: "x0.9", value: 0.9, title: "0.9x" },
  { label: "x1.0", value: 1.0, title: "Normal (1.0x)" },
  { label: "x1.15", value: 1.15, title: "1.15x" },
  { label: "x1.25", value: 1.25, title: "Speed Up (1.25x)" },
  { label: "x1.35", value: 1.35, title: "Nightcore (1.35x)" },
] as const;

const RULER_STEP_PX = 8;
const RULER_BAR_W = 3;
const RULER_PAD_TICKS = 24;
const RULER_EDGE_MASK =
  "linear-gradient(90deg, transparent 0%, black 18%, black 82%, transparent 100%)";

function EffectSwitch({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        checked ? "bg-emerald-200/90 dark:bg-emerald-200/90" : "bg-white/15",
      )}
    >
      <motion.span
        layout
        transition={{ type: "spring", stiffness: 500, damping: 32 }}
        className={cn(
          "block size-[18px] rounded-full shadow-sm transition-colors",
          checked ? "translate-x-[18px] bg-zinc-950" : "translate-x-0 bg-white/80",
        )}
      />
    </button>
  );
}

function SettingSwitchRow({
  title,
  hint,
  checked,
  ariaLabel,
  onChange,
}: {
  title: ReactNode;
  hint: string;
  checked: boolean;
  ariaLabel: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
          {title}
        </span>
        <span className="text-[11px] leading-[1.35] text-muted-foreground">
          {hint}
        </span>
      </div>
      <EffectSwitch checked={checked} onChange={onChange} ariaLabel={ariaLabel} />
    </div>
  );
}

function TickRulerSlider({
  value,
  min,
  max,
  step,
  ariaLabel,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  ariaLabel: string;
  onChange: (next: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ x: number; startIdx: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const totalSteps = Math.round((max - min) / step);
  const activeIdx = Math.max(0, Math.min(totalSteps, Math.round((value - min) / step)));

  const commitIdx = useCallback(
    (idx: number) => {
      const clampedIdx = Math.max(0, Math.min(totalSteps, idx));
      const next = Number((min + clampedIdx * step).toFixed(3));
      onChange(Math.min(max, Math.max(min, next)));
    },
    [max, min, onChange, step, totalSteps],
  );

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStartRef.current = { x: e.clientX, startIdx: activeIdx };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const drag = dragStartRef.current;
        if (!drag) return;
        const deltaSteps = Math.round((drag.x - e.clientX) / RULER_STEP_PX);
        commitIdx(drag.startIdx + deltaSteps);
      }}
      onPointerUp={() => {
        dragStartRef.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        dragStartRef.current = null;
        setDragging(false);
      }}
      onWheel={(e) => {
        e.stopPropagation();
        commitIdx(activeIdx + (e.deltaY < 0 ? 1 : -1));
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowUp") {
          e.preventDefault();
          commitIdx(activeIdx + 1);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
          e.preventDefault();
          commitIdx(activeIdx - 1);
        }
      }}
      className="relative h-[40px] w-full cursor-ew-resize overflow-hidden select-none touch-none outline-none"
    >
      {/* Center pointer triangle */}
      <div className="pointer-events-none absolute left-1/2 top-[2px] -translate-x-1/2">
        <svg width="10" height="7" viewBox="0 0 10 7" className="text-muted-foreground">
          <path d="M5 7L0.5 0.5H9.5L5 7Z" fill="currentColor" />
        </svg>
      </div>

      {/* Sliding vertical tick bars */}
      <div
        className="absolute inset-x-0 bottom-[4px] top-[15px]"
        style={{ maskImage: RULER_EDGE_MASK, WebkitMaskImage: RULER_EDGE_MASK }}
      >
        <div
          className={cn(
            "absolute bottom-0 left-1/2 flex h-full items-end",
            !dragging && "transition-transform duration-200 ease-out",
          )}
          style={{
            gap: RULER_STEP_PX - RULER_BAR_W,
            transform: `translateX(${-(activeIdx + RULER_PAD_TICKS) * RULER_STEP_PX - RULER_BAR_W / 2}px)`,
          }}
        >
          {Array.from({ length: totalSteps + RULER_PAD_TICKS * 2 + 1 }, (_, i) => {
            const tickIdx = i - RULER_PAD_TICKS;
            const isActive = tickIdx === activeIdx;
            const outOfBounds = tickIdx < 0 || tickIdx > totalSteps;
            return (
              <span
                key={i}
                className={cn(
                  "h-full w-[3px] shrink-0 rounded-full transition-colors duration-150",
                  outOfBounds
                    ? "bg-white/10"
                    : isActive
                      ? "bg-foreground"
                      : "bg-foreground/30",
                )}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

const STEPPER_BTN_CLASS =
  "flex h-[28px] w-[36px] items-center justify-center rounded-[6px] border-0 bg-white/[0.08] text-foreground transition-colors hover:bg-white/[0.15] disabled:cursor-default disabled:opacity-40 cursor-pointer";

function RulerControlSection({
  label,
  value,
  min,
  max,
  step,
  neutral,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  neutral?: number;
  format: (v: number) => string;
  onChange: (next: number) => void;
}) {
  const formatted = format(value);
  const bump = (delta: number) => {
    const next = Math.min(max, Math.max(min, Number((value + delta).toFixed(3))));
    onChange(next);
  };
  return (
    <section className="flex flex-col gap-1.5">
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      <TickRulerSlider
        value={value}
        min={min}
        max={max}
        step={step}
        ariaLabel={label}
        onChange={onChange}
      />
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          disabled={value <= min}
          onClick={() => bump(-step)}
          className={STEPPER_BTN_CLASS}
        >
          <span className="text-sm leading-none font-medium">−</span>
        </button>
        <button
          type="button"
          onClick={neutral === undefined ? undefined : () => onChange(neutral)}
          disabled={neutral === undefined}
          title={neutral === undefined ? undefined : `Double-check / reset ${label}`}
          className={cn(
            "flex h-[28px] min-w-[68px] items-center justify-center rounded-[6px] border-0 bg-white/[0.08] px-2.5 text-[13px] font-semibold tabular-nums text-foreground transition-colors",
            neutral !== undefined ? "hover:bg-white/[0.14] cursor-pointer" : "cursor-default",
          )}
        >
          {formatted}
        </button>
        <button
          type="button"
          aria-label={`Increase ${label}`}
          disabled={value >= max}
          onClick={() => bump(step)}
          className={STEPPER_BTN_CLASS}
        >
          <span className="text-sm leading-none font-medium">+</span>
        </button>
      </div>
    </section>
  );
}

const formatSpeedText = (v: number) => `x${v.toFixed(2)}`;
const formatPitchText = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} st`;
const formatReverbText = (v: number) => `${Math.round(v * 100)}%`;

const SpeedPitchPopover = memo(function SpeedPitchPopover() {
  const {
    playbackRate,
    pitchSemitones,
    isPitchLinked,
    keepSpeedAcrossTracks,
    isReverbEnabled,
    reverbLevel,
  } = useAudioEffects();

  return (
    <div
      className="flex flex-col gap-3.5 text-foreground select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Speed Quick Pills (x0.8 .. x1.35) */}
      <div className="grid grid-cols-6 gap-0.5 rounded-lg bg-white/[0.05] p-0.5">
        {SPEED_PRESETS.map((preset) => {
          const active = Math.abs(playbackRate - preset.value) < 0.02;
          return (
            <button
              key={preset.value}
              type="button"
              title={preset.title}
              onClick={() => setEffectsPlaybackRate(preset.value)}
              className={cn(
                "relative h-[26px] rounded-[6px] text-[11px] font-semibold tabular-nums transition-colors cursor-pointer",
                active
                  ? "bg-white/[0.15] text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      <RulerControlSection
        label="Speed"
        value={playbackRate}
        min={SPEED_MIN}
        max={SPEED_MAX}
        step={SPEED_STEP}
        neutral={1.0}
        format={formatSpeedText}
        onChange={setEffectsPlaybackRate}
      />

      <RulerControlSection
        label="Pitch"
        value={pitchSemitones}
        min={PITCH_MIN}
        max={PITCH_MAX}
        step={PITCH_STEP}
        neutral={0}
        format={formatPitchText}
        onChange={setPitchSemitones}
      />

      <div className="flex flex-col gap-3 pt-0.5">
        <SettingSwitchRow
          title="Link speed to pitch"
          hint={
            isPitchLinked
              ? "Vinyl & tape style: speed alters pitch"
              : "Key lock: tempo changes without shifting pitch"
          }
          checked={isPitchLinked}
          ariaLabel="Link speed to pitch"
          onChange={setIsPitchLinked}
        />

        <SettingSwitchRow
          title="Keep across tracks"
          hint="Keeps settings active for upcoming tracks"
          checked={keepSpeedAcrossTracks}
          ariaLabel="Keep across tracks"
          onChange={setKeepSpeedAcrossTracks}
        />

        <div>
          <SettingSwitchRow
            title="Reverb"
            hint="Atmospheric space & ambient depth"
            checked={isReverbEnabled}
            ariaLabel="Reverb"
            onChange={setIsReverbEnabled}
          />

          <AnimatePresence initial={false}>
            {isReverbEnabled && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="overflow-hidden"
              >
                <div className="pt-3">
                  <RulerControlSection
                    label="Reverb amount"
                    value={reverbLevel}
                    min={REVERB_MIN}
                    max={REVERB_MAX}
                    step={0.05}
                    format={formatReverbText}
                    onChange={setReverbLevel}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
});

const EQ_TABS: Array<{ id: EqPresetCategory | "custom"; label: string }> = [
  { id: "enhance", label: "Enhance" },
  { id: "genre", label: "Genres" },
  { id: "accent", label: "Accents" },
  { id: "custom", label: "Mine" },
];

const formatDbLabel = (v: number) =>
  `${v > 0 ? "+" : ""}${Number.isInteger(v) ? v : v.toFixed(1)}`;

function EqBandSlider({
  frequencyLabel,
  frequencyHz,
  value,
  dimmed,
  onChange,
}: {
  frequencyLabel: string;
  frequencyHz: number;
  value: number;
  dimmed: boolean;
  onChange: (gainDb: number) => void;
}) {
  const sliderRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const transitionStyle = dragging ? "0s" : "0.28s cubic-bezier(0.22, 1, 0.36, 1)";

  const updateFromPointerY = (clientY: number) => {
    const rect = sliderRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    const ratio = 1 - (clientY - rect.top) / rect.height;
    const next = clampEqGain(EQ_MIN_DB + ratio * (EQ_MAX_DB - EQ_MIN_DB));
    if (next !== value) onChange(next);
  };

  const normalized = (value - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB);
  const centerNorm = 0.5;
  const barBottom = Math.min(normalized, centerNorm) * 100;
  const barHeight = Math.abs(normalized - centerNorm) * 100;

  return (
    <div className="flex flex-col items-center gap-1.5">
      <span
        className={cn(
          "h-[13px] text-[10px] font-semibold tabular-nums transition-colors",
          Math.abs(value) > 0.01 ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {formatDbLabel(value)}
      </span>

      <div
        ref={sliderRef}
        role="slider"
        tabIndex={0}
        aria-label={`${frequencyHz} Hz`}
        aria-orientation="vertical"
        aria-valuemin={EQ_MIN_DB}
        aria-valuemax={EQ_MAX_DB}
        aria-valuenow={value}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          updateFromPointerY(e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            updateFromPointerY(e.clientY);
          }
        }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onLostPointerCapture={() => setDragging(false)}
        onDoubleClick={() => onChange(0)}
        onWheel={(e) => {
          e.stopPropagation();
          onChange(clampEqGain(value + (e.deltaY < 0 ? 0.5 : -0.5)));
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            onChange(clampEqGain(value + 0.5));
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            onChange(clampEqGain(value - 0.5));
          }
        }}
        className={cn(
          "group relative h-[112px] w-[18px] cursor-ns-resize touch-none outline-none transition-opacity",
          dimmed && "opacity-45",
        )}
      >
        <div className="absolute inset-y-0 left-1/2 w-[4px] -translate-x-1/2 rounded-full bg-white/[0.1]" />
        <div
          className="absolute left-1/2 w-[4px] -translate-x-1/2 rounded-full bg-foreground/80"
          style={{
            bottom: `${barBottom}%`,
            height: `${barHeight}%`,
            transition: `bottom ${transitionStyle}, height ${transitionStyle}`,
          }}
        />
        <div
          className="absolute left-1/2 h-[10px] w-[14px] -translate-x-1/2 translate-y-1/2 rounded-[4px] bg-foreground/90 shadow-sm group-hover:scale-110 group-focus-visible:scale-110"
          style={{
            bottom: `${normalized * 100}%`,
            transition: `bottom ${transitionStyle}, transform 0.15s`,
          }}
        />
      </div>

      <span className="text-[10px] font-medium text-muted-foreground">{frequencyLabel}</span>
    </div>
  );
}

const EqualizerPopover = memo(function EqualizerPopover() {
  const { isEqEnabled, eqGains, eqCustomPresets } = useAudioEffects();
  const matchedPreset = findMatchingEqPreset(eqGains);
  const matchedCustom = matchedPreset ? null : findMatchingCustomPreset(eqCustomPresets, eqGains);

  const [activeTab, setActiveTab] = useState<EqPresetCategory | "custom">(
    () => (matchedCustom ? "custom" : matchedPreset?.category ?? "enhance"),
  );
  const [creatingCustom, setCreatingCustom] = useState(false);
  const [customName, setCustomName] = useState("");

  const applyPresetGains = (gains: readonly number[]) => {
    setEqGains(gains);
    if (!isEqEnabled) setIsEqEnabled(true);
  };

  const canSaveCustom = eqCustomPresets.length < MAX_CUSTOM_EQ_PRESETS;

  return (
    <div
      className="flex flex-col gap-3.5 text-foreground select-none"
      onClick={(e) => e.stopPropagation()}
    >
      <SettingSwitchRow
        title="Equalizer"
        hint="Shape the sound band by band"
        checked={isEqEnabled}
        ariaLabel="Equalizer"
        onChange={setIsEqEnabled}
      />

      <div className="flex flex-col gap-2">
        <div className="flex gap-0.5 rounded-lg bg-white/[0.05] p-0.5">
          {EQ_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "relative h-[24px] min-w-0 flex-1 rounded-[6px] px-1.5 text-[11px] font-semibold transition-colors cursor-pointer",
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground/85",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="active-eq-tab"
                    transition={{ type: "spring", stiffness: 450, damping: 32 }}
                    className="absolute inset-0 rounded-[6px] bg-white/[0.13]"
                  />
                )}
                <span className="relative truncate block">{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="p-0.5">
          {activeTab === "custom" ? (
            <div className="flex flex-col gap-1.5">
              {eqCustomPresets.length > 0 && (
                <div className="grid grid-cols-3 gap-1">
                  {eqCustomPresets.map((preset) => {
                    const active = isEqEnabled && matchedCustom?.id === preset.id;
                    return (
                      <div key={preset.id} className="group relative min-w-0">
                        <button
                          type="button"
                          onClick={() => applyPresetGains(preset.gains)}
                          className={cn(
                            "relative flex h-[26px] w-full min-w-0 items-center justify-center rounded-[6px] px-1.5 text-[11px] font-semibold transition-colors cursor-pointer",
                            active
                              ? "text-background"
                              : "bg-white/[0.07] text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {active && (
                            <motion.span
                              layoutId="active-eq-preset"
                              transition={{ type: "spring", stiffness: 450, damping: 32 }}
                              className="absolute inset-0 rounded-[6px] bg-foreground/85"
                            />
                          )}
                          <span className="relative truncate">{preset.name}</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${preset.name}`}
                          onClick={() => deleteCustomEqPreset(preset.id)}
                          className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-foreground text-background opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                        >
                          <CloseIcon size={10} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {creatingCustom ? (
                <form
                  className="flex gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (customName.trim()) {
                      saveCustomEqPreset(customName);
                      setCustomName("");
                      setCreatingCustom(false);
                    }
                  }}
                >
                  <input
                    autoFocus
                    value={customName}
                    maxLength={24}
                    placeholder="Preset name..."
                    onChange={(e) => setCustomName(e.target.value)}
                    onBlur={() => {
                      if (!customName.trim()) setCreatingCustom(false);
                    }}
                    className="h-[26px] min-w-0 flex-1 rounded-[6px] bg-white/[0.08] px-2 text-[11px] font-medium text-foreground outline-none placeholder:text-muted-foreground"
                  />
                  <button
                    type="submit"
                    aria-label="Save EQ preset"
                    disabled={!customName.trim()}
                    className="flex h-[26px] w-[32px] items-center justify-center rounded-[6px] bg-foreground/85 text-background transition-opacity disabled:opacity-40 cursor-pointer"
                  >
                    <CheckIcon size={14} />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  disabled={!canSaveCustom}
                  onClick={() => setCreatingCustom(true)}
                  className="flex h-[26px] items-center justify-center gap-1 rounded-[6px] border border-dashed border-white/15 bg-transparent px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
                >
                  <PlusIcon size={12} />
                  <span>{canSaveCustom ? "Save current" : "Limit reached (12)"}</span>
                </button>
              )}

              {eqCustomPresets.length === 0 && !creatingCustom && (
                <span className="text-[11px] leading-[1.35] text-muted-foreground">
                  Adjust sliders below and save your custom curve here.
                </span>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-1">
              {EQ_PRESETS.filter((p) => p.category === activeTab).map((preset) => {
                const active = isEqEnabled && matchedPreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPresetGains(preset.gains)}
                    className={cn(
                      "relative flex h-[26px] min-w-0 items-center justify-center rounded-[6px] px-1.5 text-[11px] font-semibold transition-colors cursor-pointer",
                      active
                        ? "text-background"
                        : "bg-white/[0.07] text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="active-eq-preset"
                        transition={{ type: "spring", stiffness: 450, damping: 32 }}
                        className="absolute inset-0 rounded-[6px] bg-foreground/85"
                      />
                    )}
                    <span className="relative truncate">{preset.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 10-band graphic sliders */}
      <div className="grid grid-cols-10">
        {EQ_FREQUENCIES.map((freq, idx) => (
          <EqBandSlider
            key={freq}
            frequencyHz={freq}
            frequencyLabel={EQ_FREQUENCY_LABELS[idx]}
            value={eqGains[idx] ?? 0}
            dimmed={!isEqEnabled}
            onChange={(val) => setEqBandGain(idx, val)}
          />
        ))}
      </div>
    </div>
  );
});

export function PlaybackOptions() {
  const effects = useAudioEffects();
  const [openMenu, setOpenMenu] = useState<"eq" | "speed" | null>(null);
  const [popupLeft, setPopupLeft] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const eqBtnRef = useRef<HTMLButtonElement>(null);
  const speedBtnRef = useRef<HTMLButtonElement>(null);

  const toggleMenu = (kind: "eq" | "speed") => {
    setOpenMenu((prev) => {
      const next = prev === kind ? null : kind;
      if (next && typeof window !== "undefined") {
        const anchor = (next === "eq" ? eqBtnRef.current : speedBtnRef.current)?.getBoundingClientRect();
        if (anchor) {
          const POPOVER_W = 304;
          const PAD = 12;
          const centered = anchor.left + anchor.width / 2 - POPOVER_W / 2;
          const clamped = Math.max(PAD, Math.min(window.innerWidth - POPOVER_W - PAD, centered));
          setPopupLeft(clamped);
        }
      }
      return next;
    });
  };

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [openMenu]);

  const eqActive = isEqActiveEffect(effects);
  const speedActive = isSpeedPitchActiveEffect(effects);

  return (
    <div ref={rootRef} className="relative flex items-center gap-0.5">
      <AnimatePresence>
        {openMenu && (
          <motion.div
            key={openMenu}
            initial={{ opacity: 0, y: 10, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.985 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            onPointerDown={(e) => e.stopPropagation()}
            style={popupLeft !== null ? { left: popupLeft } : { right: 16 }}
            className="fixed bottom-[86px] z-[95] w-[304px] rounded-[14px] p-4 bg-popover/95 border border-border/50 shadow-2xl backdrop-blur-2xl backdrop-saturate-150"
          >
            {openMenu === "eq" ? <EqualizerPopover /> : <SpeedPitchPopover />}
          </motion.div>
        )}
      </AnimatePresence>

      <Tooltip content="Equalizer">
        <button
          ref={eqBtnRef}
          type="button"
          onClick={() => toggleMenu("eq")}
          aria-label="Equalizer"
          aria-expanded={openMenu === "eq"}
          className={cn(
            "relative flex size-8 items-center justify-center rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            openMenu === "eq"
              ? "bg-white/[0.12] text-foreground"
              : eqActive
                ? "text-primary bg-white/[0.06] hover:bg-white/[0.1]"
                : "text-muted-foreground hover:text-foreground hover:bg-white/[0.06]",
          )}
        >
          <Tuning2Icon size={17} />
        </button>
      </Tooltip>

      <Tooltip content="Speed & Pitch">
        <button
          ref={speedBtnRef}
          type="button"
          onClick={() => toggleMenu("speed")}
          aria-label="Speed & Pitch"
          aria-expanded={openMenu === "speed"}
          className={cn(
            "relative flex size-8 items-center justify-center rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            openMenu === "speed"
              ? "bg-white/[0.12] text-foreground"
              : speedActive
                ? "text-primary bg-white/[0.06] hover:bg-white/[0.1]"
                : "text-muted-foreground hover:text-foreground hover:bg-white/[0.06]",
          )}
        >
          <PlaybackSpeedIcon size={17} />
        </button>
      </Tooltip>
    </div>
  );
}
