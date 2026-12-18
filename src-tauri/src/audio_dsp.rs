/*!
 * Real-time audio DSP pipeline for the Rust playback engine:
 * - Instantaneous Catmull-Rom 4-point cubic varispeed resampler inside `DspSource`
 *   so speed changes take effect on the very next frame (bypassing `rodio::UniformSourceIterator`
 *   span caching)
 * - Dual-tap Hann-windowed granular pitch shifter for key-locked speed/pitch control
 * - High-precision (f64) 10-band peaking EQ (Liner frequencies, Q = 1.4) with
 *   cascaded frequency-response peak headroom + smoothed preamp (zero bass clipping/noise)
 * - Stereo Schroeder reverb (4 damped comb filters + 2 allpass filters + 120 Hz HP)
 * - Sample-accurate input media clock (`SourcePosition`) decoupled from playback speed
 */

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rodio::source::SeekError;
use rodio::{ChannelCount, SampleRate, Source};

pub const EQ_BANDS: [f64; 10] = [
    32.0, 64.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];
const EQ_Q: f64 = 1.4;
const MAX_CHANNELS: usize = 8;
const PITCH_BUF_LEN: usize = 8192;
const PITCH_WIN_LEN: usize = 2048;

/// Tracks true input source media time in seconds before `rodio::Speed` resampling.
pub(crate) struct SourcePosition {
    base_sec_bits: AtomicU64,
    frames_since_seek: AtomicU64,
    sample_rate_hz: AtomicU32,
}

impl SourcePosition {
    pub fn new(sample_rate_hz: u32) -> Self {
        Self {
            base_sec_bits: AtomicU64::new(0.0_f64.to_bits()),
            frames_since_seek: AtomicU64::new(0),
            sample_rate_hz: AtomicU32::new(sample_rate_hz.max(8000)),
        }
    }

    #[inline]
    pub fn set_sample_rate(&self, sample_rate_hz: u32) {
        self.sample_rate_hz.store(sample_rate_hz.max(8000), Ordering::Relaxed);
    }

    #[inline]
    pub fn record_seek(&self, pos_sec: f64) {
        self.base_sec_bits.store(pos_sec.max(0.0).to_bits(), Ordering::Release);
        self.frames_since_seek.store(0, Ordering::Release);
    }

