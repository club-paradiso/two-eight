/**
 * `analyzeBeats`: mono PCM in, tempo / beats / downbeat candidates / structure out.
 *
 * Pipeline (all pure TypeScript, no DOM, runs in a Worker or in Node):
 *
 *   decimate to ~11 kHz → STFT features (spectral.ts) → onset envelope (envelope.ts)
 *   → tempo over time (tempo-map.ts, tempo.ts) → beats (beat-tracker.ts)
 *   → structure boundaries (sections.ts) → eight-count phase ranking (downbeats.ts)
 *
 * The output feeds an eight-count grid that the user can correct, so the design favours
 * "candidates with honest scores" over a single forced answer, and returns `bpm: null`
 * whenever no steady pulse is found. Accuracy notes live next to each stage. The whole thing
 * was tuned on synthetic material (clicks, drum patterns, simple arrangements); thresholds
 * for "is this a pulse at all" in particular are educated guesses for real recordings.
 */
import { trackBeatsTask } from './beat-tracker';
import { PHASE_COUNT, rankDownbeatPhases } from './downbeats';
import { clamp01, conditionOnsetEnvelope, gaussianSmooth, parabolicOffset } from './envelope';
import { chooseDecimationFactor, decimateTask } from './resample';
import type { StructureBoundary } from './sections';
import { boundariesTask } from './sections';
import type { SpectralFeatures } from './spectral';
import { spectralFeaturesTask } from './spectral';
import type { Task } from './task';
import { runTask, stage } from './task';
import type { TempoRun } from './tempo-map';
import { tempoMapTask } from './tempo-map';
import type { AnalyzeOptions, BeatAnalysis, DownbeatCandidate, TempoCandidate } from './types';

const DEFAULT_MIN_BPM = 60;
const DEFAULT_MAX_BPM = 200;
/** The signal counts as silent below this RMS (-70 dBFS). */
const SILENCE_RMS = 10 ** (-70 / 20);
/** Shorter inputs cannot hold enough beats to say anything. */
const MIN_DURATION_SEC = 2;
/** Below this overall confidence the result is `bpm: null`. */
const MIN_TEMPO_CONFIDENCE = 0.2;
/** A beat is "supported" when the envelope (unit RMS) reaches this within ±2 frames of it. */
const BEAT_SUPPORT_LEVEL = 0.5;
/**
 * Beat-interval irregularity (see `TrackedBeats.timingDeviation`) up to which the pulse counts
 * as fully steady, and from which it counts as free time. Effect measured on synthetic drums at
 * 110 BPM (see analyze.test.ts): hits jittered by up to 10 ms (std) keep confidence 1; 15 ms
 * gives 0.8–1; 20 ms 0.5–0.8; 30 ms ~0.2 (bpm null or barely reported). Random-walk rubato is
 * reported as unstable with reduced confidence, or as no tempo. Real recordings were not measured.
 */
const REGULAR_DEVIATION = 0.04;
const IRREGULAR_DEVIATION = 0.07;
/** Unsupported beats between two supported ones are spaced evenly only if those are within this
 *  log-ratio (5 %) of a whole number of periods apart. */
const GAP_TOLERANCE = 0.05;
/** Fewer supported beat intervals than this cannot establish (ir)regularity. */
const MIN_DEVIATION_SAMPLES = 8;
/** Structure analysis: context on each side of a boundary and minimum spacing, in seconds. */
const STRUCTURE_CONTEXT_SEC = 8;
const STRUCTURE_MIN_SPACING_SEC = 8;
/** Segment length for structure analysis when there are no beats. */
const STRUCTURE_SEGMENT_SEC = 0.5;
const MAX_TEMPO_CANDIDATES = 6;
const MAX_DOWNBEAT_CANDIDATES = 4;

function resolveRange(options: AnalyzeOptions): { minBpm: number; maxBpm: number } {
  const pick = (value: number | undefined, fallback: number): number =>
    value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
  const minBpm = Math.max(20, pick(options.minBpm, DEFAULT_MIN_BPM));
  const maxBpm = Math.min(400, pick(options.maxBpm, DEFAULT_MAX_BPM));
  if (!(minBpm < maxBpm)) {
    throw new RangeError(`analyzeBeats: minBpm (${minBpm}) must be below maxBpm (${maxBpm})`);
  }
  return { minBpm, maxBpm };
}

