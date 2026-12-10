import { afterAll, describe, expect, it } from 'vitest';

import { AudioAbortError, isAbortError } from './abort';
import { analyzeBeats } from './analyze';
import { audioAnalysisTask } from './pipeline';
import { runTask } from './task';
import type { RenderedTrack } from './test-signals';
import {
  accentedClickTrack,
  addClick,
  beatErrors,
  concatTracks,
  drumPattern,
  humanizedDrums,
  musicLikeTrack,
  rubatoKicks,
  silence,
  whiteNoise,
} from './test-signals';
import type { BeatAnalysis } from './types';

/** Accuracy rows collected by the tests and printed once at the end. */
const report: Record<string, string | number>[] = [];

afterAll(() => {
  if (report.length > 0) console.info('\nAudio analysis accuracy (synthetic signals)\n' + formatTable(report));
});

function formatTable(rows: Record<string, string | number>[]): string {
  const columns = Object.keys(rows[0]!);
  const cell = (value: string | number | undefined): string => String(value ?? '');
  const widths = columns.map((column) => Math.max(column.length, ...rows.map((row) => cell(row[column]).length)));
  const line = (values: string[]): string => values.map((value, i) => value.padEnd(widths[i]!)).join('  ');
  return [line(columns), ...rows.map((row) => line(columns.map((column) => cell(row[column]))))].join('\n');
}

/**
 * Rank (0-based) of the first downbeat candidate whose phase lands on accented beats, -1 if none.
 * A candidate is right when >= 90 % of its phase-mates (beatIndex + 8m) that fall inside the
 * true beat span sit within 50 ms of an accented beat.
 */
function downbeatRank(analysis: BeatAnalysis, track: RenderedTrack, accentedIndices: readonly number[]): number {
  const accented = accentedIndices.map((index) => track.beats[index]!);
  const first = track.beats[0]!;
  const last = track.beats[track.beats.length - 1]!;
  for (const [rank, candidate] of analysis.downbeatCandidates.entries()) {
    let hits = 0;
    let total = 0;
    for (let i = candidate.beatIndex; i < analysis.beats.length; i += 8) {
      const time = analysis.beats[i]!;
      if (time < first - 0.05 || time > last + 0.05) continue;
      total++;
      if (accented.some((a) => Math.abs(a - time) < 0.05)) hits++;
    }
    if (total > 0 && hits / total >= 0.9) return rank;
  }
  return -1;
}

/** True when the tracked beat parity of `beatIndex` matches the parity of the accented beats. */
function sameParityAsAccents(
  analysis: BeatAnalysis,
  track: RenderedTrack,
  beatIndex: number,
  accentedIndices: readonly number[],
): boolean {
  const accented = accentedIndices.map((index) => track.beats[index]!);
  const period = track.beats[1]! - track.beats[0]!;
  for (let i = beatIndex; i < analysis.beats.length; i += 2) {
    const time = analysis.beats[i]!;
    const nearestAccent = accented.reduce((best, a) => (Math.abs(a - time) < Math.abs(best - time) ? a : best), Infinity);
    const beatsAway = Math.round((time - nearestAccent) / period);
    if (Math.abs(time - nearestAccent) < 4 * period) return beatsAway % 2 === 0;
  }
  return false;
}

function expectNoTempo(analysis: BeatAnalysis): void {
  expect(analysis.bpm).toBeNull();
  expect(analysis.tempoConfidence).toBeLessThan(0.2);
  expect(analysis.beats.length).toBe(0);
  expect(analysis.tempoCandidates).toEqual([]);
  expect(analysis.downbeatCandidates).toEqual([]);
  expect(analysis.tempoSegments).toEqual([]);
  expect(analysis.tempoStable).toBe(false);
}

const ms = (seconds: number): number => Math.round(seconds * 10000) / 10;