    #[inline]
    pub fn advance_frame(&self) {
        self.frames_since_seek.fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn get_sec(&self) -> f64 {
        let base = f64::from_bits(self.base_sec_bits.load(Ordering::Acquire));
        let frames = self.frames_since_seek.load(Ordering::Acquire) as f64;
        let sr = self.sample_rate_hz.load(Ordering::Relaxed).max(8000) as f64;
        (base + frames / sr).max(0.0)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct DspSettings {
    pub is_eq_enabled: bool,
    pub eq_gains: [f32; 10],
    pub is_reverb_enabled: bool,
    pub reverb_level: f32,
    pub pitch_shift_ratio: f32,
    pub sink_speed: f32,
}

impl Default for DspSettings {
    fn default() -> Self {
        Self {
            is_eq_enabled: false,
            eq_gains: [0.0; 10],
            is_reverb_enabled: false,
            reverb_level: 0.35,
            pitch_shift_ratio: 1.0,
            sink_speed: 1.0,
        }
    }
}

pub(crate) struct DspController {
    generation: AtomicU64,
    settings: Mutex<DspSettings>,
}

impl DspController {
    pub fn new() -> Self {
        Self {
            generation: AtomicU64::new(1),
            settings: Mutex::new(DspSettings::default()),
        }
    }

    pub fn update(&self, mut next: DspSettings) {
        next.reverb_level = next.reverb_level.clamp(0.0, 1.0);
        next.pitch_shift_ratio = next.pitch_shift_ratio.clamp(0.25, 4.0);
        next.sink_speed = if next.sink_speed.is_finite() {
            next.sink_speed.clamp(0.25, 4.0)
        } else {
            1.0
        };
        for g in &mut next.eq_gains {
            *g = g.clamp(-12.0, 12.0);
        }
        if let Ok(mut guard) = self.settings.lock() {
            *guard = next;
            self.generation.fetch_add(1, Ordering::Release);
        }
    }

    pub fn set_speed(&self, speed: f32) {
        let clamped = if speed.is_finite() {
            speed.clamp(0.25, 4.0)
        } else {
            1.0
        };
        if let Ok(mut guard) = self.settings.lock() {
            guard.sink_speed = clamped;
            self.generation.fetch_add(1, Ordering::Release);
        }
    }

    pub fn snapshot(&self) -> (u64, DspSettings) {
        let gen = self.generation.load(Ordering::Acquire);
        let cfg = self
            .settings
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        (gen, cfg)
    }

    #[inline]
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }
}

#[derive(Clone, Copy, Default)]
struct BiquadCoeffs {
    active: bool,
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

#[derive(Clone, Copy, Default)]
struct BiquadState {
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl BiquadCoeffs {
    fn peaking(sample_rate: f64, freq: f64, q: f64, gain_db: f64) -> Self {
        if gain_db.abs() < 0.05 || sample_rate <= 0.0 || freq >= sample_rate * 0.48 {
            return Self::default();
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * std::f64::consts::PI * freq / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * q);

        let a0 = 1.0 + alpha / a;
        let inv_a0 = 1.0 / a0;
        Self {
            active: true,
            b0: (1.0 + alpha * a) * inv_a0,
            b1: (-2.0 * cos_w0) * inv_a0,
            b2: (1.0 - alpha * a) * inv_a0,
            a1: (-2.0 * cos_w0) * inv_a0,
            a2: (1.0 - alpha / a) * inv_a0,
        }
    }

    fn magnitude_at(&self, w: f64) -> f64 {
        if !self.active {
            return 1.0;
        }
        let cos1 = w.cos();
        let sin1 = -w.sin();
        let cos2 = (2.0 * w).cos();
        let sin2 = -(2.0 * w).sin();

        let num_re = self.b0 + self.b1 * cos1 + self.b2 * cos2;
        let num_im = self.b1 * sin1 + self.b2 * sin2;
        let den_re = 1.0 + self.a1 * cos1 + self.a2 * cos2;
        let den_im = self.a1 * sin1 + self.a2 * sin2;

        let num_mag2 = num_re * num_re + num_im * num_im;
        let den_mag2 = (den_re * den_re + den_im * den_im).max(1e-18);
        (num_mag2 / den_mag2).sqrt()
    }

    #[inline]
    fn process(&self, s: &mut BiquadState, x: f64) -> f64 {
        if !self.active {
            return x;
        }
        let y = self.b0 * x + self.b1 * s.x1 + self.b2 * s.x2 - self.a1 * s.y1 - self.a2 * s.y2;
        s.x2 = s.x1;
        s.x1 = x;
        s.y2 = s.y1;
        s.y1 = if y.is_finite() { y } else { 0.0 };
        s.y1
    }
}

fn compute_cascade_peak_linear(coeffs: &[BiquadCoeffs; 10], sample_rate: f64) -> f64 {
    let mut peak = 1.0_f64;
    let steps = 48;
    let min_log = 22.0_f64.ln();
    let max_log = (sample_rate * 0.45).max(1000.0).ln();
    for i in 0..=steps {
        let frac = (i as f64) / (steps as f64);
        let freq = (min_log + (max_log - min_log) * frac).exp();
        let w = 2.0 * std::f64::consts::PI * freq / sample_rate;
        let mut mag = 1.0_f64;
        for c in coeffs {
            mag *= c.magnitude_at(w);
        }
        if mag > peak {
            peak = mag;
        }
    }
    peak
}

struct CombFilter {
    buf: Vec<f32>,
    idx: usize,
    filter_store: f32,
}

impl CombFilter {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(16)],
            idx: 0,
            filter_store: 0.0,
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
        self.filter_store = 0.0;
    }

    #[inline]
    fn process(&mut self, input: f32, feedback: f32, damp: f32) -> f32 {
        let out = self.buf[self.idx];
        self.filter_store = out * (1.0 - damp) + self.filter_store * damp;
        let next = input + self.filter_store * feedback;
        self.buf[self.idx] = if next.is_finite() { next } else { 0.0 };
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        out
    }
}

struct AllpassFilter {
    buf: Vec<f32>,
    idx: usize,
}

impl AllpassFilter {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(8)],
            idx: 0,
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
    }

    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let buf_out = self.buf[self.idx];
        let out = -input + buf_out;
        let next = input + buf_out * 0.5;
        self.buf[self.idx] = if next.is_finite() { next } else { 0.0 };
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        out
    }
}

