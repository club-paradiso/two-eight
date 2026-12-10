/**
 * Deterministic synthetic audio for the audio engine's tests (no fixture files).
 * Not used by the app; nothing here is imported by production code.
 */

/** Small seeded PRNG (mulberry32) returning uniform values in [0, 1). */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample (Box–Muller). */
export function gaussian(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

export function silence(durationSec: number, sampleRate: number): Float32Array {
  return new Float32Array(Math.round(durationSec * sampleRate));
}

export function whiteNoise(durationSec: number, sampleRate: number, gain: number, seed = 1): Float32Array {
  const out = silence(durationSec, sampleRate);
  addNoise(out, gain, createRng(seed));
  return out;
}

/** Adds uniform white noise in ±gain. */
export function addNoise(out: Float32Array, gain: number, rng: () => number): void {
  for (let i = 0; i < out.length; i++) out[i] = out[i]! + (rng() * 2 - 1) * gain;
}

/** First sample index of an event at `timeSec`. */
function startIndex(timeSec: number, sampleRate: number): number {
  return Math.round(timeSec * sampleRate);
}

/** Metronome click: 1 kHz burst with a 10 ms decay. */
export function addClick(out: Float32Array, sampleRate: number, timeSec: number, gain = 0.8): void {
  const start = startIndex(timeSec, sampleRate);
  const length = Math.round(0.06 * sampleRate);
  for (let i = 0; i < length; i++) {
    const index = start + i;
    if (index < 0 || index >= out.length) continue;
    const t = i / sampleRate;
    out[index] = out[index]! + gain * Math.exp(-t / 0.01) * Math.sin(2 * Math.PI * 1000 * t);
  }
}

/** Kick drum: sine sweeping 130 → 50 Hz with a 120 ms decay and a short attack transient. */
export function addKick(out: Float32Array, sampleRate: number, timeSec: number, gain = 0.8): void {
  const start = startIndex(timeSec, sampleRate);
  const length = Math.round(0.4 * sampleRate);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const index = start + i;
    const t = i / sampleRate;
    const frequency = 50 + 80 * Math.exp(-t / 0.03);
    phase += (2 * Math.PI * frequency) / sampleRate;
    if (index < 0 || index >= out.length) continue;
    const body = Math.exp(-t / 0.12) * Math.sin(phase);
    const transient = 0.3 * Math.exp(-t / 0.003) * Math.sin(2 * Math.PI * 1800 * t);
    out[index] = out[index]! + gain * (body + transient);
  }
}

/** Snare: noise burst plus a 190 Hz body, 70 ms decay. */
export function addSnare(out: Float32Array, sampleRate: number, timeSec: number, gain: number, rng: () => number): void {
  const start = startIndex(timeSec, sampleRate);
  const length = Math.round(0.25 * sampleRate);
  for (let i = 0; i < length; i++) {
    const index = start + i;
    const noise = rng() * 2 - 1;
    if (index < 0 || index >= out.length) continue;
    const t = i / sampleRate;
    const envelope = Math.exp(-t / 0.07);
    out[index] = out[index]! + gain * envelope * (0.7 * noise + 0.4 * Math.sin(2 * Math.PI * 190 * t));
  }
}

/** Closed hi-hat: high-passed (differenced) noise burst, 25 ms decay. */
export function addHat(out: Float32Array, sampleRate: number, timeSec: number, gain: number, rng: () => number): void {
  const start = startIndex(timeSec, sampleRate);
  const length = Math.round(0.1 * sampleRate);
  let previous = 0;
  for (let i = 0; i < length; i++) {
    const index = start + i;
    const noise = rng() * 2 - 1;
    const highPassed = (noise - previous) * 0.5;
    previous = noise;
    if (index < 0 || index >= out.length) continue;
    const t = i / sampleRate;
    out[index] = out[index]! + gain * Math.exp(-t / 0.025) * highPassed;
  }
}

/** Sustained tone with a soft 15 ms attack (bass note / pad), for non-percussive material. */
export function addTone(
  out: Float32Array,
  sampleRate: number,
  timeSec: number,
  durationSec: number,
  frequency: number,
  gain: number,
): void {
  const start = startIndex(timeSec, sampleRate);
  const length = Math.round(durationSec * sampleRate);
  for (let i = 0; i < length; i++) {
    const index = start + i;
    if (index < 0 || index >= out.length) continue;
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.015);
    const release = Math.min(1, (durationSec - t) / 0.03);
    const envelope = Math.max(0, Math.min(attack, release));
    out[index] = out[index]! + gain * envelope * (Math.sin(2 * Math.PI * frequency * t) + 0.3 * Math.sin(4 * Math.PI * frequency * t));
  }
}

/** Beat times `offsetSec + k * 60 / bpm` that fall inside [0, durationSec). */
export function beatTimes(bpm: number, durationSec: number, offsetSec = 0): number[] {
  const times: number[] = [];
  const period = 60 / bpm;
  for (let k = 0; ; k++) {
    const time = offsetSec + k * period;
    if (time >= durationSec) break;
    if (time >= 0) times.push(time);
  }
  return times;
}