describe('analyzeBeats — accented click tracks', () => {
  const tempos = [72, 90, 100, 120, 128, 140, 174];
  const rates = [22050, 44100, 48000];
  const variants = [
    { label: 'clean', noiseGain: 0, offsetSec: 0 },
    { label: 'noise+offset', noiseGain: 0.05, offsetSec: 1.37 },
  ];
  for (const sampleRate of rates) {
    for (const bpm of tempos) {
      for (const variant of variants) {
        it(`${bpm} BPM @ ${sampleRate} Hz, ${variant.label}`, () => {
          const track = accentedClickTrack({
            bpm,
            durationSec: 30,
            sampleRate,
            offsetSec: variant.offsetSec,
            noiseGain: variant.noiseGain,
            accentEvery: 4,
          });
          const analysis = analyzeBeats(track.samples, sampleRate);
          const errors = beatErrors(analysis.beats, track.beats);
          const rank = downbeatRank(analysis, track, track.downbeatIndices!);
          report.push({
            signal: `clicks ${variant.label}`,
            rate: sampleRate,
            trueBpm: bpm,
            bpm: analysis.bpm?.toFixed(3) ?? 'null',
            bpmErr: analysis.bpm === null ? 'n/a' : Math.abs(analysis.bpm - bpm).toFixed(3),
            medianMs: ms(errors.median),
            p90Ms: ms(errors.p90),
            downbeatRank: rank,
            confidence: analysis.tempoConfidence.toFixed(2),
          });

          expect(analysis.silent).toBe(false);
          expect(analysis.bpm).not.toBeNull();
          expect(Math.abs(analysis.bpm! - bpm)).toBeLessThanOrEqual(1);
          expect(analysis.tempoStable).toBe(true);
          expect(analysis.tempoSegments).toHaveLength(1);
          expect(analysis.tempoCandidates[0]!.bpm).toBe(analysis.bpm);
          // Half / double time are offered as alternatives when they fit the range.
          expect(analysis.tempoCandidates.some((c) => Math.abs(c.bpm / bpm - 0.5) < 0.01 || Math.abs(c.bpm / bpm - 2) < 0.02)).toBe(true);
          expect(errors.median).toBeLessThanOrEqual(0.03);
          // Every true beat is found (no gaps in the tracked sequence).
          expect(errors.max).toBeLessThanOrEqual(0.03);
          expect(rank).toBeGreaterThanOrEqual(0);
          expect(rank).toBeLessThanOrEqual(1);
          // Candidates are suggestions with distinct phases, sorted by score.
          const phases = analysis.downbeatCandidates.map((c) => c.beatIndex);
          expect(new Set(phases).size).toBe(phases.length);
          expect(phases.every((p) => p >= 0 && p < 8)).toBe(true);
          for (let i = 1; i < analysis.downbeatCandidates.length; i++) {
            expect(analysis.downbeatCandidates[i]!.score).toBeLessThanOrEqual(analysis.downbeatCandidates[i - 1]!.score);
          }
          for (const candidate of analysis.downbeatCandidates) {
            expect(candidate.timeSec).toBe(analysis.beats[candidate.beatIndex]);
          }
        });
      }
    }
  }
});

describe('analyzeBeats — heavy noise', () => {
  for (const bpm of [72, 120, 174]) {
    it(`${bpm} BPM clicks under uniform noise of ±0.3 (RMS 0.17; plain clicks peak at 0.45)`, () => {
      const track = accentedClickTrack({ bpm, durationSec: 30, sampleRate: 44100, offsetSec: 1.37, noiseGain: 0.3 });
      const analysis = analyzeBeats(track.samples, 44100);
      const errors = beatErrors(analysis.beats, track.beats);
      report.push({
        signal: 'clicks heavy noise',
        rate: 44100,
        trueBpm: bpm,
        bpm: analysis.bpm?.toFixed(3) ?? 'null',
        bpmErr: analysis.bpm === null ? 'n/a' : Math.abs(analysis.bpm - bpm).toFixed(3),
        medianMs: ms(errors.median),
        p90Ms: ms(errors.p90),
        downbeatRank: downbeatRank(analysis, track, track.downbeatIndices!),
        confidence: analysis.tempoConfidence.toFixed(2),
      });
      expect(Math.abs(analysis.bpm! - bpm)).toBeLessThanOrEqual(1);
      expect(errors.median).toBeLessThanOrEqual(0.03);
    });
  }
});

