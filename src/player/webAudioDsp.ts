/**
 * Web Audio API DSP graph for the HTML <audio> native engine:
 * - Anti-clipping preamp + 10-band peaking BiquadFilter EQ (32..16k Hz, Q = 1.4)
 * - 120 Hz high-pass -> 2.8s procedural stereo ConvolverNode reverb
 */

import {
  type AudioEffectsState,
  EQ_FREQUENCIES,
  EQ_Q,
  computeEqPreampDb,
} from "../ui/settings/audioEffects";

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

function canUseWebAudioForUrl(sourceUrl?: string): boolean {
  if (!sourceUrl) return true; // Blob / object URL
  if (sourceUrl.startsWith("blob:") || sourceUrl.startsWith("data:") || sourceUrl.startsWith("asset:")) {
    return true;
  }
  try {
    const parsed = new URL(sourceUrl, window.location.href);
    return (
      parsed.origin === window.location.origin ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost"
    );
  } catch {
    return false;
  }
}

function createStereoImpulseResponse(ctx: AudioContext, durationSec = 2.8, decay = 3.2): AudioBuffer {
  const sampleRate = ctx.sampleRate || 48000;
  const length = Math.max(1, Math.round(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      const white = Math.random() * 2 - 1;
      // Soft high-frequency rolloff inside the tail for warm room acoustics
      lp = lp * 0.45 + white * 0.55;
      data[i] = lp * Math.pow(1 - t, decay) * 0.55;
    }
  }
  return buffer;
}

export class WebAudioDspGraph {
  private ctx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private attachedElement: HTMLAudioElement | null = null;
  private preamp: GainNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private convolver: ConvolverNode | null = null;
  private isBypassedForOrigin = false;

  attach(audio: HTMLAudioElement, sourceUrl?: string): void {
    if (this.attachedElement === audio) return;
    this.detach();

    if (!canUseWebAudioForUrl(sourceUrl) || typeof AudioContext === "undefined") {
      this.isBypassedForOrigin = true;
      return;
    }
    this.isBypassedForOrigin = false;

    try {
      const ctx = this.ctx ?? new AudioContext();
      this.ctx = ctx;

      const source = ctx.createMediaElementSource(audio);
      const preamp = ctx.createGain();
      const filters = EQ_FREQUENCIES.map((freq) => {
        const filter = ctx.createBiquadFilter();
        filter.type = "peaking";
        filter.frequency.value = freq;
        filter.Q.value = EQ_Q;
        filter.gain.value = 0;
        return filter;
      });

      const dryGain = ctx.createGain();
      dryGain.gain.value = 1;
      const wetGain = ctx.createGain();
      wetGain.gain.value = 0;

      const highpass = ctx.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 120;

      const convolver = ctx.createConvolver();
      convolver.buffer = createStereoImpulseResponse(ctx);

      source.connect(preamp);
      let head: AudioNode = preamp;
      for (const f of filters) {
        head.connect(f);
        head = f;
      }
      head.connect(dryGain);
      dryGain.connect(ctx.destination);

      head.connect(highpass);
      highpass.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(ctx.destination);

      this.attachedElement = audio;
      this.sourceNode = source;
      this.preamp = preamp;
      this.filters = filters;
      this.dryGain = dryGain;
      this.wetGain = wetGain;
      this.highpass = highpass;
      this.convolver = convolver;
    } catch {
      this.isBypassedForOrigin = true;
    }
  }

  apply(effects: AudioEffectsState): void {
    if (this.isBypassedForOrigin || !this.ctx || !this.preamp || this.filters.length === 0) return;

    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }

    const now = this.ctx.currentTime;
    const preampDb = computeEqPreampDb(effects.eqGains, effects.isEqEnabled);
    this.preamp.gain.setTargetAtTime(dbToGain(preampDb), now, 0.015);

    for (let i = 0; i < this.filters.length; i += 1) {
      const gainDb = effects.isEqEnabled ? (effects.eqGains[i] ?? 0) : 0;
      this.filters[i].gain.setTargetAtTime(gainDb, now, 0.015);
    }

    if (this.dryGain && this.wetGain) {
      const wet = effects.isReverbEnabled ? effects.reverbLevel * 0.55 : 0;
      const dry = effects.isReverbEnabled ? Math.max(0.6, 1 - effects.reverbLevel * 0.25) : 1;
      this.dryGain.gain.setTargetAtTime(dry, now, 0.025);
      this.wetGain.gain.setTargetAtTime(wet, now, 0.025);
    }
  }

  detach(): void {
    try {
      this.sourceNode?.disconnect();
      this.preamp?.disconnect();
      for (const f of this.filters) f.disconnect();
      this.dryGain?.disconnect();
      this.wetGain?.disconnect();
      this.highpass?.disconnect();
      this.convolver?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    this.attachedElement = null;
    this.sourceNode = null;
    this.preamp = null;
    this.filters = [];
    this.dryGain = null;
    this.wetGain = null;
    this.highpass = null;
    this.convolver = null;
  }

  destroy(): void {
    this.detach();
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }
}
