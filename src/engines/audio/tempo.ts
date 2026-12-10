/**
 * Tempo estimation from the onset envelope.
 *
 * Method: normalised autocorrelation (ACF) of the envelope, scored with a 4-tooth harmonic
 * comb (mean ACF at 1x..4x the candidate beat period) and a mild log-Gaussian tempo prior.
 * The winning period is then refined far below one analysis frame by following the ACF peak
 * out to ever longer lags (a peak at 32 beats pins the period 32x more precisely than the
 * peak at 1 beat).
 *
 * Known limits, stated plainly:
 * - Metrical level ("is it 87 or 174?") is inherently ambiguous. The comb scores a tempo and
 *   its half equally; the off-beat check below promotes an evenly accented pulse to the faster
 *   reading, otherwise the prior breaks the tie, so results gravitate to ~80–160 BPM. That is
 *   why half/double alternatives are always part of the candidate list.
 * - Everything assumes a roughly isochronous pulse. Rubato is not tracked (it is reported as
 *   "no tempo"); swung subdivisions were not tested.
 */
import { clamp01, parabolicOffset, sampleAt } from './envelope';
import { autocorrelation } from './fft';
import type { TempoCandidate } from './types';

export interface TempoRange {
  minBpm: number;
  maxBpm: number;
}

/** Centre of the tempo prior. Dance music clusters around 100–130 BPM. */
const PRIOR_CENTRE_BPM = 115;
/** Width of the prior in octaves (1 = "mild": 60 and 200 BPM still get ~0.65–0.73). */
const PRIOR_SIGMA_OCTAVES = 1;
/** Number of comb teeth (beat multiples) averaged per candidate. */
const COMB_HARMONICS = 4;
/** A candidate needs at least this many comb teeth inside the usable ACF range. */
const MIN_HARMONICS = 2;
/** Resolution of the candidate grid: 0.25 % per step. */
const GRID_RATIO = 1.0025;
/** How many spontaneous comb peaks are reported besides the winner and its half/double. */
const MAX_EXTRA_CANDIDATES = 3;
/**
 * Off-beat ACF (halfway between beat multiples) relative to the on-beat ACF at which the
 * subdivision counts as a beat of its own, i.e. the tempo is doubled. See `estimateTempo`.
 */
const OCTAVE_UP_RATIO = 0.75;

export function tempoPrior(bpm: number): number {
  const d = Math.log2(bpm / PRIOR_CENTRE_BPM) / PRIOR_SIGMA_OCTAVES;
  return Math.exp(-0.5 * d * d);
}

/** Mean normalised ACF at the first harmonics of `period` (frames); NaN if too few fit. */
export function combScore(acf: Float64Array, maxLag: number, period: number): number {
  let sum = 0;
  let count = 0;
  for (let k = 1; k <= COMB_HARMONICS; k++) {
    const lag = k * period;
    if (lag > maxLag) break;
    sum += sampleAt(acf, lag);
    count++;
  }
  return count >= MIN_HARMONICS ? sum / count : Number.NaN;
}

function harmonicCount(maxLag: number, period: number): number {
  return Math.max(0, Math.min(COMB_HARMONICS, Math.floor(maxLag / period)));
}

/**
 * Follows the ACF peak of `period` to longer and longer lags to refine it: a peak found at
 * `m` beats pins the period `m` times more precisely than the peak at one beat.
 *
 * `period` comes from the comb, i.e. it already averages the first COMB_HARMONICS multiples,
 * so the walk starts there and only ever corrects by a few frames at the lag it looks at.
 * It stops as soon as the expected peak is missing or weak; a drifting tempo therefore just
 * gets a less precise (locally averaged) answer instead of a wrong one.
 */