function emptyAnalysis(durationSec: number, silent: boolean): BeatAnalysis {
  return {
    version: 1,
    durationSec,
    bpm: null,
    tempoConfidence: 0,
    tempoCandidates: [],
    beats: new Float32Array(0),
    downbeatCandidates: [],
    tempoSegments: [],
    tempoStable: false,
    sectionBoundaries: [],
    silent,
  };
}

/** RMS of the signal (NaN samples count as 0). Yields between blocks. */
function* rootMeanSquareTask(signal: Float32Array): Task<number> {
  const n = signal.length;
  const block = 1 << 20;
  let sum = 0;
  for (let from = 0; from < n; from += block) {
    const to = Math.min(n, from + block);
    for (let i = from; i < to; i++) {
      const v = signal[i]!;
      if (v === v) sum += v * v;
    }
    yield to / n;
  }
  return n > 0 ? Math.sqrt(sum / n) : 0;
}

interface TrackedBeats {
  /** Fractional frame positions, ascending. */
  frames: Float64Array;
  /** Share (0..1) of the tracked beats that coincide with an onset. */
  supportedShare: number;
  /**
   * How far the pulse strays from isochrony: 75th percentile of |ln(observed interval /
   * expected interval)| between neighbouring onset-supported beats (0.02 = 2 %).
   * A percentile rather than an RMS so a few tracking slips do not condemn a steady track.
   * null when there are too few supported beats to judge.
   */
  timingDeviation: number | null;
}

/**
 * Turns the raw DP beat frames into final positions:
 * sub-frame refinement where an onset supports the beat, even spacing where none does
 * (interpolated between supported neighbours, extrapolated with the exact period at the
 * ends), and no beats in leading/trailing silence.
 */
function finalizeBeats(
  raw: readonly number[],
  score: Float32Array,
  envelope: Float32Array,
  periods: Float32Array,
  features: SpectralFeatures,
): TrackedBeats {
  const count = raw.length;
  const frameCount = features.frameCount;
  const positions = new Float64Array(count);
  const supported = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const frame = raw[i]!;
    let peak = 0;
    for (let f = Math.max(0, frame - 2); f <= Math.min(frameCount - 1, frame + 2); f++) {
      if (envelope[f]! > peak) peak = envelope[f]!;
    }
    supported[i] = peak >= BEAT_SUPPORT_LEVEL ? 1 : 0;
    const offset =
      frame > 0 && frame < frameCount - 1 ? parabolicOffset(score[frame - 1]!, score[frame]!, score[frame + 1]!) : 0;
    positions[i] = frame + (supported[i] === 1 ? offset : 0);
  }

  let firstSupported = -1;
  let lastSupported = -1;
  let supportedCount = 0;
  const deviations: number[] = [];
  for (let i = 0; i < count; i++) {
    if (supported[i] !== 1) continue;
    supportedCount++;
    if (lastSupported >= 0) {
      const at = Math.max(0, Math.min(frameCount - 1, Math.round(positions[i]!)));
      const expected = (i - lastSupported) * periods[at]!;
      deviations.push(Math.abs(Math.log((positions[i]! - positions[lastSupported]!) / expected)));
    }
    if (firstSupported < 0) firstSupported = i;
    lastSupported = i;
  }
  deviations.sort((a, b) => a - b);
  const timingDeviation =
    deviations.length >= MIN_DEVIATION_SAMPLES ? deviations[Math.floor(0.75 * deviations.length)]! : null;
  if (firstSupported >= 0) {
    // Interior gaps: spread evenly between the supported beats around them — but only when
    // those two beats are a whole number of periods apart. Otherwise the DP compromised
    // between conflicting onsets and its own positions are the better guess.
    let anchor = firstSupported;
    for (let i = firstSupported + 1; i <= lastSupported; i++) {
      if (supported[i] !== 1) continue;
      const span = i - anchor;
      const distance = positions[i]! - positions[anchor]!;
      const middle = Math.max(0, Math.min(frameCount - 1, Math.round(0.5 * (positions[i]! + positions[anchor]!))));
      const consistent = Math.abs(Math.log(distance / (span * periods[middle]!))) < GAP_TOLERANCE;
      if (span > 1 && consistent) {
        for (let j = anchor + 1; j < i; j++) positions[j] = positions[anchor]! + (distance * (j - anchor)) / span;
      }
      anchor = i;
    }
    // Ends: continue with the exact local period instead of the DP's whole-frame steps.
    for (let i = firstSupported - 1; i >= 0; i--) {
      const at = Math.max(0, Math.min(frameCount - 1, Math.round(positions[i + 1]!)));
      positions[i] = positions[i + 1]! - periods[at]!;
    }
    for (let i = lastSupported + 1; i < count; i++) {
      const at = Math.max(0, Math.min(frameCount - 1, Math.round(positions[i - 1]!)));
      positions[i] = positions[i - 1]! + periods[at]!;
    }
  }

  // Keep beats only where there is sound (plus half a beat of slack at either end).
  let firstActive = -1;
  let lastActive = -1;
  for (let f = 0; f < frameCount; f++) {
    if (features.active[f] === 1) {
      if (firstActive < 0) firstActive = f;
      lastActive = f;
    }
  }
  // A beat may sit up to the onset latency before frame 0 and still be at t >= 0.
  const earliest = -features.onsetLatencySec * features.frameRate - 0.5;
  const kept: number[] = [];
  for (let i = 0; i < count; i++) {
    const position = positions[i]!;
    if (position < earliest || position > frameCount - 1) continue;
    const period = periods[Math.max(0, Math.round(position))]!;
    if (firstActive >= 0 && (position < firstActive - period / 2 || position > lastActive + period / 2)) continue;
    const previous = kept[kept.length - 1];
    if (previous !== undefined && position <= previous) continue;
    kept.push(position);
  }
  return {
    frames: Float64Array.from(kept),
    supportedShare: count > 0 ? supportedCount / count : 0,
    timingDeviation,
  };
}

