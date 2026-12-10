/**
 * Ranks the 8 possible positions of the eight-count "1" among the tracked beats.
 *
 * There is no ground truth and no trained model here — only accent statistics. For every
 * phase p (beats p, p+8, p+16, …) four kinds of evidence are collected:
 *
 *   low     bass / kick level right after the beat          (a "1" usually carries the bass)
 *   onset   onset strength on the beat                       (accents)
 *   change  how much new spectral energy enters on the beat   (chords and patterns turn over on "1")
 *   phrase  structure boundaries landing on that phase       (sections start on "1")
 *
 * The first three are compared in-phase vs. out-of-phase with a t-statistic; anything that
 * is not clearly significant (|t| < 2) counts as zero, so featureless material yields equal
 * scores for all phases instead of a ranking of noise. The combined evidence goes through a
 * softmax, so the scores of the 8 phases sum to 1 (0.125 each = "no idea").
 *
 * Honest expectations: on music with a plain repeating bar (kick on every beat, same chord)
 * the evidence beyond the backbeat parity is flat and the user has to set "1" by hand. Typical 4/4 material often shows
 * two near-equal candidates four beats apart (bar starts) — the method cannot reliably tell
 * which bar opens the eight-count. Wrong answers with high scores are possible when a strong
 * accent pattern lives off the "1" (e.g. a heavy backbeat with a weak kick).
 */
import { clamp01 } from './envelope';
import type { SpectralFeatures } from './spectral';

export const PHASE_COUNT = 8;

/** |t| below this is treated as "no evidence". */
const T_DEAD_ZONE = 2;
/** |t| at which a feature's evidence saturates. */
const T_FULL = 7;
/** Evidence weights (logit units at saturation). */
const WEIGHT_LOW = 2.2;
const WEIGHT_ONSET = 1;
const WEIGHT_CHANGE = 1.4;
const WEIGHT_PHRASE = 1.6;
/**
 * Tie-break in favour of the first tracked beat: recordings cut for dancing often start on a
 * "1". It is a prior, not evidence — deliberately tiny (0.139 vs 0.123 when nothing else is known).
 */
const FIRST_BEAT_PRIOR = 0.12;
/** Sum of boundary strengths at which the phrase evidence is fully trusted. */
const PHRASE_FULL_STRENGTH = 1.5;
/** Logit penalty for the backbeat parity at full backbeat strength. */
const WEIGHT_BACKBEAT = 2;
/** Band groups of the per-beat onset spectrum used to compare the timbre of alternate beats. */
const TIMBRE_GROUPS = 8;
/**
 * Timbre spread between alternate beats (weighted spread of the relative per-group difference,
 * see `detectBackbeat`) at which a backbeat starts to count / counts fully. Measured on
 * synthetic material: louder-but-same clicks over a noise bed 0.02–0.09; kick on every beat
 * with a clap on 2 and 4 0.41–0.43; kick on 1 & 3 with snare on 2 & 4 (with or without bass
 * and pads) 0.59–0.64. Real mixes were not measured.
 */
const BACKBEAT_SPREAD_MIN = 0.15;
const BACKBEAT_SPREAD_FULL = 0.35;

interface Backbeat {
  /** Beats k with k % 2 === parity are the backbeat (2 and 4). */
  parity: 0 | 1;
  /** 0..1 */
  strength: number;
}

/**
 * Onset spectrum of every beat: positive spectral flux summed over the frames around the beat,
 * pooled into TIMBRE_GROUPS mel-band groups. Row-major beatCount × TIMBRE_GROUPS.
 */
function onsetSpectra(beatFrames: ArrayLike<number>, features: SpectralFeatures): Float64Array {
  const { frameCount, bandCount, logBands, fluxLagFrames } = features;
  const beatCount = beatFrames.length;
  const spectra = new Float64Array(beatCount * TIMBRE_GROUPS);
  for (let k = 0; k < beatCount; k++) {
    const centre = Math.round(beatFrames[k]!);
    const row = k * TIMBRE_GROUPS;
    for (let f = Math.max(fluxLagFrames, centre - 1); f <= Math.min(frameCount - 1, centre + 2); f++) {
      const base = f * bandCount;
      const previous = (f - fluxLagFrames) * bandCount;
      for (let band = 0; band < bandCount; band++) {
        const rise = logBands[base + band]! - logBands[previous + band]!;
        if (rise > 0) {
          const group = Math.min(TIMBRE_GROUPS - 1, Math.floor((band * TIMBRE_GROUPS) / bandCount));
          spectra[row + group] = spectra[row + group]! + rise;
        }
      }
    }
  }
  return spectra;
}

