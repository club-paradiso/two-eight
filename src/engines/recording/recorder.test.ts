import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StorageEstimate } from '@/engines/storage/blob-store';
import { RecorderError } from './errors';
import { activeJournalIds, closeJournalForTests, idbRecordingJournal, JOURNAL_DB_NAME, listInterruptedRecordings } from './journal';
import { Recorder, type RecorderDeps, type RecorderOptions, type RecordingResult, type StopReason } from './recorder';
import { recoverRecording } from './save';
import { FakeClock, FakeDocument, FakeMediaRecorder, fakeStream, installFakeRecorder, type FakeRecorderControl, type FakeStream } from './test-fakes';

const MB = 1024 * 1024;
const GB = 1024 * MB;

let clock: FakeClock;
let control: FakeRecorderControl;
let doc: FakeDocument;
let win: EventTarget;

beforeEach(() => {
  clock = new FakeClock();
  control = installFakeRecorder(clock);
  doc = new FakeDocument();
  win = new EventTarget();
});

afterEach(async () => {
  activeJournalIds.clear();
  await closeJournalForTests();
  await deleteDB(JOURNAL_DB_NAME);
});

function make(stream: FakeStream, options: RecorderOptions = {}, deps: RecorderDeps = {}): Recorder {
  return new Recorder(stream.asStream(), options, {
    MediaRecorder: FakeMediaRecorder,
    now: clock.now,
    wallNow: clock.wallNow,
    setTimer: clock.setTimer,
    document: doc,
    window: win,
    estimateStorage: null,
    resolveDuration: null,
    journal: null,
    ...deps,
  });
}

async function started(recorder: Recorder) {
  const promise = recorder.start();
  await clock.advance(control.startDelayMs);
  return promise;
}

function collect(recorder: Recorder) {
  const states: string[] = [];
  const autostops: StopReason[] = [];
  const warnings: string[] = [];
  const stopped: RecordingResult[] = [];
  recorder.on('state', (s) => states.push(s));
  recorder.on('autostop', (e) => autostops.push(e.reason));
  recorder.on('warning', (w) => warnings.push(w.code));
  recorder.on('stopped', (r) => stopped.push(r));
  return { states, autostops, warnings, stopped };
}

