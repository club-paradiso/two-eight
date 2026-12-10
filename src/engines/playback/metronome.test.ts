import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGrid } from '@/engines/counts/grid';
import { Metronome } from './metronome';

/** Minimal Web Audio fake: records when each click oscillator starts and at what pitch. */
class FakeParam {
  value = 0;
  setValueAtTime() {}
  exponentialRampToValueAtTime() {}
  setTargetAtTime() {}
}
class FakeNode {
  connect(node: unknown) {
    return node;
  }
}
const started: Array<{ at: number; freq: number; stopped: boolean }> = [];
class FakeOscillator extends FakeNode {
  type = 'sine';
  frequency = new FakeParam();
  private entry: { at: number; freq: number; stopped: boolean } | null = null;
  start(at: number) {
    this.entry = { at, freq: this.frequency.value, stopped: false };
    started.push(this.entry);
  }
  stop(at?: number) {
    if (at === undefined && this.entry) this.entry.stopped = true;
  }
}
class FakeContext {
  static now = 10;
  state = 'running';
  baseLatency = 0;
  outputLatency = 0;
  destination = new FakeNode();
  get currentTime() {
    return FakeContext.now;
  }
  createGain() {
    return Object.assign(new FakeNode(), { gain: new FakeParam() });
  }
  createOscillator() {
    return new FakeOscillator();
  }
  async resume() {}
  async close() {
    this.state = 'closed';
  }
}

beforeEach(() => {
  started.length = 0;
  FakeContext.now = 10;
  vi.stubGlobal('window', { AudioContext: FakeContext });
});
afterEach(() => vi.unstubAllGlobals());

const live = () => started.filter((s) => !s.stopped);

describe('Metronome.scheduleForPlayback', () => {
  // 120 BPM, count 1 at 0.5 s: beats at 0.5, 1.0, 1.5 …
  const grid = createGrid(120, 0.5);

  it('places each click on the audio clock when the video reaches that beat', async () => {
    const m = new Metronome();
    expect(await m.unlock()).toBe(true);
    m.scheduleForPlayback(grid, 0.9, 1, 0.15); // next beat at 1.0 s → 0.1 s from now
    expect(live()).toHaveLength(1);
    expect(live()[0]!.at).toBeCloseTo(10.1, 6);
  });

  it('stretches the wall-clock gap at slow playback rates', async () => {
    const m = new Metronome();
    await m.unlock();
    m.scheduleForPlayback(grid, 0.9, 0.5, 0.3); // 0.1 s of media at 0.5× = 0.2 s of wall time
    expect(live()[0]!.at).toBeCloseTo(10.2, 6);
  });

  it('never schedules the same beat twice across frames', async () => {
    const m = new Metronome();
    await m.unlock();
    for (const t of [0.9, 0.92, 0.95, 0.98]) m.scheduleForPlayback(grid, t, 1, 0.15);
    expect(live()).toHaveLength(1);
  });

  it('accents count 1 and count 5', async () => {
    const m = new Metronome();
    await m.unlock();
    // Walk through one full eight (0.5 s … 4.0 s), one frame every 50 ms.
    for (let t = 0.45; t < 4.2; t += 0.05) {
      FakeContext.now = 10 + t;
      m.scheduleForPlayback(grid, t, 1, 0.15);
    }
    const freqs = live().slice(0, 8).map((s) => s.freq);
    expect(freqs).toEqual([1760, 880, 880, 880, 1320, 880, 880, 880]);
  });

  it('flush cancels clicks not yet heard, so a seek does not leave stray clicks', async () => {
    const m = new Metronome();
    await m.unlock();
    m.scheduleForPlayback(grid, 0.9, 1, 0.15);
    m.flush();
    expect(live()).toHaveLength(0);
    // After the seek, scheduling starts again from the new position.
    m.scheduleForPlayback(grid, 2.95, 1, 0.15);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.at).toBeCloseTo(10.05, 6);
  });

  it('subtracts output latency so the click is heard on the beat', async () => {
    const m = new Metronome();
    await m.unlock();
    const ctx = (m as unknown as { ctx: FakeContext }).ctx;
    ctx.outputLatency = 0.04;
    m.scheduleForPlayback(grid, 0.9, 1, 0.15);
    expect(live()[0]!.at).toBeCloseTo(10.06, 6);
  });

  it('does nothing before unlock (autoplay policy)', () => {
    const m = new Metronome();
    m.scheduleForPlayback(grid, 0.9, 1, 0.15);
    expect(started).toHaveLength(0);
  });
});