/**
 * Do alternate beats carry different sounds, and which parity is the brighter one?
 * Compares the mean onset spectra E (even beats) and O (odd beats): r[g] = (O - E) / M per
 * band group (M = mean of both). A pure loudness accent gives the same r in every group that
 * has energy; a backbeat gives r ≈ 0 (kick on every beat) or < 0 (kick on the other beats) in
 * the low groups and r > 0 where the snare / clap lives. The M-weighted spread of r measures
 * that, the sign of its covariance with the group index says which parity is brighter.
 */
function detectBackbeat(spectra: Float64Array, beatCount: number): Backbeat | null {
  const even = new Float64Array(TIMBRE_GROUPS);
  const odd = new Float64Array(TIMBRE_GROUPS);
  let evenCount = 0;
  let oddCount = 0;
  for (let k = 0; k < beatCount; k++) {
    const target = k % 2 === 0 ? even : odd;
    for (let g = 0; g < TIMBRE_GROUPS; g++) target[g] = target[g]! + spectra[k * TIMBRE_GROUPS + g]!;
    if (k % 2 === 0) evenCount++;
    else oddCount++;
  }
  if (evenCount < PHASE_COUNT || oddCount < PHASE_COUNT) return null;

  const mean = new Float64Array(TIMBRE_GROUPS);
  let total = 0;
  let peak = 0;
  for (let g = 0; g < TIMBRE_GROUPS; g++) {
    even[g] = even[g]! / evenCount;
    odd[g] = odd[g]! / oddCount;
    mean[g] = 0.5 * (even[g]! + odd[g]!);
    total += mean[g]!;
    peak = Math.max(peak, mean[g]!);
  }
  if (!(total > 0)) return null;

  const floor = 0.1 * peak;
  let accent = 0;
  let centreGroup = 0;
  const relative = new Float64Array(TIMBRE_GROUPS);
  for (let g = 0; g < TIMBRE_GROUPS; g++) {
    relative[g] = (odd[g]! - even[g]!) / (mean[g]! + floor);
    const weight = mean[g]! / total;
    accent += weight * relative[g]!;
    centreGroup += weight * g;
  }
  let spread = 0;
  let brightness = 0;
  for (let g = 0; g < TIMBRE_GROUPS; g++) {
    const weight = mean[g]! / total;
    const deviation = relative[g]! - accent;
    spread += weight * deviation * deviation;
    brightness += weight * deviation * (g - centreGroup);
  }
  const strength = clamp01((Math.sqrt(spread) - BACKBEAT_SPREAD_MIN) / (BACKBEAT_SPREAD_FULL - BACKBEAT_SPREAD_MIN));
  if (strength === 0 || brightness === 0) return null;
  return { parity: brightness > 0 ? 1 : 0, strength };
}

/** Removes `amount` (0..1) of the difference between the even-beat and odd-beat means. */
function removeParity(values: Float64Array, amount: number): void {
  const sums = [0, 0];
  const counts = [0, 0];
  for (let k = 0; k < values.length; k++) {
    sums[k % 2] = sums[k % 2]! + values[k]!;
    counts[k % 2] = counts[k % 2]! + 1;
  }
  if (counts[0] === 0 || counts[1] === 0) return;
  const overall = (sums[0]! + sums[1]!) / values.length;
  const shift = [amount * (sums[0]! / counts[0]! - overall), amount * (sums[1]! / counts[1]! - overall)];
  for (let k = 0; k < values.length; k++) values[k] = values[k]! - shift[k % 2]!;
}

export interface PhaseScore {
  /** 0..7: beats phase, phase + 8, phase + 16, … are the "1"s under this hypothesis. */
  phase: number;
  /** Share of the evidence, 0..1; the 8 phases sum to 1. */
  score: number;
}