describe('analyzeBeats — human timing', () => {
  for (const jitterMs of [5, 10, 15]) {
    it(`follows a groove played with ${jitterMs} ms timing jitter (std)`, () => {
      const track = humanizedDrums(110, 40, 44100, jitterMs / 1000);
      const analysis = analyzeBeats(track.samples, 44100);
      const errors = beatErrors(analysis.beats, track.beats);
      report.push({
        signal: `drums jitter ${jitterMs} ms`,
        rate: 44100,
        trueBpm: 110,
        bpm: analysis.bpm?.toFixed(3) ?? 'null',
        bpmErr: analysis.bpm === null ? 'n/a' : Math.abs(analysis.bpm - 110).toFixed(3),
        medianMs: ms(errors.median),
        p90Ms: ms(errors.p90),
        downbeatRank: '-',
        confidence: analysis.tempoConfidence.toFixed(2),
      });
      expect(Math.abs(analysis.bpm! - 110)).toBeLessThanOrEqual(1);
      expect(errors.median).toBeLessThanOrEqual(0.03);
    });
  }

  for (const seed of [1, 2, 3]) {
    it(`never reports freely timed (rubato) kicks as one stable tempo (seed ${seed})`, () => {
      const track = rubatoKicks(40, 44100, 0.1, seed);
      const analysis = analyzeBeats(track.samples, 44100);
      report.push({
        signal: `rubato seed ${seed}`,
        rate: 44100,
        trueBpm: 'none',
        bpm: analysis.bpm?.toFixed(3) ?? 'null',
        bpmErr: 'n/a',
        medianMs: '-',
        p90Ms: '-',
        downbeatRank: `${analysis.tempoSegments.length} segments`,
        confidence: analysis.tempoConfidence.toFixed(2),
      });
      expect(analysis.tempoStable).toBe(false);
      expect(analysis.bpm === null || analysis.tempoConfidence < 0.5).toBe(true);
    });
  }
});