describe('Recorder start', () => {
  it('picks the most portable supported container and times the take from the start event', async () => {
    control.startDelayMs = 120;
    const recorder = make(fakeStream({ audio: true }));
    const log = collect(recorder);
    const callTime = clock.now();
    const info = await started(recorder);
    expect(info.mime).toBe('video/webm;codecs=vp8,opus');
    expect(info.startedAtPerfMs).toBe(callTime + 120); // the event, not the call
    expect(info.startedAt).toBe(clock.wallNow());
    expect(log.states).toEqual(['starting', 'recording']);
    const instance = control.instances[0]!;
    expect(instance.timeslice).toBe(1000);
    expect(instance.options).toMatchObject({ mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 128_000 });
  });

  it('prefers MP4 when the browser can write it', async () => {
    control.supported.add('video/mp4');
    const info = await started(make(fakeStream()));
    expect(info.mime).toBe('video/mp4');
  });

  it('rejects with typed errors when it cannot record', async () => {
    await expect(make(fakeStream(), {}, { MediaRecorder: null }).start()).rejects.toMatchObject({ code: 'unsupported' });
    control.supported.clear();
    await expect(make(fakeStream()).start()).rejects.toMatchObject({ code: 'unsupported' });
    control.supported.add('video/webm');
    const dead = fakeStream();
    dead.tracks[0]!.readyState = 'ended';
    await expect(make(dead).start()).rejects.toMatchObject({ code: 'no-stream' });
  });

  it('refuses a second start while recording', async () => {
    const recorder = make(fakeStream());
    await started(recorder);
    await expect(recorder.start()).rejects.toMatchObject({ code: 'busy' });
  });

  it('refuses to start when storage is critical and caps the byte limit by free space', async () => {
    const full: StorageEstimate = { usageBytes: 990 * MB, quotaBytes: 1000 * MB, persisted: null };
    const recorder = make(fakeStream(), {}, { estimateStorage: async () => full });
    await expect(recorder.start()).rejects.toBeInstanceOf(RecorderError);
    await expect(make(fakeStream(), {}, { estimateStorage: async () => full }).start()).rejects.toMatchObject({ code: 'storage-full' });
    expect(recorder.state).toBe('failed');

    const some: StorageEstimate = { usageBytes: 0, quotaBytes: 300 * MB, persisted: null };
    const info = await started(make(fakeStream(), {}, { estimateStorage: async () => some }));
    expect(info.maxBytes).toBe(250 * MB);
    expect(info.storage).toBe('low');

    // With the crash journal two copies exist until saved: half the room.
    const halved = await started(make(fakeStream(), {}, { estimateStorage: async () => some, journal: idbRecordingJournal }));
    expect(halved.maxBytes).toBe(125 * MB);

    const roomy: StorageEstimate = { usageBytes: 0, quotaBytes: 100 * GB, persisted: true };
    const plenty = await started(make(fakeStream(), {}, { estimateStorage: async () => roomy }));
    expect(plenty.maxBytes).toBe(GB);
    expect(plenty.storage).toBe('ok');
  });

  it('falls back to the call time when an engine never fires `start`', async () => {
    control.silentStart = true;
    const recorder = make(fakeStream());
    const callTime = clock.now();
    const promise = recorder.start();
    await clock.advance(4000);
    const info = await promise;
    expect(info.startedAtPerfMs).toBe(callTime);
    expect(recorder.state).toBe('recording');
  });

  it('fails the start when the recorder errors before starting', async () => {
    control.startDelayMs = 500;
    const recorder = make(fakeStream());
    const promise = recorder.start();
    await clock.advance(10);
    control.instances[0]!.fail();
    await expect(promise).rejects.toMatchObject({ code: 'recorder-error' });
    expect(recorder.state).toBe('failed');
  });
});