/**
 * Per-phase evidence in -1..1 for one per-beat feature: saturating, dead-zoned t-statistic of
 * "beats of this phase" against "all other beats".
 */
function phaseEvidence(values: Float64Array): Float64Array {
  const n = values.length;
  const evidence = new Float64Array(PHASE_COUNT);
  if (n < 2 * PHASE_COUNT) return evidence;

  let total = 0;
  let totalSquares = 0;
  for (let i = 0; i < n; i++) {
    total += values[i]!;
    totalSquares += values[i]! * values[i]!;
  }
  const globalVariance = Math.max(0, totalSquares / n - (total / n) ** 2);
  if (!(globalVariance > 1e-12)) return evidence;

  for (let phase = 0; phase < PHASE_COUNT; phase++) {
    let sumIn = 0;
    let squaresIn = 0;
    let countIn = 0;
    for (let i = phase; i < n; i += PHASE_COUNT) {
      sumIn += values[i]!;
      squaresIn += values[i]! * values[i]!;
      countIn++;
    }
    const countOut = n - countIn;
    if (countIn < 2 || countOut < 2) continue;
    const meanIn = sumIn / countIn;
    const meanOut = (total - sumIn) / countOut;
    const ssIn = Math.max(0, squaresIn - countIn * meanIn * meanIn);
    const ssOut = Math.max(0, totalSquares - squaresIn - countOut * meanOut * meanOut);
    // Pooled within-group variance with two floors: 2 % of the overall variance (a perfectly
    // regular synthetic pattern must not divide by zero) and (3 % of the mean level)^2
    // (differences that small are measurement ripple from frame quantisation, not accents).
    const pooled = Math.max((ssIn + ssOut) / (n - 2), 0.02 * globalVariance, (0.03 * (total / n)) ** 2);
    const t = (meanIn - meanOut) / Math.sqrt(pooled * (1 / countIn + 1 / countOut));
    const magnitude = Math.min(1, Math.max(0, (Math.abs(t) - T_DEAD_ZONE) / (T_FULL - T_DEAD_ZONE)));
    evidence[phase] = t < 0 ? -magnitude : magnitude;
  }
  return evidence;
}

export interface DownbeatInput {
  /** Beat positions in (fractional) analysis frames, ascending. */
  beatFrames: ArrayLike<number>;
  features: SpectralFeatures;
  /** Conditioned onset envelope (same frame grid as `features`). */
  envelope: Float32Array;
  /** Structure boundaries that coincide with a tracked beat. */
  boundaries: readonly { beatIndex: number; strength: number }[];
}