describe('analyzeBeats — drum and music-like signals', () => {
  for (const bpm of [100, 120]) {
    it(`four-on-the-floor kick, clap on 2 and 4, off-beat hats at ${bpm} BPM`, () => {
      const track = drumPattern({ bpm, durationSec: 40, sampleRate: 44100, snareGain: (i) => (i % 2 === 1 ? 0.5 : 0) });
      const analysis = analyzeBeats(track.samples, track.sampleRate);
      const errors = beatErrors(analysis.beats, track.beats);
      const barStarts = track.beats.map((_, i) => i).filter((i) => i % 4 === 0);
      const top = analysis.downbeatCandidates[0]!;
      report.push({
        signal: 'kick+clap+hats',
        rate: 44100,
        trueBpm: bpm,
        bpm: analysis.bpm?.toFixed(3) ?? 'null',
        bpmErr: analysis.bpm === null ? 'n/a' : Math.abs(analysis.bpm - bpm).toFixed(3),
        medianMs: ms(errors.median),
        p90Ms: ms(errors.p90),
        downbeatRank: downbeatRank(analysis, track, barStarts),
        confidence: analysis.tempoConfidence.toFixed(2),
      });
      expect(Math.abs(analysis.bpm! - bpm)).toBeLessThanOrEqual(1);
      expect(errors.median).toBeLessThanOrEqual(0.03);
      // The claps are the loudest onsets, but they are beats 2 and 4: "1" must not land on them.
      for (const candidate of analysis.downbeatCandidates) {
        expect(sameParityAsAccents(analysis, track, candidate.beatIndex, barStarts)).toBe(true);
      }
      expect(top.score).toBeLessThan(0.5); // nothing tells the bars apart: no false certainty
    });

    it(`kick 1 & 3, snare 2 & 4, hats, bass line and pad chords at ${bpm} BPM`, () => {
      const track = musicLikeTrack({ bpm, durationSec: 40, sampleRate: 44100 });
      const analysis = analyzeBeats(track.samples, track.sampleRate);
      const errors = beatErrors(analysis.beats, track.beats);
      const rank = downbeatRank(analysis, track, track.downbeatIndices!);
      report.push({
        signal: 'music-like',
        rate: 44100,
        trueBpm: bpm,
        bpm: analysis.bpm?.toFixed(3) ?? 'null',
        bpmErr: analysis.bpm === null ? 'n/a' : Math.abs(analysis.bpm - bpm).toFixed(3),
        medianMs: ms(errors.median),
        p90Ms: ms(errors.p90),
        downbeatRank: rank,
        confidence: analysis.tempoConfidence.toFixed(2),
      });
      expect(Math.abs(analysis.bpm! - bpm)).toBeLessThanOrEqual(1);
      expect(analysis.tempoStable).toBe(true);
      expect(errors.median).toBeLessThanOrEqual(0.03);
      expect(errors.max).toBeLessThanOrEqual(0.03);
      expect(rank).toBe(0);
    });
  }
});

describe('analyzeBeats — tempo change', () => {
  it('finds two segments for 100 → 120 BPM with the boundary near the change', () => {
    const first = drumPattern({ bpm: 100, durationSec: 30, sampleRate: 44100, snareGain: (i) => (i % 2 === 1 ? 0.5 : 0) });
    const second = drumPattern({
      bpm: 120,
      durationSec: 30,
      sampleRate: 44100,
      offsetSec: 0,
      seed: 8,
      snareGain: (i) => (i % 2 === 1 ? 0.5 : 0),
    });
    const track = concatTracks([first, second]);
    const changeSec = 30;
    const analysis = analyzeBeats(track.samples, track.sampleRate);
    const errors = beatErrors(analysis.beats, track.beats);
    report.push({
      signal: 'tempo change 100→120',
      rate: 44100,
      trueBpm: '100/120',
      bpm: analysis.tempoSegments.map((s) => s.bpm.toFixed(2)).join('/'),
      bpmErr: analysis.tempoSegments.map((s, i) => Math.abs(s.bpm - [100, 120][i]!).toFixed(3)).join('/'),
      medianMs: ms(errors.median),
      p90Ms: ms(errors.p90),
      downbeatRank: `change at ${analysis.tempoSegments[1]?.startSec.toFixed(2)} s`,
      confidence: analysis.tempoConfidence.toFixed(2),
    });

    expect(analysis.tempoStable).toBe(false);
    expect(analysis.tempoSegments).toHaveLength(2);
    const [a, b] = analysis.tempoSegments;
    expect(a!.startSec).toBe(0);
    expect(Math.abs(a!.bpm - 100)).toBeLessThanOrEqual(1);
    expect(Math.abs(b!.bpm - 120)).toBeLessThanOrEqual(1);
    // Within one beat of the real change, and on a tracked beat.
    expect(Math.abs(b!.startSec - changeSec)).toBeLessThanOrEqual(0.5);
    expect(Array.from(analysis.beats)).toContain(b!.startSec);
    expect(errors.median).toBeLessThanOrEqual(0.03);
    expect([a!.bpm, b!.bpm]).toContain(analysis.bpm);
    expect(analysis.tempoCandidates.some((c) => Math.abs(c.bpm - 100) < 1)).toBe(true);
    expect(analysis.tempoCandidates.some((c) => Math.abs(c.bpm - 120) < 1)).toBe(true);
  });
});

