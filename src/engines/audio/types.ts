/**
 * Public data contracts of the audio engine.
 *
 * Everything here is plain data (numbers, typed arrays, arrays of objects) so results can be
 * structured-cloned across a Worker boundary and persisted as-is.
 */

/**
 * Waveform overview: the minimum and maximum sample value of every bucket of
 * `1 / peaksPerSecond` seconds. `min.length === max.length === ceil(durationSec * peaksPerSecond)`
 * (the last bucket may be partial). Values are raw samples, normally within -1..1.
 * Draw it at any zoom with `peaksForColumns`.
 */
export interface WaveformPeaks {
  peaksPerSecond: number;
  durationSec: number;
  min: Float32Array;
  max: Float32Array;
}

/** `score` is 0..1; lists are sorted by score, descending. */
export interface TempoCandidate {
  bpm: number;
  score: number;
}

/**
 * One hypothesis for where an eight-count "1" falls. `beatIndex` indexes `BeatAnalysis.beats`
 * and is always 0..7: under this hypothesis beats beatIndex, beatIndex + 8, beatIndex + 16, …
 * are all "1"s. Pass it as the anchor to `gridFromDetection`.
 */
export interface DownbeatCandidate {
  beatIndex: number;
  timeSec: number;
  /** Share of the accent evidence (0..1, the 8 possible phases sum to 1; 0.125 = no idea). */
  score: number;
}

/** A suggested structure boundary ("something changes here"). */
export interface SectionBoundary {
  timeSec: number;
  /** 0..1, how strongly loudness/timbre changes here. Not a probability. */
  score: number;
}

export interface BeatAnalysis {
  version: 1;
  durationSec: number;
  /**
   * Global tempo, or null when no steady pulse was found (silence, noise, speech, rubato,
   * fewer than 2 s of audio). Non-null exactly when `tempoConfidence >= 0.2`.
   * When the tempo changes (`tempoStable === false`) this is the tempo of the longest run.
   */
  bpm: number | null;
  /** 0..1, a hand-tuned ramp (not a calibrated probability). Below 0.2, `bpm` is null. */
  tempoConfidence: number;
  /**
   * When `bpm` is non-null: `bpm` first, then half/double-time readings and any other tempo
   * that occurs in the recording, so the UI can offer "×2 / ÷2". Empty when `bpm` is null.
   */
  tempoCandidates: TempoCandidate[];
  /** Tracked beat times in seconds, ascending. Empty when `bpm` is null. */
  beats: Float32Array;
  /**
   * Ranked guesses for the eight-count "1" (up to 4, distinct phases modulo 8). Evidence
   * shares, never certainties: the user confirms which beat is "1". Empty when `bpm` is null.
   */
  downbeatCandidates: DownbeatCandidate[];
  /**
   * Piecewise tempo: the first entry starts at 0, later ones start on a tracked beat.
   * Exactly one entry when the tempo is stable; empty when `bpm` is null.
   */
  tempoSegments: { startSec: number; bpm: number }[];
  /** True when one tempo covers the whole recording. False when it changes or `bpm` is null. */
  tempoStable: boolean;
  /** Energy/timbre novelty suggestions, ascending in time, snapped to a beat when beats exist. */
  sectionBoundaries: SectionBoundary[];
  /** True when the signal is (near) silent (RMS below -70 dBFS). */
  silent: boolean;
}

export interface AnalyzeOptions {
  /** Called with 0..1 (at most every 0.5 %, monotonic). */
  onProgress?: (progress: number) => void;
  /** Checked every few milliseconds of work; when it returns true an `AudioAbortError` is thrown. */
  shouldAbort?: () => boolean;
  /** Lowest tempo reported, default 60. */
  minBpm?: number;
  /** Highest tempo reported, default 200. */
  maxBpm?: number;
}

export interface AudioAnalysisResult {
  peaks: WaveformPeaks;
  beats: BeatAnalysis;
}