struct ChannelReverb {
    combs: [CombFilter; 4],
    allpasses: [AllpassFilter; 2],
    hp_x1: f32,
    hp_y1: f32,
}

impl ChannelReverb {
    fn new(sample_rate: f32, stereo_offset: usize) -> Self {
        let scale = (sample_rate / 44100.0).max(0.5);
        let len = |base: usize| (((base + stereo_offset) as f32) * scale).round() as usize;
        Self {
            combs: [
                CombFilter::new(len(1557)),
                CombFilter::new(len(1617)),
                CombFilter::new(len(1491)),
                CombFilter::new(len(1422)),
            ],
            allpasses: [
                AllpassFilter::new(len(225)),
                AllpassFilter::new(len(556)),
            ],
            hp_x1: 0.0,
            hp_y1: 0.0,
        }
    }

    fn reset(&mut self) {
        for c in &mut self.combs {
            c.reset();
        }
        for a in &mut self.allpasses {
            a.reset();
        }
        self.hp_x1 = 0.0;
        self.hp_y1 = 0.0;
    }

    #[inline]
    fn process(&mut self, dry: f32, feedback: f32) -> f32 {
        // Light ~120 Hz high-pass before reverb keeps sub-bass focused
        let hp = dry - self.hp_x1 + 0.985 * self.hp_y1;
        self.hp_x1 = dry;
        self.hp_y1 = if hp.is_finite() { hp } else { 0.0 };

        let x = self.hp_y1 * 0.085;
        let mut sum = 0.0;
        for c in &mut self.combs {
            sum += c.process(x, feedback, 0.28);
        }
        let mut y = sum;
        for a in &mut self.allpasses {
            y = a.process(y);
        }
        y
    }
}

struct PitchShifter {
    bufs: [[f32; PITCH_BUF_LEN]; 2],
    write_pos: usize,
    phase: f32,
}

impl PitchShifter {
    fn new() -> Self {
        Self {
            bufs: [[0.0; PITCH_BUF_LEN]; 2],
            write_pos: 0,
            phase: 0.0,
        }
    }

    fn reset(&mut self) {
        for ch in &mut self.bufs {
            ch.fill(0.0);
        }
        self.write_pos = 0;
        self.phase = 0.0;
    }

    #[inline]
    fn read_frac(buf: &[f32; PITCH_BUF_LEN], write_pos: usize, delay_samples: f32) -> f32 {
        let len = PITCH_BUF_LEN as f32;
        let mut r = write_pos as f32 - delay_samples;
        while r < 0.0 {
            r += len;
        }
        let idx0 = (r as usize) % PITCH_BUF_LEN;
        let idx1 = (idx0 + 1) % PITCH_BUF_LEN;
        let frac = r - r.floor();
        buf[idx0] * (1.0 - frac) + buf[idx1] * frac
    }

    #[inline]
    fn write_sample(&mut self, ch: usize, sample: f32) {
        if ch < 2 {
            self.bufs[ch][self.write_pos] = sample;
        }
    }