describe('analyzeBeats — no invented tempo', () => {
  it('silence', () => {
    const analysis = analyzeBeats(silence(20, 44100), 44100);
    expectNoTempo(analysis);
    expect(analysis.silent).toBe(true);
    expect(analysis.sectionBoundaries).toEqual([]);
  });

  it('empty input', () => {
    const analysis = analyzeBeats(new Float32Array(0), 44100);
    expectNoTempo(analysis);
    expect(analysis.durationSec).toBe(0);
  });

  for (const [gain, seed] of [
    [0.3, 1],
    [0.05, 2],
    [0.8, 3],
  ] as const) {
    it(`white noise (gain ${gain}, seed ${seed})`, () => {
      const analysis = analyzeBeats(whiteNoise(30, 44100, gain, seed), 44100);
      expectNoTempo(analysis);
      expect(analysis.silent).toBe(false);
    });
  }

  it('a 1.5-second clip of a 120 BPM click track', () => {
    const track = accentedClickTrack({ bpm: 120, durationSec: 1.5, sampleRate: 44100, offsetSec: 0.1 });
    expectNoTempo(analyzeBeats(track.samples, 44100));
  });

  it('a single click', () => {
    const samples = silence(10, 44100);
    addClick(samples, 44100, 3);
    const analysis = analyzeBeats(samples, 44100);
    expectNoTempo(analysis);
    expect(analysis.silent).toBe(false);
  });

  it('a few irregular clicks', () => {
    const samples = silence(12, 44100);
    for (const time of [0.4, 1.9, 2.3, 4.8, 5.1, 7.7, 9.9, 10.2]) addClick(samples, 44100, time);
    expectNoTempo(analyzeBeats(samples, 44100));
  });
});

describe('analyzeBeats — options and errors', () => {
  it('keeps the detected tempo inside minBpm..maxBpm (alternatives may lie outside)', () => {
    const track = accentedClickTrack({ bpm: 174, durationSec: 30, sampleRate: 44100 });
    const analysis = analyzeBeats(track.samples, 44100, { maxBpm: 160 });
    expect(Math.abs(analysis.bpm! - 87)).toBeLessThanOrEqual(1);
    expect(analysis.tempoCandidates.some((c) => Math.abs(c.bpm - 174) <= 1)).toBe(true);
    // A pulse below minBpm is not folded into the range: double time would put every other
    // "beat" on silence, so there is no tempo in 80..200 to report.
    const slow = accentedClickTrack({ bpm: 72, durationSec: 30, sampleRate: 44100 });
    expectNoTempo(analyzeBeats(slow.samples, 44100, { minBpm: 80 }));
  });

  it('rejects invalid arguments', () => {
    expect(() => analyzeBeats(new Float32Array(10), 0)).toThrow(RangeError);
    expect(() => analyzeBeats(new Float32Array(10), Number.NaN)).toThrow(RangeError);
    expect(() => analyzeBeats(new Float32Array(10), 44100, { minBpm: 150, maxBpm: 100 })).toThrow(RangeError);
  });

  it('reports monotonic progress ending at 1', () => {
    const track = accentedClickTrack({ bpm: 120, durationSec: 20, sampleRate: 44100 });
    const progress: number[] = [];
    analyzeBeats(track.samples, 44100, { onProgress: (p) => progress.push(p) });
    expect(progress[0]).toBe(0);
    expect(progress[progress.length - 1]).toBe(1);
    expect(progress.length).toBeGreaterThan(20);
    for (let i = 1; i < progress.length; i++) expect(progress[i]!).toBeGreaterThan(progress[i - 1]!);
  });

  it('stops promptly with an AbortError when shouldAbort turns true', () => {
    const track = musicLikeTrack({ bpm: 120, durationSec: 120, sampleRate: 44100 });
    for (const abortAt of [0.05, 0.3, 0.65, 0.8, 0.9]) {
      let abortRequestedAt = -1;
      let progressAfterAbort = 0;
      let caught: unknown = null;
      try {
        analyzeBeats(track.samples, 44100, {
          onProgress: (p) => {
            if (abortRequestedAt >= 0) progressAfterAbort++;
            else if (p >= abortAt) abortRequestedAt = performance.now();
          },
          shouldAbort: () => abortRequestedAt >= 0,
        });
      } catch (error) {
        caught = error;
      }
      const latencyMs = performance.now() - abortRequestedAt;
      expect(caught).toBeInstanceOf(AudioAbortError);
      expect(isAbortError(caught)).toBe(true);
      expect((caught as Error).name).toBe('AbortError');
      expect(progressAfterAbort).toBe(0);
      // A block of work is a few ms; allow generous slack for a loaded machine.
      expect(latencyMs).toBeLessThan(100);
    }
  });

  it('does no work when aborted from the start', () => {
    let progressCalls = 0;
    expect(() =>
      analyzeBeats(new Float32Array(44100 * 10), 44100, { shouldAbort: () => true, onProgress: () => progressCalls++ }),
    ).toThrow(AudioAbortError);
    expect(progressCalls).toBe(0);
  });
});

