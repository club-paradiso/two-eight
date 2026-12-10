import { describe, expect, it } from 'vitest';
import { PlaybackController, type CountInPlayer } from './controller';
import { FakeScheduler, FakeSource } from './fake-source';
import { MIN_LOOP_SEC, afterPass, moveEdge, normalizeRegion, shouldWrap, slideRegion } from './loop';

function setup(duration = 60) {
  const scheduler = new FakeScheduler();
  const source = new FakeSource(scheduler, duration);
  const controller = new PlaybackController(source, scheduler);
  return { scheduler, source, controller };
}

describe('loop arithmetic', () => {
  it('orders, clamps and enforces a minimum length', () => {
    expect(normalizeRegion(8, 2, 60)).toEqual({ startSec: 2, endSec: 8 });
    expect(normalizeRegion(-5, 70, 60)).toEqual({ startSec: 0, endSec: 60 });
    const tiny = normalizeRegion(10, 10.01, 60)!;
    expect(tiny.endSec - tiny.startSec).toBeCloseTo(MIN_LOOP_SEC);
    const atEnd = normalizeRegion(59.99, 60, 60)!;
    expect(atEnd.endSec).toBe(60);
    expect(atEnd.endSec - atEnd.startSec).toBeCloseTo(MIN_LOOP_SEC);
    expect(normalizeRegion(Number.NaN, 3, 60)).toBeNull();
    expect(normalizeRegion(0, 0.05, 0.05)).toBeNull();
  });

  it('wraps only when the playhead came from inside the region', () => {
    const region = { startSec: 2, endSec: 4 };
    const base = { region, rate: 1, tickSec: 1 / 60 };
    expect(shouldWrap({ ...base, timeSec: 3.9, wasInside: true })).toBe(false);
    expect(shouldWrap({ ...base, timeSec: 4.0, wasInside: true })).toBe(true);
    expect(shouldWrap({ ...base, timeSec: 3.995, wasInside: true })).toBe(true); // half a tick early
    expect(shouldWrap({ ...base, timeSec: 5, wasInside: false })).toBe(false); // user seeked past B
  });

  it('caps the early-wrap look-ahead so slow polling cannot cut the loop short', () => {
    const region = { startSec: 0, endSec: 10 };
    expect(shouldWrap({ region, rate: 2, tickSec: 1, timeSec: 9.9, wasInside: true })).toBe(false);
    expect(shouldWrap({ region, rate: 2, tickSec: 1, timeSec: 9.96, wasInside: true })).toBe(true);
  });

  it('counts passes', () => {
    expect(afterPass('infinite', 99)).toBe('again');
    expect(afterPass(3, 2)).toBe('again');
    expect(afterPass(3, 3)).toBe('finished');
  });

  it('moves edges and slides within bounds', () => {
    const region = { startSec: 5, endSec: 9 };
    expect(moveEdge(region, 'start', 8.99, 60).startSec).toBeCloseTo(9 - MIN_LOOP_SEC);
    expect(moveEdge(region, 'end', 100, 60).endSec).toBe(60);
    expect(slideRegion(region, 100, 60)).toEqual({ startSec: 56, endSec: 60 });
    expect(slideRegion(region, -100, 60)).toEqual({ startSec: 0, endSec: 4 });
  });
});