describe('Recorder stop', () => {
  it('collects timeslice chunks and reports a wall-clock duration verified by the file', async () => {
    const recorder = make(fakeStream({ audio: true }), {}, { resolveDuration: async () => 3.04 });
    const log = collect(recorder);
    const progress: number[] = [];
    recorder.on('progress', (p) => progress.push(p.elapsedSec));
    const info = await started(recorder);
    await clock.advance(3000);
    expect(recorder.bytes).toBe(300_000);
    expect(recorder.elapsedSec).toBeCloseTo(3, 6);
    const result = await recorder.stop();
    expect(result.reason).toBe('user');
    expect(result.chunks).toBe(3);
    expect(result.bytes).toBe(300_000);
    expect(result.blob.size).toBe(300_000);
    expect(result.blob.type).toBe('video/webm;codecs=vp8,opus');
    expect(result.wallClockSec).toBeCloseTo(3, 6);
    expect(result.containerDurationSec).toBe(3.04);
    expect(result.durationSec).toBe(3.04);
    expect(result.durationSource).toBe('container');
    expect(result.startedAtPerfMs).toBe(info.startedAtPerfMs);
    expect(result).toMatchObject({ width: 1280, height: 720, hasAudio: true, journalId: null });
    expect(log.states).toEqual(['starting', 'recording', 'stopping', 'stopped']);
    expect(log.autostops).toEqual([]);
    expect(log.stopped).toEqual([result]);
    expect(progress.length).toBeGreaterThan(10);
    // Idempotent.
    expect(await recorder.stop()).toBe(result);
    expect(await recorder.whenStopped()).toBe(result);
    expect(clock.pending).toBe(0);
  });

  it('uses the wall clock when the file has no readable duration, and flags a disagreement', async () => {
    const noDuration = make(fakeStream(), {}, { resolveDuration: async () => null });
    await started(noDuration);
    await clock.advance(2500);
    const a = await noDuration.stop();
    expect(a.durationSource).toBe('wall-clock');
    expect(a.durationSec).toBeCloseTo(2.5, 6);
    expect(a.containerDurationSec).toBeNull();
    expect(a.bytes).toBe(250_000); // two full slices + half a slice

    const odd = make(fakeStream(), {}, { resolveDuration: async () => 9 });
    const log = collect(odd);
    await started(odd);
    await clock.advance(2000);
    await odd.stop();
    expect(log.warnings).toContain('duration-mismatch');
  });

  it('rejects with `empty` when stopped before anything was recorded', async () => {
    control.startDelayMs = 500;
    const recorder = make(fakeStream());
    const start = recorder.start();
    await clock.advance(10);
    const stop = recorder.stop();
    await expect(start).rejects.toMatchObject({ code: 'empty' });
    await expect(stop).rejects.toMatchObject({ code: 'empty' });
  });

  it('stops at the maximum duration', async () => {
    const recorder = make(fakeStream(), { maxDurationSec: 5 });
    const log = collect(recorder);
    const info = await started(recorder);
    const done = recorder.whenStopped();
    await clock.advance(6000);
    const result = await done;
    expect(result.reason).toBe('max-duration');
    expect(result.stoppedAtPerfMs - info.startedAtPerfMs).toBe(5000);
    expect(result.wallClockSec).toBe(5);
    expect(log.autostops).toEqual(['max-duration']);
  });

  it('stops before the next chunk would pass the byte limit', async () => {
    const recorder = make(fakeStream(), { maxBytes: 450_000 });
    const log = collect(recorder);
    await started(recorder);
    const done = recorder.whenStopped();
    await clock.advance(10_000);
    const result = await done;
    expect(result.reason).toBe('max-bytes');
    expect(result.bytes).toBeLessThanOrEqual(450_000);
    expect(result.bytes).toBe(400_000);
    expect(log.autostops).toEqual(['max-bytes']);
  });

  it('stops and keeps the take when the page is hidden', async () => {
    const recorder = make(fakeStream());
    await started(recorder);
    await clock.advance(2000);
    doc.hide();
    const result = await recorder.whenStopped();
    expect(result.reason).toBe('backgrounded');
    expect(result.bytes).toBe(200_000);
    expect(result.wallClockSec).toBe(2);
  });

  it('stops on pagehide, and ignores visibility when asked to', async () => {
    const recorder = make(fakeStream());
    await started(recorder);
    await clock.advance(1000);
    win.dispatchEvent(new Event('pagehide'));
    expect((await recorder.whenStopped()).reason).toBe('backgrounded');

    const keepGoing = make(fakeStream(), { stopWhenHidden: false });
    await started(keepGoing);
    doc.hide();
    await clock.advance(1000);
    expect(keepGoing.state).toBe('recording');
  });

  it('stops with `device-lost` when the camera track ends', async () => {
    const stream = fakeStream();
    const recorder = make(stream);
    const log = collect(recorder);
    await started(recorder);
    await clock.advance(1500);
    stream.tracks[0]!.lose();
    const result = await recorder.whenStopped();
    expect(result.reason).toBe('device-lost');
    expect(result.bytes).toBe(150_000);
    expect(log.autostops).toEqual(['device-lost']);
  });

  it('keeps recording video when only the microphone ends', async () => {
    const stream = fakeStream({ audio: true });
    const recorder = make(stream);
    const log = collect(recorder);
    await started(recorder);
    stream.tracks[1]!.lose();
    await clock.advance(1000);
    expect(recorder.state).toBe('recording');
    expect(log.warnings).toEqual(['audio-lost']);
  });

  it('handles a recorder that stops by itself', async () => {
    const stream = fakeStream();
    const recorder = make(stream);
    await started(recorder);
    await clock.advance(2000);
    control.instances[0]!.selfStop();
    const result = await recorder.whenStopped();
    expect(result.reason).toBe('interrupted');
    expect(result.bytes).toBe(200_000);
  });

  it('keeps the data when the recorder errors mid-take', async () => {
    const recorder = make(fakeStream());
    await started(recorder);
    await clock.advance(2000);
    control.instances[0]!.fail();
    const result = await recorder.whenStopped();
    expect(result.reason).toBe('recorder-error');
    expect(result.bytes).toBe(200_000);
  });

  it('cancel drops everything and rejects pending promises', async () => {
    const recorder = make(fakeStream(), {}, { journal: idbRecordingJournal });
    const log = collect(recorder);
    const info = await started(recorder);
    await clock.advance(2000);
    const done = recorder.whenStopped();
    recorder.cancel();
    await expect(done).rejects.toMatchObject({ code: 'cancelled' });
    expect(recorder.state).toBe('cancelled');
    expect(log.stopped).toEqual([]);
    await clock.advance(5000);
    activeJournalIds.clear();
    expect(await listInterruptedRecordings(idbRecordingJournal)).toEqual([]);
    expect(info.journalId).toBeTruthy();
    // The recorder can be reused afterwards.
    await started(recorder);
    expect(recorder.state).toBe('recording');
  });
});