    #[inline]
    fn read_shifted(&self, ch: usize) -> f32 {
        let buf = &self.bufs[ch.min(1)];
        let p0 = self.phase;
        let p1 = (p0 + 0.5).fract();

        let d0 = 64.0 + p0 * (PITCH_WIN_LEN as f32);
        let d1 = 64.0 + p1 * (PITCH_WIN_LEN as f32);

        let w0 = 0.5 * (1.0 - (2.0 * std::f32::consts::PI * p0).cos());
        let w1 = 0.5 * (1.0 - (2.0 * std::f32::consts::PI * p1).cos());

        Self::read_frac(buf, self.write_pos, d0) * w0 + Self::read_frac(buf, self.write_pos, d1) * w1
    }

    #[inline]
    fn advance_frame(&mut self, ratio: f32) {
        self.write_pos = (self.write_pos + 1) % PITCH_BUF_LEN;
        let delta = (1.0 - ratio) / (PITCH_WIN_LEN as f32);
        self.phase = (self.phase + delta).rem_euclid(1.0);
    }
}

pub(crate) struct DspSource<S> {
    inner: S,
    controller: Arc<DspController>,
    position: Arc<SourcePosition>,
    applied_gen: u64,
    settings: DspSettings,
    last_sample_rate: u32,
    channels: usize,
    channel_cursor: usize,
    resamp_frames: [[f32; MAX_CHANNELS]; 4],
    resamp_pos: f64,
    resamp_primed: bool,
    resamp_tail_left: u8,
    resamp_done: bool,
    cur_frame: [f32; MAX_CHANNELS],
    eq_coeffs: [BiquadCoeffs; 10],
    eq_states: [[BiquadState; 10]; MAX_CHANNELS],
    preamp_target: f64,
    preamp_smooth: f64,
    reverbs: Vec<ChannelReverb>,
    wet_env: f32,
    pitch_shifter: PitchShifter,
    pitch_mix: f32,
}

impl<S: Source<Item = f32>> DspSource<S> {
    pub fn new(inner: S, controller: Arc<DspController>, position: Arc<SourcePosition>) -> Self {
        let sample_rate = inner.sample_rate().get().max(8000);
        let channels = (inner.channels().get() as usize).clamp(1, MAX_CHANNELS);
        position.set_sample_rate(sample_rate);
        let (gen, settings) = controller.snapshot();

        let mut source = Self {
            inner,
            controller,
            position,
            applied_gen: gen,
            settings,
            last_sample_rate: sample_rate,
            channels,
            channel_cursor: 0,
            resamp_frames: [[0.0; MAX_CHANNELS]; 4],
            resamp_pos: 0.0,
            resamp_primed: false,
            resamp_tail_left: 0,
            resamp_done: false,
            cur_frame: [0.0; MAX_CHANNELS],
            eq_coeffs: [BiquadCoeffs::default(); 10],
            eq_states: [[BiquadState::default(); 10]; MAX_CHANNELS],
            preamp_target: 1.0,
            preamp_smooth: 1.0,
            reverbs: vec![
                ChannelReverb::new(sample_rate as f32, 0),
                ChannelReverb::new(sample_rate as f32, 23),
            ],
            wet_env: 0.0,
            pitch_shifter: PitchShifter::new(),
            pitch_mix: 0.0,
        };
        source.rebuild_filters();
        source.preamp_smooth = source.preamp_target;
        source
    }

    fn reset_resampler(&mut self) {
        self.resamp_frames = [[0.0; MAX_CHANNELS]; 4];
        self.resamp_pos = 0.0;
        self.resamp_primed = false;
        self.resamp_tail_left = 0;
        self.resamp_done = false;
        self.cur_frame = [0.0; MAX_CHANNELS];
    }

    fn pull_input_frame(&mut self) -> Option<[f32; MAX_CHANNELS]> {
        let first = self.inner.next()?;
        let mut frame = [0.0_f32; MAX_CHANNELS];
        frame[0] = first;
        for ch in 1..self.channels {
            frame[ch] = match self.inner.next() {
                Some(s) => s,
                None => return None,
            };
        }
        self.position.advance_frame();
        Some(frame)
    }

