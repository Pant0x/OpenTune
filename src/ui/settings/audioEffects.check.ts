/**
 * Self-check for audioEffects (10-band EQ presets, preamp, key-locked vs linked rates).
 */
export {};

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  check(actual === expected, `${message}: expected ${String(expected)}, got ${String(actual)}`);
}

const {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  clampEqGain,
  computeEffectiveRates,
  computeEqPreampDb,
  findMatchingEqPreset,
  getAudioEffectsState,
  resetTransientSpeedPitchReverbIfNeeded,
  setEffectsPlaybackRate,
  setIsReverbEnabled,
  setKeepSpeedAcrossTracks,
  setPitchSemitones,
} = (await import("./audioEffects")) as typeof import("./audioEffects");

equal(EQ_FREQUENCIES.length, 10, "has 10 EQ bands");
equal(EQ_PRESETS.length, 24, "has 24 Liner EQ presets");
for (const preset of EQ_PRESETS) {
  equal(preset.gains.length, 10, `preset ${preset.id} has 10 gains`);
}

equal(clampEqGain(-20), -12, "clamps EQ floor to -12 dB");
equal(clampEqGain(25), 12, "clamps EQ ceiling to +12 dB");
equal(clampEqGain(3.26), 3.5, "rounds EQ gain to 0.5 dB steps");

equal(computeEqPreampDb([6, 2, 0, 0, 0, 0, 0, 0, 0, 0], false), 0, "preamp off when EQ disabled");
check(computeEqPreampDb([6, 2, 0, 0, 0, 0, 0, 0, 0, 0], true) <= -6, "preamp covers single/stacked boosts");
check(computeEqPreampDb([9, 8, 5, 1, -1, 0, 0, 0, 0, 0], true) < -11, "deep bass calculates cumulative filter peak headroom");
equal(computeEqPreampDb([-3, -2, 0, 0, 0, 0, 0, 0, 0, 0], true), 0, "preamp stays 0 on cuts only");

const linked = computeEffectiveRates({
  playbackRate: 0.8,
  pitchSemitones: 0,
  isPitchLinked: true,
});
equal(linked.sinkSpeed, 0.8, "linked sinkSpeed matches rate");
equal(linked.pitchShiftRatio, 1, "linked mode bypasses pitch shifter");

const keyLocked = computeEffectiveRates({
  playbackRate: 0.8,
  pitchSemitones: 0,
  isPitchLinked: false,
});
equal(keyLocked.sinkSpeed, 0.8, "key-locked sinkSpeed matches rate");
check(Math.abs(keyLocked.pitchShiftRatio - 1.25) < 0.001, "key-locked compensates speed transposition");

const bass = EQ_PRESETS.find((p) => p.id === "bass");
check(bass !== undefined, "bass preset exists");
const matched = bass ? findMatchingEqPreset([...bass.gains]) : null;
equal(matched?.id, "bass", "matches Liner bass preset by gains");

setEffectsPlaybackRate(0.8);
setPitchSemitones(-2);
setIsReverbEnabled(true);
setKeepSpeedAcrossTracks(true);
resetTransientSpeedPitchReverbIfNeeded();
equal(getAudioEffectsState().playbackRate, 0.8, "keeps speed across tracks when enabled");
equal(getAudioEffectsState().pitchSemitones, -2, "keeps pitch across tracks when enabled");
equal(getAudioEffectsState().isReverbEnabled, true, "keeps reverb across tracks when enabled");

setKeepSpeedAcrossTracks(false);
resetTransientSpeedPitchReverbIfNeeded();
equal(getAudioEffectsState().playbackRate, 1, "resets speed when keep across tracks is off");
equal(getAudioEffectsState().pitchSemitones, 0, "resets pitch when keep across tracks is off");
equal(getAudioEffectsState().isReverbEnabled, false, "resets reverb when keep across tracks is off");

console.log("audioEffects: ok");