/** Index of the entry of ascending `sorted` closest to `value` (-1 when empty). */
function nearestIndex(sorted: ArrayLike<number>, value: number): number {
  const n = sorted.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && value - sorted[lo - 1]! <= sorted[lo]! - value) return lo - 1;
  return lo;
}

function tempoCandidatesFor(runs: readonly TempoRun[], dominant: TempoRun): TempoCandidate[] {
  const candidates = dominant.estimate.candidates.map((c) => ({ ...c }));
  const top = candidates[0];
  if (top === undefined) return candidates;
  const dominantLength = dominant.endFrame - dominant.startFrame;
  for (const run of runs) {
    if (run === dominant) continue;
    const bpm = run.estimate.bpm;
    if (candidates.some((c) => Math.abs(Math.log(c.bpm / bpm)) < Math.log(1.02))) continue;
    // Another tempo that really occurs in the recording, weighted by how long it lasts.
    const share = (run.endFrame - run.startFrame) / dominantLength;
    const ownScore = run.estimate.candidates[0]?.score ?? 0;
    candidates.push({ bpm, score: clamp01(Math.min(top.score, ownScore * share)) });
  }
  const [first, ...rest] = candidates;
  rest.sort((a, b) => b.score - a.score);
  return (first ? [first, ...rest] : rest).slice(0, MAX_TEMPO_CANDIDATES);
}

/**
 * Task form of `analyzeBeats`: yields progress (0..1) every few milliseconds of work.
 * Validates its arguments when first resumed.
 */
