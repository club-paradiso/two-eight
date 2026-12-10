import { describe, expect, it } from 'vitest';

import { gridFromDetection, timeAtBeat } from '@/engines/counts/grid';

import { analyzeBeats } from './analyze';
import { accentedClickTrack, concatTracks, drumPattern } from './test-signals';

describe('BeatAnalysis → gridFromDetection', () => {
  it('puts every count 1 on an accented beat (accent every 8 beats)', () => {
    const track = accentedClickTrack({ bpm: 118, durationSec: 60, sampleRate: 44100, offsetSec: 0.8, accentEvery: 8, noiseGain: 0.03 });
    const analysis = analyzeBeats(track.samples, 44100);
    const top = analysis.downbeatCandidates[0]!;
    const grid = gridFromDetection(analysis, top.beatIndex);
    expect(grid).not.toBeNull();
    const accents = track.downbeatIndices!.map((i) => track.beats[i]!);
    // count 1 is beat 0, 8, 16, … of the grid
    for (let phrase = 0; phrase < accents.length; phrase++) {
      const time = timeAtBeat(grid!, phrase * 8);
      const nearest = accents.reduce((best, a) => (Math.abs(a - time) < Math.abs(best - time) ? a : best));
      expect(Math.abs(nearest - time)).toBeLessThan(0.02);
    }
    expect(Math.abs(grid!.segments[0]!.bpm - 118)).toBeLessThan(0.05);
  });

  it('keeps both tempos of a tempo change in the grid', () => {
    // 30.2 s: the last 100 BPM beat (29.6 s) is one full beat before the first 120 BPM beat.
    const a = drumPattern({ bpm: 100, durationSec: 30.2, sampleRate: 44100 });
    const b = drumPattern({ bpm: 120, durationSec: 30, sampleRate: 44100, offsetSec: 0, seed: 8 });
    const track = concatTracks([a, b]);
    const analysis = analyzeBeats(track.samples, 44100);
    const grid = gridFromDetection(analysis, analysis.downbeatCandidates[0]!.beatIndex);
    expect(grid!.segments).toHaveLength(2);
    // Every grid beat lands on a true beat across both tempos.
    const first = grid!.segments[0]!.startSec;
    for (let beat = 0; timeAtBeat(grid!, beat) < 59; beat++) {
      const time = timeAtBeat(grid!, beat);
      if (time < first) continue;
      const error = Math.min(...track.beats.map((t) => Math.abs(t - time)));
      expect(error).toBeLessThan(0.03);
    }
  });
});