/** Scores all 8 phases; sorted by score, descending (ties keep the earlier phase first). */
export function rankDownbeatPhases(input: DownbeatInput): PhaseScore[] {
  const { beatFrames, features, envelope } = input;
  const beatCount = beatFrames.length;
  const { frameCount, bandCount, frameRate, logBands, lowLevel } = features;
  const logits = new Float64Array(PHASE_COUNT);

  if (beatCount >= 2 * PHASE_COUNT && frameCount > 0) {
    const low = new Float64Array(beatCount);
    const onset = new Float64Array(beatCount);
    const change = new Float64Array(beatCount);
    const lowReach = Math.max(1, Math.round(0.07 * frameRate));

    // Mean log spectrum of every inter-beat interval, for the "change" feature.
    const means = new Float32Array((beatCount - 1) * bandCount);
    for (let k = 0; k + 1 < beatCount; k++) {
      const from = Math.max(0, Math.min(frameCount - 1, Math.round(beatFrames[k]!)));
      const to = Math.max(from + 1, Math.min(frameCount, Math.round(beatFrames[k + 1]!)));
      const row = k * bandCount;
      for (let frame = from; frame < to; frame++) {
        const base = frame * bandCount;
        for (let band = 0; band < bandCount; band++) means[row + band] = means[row + band]! + logBands[base + band]!;
      }
      for (let band = 0; band < bandCount; band++) means[row + band] = means[row + band]! / (to - from);
    }

    for (let k = 0; k < beatCount; k++) {
      const centre = Math.round(beatFrames[k]!);
      let lowMax = 0;
      for (let f = Math.max(0, centre - 1); f <= Math.min(frameCount - 1, centre + lowReach); f++) {
        if (lowLevel[f]! > lowMax) lowMax = lowLevel[f]!;
      }
      low[k] = lowMax;

      let onsetMax = 0;
      for (let f = Math.max(0, centre - 2); f <= Math.min(frameCount - 1, centre + 2); f++) {
        if (envelope[f]! > onsetMax) onsetMax = envelope[f]!;
      }
      onset[k] = onsetMax;

      if (k >= 1 && k + 1 < beatCount && bandCount > 0) {
        let sum = 0;
        const after = k * bandCount;
        const before = (k - 1) * bandCount;
        // Only what gets LOUDER counts: something new starting on this beat. (The absolute
        // change would credit the beat after an accent as much as the accent itself.)
        for (let band = 0; band < bandCount; band++) {
          const rise = means[after + band]! - means[before + band]!;
          if (rise > 0) sum += rise;
        }
        change[k] = sum / bandCount;
      }
    }
    // The first and last beat have no interval on one side; give them the median-ish value
    // (the mean) so they neither support nor contradict their phase.
    if (beatCount > 2) {
      let sum = 0;
      for (let k = 1; k + 1 < beatCount; k++) sum += change[k]!;
      const mean = sum / (beatCount - 2);
      change[0] = mean;
      change[beatCount - 1] = mean;
    }

    const backbeat = detectBackbeat(onsetSpectra(beatFrames, features), beatCount);
    if (backbeat !== null) {
      // The claps drive onset and change too; only what differs WITHIN a parity is left.
      removeParity(onset, backbeat.strength);
      removeParity(change, backbeat.strength);
    }

    const lowEvidence = phaseEvidence(low);
    const onsetEvidence = phaseEvidence(onset);
    const changeEvidence = phaseEvidence(change);
    for (let phase = 0; phase < PHASE_COUNT; phase++) {
      logits[phase] =
        WEIGHT_LOW * lowEvidence[phase]! + WEIGHT_ONSET * onsetEvidence[phase]! + WEIGHT_CHANGE * changeEvidence[phase]!;
      if (backbeat !== null && phase % 2 === backbeat.parity) {
        logits[phase] = logits[phase]! - WEIGHT_BACKBEAT * backbeat.strength;
      }
    }
  }

  // Phrase evidence: boundaries vote for their own phase (and a little for the neighbours,
  // because a boundary is only located to about ±1 beat).
  const votes = new Float64Array(PHASE_COUNT);
  let totalStrength = 0;
  for (const boundary of input.boundaries) {
    if (boundary.beatIndex < 0 || boundary.beatIndex >= beatCount) continue;
    const phase = boundary.beatIndex % PHASE_COUNT;
    votes[phase] = votes[phase]! + boundary.strength;
    const before = (phase + PHASE_COUNT - 1) % PHASE_COUNT;
    const after = (phase + 1) % PHASE_COUNT;
    votes[before] = votes[before]! + 0.25 * boundary.strength;
    votes[after] = votes[after]! + 0.25 * boundary.strength;
    totalStrength += boundary.strength;
  }
  if (totalStrength > 0) {
    const trust = Math.min(1, totalStrength / PHRASE_FULL_STRENGTH);
    let mean = 0;
    for (let phase = 0; phase < PHASE_COUNT; phase++) mean += votes[phase]! / PHASE_COUNT;
    for (let phase = 0; phase < PHASE_COUNT; phase++) {
      logits[phase] = logits[phase]! + (WEIGHT_PHRASE * trust * (votes[phase]! - mean)) / totalStrength;
    }
  }

  logits[0] = logits[0]! + FIRST_BEAT_PRIOR;

  let peak = -Infinity;
  for (let phase = 0; phase < PHASE_COUNT; phase++) peak = Math.max(peak, logits[phase]!);
  let normaliser = 0;
  for (let phase = 0; phase < PHASE_COUNT; phase++) normaliser += Math.exp(logits[phase]! - peak);

  const ranked: PhaseScore[] = [];
  for (let phase = 0; phase < PHASE_COUNT; phase++) {
    ranked.push({ phase, score: Math.exp(logits[phase]! - peak) / normaliser });
  }
  ranked.sort((a, b) => b.score - a.score || a.phase - b.phase);
  return ranked;
}