export function* analyzeBeatsTask(
  mono: Float32Array,
  sampleRate: number,
  options: Pick<AnalyzeOptions, 'minBpm' | 'maxBpm'> = {},
): Task<BeatAnalysis> {
  if (!(sampleRate > 0) || !Number.isFinite(sampleRate)) {
    throw new RangeError(`analyzeBeats: invalid sampleRate ${sampleRate}`);
  }
  const range = resolveRange(options);

  const durationSec = mono.length / sampleRate;
  const rms = yield* stage(rootMeanSquareTask(mono), 0, 0.01);
  const silent = rms < SILENCE_RMS;
  if (silent || durationSec < MIN_DURATION_SEC) return emptyAnalysis(durationSec, silent);

  // --- Front-end -----------------------------------------------------------------------
  const factor = chooseDecimationFactor(sampleRate);
  const analysisRate = sampleRate / factor;
  const decimated = yield* stage(decimateTask(mono, factor), 0.01, 0.12);
  const features = yield* stage(spectralFeaturesTask(decimated, analysisRate), 0.12, 0.6);
  const { frameRate, frameCount } = features;
  if (features.empty || frameCount < 8) return emptyAnalysis(durationSec, true);

  const envelope = conditionOnsetEnvelope(features.flux, frameRate);
  const toSeconds = (frame: number): number =>
    Math.min(durationSec, Math.max(0, frame / frameRate + features.onsetLatencySec));
  yield 0.62;

  // --- Tempo ---------------------------------------------------------------------------
  const tempoMap = yield* stage(tempoMapTask(envelope, frameRate, range), 0.62, 0.76);
  const runs = tempoMap.runs;
  let confidence = 0;
  for (const run of runs) confidence += (run.estimate.confidence * (run.endFrame - run.startFrame)) / frameCount;
  // A pulse that only covers part of the recording is worth less, but not nothing.
  confidence = clamp01(confidence * Math.sqrt(tempoMap.coverage));

  const analysis = emptyAnalysis(durationSec, false);
  analysis.tempoConfidence = confidence;
  let dominant: TempoRun | undefined;
  for (const run of runs) {
    if (dominant === undefined || run.endFrame - run.startFrame > dominant.endFrame - dominant.startFrame) {
      dominant = run;
    }
  }

  let beatFrames: Float64Array = new Float64Array(0);
  if (dominant !== undefined && confidence >= MIN_TEMPO_CONFIDENCE) {
    // --- Beats -------------------------------------------------------------------------
    const periods = new Float32Array(frameCount);
    for (const run of runs) periods.fill(run.estimate.periodFrames, run.startFrame, run.endFrame);
    const score = gaussianSmooth(envelope, 1.5);
    const raw = yield* stage(trackBeatsTask(score, periods), 0.76, 0.86);
    const tracked = finalizeBeats(raw, score, envelope, periods, features);
    beatFrames = tracked.frames;
    // Rubato check: the comb can find a weak "average" tempo in freely timed music, but the
    // beats tracked with it then land visibly early and late.
    if (tracked.timingDeviation !== null) {
      confidence *= clamp01(
        (IRREGULAR_DEVIATION - tracked.timingDeviation) / (IRREGULAR_DEVIATION - REGULAR_DEVIATION),
      );
      analysis.tempoConfidence = confidence;
    }
  }

  if (dominant !== undefined && beatFrames.length >= 2 && confidence >= MIN_TEMPO_CONFIDENCE) {
    analysis.bpm = dominant.estimate.bpm;
    analysis.tempoCandidates = tempoCandidatesFor(runs, dominant);
    analysis.tempoStable = runs.length === 1;
    analysis.beats = Float32Array.from(beatFrames, toSeconds);
    analysis.tempoSegments = runs.map((run, index) => {
      if (index === 0) return { startSec: 0, bpm: run.estimate.bpm };
      // A new tempo starts on a beat — exactly the stored (float32) beat time, so callers can
      // match it against `beats` with ===.
      const nearest = nearestIndex(beatFrames, run.startFrame);
      return { startSec: nearest >= 0 ? analysis.beats[nearest]! : toSeconds(run.startFrame), bpm: run.estimate.bpm };
    });
  } else {
    // No pulse we are willing to stand behind: no tempo, no beats, no hints.
    beatFrames = new Float64Array(0);
    analysis.tempoConfidence = Math.min(confidence, MIN_TEMPO_CONFIDENCE * 0.99);
  }
  yield 0.87;

  // --- Structure -----------------------------------------------------------------------
  const beatCount = beatFrames.length;
  let edges: Float64Array;
  /** edges[firstBeatEdge + i] is beat i (only meaningful when beatCount > 0). */
  let firstBeatEdge = 0;
  let segmentFrames: number;
  if (beatCount > 0 && dominant !== undefined) {
    // One segment per beat; the stretches before the first / after the last beat are cut
    // with the neighbouring beat period so the whole recording is covered evenly.
    const headPeriod = beatCount > 1 ? beatFrames[1]! - beatFrames[0]! : dominant.estimate.periodFrames;
    const tailPeriod =
      beatCount > 1 ? beatFrames[beatCount - 1]! - beatFrames[beatCount - 2]! : dominant.estimate.periodFrames;
    const head: number[] = [];
    for (let p = beatFrames[0]! - headPeriod; p > -headPeriod / 2; p -= headPeriod) head.push(Math.max(0, p));
    head.reverse();
    const tail: number[] = [];
    for (let p = beatFrames[beatCount - 1]! + tailPeriod; p < frameCount + tailPeriod / 2; p += tailPeriod) {
      tail.push(Math.min(frameCount, p));
    }
    firstBeatEdge = head.length;
    edges = Float64Array.from([...head, ...beatFrames, ...tail]);
    segmentFrames = dominant.estimate.periodFrames;
  } else {
    segmentFrames = STRUCTURE_SEGMENT_SEC * frameRate;
    const count = Math.max(1, Math.round(frameCount / segmentFrames));
    edges = new Float64Array(count + 1);
    for (let i = 0; i <= count; i++) edges[i] = Math.min(frameCount, i * segmentFrames);
  }
  const boundaries: StructureBoundary[] = yield* stage(
    boundariesTask(features.logBands, features.bandCount, frameCount, edges, {
      kernelHalfWidth: Math.min(32, Math.max(8, Math.round((STRUCTURE_CONTEXT_SEC * frameRate) / segmentFrames))),
      minSpacingFrames: STRUCTURE_MIN_SPACING_SEC * frameRate,
    }),
    0.87,
    0.97,
  );

  const beatBoundaries: { beatIndex: number; strength: number }[] = [];
  const sectionByTime = new Map<number, number>();
  for (const boundary of boundaries) {
    let timeSec = toSeconds(edges[boundary.segmentIndex]!);
    if (beatCount > 0) {
      // Snap to a tracked beat (boundaries in the beat-less head/tail go to the first/last beat).
      const beatIndex = Math.max(0, Math.min(beatCount - 1, boundary.segmentIndex - firstBeatEdge));
      timeSec = analysis.beats[beatIndex]!;
      if (boundary.segmentIndex - firstBeatEdge === beatIndex) {
        beatBoundaries.push({ beatIndex, strength: boundary.strength });
      }
    }
    sectionByTime.set(timeSec, Math.max(sectionByTime.get(timeSec) ?? 0, boundary.strength));
  }
  analysis.sectionBoundaries = [...sectionByTime.entries()]
    .map(([timeSec, score]) => ({ timeSec, score }))
    .sort((a, b) => a.timeSec - b.timeSec);

  // --- Eight-count phase ---------------------------------------------------------------
  if (beatCount > 0) {
    const ranked = rankDownbeatPhases({ beatFrames, features, envelope, boundaries: beatBoundaries });
    const candidates: DownbeatCandidate[] = [];
    for (const { phase, score } of ranked) {
      if (candidates.length >= MAX_DOWNBEAT_CANDIDATES) break;
      if (phase >= beatCount || phase >= PHASE_COUNT) continue;
      candidates.push({ beatIndex: phase, timeSec: analysis.beats[phase]!, score });
    }
    analysis.downbeatCandidates = candidates;
  }
  return analysis;
}

/**
 * Tempo, beats, eight-count "1" candidates and structure boundaries of a mono signal.
 *
 * Synchronous: it blocks the calling thread (~0.5 s per 3 minutes of 44.1 kHz audio on a
 * laptop-class CPU in Node). In the browser, call `analyzeAudioInWorker` instead.
 * Throws `AudioAbortError` when `options.shouldAbort` returns true, RangeError on invalid
 * arguments. Never invents a tempo: see `BeatAnalysis.bpm` for when it is null.
 */
export function analyzeBeats(mono: Float32Array, sampleRate: number, options: AnalyzeOptions = {}): BeatAnalysis {
  return runTask(analyzeBeatsTask(mono, sampleRate, options), options);
}