export interface RenderedTrack {
  samples: Float32Array;
  sampleRate: number;
  /** True beat (quarter note) times in seconds. */
  beats: number[];
  /** Indices into `beats` of the accented / bar-start beats, when the signal has any. */
  downbeatIndices?: number[];
}

/** Metronome: one click per beat. */
export function clickTrack(bpm: number, durationSec: number, sampleRate: number, offsetSec = 0.25): RenderedTrack {
  const samples = silence(durationSec, sampleRate);
  const beats = beatTimes(bpm, durationSec - 0.1, offsetSec);
  for (const time of beats) addClick(samples, sampleRate, time);
  return { samples, sampleRate, beats };
}

export interface AccentedClickOptions {
  bpm: number;
  durationSec: number;
  sampleRate: number;
  /** Time of the first beat (silence or noise before it). Default 0.25 s. */
  offsetSec?: number;
  /** Every n-th beat (starting with the first) is accented. Default 4. */
  accentEvery?: number;
  /** Gain of accented / plain clicks. Defaults 0.9 / 0.45. */
  accentGain?: number;
  plainGain?: number;
  /** Uniform noise amplitude over the whole signal (including the lead-in). Default 0. */
  noiseGain?: number;
  seed?: number;
}

/** Metronome with an accent every `accentEvery` beats, optional noise bed and lead-in. */
export function accentedClickTrack(options: AccentedClickOptions): RenderedTrack {
  const { bpm, durationSec, sampleRate } = options;
  const accentEvery = options.accentEvery ?? 4;
  const samples = silence(durationSec, sampleRate);
  const beats = beatTimes(bpm, durationSec - 0.1, options.offsetSec ?? 0.25);
  const downbeatIndices: number[] = [];
  beats.forEach((time, index) => {
    const accented = index % accentEvery === 0;
    if (accented) downbeatIndices.push(index);
    addClick(samples, sampleRate, time, accented ? (options.accentGain ?? 0.9) : (options.plainGain ?? 0.45));
  });
  const noiseGain = options.noiseGain ?? 0;
  if (noiseGain > 0) addNoise(samples, noiseGain, createRng(options.seed ?? 3));
  return { samples, sampleRate, beats, downbeatIndices };
}

export interface DrumPatternOptions {
  bpm: number;
  durationSec: number;
  sampleRate: number;
  /** Time of the first beat. Default 0.2 s. */
  offsetSec?: number;
  /** Uniform noise amplitude mixed over everything. Default 0.02. */
  noiseGain?: number;
  seed?: number;
  /** Kick gain per beat index; default 0.8 on every beat ("four on the floor"). */
  kickGain?: (beatIndex: number) => number;
  /** Snare gain per beat index; default none. */
  snareGain?: (beatIndex: number) => number;
  /** Hi-hat gain on the off-beat eighth notes; default 0.25. 0 disables hats. */
  hatGain?: number;
  /** Also play hats on the beat. Default false. */
  hatOnBeat?: boolean;
}

/** Kick (+ optional snare) on the beats, hi-hats on the off-beat eighths, plus a noise bed. */
export function drumPattern(options: DrumPatternOptions): RenderedTrack {
  const { bpm, durationSec, sampleRate } = options;
  const offsetSec = options.offsetSec ?? 0.2;
  const hatGain = options.hatGain ?? 0.25;
  const rng = createRng(options.seed ?? 7);
  const samples = silence(durationSec, sampleRate);
  const period = 60 / bpm;
  const beats = beatTimes(bpm, durationSec - 0.2, offsetSec);

  beats.forEach((time, index) => {
    const kick = options.kickGain ? options.kickGain(index) : 0.8;
    if (kick > 0) addKick(samples, sampleRate, time, kick);
    const snare = options.snareGain ? options.snareGain(index) : 0;
    if (snare > 0) addSnare(samples, sampleRate, time, snare, rng);
    if (hatGain > 0) {
      if (options.hatOnBeat === true) addHat(samples, sampleRate, time, hatGain, rng);
      addHat(samples, sampleRate, time + period / 2, hatGain, rng);
    }
  });

  const noiseGain = options.noiseGain ?? 0.02;
  if (noiseGain > 0) addNoise(samples, noiseGain, rng);
  return { samples, sampleRate, beats };
}

export interface MusicLikeOptions {
  bpm: number;
  durationSec: number;
  sampleRate: number;
  /** Time of the first beat. Default 0.5 s. */
  offsetSec?: number;
  seed?: number;
}

/** Bass roots (Hz) and pad chords of a four-bar loop, one bar each (A minor – F – C – G). */
const BASS_ROOTS = [110, 87.31, 130.81, 98];
const PAD_CHORDS = [
  [220, 261.63, 329.63],
  [174.61, 220, 261.63],
  [261.63, 329.63, 392],
  [196, 246.94, 293.66],
];