describe('crash journal', () => {
  it('journals every chunk so an interrupted take can be recovered in order', async () => {
    const recorder = make(fakeStream({ audio: true }), { context: { projectId: 'p1', mirrored: true } }, { journal: idbRecordingJournal });
    const info = await started(recorder);
    recorder.updateContext({ alignOffsetSec: -12.5 });
    await clock.advance(3000);
    // While recording in this tab it is not offered for recovery.
    expect(await listInterruptedRecordings(idbRecordingJournal)).toEqual([]);

    // Simulate the tab dying: a fresh page has no active ids.
    activeJournalIds.clear();
    const [entry] = await listInterruptedRecordings(idbRecordingJournal);
    expect(entry).toMatchObject({
      id: info.journalId,
      mime: 'video/webm;codecs=vp8,opus',
      chunkCount: 3,
      bytes: 300_000,
      context: { projectId: 'p1', mirrored: true, alignOffsetSec: -12.5, width: 1280, height: 720, hasAudio: true },
    });
    const recovered = await recoverRecording(info.journalId!, { journal: idbRecordingJournal, resolveDuration: async () => 3 });
    expect(recovered).toMatchObject({ bytes: 300_000, durationSec: 3, mime: 'video/webm;codecs=vp8,opus', width: 1280, height: 720 });
    expect(recovered!.blob.size).toBe(300_000);
  });

  it('assembles chunks in index order', async () => {
    const id = 'take-order';
    await idbRecordingJournal.begin({ id, mime: 'video/webm', startedAt: 1, context: {} });
    for (const [index, text] of [[2, 'c'], [0, 'a'], [10, 'k'], [1, 'b']] as const) {
      await idbRecordingJournal.append(id, index, new Blob([text]));
    }
    const assembled = await idbRecordingJournal.assemble(id);
    expect(await assembled!.blob.text()).toBe('abck');
    expect(assembled!.entry.chunkCount).toBe(11);
    await idbRecordingJournal.discard(id);
    expect(await idbRecordingJournal.assemble(id)).toBeNull();
  });

  it('keeps recording in memory when the journal fails', async () => {
    const broken = { ...idbRecordingJournal, append: async () => Promise.reject(new DOMException('full', 'QuotaExceededError')) };
    const recorder = make(fakeStream(), {}, { journal: broken });
    const log = collect(recorder);
    await started(recorder);
    await clock.advance(2000);
    const result = await recorder.stop();
    expect(result.bytes).toBe(200_000);
    expect(log.warnings).toEqual(['journal-failed']);
  });
});