function refinePeriod(acf: Float64Array, maxLag: number, period: number, salience: number): number {
  let refined = period;
  for (let multiple = COMB_HARMONICS; ; multiple *= 2) {
    const expected = multiple * refined;
    const centre = Math.round(expected);
    // The comb grid is 0.25 % wide; later steps inherit ~half a frame of uncertainty, doubled.
    const reach = multiple === COMB_HARMONICS ? Math.max(2, Math.ceil(0.006 * expected)) : 2;
    const from = centre - reach;
    const to = centre + reach;
    if (from < 1 || to > maxLag - 1) break;

    let best = from;
    for (let lag = from + 1; lag <= to; lag++) {
      if (acf[lag]! > acf[best]!) best = lag;
    }
    // The maximum must be a real peak inside the search window, not its rim.
    if (best === from || best === to) break;
    const value = acf[best]!;
    if (value < 0.4 * salience) break;

    const offset = parabolicOffset(acf[best - 1]!, value, acf[best + 1]!);
    refined = (best + offset) / multiple;
  }
  return refined;
}

export interface TempoEstimate {
  bpm: number;
  /** Beat period in analysis frames (fractional). */
  periodFrames: number;
  /** Comb score at the refined tempo: mean normalised ACF at the beat multiples, about 0..1. */
  salience: number;
  /** Salience divided by what pure chance would produce for this much data. */
  significance: number;
  /** 0..1, see `tempoConfidenceFrom`. */
  confidence: number;
  /** Sorted by score (comb score × prior), descending; the first entry is `bpm`. */
  candidates: TempoCandidate[];
}

/**
 * Converts comb salience into a 0..1 confidence (before the tooth-consistency factor applied
 * in `estimateTempo`).
 *
 * Two things must hold for a pulse to be believed:
 * - it explains a real share of the envelope (salience: synthetic clicks and drum patterns give
 *   about 0.8–0.95; white noise stays near 0), and
 * - it stands clear of chance for the amount of data analysed (significance).
 * The mapping is a hand-set ramp, not a calibrated probability; it was tuned on synthetic
 * signals only (speech and real recordings were not measured).
 */
export function tempoConfidenceFrom(salience: number, significance: number): number {
  const bySalience = clamp01((salience - 0.08) / (0.4 - 0.08));
  const bySignificance = clamp01((significance - 4) / (10 - 4));
  return Math.min(bySalience, bySignificance);
}

/**
 * Estimates the tempo of `envelope[start..end)`.
 * Returns null when the excerpt is too short to hold two beat periods twice over, or when the
 * envelope has no periodic component at all (all comb scores <= 0).
 */