    fn prime_resampler(&mut self) {
        self.resamp_primed = true;
        self.resamp_pos = 0.0;
        let Some(f0) = self.pull_input_frame() else {
            self.resamp_done = true;
            return;
        };
        self.resamp_frames[0] = f0;
        self.resamp_frames[1] = f0;
        if let Some(f1) = self.pull_input_frame() {
            self.resamp_frames[2] = f1;
            if let Some(f2) = self.pull_input_frame() {
                self.resamp_frames[3] = f2;
                self.resamp_tail_left = 2;
            } else {
                self.resamp_frames[3] = f1;
                self.resamp_tail_left = 1;
            }
        } else {
            self.resamp_frames[2] = f0;
            self.resamp_frames[3] = f0;
            self.resamp_tail_left = 0;
        }
    }

    #[inline]
    fn catmull_rom(p0: f32, p1: f32, p2: f32, p3: f32, t: f32) -> f32 {
        if t <= 1e-6 {
            return p1;
        }
        let t2 = t * t;
        let t3 = t2 * t;
        0.5 * ((2.0 * p1)
            + (-p0 + p2) * t
            + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
            + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3)
    }

    fn next_resampled_frame(&mut self) -> bool {
        if !self.resamp_primed {
            self.prime_resampler();
        }
        if self.resamp_done {
            return false;
        }

        let t = self.resamp_pos as f32;
        for ch in 0..self.channels {
            self.cur_frame[ch] = Self::catmull_rom(
                self.resamp_frames[0][ch],
                self.resamp_frames[1][ch],
                self.resamp_frames[2][ch],
                self.resamp_frames[3][ch],
                t,
            );
        }

        let step = (self.settings.sink_speed as f64).clamp(0.25, 4.0);
        self.resamp_pos += step;
        while self.resamp_pos >= 1.0 {
            self.resamp_pos -= 1.0;
            self.resamp_frames[0] = self.resamp_frames[1];
            self.resamp_frames[1] = self.resamp_frames[2];
            self.resamp_frames[2] = self.resamp_frames[3];
            if let Some(next_f) = self.pull_input_frame() {
                self.resamp_frames[3] = next_f;
            } else {
                self.resamp_frames[3] = self.resamp_frames[2];
                if self.resamp_tail_left == 0 {
                    self.resamp_done = true;
                    break;
                }
                self.resamp_tail_left -= 1;
            }
        }
        true
    }

    fn rebuild_filters(&mut self) {
        let sr = self.last_sample_rate as f64;
        if !self.settings.is_eq_enabled {
            self.eq_coeffs = [BiquadCoeffs::default(); 10];
            self.preamp_target = 1.0;
            return;
        }
        for (i, &freq) in EQ_BANDS.iter().enumerate() {
            let g = self.settings.eq_gains[i] as f64;
            self.eq_coeffs[i] = BiquadCoeffs::peaking(sr, freq, EQ_Q, g);
        }
        let peak_mag = compute_cascade_peak_linear(&self.eq_coeffs, sr);
        // Reserve ~1 dB true headroom below 0 dBFS so cumulative bass curves never saturate
        self.preamp_target = if peak_mag > 1.02 {
            (0.89 / peak_mag).clamp(0.1, 1.0)
        } else {
            1.0
        };
    }

    fn sync_params_if_changed(&mut self) {
        let sr = self.inner.sample_rate().get().max(8000);
        let ch = (self.inner.channels().get() as usize).clamp(1, MAX_CHANNELS);
        let gen = self.controller.generation();
        if gen != self.applied_gen || sr != self.last_sample_rate || ch != self.channels {
            if sr != self.last_sample_rate {
                self.position.set_sample_rate(sr);
                self.reverbs = vec![
                    ChannelReverb::new(sr as f32, 0),
                    ChannelReverb::new(sr as f32, 23),
                ];
            }
            self.last_sample_rate = sr;
            self.channels = ch;
            let (next_gen, next_cfg) = self.controller.snapshot();
            self.applied_gen = next_gen;
            self.settings = next_cfg;
            self.rebuild_filters();
        }
    }
}