/**
 * A small 4/4 arrangement: kick on 1 and 3, snare on 2 and 4, closed hi-hats on every eighth,
 * a sustained bass note per beat following a four-bar chord loop, a sustained pad chord per
 * bar, and a faint noise bed. Bars start on beats 0, 4, 8, … (`downbeatIndices`).
 */
export function musicLikeTrack(options: MusicLikeOptions): RenderedTrack {
  const { bpm, durationSec, sampleRate } = options;
  const rng = createRng(options.seed ?? 11);
  const samples = silence(durationSec, sampleRate);
  const period = 60 / bpm;
  const beats = beatTimes(bpm, durationSec - period, options.offsetSec ?? 0.5);
  const downbeatIndices: number[] = [];
  beats.forEach((time, index) => {
    const inBar = index % 4;
    const bar = Math.floor(index / 4) % BASS_ROOTS.length;
    if (inBar === 0) {
      downbeatIndices.push(index);
      for (const frequency of PAD_CHORDS[bar]!) addTone(samples, sampleRate, time, 4 * period - 0.05, frequency, 0.05);
    }
    if (inBar === 0 || inBar === 2) addKick(samples, sampleRate, time, 0.8);
    else addSnare(samples, sampleRate, time, 0.45, rng);
    addHat(samples, sampleRate, time, 0.12, rng);
    addHat(samples, sampleRate, time + period / 2, 0.08, rng);
    addTone(samples, sampleRate, time, period * 0.9, BASS_ROOTS[bar]!, 0.18);
  });
  addNoise(samples, 0.01, rng);
  return { samples, sampleRate, beats, downbeatIndices };
}

/**
 * Kick on every beat, snare on 2 and 4, off-beat hats, every hit displaced by Gaussian jitter
 * of `jitterSec` (standard deviation) — a loosely played, human-timed groove.
 */
export function humanizedDrums(bpm: number, durationSec: number, sampleRate: number, jitterSec: number, seed = 5): RenderedTrack {
  const rng = createRng(seed);
  const samples = silence(durationSec, sampleRate);
  const period = 60 / bpm;
  const beats: number[] = [];
  for (let k = 0; 0.3 + (k + 1) * period < durationSec; k++) {
    const time = 0.3 + k * period + jitterSec * gaussian(rng);
    beats.push(time);
    addKick(samples, sampleRate, time, 0.8);
    if (k % 2 === 1) addSnare(samples, sampleRate, time, 0.5, rng);
    addHat(samples, sampleRate, 0.3 + (k + 0.5) * period + jitterSec * gaussian(rng), 0.2, rng);
  }
  addNoise(samples, 0.02, rng);
  return { samples, sampleRate, beats };
}

/**
 * Freely timed kicks: every inter-onset interval is the previous one times exp(N(0, spread)),
 * kept within 0.4..1.0 s — a random walk of the tempo (rubato), with no steady pulse.
 */
export function rubatoKicks(durationSec: number, sampleRate: number, spread: number, seed = 1): RenderedTrack {
  const rng = createRng(seed);
  const samples = silence(durationSec, sampleRate);
  const beats: number[] = [];
  let time = 0.3;
  let period = 0.6;
  while (time < durationSec - 0.5) {
    beats.push(time);
    addKick(samples, sampleRate, time, 0.6);
    period = Math.min(1, Math.max(0.4, period * Math.exp(spread * gaussian(rng))));
    time += period;
  }
  addNoise(samples, 0.02, rng);
  return { samples, sampleRate, beats };
}

/** Concatenates tracks that share a sample rate; beat times are shifted accordingly. */
export function concatTracks(tracks: readonly RenderedTrack[]): RenderedTrack {
  const sampleRate = tracks[0]?.sampleRate ?? 44100;
  let length = 0;
  for (const track of tracks) length += track.samples.length;
  const samples = new Float32Array(length);
  const beats: number[] = [];
  let cursor = 0;
  for (const track of tracks) {
    samples.set(track.samples, cursor);
    const shift = cursor / sampleRate;
    for (const beat of track.beats) beats.push(beat + shift);
    cursor += track.samples.length;
  }
  return { samples, sampleRate, beats };
}

/** Median and 90th percentile of |nearest detected beat - true beat| over the true beats (seconds). */
export function beatErrors(detected: ArrayLike<number>, truth: readonly number[]): { median: number; p90: number; max: number } {
  const errors: number[] = [];
  for (const beat of truth) {
    let best = Infinity;
    for (let i = 0; i < detected.length; i++) best = Math.min(best, Math.abs(detected[i]! - beat));
    errors.push(best);
  }
  errors.sort((a, b) => a - b);
  const at = (fraction: number): number => errors[Math.min(errors.length - 1, Math.floor(fraction * errors.length))] ?? Infinity;
  return { median: at(0.5), p90: at(0.9), max: errors[errors.length - 1] ?? Infinity };
}