export function estimateTempo(
  envelope: ArrayLike<number>,
  start: number,
  end: number,
  frameRate: number,
  range: TempoRange,
): TempoEstimate | null {
  const n = end - start;
  const maxLag = Math.floor(n / 2);
  const minPeriod = (60 * frameRate) / range.maxBpm;
  if (n < 8 || maxLag < MIN_HARMONICS * minPeriod) return null;

  const acf = autocorrelation(envelope, start, end, maxLag);
  if (!(acf[0]! > 0)) return null;

  const scoreAt = (bpm: number): number => {
    const comb = combScore(acf, maxLag, (60 * frameRate) / bpm);
    return comb > 0 ? comb * tempoPrior(bpm) : 0;
  };

  // Scan a grid slightly wider than the allowed range so peaks at its rim are seen as peaks.
  const gridStart = range.minBpm / 1.03;
  const steps = Math.ceil(Math.log((range.maxBpm * 1.03) / gridStart) / Math.log(GRID_RATIO));
  const scores = new Float64Array(steps + 1);
  for (let i = 0; i <= steps; i++) scores[i] = scoreAt(gridStart * GRID_RATIO ** i);

  const peaks: TempoCandidate[] = [];
  for (let i = 1; i < steps; i++) {
    const value = scores[i]!;
    if (!(value > 0) || value < scores[i - 1]! || value <= scores[i + 1]!) continue;
    const offset = parabolicOffset(scores[i - 1]!, value, scores[i + 1]!);
    const bpm = gridStart * GRID_RATIO ** (i + offset);
    if (bpm < range.minBpm || bpm > range.maxBpm) continue;
    peaks.push({ bpm, score: value });
  }
  peaks.sort((a, b) => b.score - a.score);
  const top = peaks[0];
  if (top === undefined) return null;

  const combPeriod = (60 * frameRate) / top.bpm;
  const combSalience = Math.max(0, combScore(acf, maxLag, combPeriod));
  let periodFrames = refinePeriod(acf, maxLag, combPeriod, combSalience);
  let salience = Math.max(0, combScore(acf, maxLag, periodFrames));
  if (salience < 0.98 * combSalience) {
    // The long-lag walk must never make the short-lag evidence worse; if it did, distrust it.
    periodFrames = combPeriod;
    salience = combSalience;
  }
  // Metrical level. The comb scores a tempo and its half equally (the half's teeth land on
  // every other beat), so for an evenly accented pulse the prior alone would pick the slower
  // reading — 174 BPM drum'n'bass would come out as 87. If the ACF halfway between the beat
  // multiples is (almost) as strong as at the multiples, the "off-beats" of the slow reading are
  // as salient as its beats: they are beats too, and the faster reading is the pulse.
  // Measured on synthetic material: genuine beats with loud off-beat eighths reach 0.42;
  // a pulse read at half speed gives 0.97–0.99.
  while (2 * ((60 * frameRate) / periodFrames) <= range.maxBpm) {
    const teethHere = harmonicCount(maxLag, periodFrames);
    if (teethHere < MIN_HARMONICS) break;
    let offBeat = 0;
    for (let k = 1; k <= teethHere; k++) offBeat += sampleAt(acf, (k - 0.5) * periodFrames);
    offBeat /= teethHere;
    if (!(offBeat >= OCTAVE_UP_RATIO * salience)) break;
    const halved = periodFrames / 2;
    const halvedSalience = combScore(acf, maxLag, halved);
    if (!(halvedSalience > 0)) break;
    periodFrames = halved;
    salience = halvedSalience;
  }
  const bpm = (60 * frameRate) / periodFrames;

  // A real pulse shows up at EVERY beat multiple; a chance alignment (speech, noise) usually
  // rests on one or two lucky teeth. Compare the weakest tooth with the average.
  let weakestTooth = Infinity;
  const teeth = Math.max(1, harmonicCount(maxLag, periodFrames));
  for (let k = 1; k <= teeth; k++) weakestTooth = Math.min(weakestTooth, sampleAt(acf, k * periodFrames));
  const consistency = salience > 0 ? clamp01((weakestTooth / salience - 0.15) / (0.4 - 0.15)) : 0;

  // Chance level (Bartlett): the variance of an ACF estimate is ~ sum(rho^2) / N, where the
  // sum runs over the short lags at which the smooth envelope is correlated with itself.
  let correlationMass = 1;
  const shortLags = Math.min(maxLag, Math.round(0.06 * frameRate));
  for (let lag = 1; lag <= shortLags; lag++) correlationMass += 2 * acf[lag]! * acf[lag]!;
  const chance = Math.sqrt(correlationMass / (0.75 * n) / teeth);
  const significance = salience / chance;

  const topScore = Math.max(top.score, salience * tempoPrior(bpm));
  const candidates: TempoCandidate[] = [{ bpm, score: clamp01(topScore) }];
  const isNear = (a: number, b: number): boolean => Math.abs(Math.log(a / b)) < Math.log(1.04);

  // Half / double time: always offered when the ACF can say anything about them.
  for (const factor of [0.5, 2]) {
    const related = bpm * factor;
    const comb = combScore(acf, maxLag, (60 * frameRate) / related);
    if (Number.isNaN(comb)) continue;
    const score = Math.min(topScore, Math.max(0, comb) * tempoPrior(related));
    candidates.push({ bpm: related, score: clamp01(score) });
  }
  // Other spontaneous comb peaks (e.g. the other tempo of a track that changes tempo).
  let extras = 0;
  for (const peak of peaks) {
    if (extras >= MAX_EXTRA_CANDIDATES) break;
    if (candidates.some((c) => isNear(c.bpm, peak.bpm))) continue;
    if (peak.score < 0.25 * topScore) break;
    candidates.push({ bpm: peak.bpm, score: clamp01(Math.min(topScore, peak.score)) });
    extras++;
  }
  const [first, ...rest] = candidates;
  rest.sort((a, b) => b.score - a.score);

  return {
    bpm,
    periodFrames,
    salience,
    significance,
    confidence: tempoConfidenceFrom(salience, significance) * consistency,
    candidates: first ? [first, ...rest] : rest,
  };
}