#[inline]
fn soft_limit(x: f32) -> f32 {
    let ax = x.abs();
    if ax <= 0.985 {
        x
    } else {
        x.signum() * (0.985 + 0.015 * ((ax - 0.985) / 0.15).tanh())
    }
}

impl<S: Source<Item = f32>> Iterator for DspSource<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        let ch = self.channel_cursor;
        if ch == 0 {
            self.sync_params_if_changed();
            if !self.next_resampled_frame() {
                return None;
            }
            self.preamp_smooth += (self.preamp_target - self.preamp_smooth) * 0.002;
        }
        let raw = self.cur_frame[ch];
        self.channel_cursor += 1;
        if self.channel_cursor >= self.channels {
            self.channel_cursor = 0;
        }

        let mut sample = raw;

        // 1. Key-locked Pitch Shifter (only active when ratio deviates from 1.0)
        let ratio = self.settings.pitch_shift_ratio;
        let pitch_active = (ratio - 1.0).abs() > 0.004;
        if pitch_active || self.pitch_mix > 0.001 {
            self.pitch_shifter.write_sample(ch, sample);
            if ch == 0 {
                let target_pmix = if pitch_active { 1.0 } else { 0.0 };
                self.pitch_mix += (target_pmix - self.pitch_mix) * 0.003;
            }
            let shifted = self.pitch_shifter.read_shifted(ch);
            sample = sample * (1.0 - self.pitch_mix) + shifted * self.pitch_mix;
            if self.channel_cursor == 0 {
                self.pitch_shifter.advance_frame(ratio);
            }
        }

        // 2. High-precision f64 10-Band Peaking EQ + Smoothed Preamp
        if self.settings.is_eq_enabled || (self.preamp_smooth - 1.0).abs() > 0.001 {
            let mut s64 = (sample as f64) * self.preamp_smooth;
            if self.settings.is_eq_enabled {
                let states = &mut self.eq_states[ch];
                for band in 0..10 {
                    s64 = self.eq_coeffs[band].process(&mut states[band], s64);
                }
            }
            sample = s64 as f32;
        }

        // 3. Stereo Schroeder Reverb
        let target_wet = if self.settings.is_reverb_enabled {
            self.settings.reverb_level * 0.50
        } else {
            0.0
        };
        if ch == 0 {
            self.wet_env += (target_wet - self.wet_env) * 0.0015;
        }
        if self.wet_env > 0.0005 || target_wet > 0.0005 {
            let rev_idx = ch.min(self.reverbs.len() - 1);
            let feedback = 0.78 + self.settings.reverb_level * 0.14;
            let wet = self.reverbs[rev_idx].process(sample, feedback);
            sample = sample * (1.0 - self.wet_env * 0.25) + wet * self.wet_env;
        }

        Some(soft_limit(sample))
    }
}

impl<S: Source<Item = f32>> Source for DspSource<S> {
    #[inline]
    fn current_span_len(&self) -> Option<usize> {
        self.inner.current_span_len()
    }

    #[inline]
    fn channels(&self) -> ChannelCount {
        self.inner.channels()
    }

    #[inline]
    fn sample_rate(&self) -> SampleRate {
        self.inner.sample_rate()
    }