describe('PlaybackController', () => {
  it('loops A–B seamlessly and counts passes', async () => {
    const { scheduler, source, controller } = setup();
    controller.setLoop(2, 4);
    controller.seek(2);
    const passes: number[] = [];
    controller.on('pass', ({ done }) => passes.push(done));
    await controller.play();
    await scheduler.advance(7000); // 3.5 passes of a 2 s loop
    expect(passes).toEqual([1, 2, 3]);
    expect(controller.getSnapshot().passesDone).toBe(3);
    expect(controller.getSnapshot().status).toBe('playing');
    const t = controller.getTime();
    expect(t).toBeGreaterThanOrEqual(2);
    expect(t).toBeLessThan(4);
    // Every wrap seeked back to A exactly.
    expect(source.seeks.filter((s) => s === 2).length).toBeGreaterThanOrEqual(4);
  });

  it('never overshoots B by more than one frame of media time', async () => {
    for (const rate of [0.5, 1, 2]) {
      const { scheduler, controller } = setup();
      controller.setLoop(1, 2);
      controller.seek(1);
      controller.setRate(rate);
      let maxTime = 0;
      controller.onFrame((t) => {
        maxTime = Math.max(maxTime, t);
      });
      await controller.play();
      await scheduler.advance(6000);
      expect(maxTime).toBeLessThanOrEqual(2 + (1 / 60) * rate + 1e-6);
    }
  });

  it('stops after the requested number of passes, parked on B', async () => {
    const { scheduler, controller } = setup();
    controller.setLoop(10, 11);
    controller.setRepeat(3);
    controller.seek(10);
    let finished = 0;
    controller.on('finished', () => {
      finished += 1;
    });
    await controller.play();
    await scheduler.advance(5000);
    const snap = controller.getSnapshot();
    expect(finished).toBe(1);
    expect(snap.passesDone).toBe(3);
    expect(snap.status).toBe('paused');
    expect(snap.wantsPlay).toBe(false);
    expect(controller.getTime()).toBeCloseTo(11);
  });

  it('restarts a finished run from A with a fresh pass count', async () => {
    const { scheduler, controller } = setup();
    controller.setLoop(10, 11);
    controller.setRepeat(1);
    controller.seek(10);
    await controller.play();
    await scheduler.advance(1500);
    expect(controller.getSnapshot().passesDone).toBe(1);
    await controller.play();
    expect(controller.getSnapshot().passesDone).toBe(0);
    expect(controller.getTime()).toBeCloseTo(10);
  });

  it('lets a pass listener move the loop on to the next plan step', async () => {
    const { scheduler, controller } = setup();
    controller.setLoop(2, 4);
    controller.seek(2);
    let moved = false;
    controller.on('pass', () => {
      if (moved) return;
      moved = true;
      controller.setLoop(10, 11);
      controller.setRate(0.5);
    });
    await controller.play();
    await scheduler.advance(2100); // first pass of 2–4 completes
    expect(moved).toBe(true);
    const snap = controller.getSnapshot();
    expect(snap.loop.region).toEqual({ startSec: 10, endSec: 11 });
    expect(snap.passesDone).toBe(0);
    expect(snap.rate).toBe(0.5);
    // The next pass starts at the new A, not back at the old one.
    const t = controller.getTime();
    expect(t).toBeGreaterThanOrEqual(10);
    expect(t).toBeLessThan(11);
    await scheduler.advance(2100); // one pass of 1 s at 0.5x
    expect(controller.getSnapshot().passesDone).toBe(1);
  });

  it('stays stopped when a pass listener pauses (plan finished)', async () => {
    const { scheduler, controller } = setup();
    controller.setLoop(2, 4);
    controller.seek(2);
    controller.on('pass', () => controller.pause());
    await controller.play();
    await scheduler.advance(3000);
    const snap = controller.getSnapshot();
    expect(snap.passesDone).toBe(1);
    expect(snap.wantsPlay).toBe(false);
    expect(snap.status).toBe('paused');
    await scheduler.advance(3000);
    expect(controller.getSnapshot().passesDone).toBe(1);
  });

  it('lets the user seek past B without being pulled back', async () => {
    const { scheduler, controller } = setup();
    controller.setLoop(2, 4);
    controller.seek(2);
    await controller.play();
    await scheduler.advance(500);
    controller.seek(20);
    await scheduler.advance(3000);
    expect(controller.getTime()).toBeGreaterThan(22.9);
    expect(controller.getSnapshot().passesDone).toBe(0);
  });

  it('starts from A when play is pressed outside the loop', async () => {
    const { controller } = setup();
    controller.setLoop(5, 8);
    controller.seek(30);
    await controller.play();
    expect(controller.getTime()).toBeCloseTo(5);
  });

  it('rests between passes and shows the countdown', async () => {
    const { scheduler, controller } = setup();
    controller.setLoop(1, 2);
    controller.setRest(3);
    controller.seek(1);
    await controller.play();
    await scheduler.advance(1100);
    let snap = controller.getSnapshot();
    expect(snap.gap).toBe('rest');
    expect(snap.wantsPlay).toBe(true);
    expect(snap.gapRemaining).toBe(3);
    expect(controller.getTime()).toBeCloseTo(1);
    await scheduler.advance(1500);
    expect(controller.getSnapshot().gapRemaining).toBe(2);
    await scheduler.advance(2000);
    snap = controller.getSnapshot();
    expect(snap.gap).toBe('none');
    expect(snap.status).toBe('playing');
  });

  it('pausing during a rest cancels it', async () => {
    const { scheduler, source, controller } = setup();
    controller.setLoop(1, 2);
    controller.setRest(5);
    controller.seek(1);
    await controller.play();
    await scheduler.advance(1200);
    expect(controller.getSnapshot().gap).toBe('rest');
    const playsBefore = source.playCalls;
    controller.pause();
    await scheduler.advance(8000);
    expect(controller.getSnapshot().gap).toBe('none');
    expect(controller.getSnapshot().status).toBe('paused');
    expect(source.playCalls).toBe(playsBefore);
  });

  it('runs a count-in before playing and between passes', async () => {
    const { scheduler, controller } = setup();
    const beats: number[] = [];
    const player: CountInPlayer = (spec, onBeat, signal) =>
      new Promise((resolve, reject) => {
        let index = 0;
        const next = () => {
          if (signal.aborted) return reject(new Error('aborted'));
          if (index >= spec.beats) return resolve();
          onBeat(index);
          beats.push(index);
          index += 1;
          scheduler.setTimeout(next, spec.beatSec * 1000);
        };
        next();
      });
    controller.setCountIn(() => ({ beats: 4, beatSec: 0.5 }), player, true);
    controller.setLoop(1, 2);
    controller.setLoopCountIn(true);
    controller.seek(1);
    void controller.play();
    await scheduler.advance(100);
    expect(controller.getSnapshot().gap).toBe('count-in');
    expect(controller.getSnapshot().status).not.toBe('playing');
    await scheduler.advance(2100);
    expect(controller.getSnapshot().status).toBe('playing');
    expect(beats).toEqual([0, 1, 2, 3]);
    await scheduler.advance(1200); // pass ends → another count-in
    expect(controller.getSnapshot().gap).toBe('count-in');
    await scheduler.advance(2100);
    expect(beats).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
    expect(controller.getSnapshot().status).toBe('playing');
  });

  it('wraps a loop that ends at the very end of the media via `ended`', async () => {
    const { scheduler, controller } = setup(10);
    controller.setLoop(8, 10);
    controller.seek(8);
    await controller.play();
    await scheduler.advance(5000);
    expect(controller.getSnapshot().passesDone).toBeGreaterThanOrEqual(2);
    expect(controller.getSnapshot().status).toBe('playing');
  });

  it('snaps to the rates a source supports', () => {
    const { source, controller } = setup();
    source.discreteRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    expect(controller.setRate(0.9)).toBe(1);
    expect(controller.setRate(0.6)).toBe(0.5);
    expect(controller.nudgeRate(1)).toBe(0.75);
    expect(controller.nudgeRate(-1)).toBe(0.5);
    expect(controller.setRate(9)).toBe(2);
  });

  it('marks A then B', async () => {
    const { scheduler, controller } = setup();
    controller.seek(3);
    controller.markA();
    expect(controller.getSnapshot().pendingA).toBeCloseTo(3);
    await controller.play();
    await scheduler.advance(2000);
    const region = controller.markB()!;
    expect(region.startSec).toBeCloseTo(3);
    expect(region.endSec).toBeCloseTo(5, 1);
    expect(controller.getSnapshot().loop.enabled).toBe(true);
    expect(controller.getSnapshot().pendingA).toBeNull();
  });

  it('steps frames while paused', () => {
    const { controller } = setup();
    controller.seek(1);
    controller.stepFrames(1);
    expect(controller.getTime()).toBeCloseTo(1 + 1 / 30, 2);
    controller.stepFrames(-2);
    expect(controller.getTime()).toBeCloseTo(1 - 1 / 30, 2);
  });

  it('surfaces source errors and stops wanting playback', async () => {
    const { scheduler, source, controller } = setup();
    await controller.play();
    await scheduler.advance(200);
    source.failWith({ code: 'decode' });
    const snap = controller.getSnapshot();
    expect(snap.status).toBe('error');
    expect(snap.error?.code).toBe('decode');
    expect(snap.wantsPlay).toBe(false);
  });

  it('does not leak ticks after destroy', async () => {
    const { scheduler, source, controller } = setup();
    let frames = 0;
    controller.onFrame(() => {
      frames += 1;
    });
    await controller.play();
    await scheduler.advance(200);
    controller.destroy();
    const before = frames;
    await scheduler.advance(1000);
    expect(frames).toBe(before);
    expect(source.destroyed).toBe(true);
  });

  it('survives hours of looping without drifting the pass count', async () => {
    const { scheduler, controller } = setup();
    scheduler.frameMs = 1000 / 30; // cheaper simulation, coarser polling
    controller.setLoop(3, 7);
    controller.seek(3);
    await controller.play();
    await scheduler.advance(60 * 60 * 1000);
    // A 4 s loop for one hour is 900 passes; early-wrap look-ahead may add a handful.
    const done = controller.getSnapshot().passesDone;
    expect(done).toBeGreaterThanOrEqual(900);
    expect(done).toBeLessThanOrEqual(905);
  });
});