describe('analyzeBeats — structure', () => {
  it('suggests a boundary where a pad and bass enter', () => {
    const drumsOnly = drumPattern({ bpm: 120, durationSec: 32, sampleRate: 44100, snareGain: (i) => (i % 2 === 1 ? 0.5 : 0) });
    const full = musicLikeTrack({ bpm: 120, durationSec: 32, sampleRate: 44100, offsetSec: 0.2 });
    const track = concatTracks([drumsOnly, full]);
    const analysis = analyzeBeats(track.samples, 44100);
    expect(analysis.sectionBoundaries.length).toBeGreaterThan(0);
    const nearest = analysis.sectionBoundaries.reduce((best, b) =>
      Math.abs(b.timeSec - 32) < Math.abs(best.timeSec - 32) ? b : best,
    );
    expect(Math.abs(nearest.timeSec - 32)).toBeLessThan(1.1);
    expect(nearest.score).toBeGreaterThan(0);
    expect(nearest.score).toBeLessThanOrEqual(1);
    // Snapped to a tracked beat.
    expect(Array.from(analysis.beats)).toContain(nearest.timeSec);
    for (let i = 1; i < analysis.sectionBoundaries.length; i++) {
      expect(analysis.sectionBoundaries[i]!.timeSec).toBeGreaterThan(analysis.sectionBoundaries[i - 1]!.timeSec);
    }
  });
});

describe('performance', () => {
  it('measures 3 minutes of 44.1 kHz stereo audio', () => {
    const track = musicLikeTrack({ bpm: 120, durationSec: 180, sampleRate: 44100 });
    const right = track.samples.slice();
    // Warm-up on a short excerpt so the JIT has compiled the kernels before timing.
    analyzeBeats(track.samples.subarray(0, 44100 * 20), 44100);

    const started = performance.now();
    const analysis = analyzeBeats(track.samples, 44100);
    const beatsMs = performance.now() - started;

    const fullStarted = performance.now();
    const full = runTask(audioAnalysisTask([track.samples, right], 44100));
    const fullMs = performance.now() - fullStarted;

    console.info(
      `\nPerformance (Node ${process.version}): analyzeBeats on 3:00 of 44.1 kHz mono: ${beatsMs.toFixed(0)} ms; ` +
        `full job (stereo downmix + peaks + analyzeBeats): ${fullMs.toFixed(0)} ms`,
    );
    expect(Math.abs(analysis.bpm! - 120)).toBeLessThanOrEqual(1);
    expect(full.peaks.min.length).toBe(18000);
    expect(full.beats.beats.length).toBe(analysis.beats.length);
  });
});