    #[inline]
    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }

    fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
        let res = self.inner.try_seek(position);
        self.channel_cursor = 0;
        self.reset_resampler();
        for band_states in &mut self.eq_states {
            for st in band_states {
                *st = BiquadState::default();
            }
        }
        for rev in &mut self.reverbs {
            rev.reset();
        }
        self.pitch_shifter.reset();
        if res.is_ok() {
            self.position.record_seek(position.as_secs_f64());
        }
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::num::NonZero;

    struct TestToneSource {
        total_frames: usize,
        cursor: usize,
        channels: u16,
        sample_rate: u32,
        freq_hz: f32,
    }

    impl TestToneSource {
        fn new(total_frames: usize, channels: u16, sample_rate: u32, freq_hz: f32) -> Self {
            Self {
                total_frames,
                cursor: 0,
                channels,
                sample_rate,
                freq_hz,
            }
        }
    }

    impl Iterator for TestToneSource {
        type Item = f32;

        fn next(&mut self) -> Option<f32> {
            let ch_count = self.channels as usize;
            let frame_idx = self.cursor / ch_count;
            if frame_idx >= self.total_frames {
                return None;
            }
            let sample = (2.0
                * std::f32::consts::PI
                * self.freq_hz
                * (frame_idx as f32 / self.sample_rate as f32))
                .sin()
                * 0.9;
            self.cursor += 1;
            Some(sample)
        }
    }

    impl Source for TestToneSource {
        fn current_span_len(&self) -> Option<usize> {
            None
        }

        fn channels(&self) -> ChannelCount {
            NonZero::new(self.channels).unwrap()
        }

        fn sample_rate(&self) -> SampleRate {
            NonZero::new(self.sample_rate).unwrap()
        }

        fn total_duration(&self) -> Option<Duration> {
            Some(Duration::from_secs_f64(
                self.total_frames as f64 / self.sample_rate as f64,
            ))
        }

        fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
            let frame = (position.as_secs_f64() * self.sample_rate as f64).round() as usize;
            self.cursor = frame.min(self.total_frames) * (self.channels as usize);
            Ok(())
        }
    }

    #[test]
    fn live_speed_change_updates_mid_stream_and_position_clock() {
        let sr = 48_000_u32;
        let controller = Arc::new(DspController::new());
        let position = Arc::new(SourcePosition::new(sr));
        let inner = TestToneSource::new(sr as usize * 3, 2, sr, 440.0);
        let mut dsp = DspSource::new(inner, controller.clone(), position.clone());

        // Emit 0.5s at 1.0x -> source position should advance ~0.5s
        for _ in 0..(sr as usize) {
            assert!(dsp.next().is_some());
        }
        let pos_after_1x = position.get_sec();
        assert!(
            (pos_after_1x - 0.5).abs() < 0.01,
            "expected ~0.5s at 1.0x, got {pos_after_1x}"
        );

        // Switch live to 0.8x on the very same stream (no new track/span)
        controller.set_speed(0.8);
        // Consume 1.0 output second (sr frames * 2 channels) -> source should advance ~0.8s
        for _ in 0..(sr as usize * 2) {
            assert!(dsp.next().is_some());
        }
        let pos_after_08x = position.get_sec();
        assert!(
            ((pos_after_08x - pos_after_1x) - 0.8).abs() < 0.01,
            "expected +0.8s delta at 0.8x, got {}",
            pos_after_08x - pos_after_1x
        );

        // Switch live back to 1.0x -> source should advance ~1.0s per output second again
        controller.set_speed(1.0);
        for _ in 0..(sr as usize * 2) {
            assert!(dsp.next().is_some());
        }
        let pos_after_back_1x = position.get_sec();
        assert!(
            ((pos_after_back_1x - pos_after_08x) - 1.0).abs() < 0.01,
            "expected +1.0s delta back at 1.0x, got {}",
            pos_after_back_1x - pos_after_08x
        );
    }

    #[test]
    fn heavy_bass_boost_has_zero_clipping_noise() {
        let sr = 48_000_u32;
        let controller = Arc::new(DspController::new());
        controller.update(DspSettings {
            is_eq_enabled: true,
            eq_gains: [12.0, 11.0, 8.0, 3.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            is_reverb_enabled: false,
            reverb_level: 0.0,
            pitch_shift_ratio: 1.0,
            sink_speed: 1.0,
        });
        let position = Arc::new(SourcePosition::new(sr));
        let inner = TestToneSource::new(sr as usize / 2, 2, sr, 60.0);
        let mut dsp = DspSource::new(inner, controller, position);

        let mut peak = 0.0_f32;
        while let Some(s) = dsp.next() {
            peak = peak.max(s.abs());
        }
        assert!(
            peak > 0.1 && peak <= 0.96,
            "expected clean headroom under heavy +12dB bass boost, got peak={peak}"
        );
    }
}
