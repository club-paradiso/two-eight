import { pickRecordingMime } from '@/engines/capabilities';
import { estimateStorage, storagePressure, type StorageEstimate, type StoragePressure } from '@/engines/storage/blob-store';
import { resolveDuration } from '@/engines/video-source/probe';
import { Emitter, newId } from '@/lib/util';
import { RecorderError } from './errors';
import { activeJournalIds, defaultJournal, type JournalContext, type RecordingJournal } from './journal';

/**
 * MediaRecorder wrapper for practice takes.
 *
 *  - Picks the most portable container the browser can write (`pickRecordingMime`).
 *  - Records in timeslices; every chunk is also appended to the crash journal, so a killed
 *    tab loses at most the last slice.
 *  - Guards: maximum duration, maximum bytes (also capped by free storage), page hidden
 *    (mobile browsers freeze or kill capture in the background), camera lost. Each stops
 *    gracefully and keeps what was recorded, with a reason.
 *  - `startedAtPerfMs` comes from the recorder's `start` event, not from the `start()` call,
 *    so the caller can align the take against the reference player's clock.
 *
 * Browser objects are injected (`RecorderDeps`) so the state machine runs in node tests.
 */

export type RecorderState = 'idle' | 'starting' | 'recording' | 'stopping' | 'stopped' | 'cancelled' | 'failed';

export type StopReason =
  /** `stop()` was called. */
  | 'user'
  | 'max-duration'
  | 'max-bytes'
  /** The page was hidden (app switch, screen lock); what was recorded until then is kept. */
  | 'backgrounded'
  /** The video track ended: camera unplugged, permission revoked, the OS took the camera. */
  | 'device-lost'
  /** MediaRecorder reported an error after producing data. */
  | 'recorder-error'
  /** The recorder stopped by itself without an error or a known cause. */
  | 'interrupted';

export interface RecordingResult {
  blob: Blob;
  /** The container + codecs the browser actually wrote. */
  mime: string;
  /** Best known duration: the file's own when the browser can read it, else wall clock. */
  durationSec: number;
  durationSource: 'container' | 'wall-clock';
  /** Measured between the `start` event and the stop request. */
  wallClockSec: number;
  /** What a <video> reports for the finished file (null = could not be determined). */
  containerDurationSec: number | null;
  /** `performance.now()` clock, from the recorder's `start` event. */
  startedAtPerfMs: number;
  stoppedAtPerfMs: number;
  /** Epoch ms at start. */
  startedAt: number;
  bytes: number;
  chunks: number;
  reason: StopReason;
  /** Camera frame size when recording started (the file's own size is authoritative). */
  width: number | null;
  height: number | null;
  /** A live audio track was being recorded. */
  hasAudio: boolean;
  /** Crash-journal entry with a copy of the chunks; removed by `saveRecording` / `discardRecording`. */
  journalId: string | null;
}

export interface RecorderStartInfo {
  startedAtPerfMs: number;
  startedAt: number;
  mime: string;
  maxDurationSec: number;
  /** Effective byte limit: the configured one, lowered to what free storage allows. */
  maxBytes: number;
  storage: StoragePressure;
  journalId: string | null;
}

export interface RecorderProgress {
  elapsedSec: number;
  bytes: number;
  maxDurationSec: number;
  maxBytes: number;
}

export type RecorderWarning =
  /** The crash journal could not be written; recording continues in memory only. */
  | 'journal-failed'
  /** The microphone track ended; video continues without sound. */
  | 'audio-lost'
  /** The file's duration and the wall clock disagree by more than expected. */
  | 'duration-mismatch';

export interface RecorderEvents {
  state: RecorderState;
  progress: RecorderProgress;
  /** A guard is stopping the take; a `stopped` event follows. */
  autostop: { reason: StopReason };
  stopped: RecordingResult;
  warning: { code: RecorderWarning; detail?: string };
  /** The take failed without any usable data. */
  error: RecorderError;
}

/* ------------------------------------------------------------------ */
/* Injected browser surface                                            */
/* ------------------------------------------------------------------ */

export interface MediaRecorderLike extends EventTarget {
  readonly state: 'inactive' | 'recording' | 'paused';
  readonly mimeType: string;
  start(timeslice?: number): void;
  stop(): void;
}

export interface MediaRecorderCtor {
  new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorderLike;
  isTypeSupported(mime: string): boolean;
}

interface ListenerTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface RecorderDeps {
  MediaRecorder?: MediaRecorderCtor | null;
  /** High-resolution clock, same origin as `Event.timeStamp` (`performance.now`). */
  now?: () => number;
  /** Epoch clock. */
  wallNow?: () => number;
  /** One-shot timer; returns a cancel function. */
  setTimer?: (callback: () => void, ms: number) => () => void;
  /** For `visibilitychange` / `freeze`. null disables the backgrounded guard. */
  document?: (ListenerTarget & { readonly visibilityState: string }) | null;
  /** For `pagehide`. */
  window?: ListenerTarget | null;
  estimateStorage?: (() => Promise<StorageEstimate>) | null;
  /** Reads the finished file's duration. null skips the check. */
  resolveDuration?: ((blob: Blob) => Promise<number | null>) | null;
  /** Crash journal. Default: IndexedDB when available. null disables it. */
  journal?: RecordingJournal | null;
}

export interface RecorderOptions {
  /** Force a container (must be supported). Default: best of `RECORDING_MIME_CANDIDATES`. */
  mimeType?: string;
  /** Chunk interval. Default 1000 ms. */
  timesliceMs?: number;
  /** Default 20 minutes. */
  maxDurationSec?: number;
  /** Default 1 GiB; lowered further to what free storage allows. */
  maxBytes?: number;
  /** Default 2.5 Mbit/s (what Chromium uses anyway; set explicitly so sizes are predictable everywhere). */
  videoBitsPerSecond?: number;
  /** Default 128 kbit/s. */
  audioBitsPerSecond?: number;
  /** Stop when the page is hidden. Default true. */
  stopWhenHidden?: boolean;
  /** Progress event interval. Default 250 ms. */
  progressIntervalMs?: number;
  /** Stored with the journal entry so an interrupted take can be saved to the right place. */
  context?: JournalContext;
}

export const DEFAULT_MAX_DURATION_SEC = 20 * 60;
export const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_VIDEO_BPS = 2_500_000;
export const DEFAULT_AUDIO_BPS = 128_000;
/** Less room than this (about a minute of video) is not worth starting. */
export const MIN_RECORDING_BYTES = 20 * 1024 * 1024;
/** Kept free for the rest of the app (matches `storagePressure`'s critical threshold). */
const STORAGE_MARGIN_BYTES = 50 * 1024 * 1024;
const START_TIMEOUT_MS = 4000;
const STOP_TIMEOUT_MS = 3000;
const JOURNAL_FLUSH_TIMEOUT_MS = 5000;

function defaultTimer(callback: () => void, ms: number): () => void {
  const handle = setTimeout(callback, ms);
  return () => clearTimeout(handle);
}

function browserDeps(): Required<RecorderDeps> {
  const hasDom = typeof document !== 'undefined';
  return {
    MediaRecorder: typeof MediaRecorder !== 'undefined' ? (MediaRecorder as unknown as MediaRecorderCtor) : null,
    now: () => performance.now(),
    wallNow: () => Date.now(),
    setTimer: defaultTimer,
    document: hasDom ? document : null,
    window: typeof window !== 'undefined' ? window : null,
    estimateStorage,
    resolveDuration: hasDom ? (blob: Blob) => resolveDuration(blob) : null,
    journal: defaultJournal(),
  };
}

/** Agreement needed between the file's duration and the wall clock before a mismatch is reported. */
export function durationsAgree(containerSec: number, wallClockSec: number): boolean {
  return Math.abs(containerSec - wallClockSec) <= Math.max(0.5, wallClockSec * 0.05);
}

export class Recorder extends Emitter<RecorderEvents> {
  private readonly stream: MediaStream;
  private readonly options: Required<Omit<RecorderOptions, 'mimeType' | 'context'>> & Pick<RecorderOptions, 'mimeType' | 'context'>;
  private readonly deps: Required<RecorderDeps>;

  private status: RecorderState = 'idle';
  private recorder: MediaRecorderLike | null = null;
  private chunks: Blob[] = [];
  private byteCount = 0;
  private largestChunk = 0;
  private mime = '';
  private limitBytes = 0;
  private storageState: StoragePressure = 'unknown';
  private startCallPerf = 0;
  private startPerf = 0;
  private startWall = 0;
  private stopPerf: number | null = null;
  private reason: StopReason | null = null;
  private recorderErrored: unknown = null;
  private frame: { width: number | null; height: number | null } = { width: null, height: null };
  private recordingAudio = false;
  private journalId: string | null = null;
  private journalQueue: Promise<void> = Promise.resolve();
  private journalBroken = false;
  private cleanups: Array<() => void> = [];
  private cancelTick: (() => void) | null = null;
  private cancelStopTimeout: (() => void) | null = null;
  private startWaiter: { resolve: (info: RecorderStartInfo) => void; reject: (error: unknown) => void } | null = null;
  private stopPromise: Promise<RecordingResult> | null = null;
  private stopSettle: { resolve: (result: RecordingResult) => void; reject: (error: unknown) => void } | null = null;
  private lastResult: RecordingResult | null = null;
  private finalizing = false;

  constructor(stream: MediaStream, options: RecorderOptions = {}, deps: RecorderDeps = {}) {
    super();
    this.stream = stream;
    this.options = {
      mimeType: options.mimeType,
      context: options.context,
      timesliceMs: options.timesliceMs ?? 1000,
      maxDurationSec: options.maxDurationSec ?? DEFAULT_MAX_DURATION_SEC,
      maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
      videoBitsPerSecond: options.videoBitsPerSecond ?? DEFAULT_VIDEO_BPS,
      audioBitsPerSecond: options.audioBitsPerSecond ?? DEFAULT_AUDIO_BPS,
      stopWhenHidden: options.stopWhenHidden ?? true,
      progressIntervalMs: options.progressIntervalMs ?? 250,
    };
    const base = browserDeps();
    this.deps = {
      MediaRecorder: deps.MediaRecorder !== undefined ? deps.MediaRecorder : base.MediaRecorder,
      now: deps.now ?? base.now,
      wallNow: deps.wallNow ?? base.wallNow,
      setTimer: deps.setTimer ?? base.setTimer,
      document: deps.document !== undefined ? deps.document : base.document,
      window: deps.window !== undefined ? deps.window : base.window,
      estimateStorage: deps.estimateStorage !== undefined ? deps.estimateStorage : base.estimateStorage,
      resolveDuration: deps.resolveDuration !== undefined ? deps.resolveDuration : base.resolveDuration,
      journal: deps.journal !== undefined ? deps.journal : base.journal,
    };
  }

  get state(): RecorderState {
    return this.status;
  }

  /** Seconds since the `start` event (frozen once stopped). */
  get elapsedSec(): number {
    if (this.status === 'recording') return Math.max(0, (this.deps.now() - this.startPerf) / 1000);
    if (this.stopPerf !== null) return Math.max(0, (this.stopPerf - this.startPerf) / 1000);
    return 0;
  }

  get bytes(): number {
    return this.byteCount;
  }

  /** The chosen container, known once `start()` resolved. */
  get mimeType(): string {
    return this.recorder?.mimeType || this.mime;
  }

  /** Last finished take, if any. */
  get result(): RecordingResult | null {
    return this.lastResult;
  }

  private setState(state: RecorderState): void {
    if (this.status === state) return;
    this.status = state;
    this.emit('state', state);
  }

  /* -------------------------------- start ------------------------------- */

  /**
   * Starts recording. Resolves once the recorder has really started (its `start` event).
   * Rejects with a `RecorderError`: 'unsupported', 'no-stream', 'storage-full', 'busy',
   * 'recorder-error', 'cancelled'.
   */
  async start(): Promise<RecorderStartInfo> {
    if (this.status === 'starting' || this.status === 'recording' || this.status === 'stopping') {
      throw new RecorderError('busy', 'Already recording.');
    }
    this.reset();
    const Ctor = this.deps.MediaRecorder;
    if (!Ctor) throw new RecorderError('unsupported', 'This browser cannot record video (no MediaRecorder).');
    const video = this.stream.getVideoTracks().find((track) => track.readyState === 'live');
    if (!video) throw new RecorderError('no-stream', 'The camera is not delivering video.');

    const mime = this.options.mimeType ?? pickRecordingMime((m) => Ctor.isTypeSupported(m));
    if (!mime) throw new RecorderError('unsupported', 'This browser cannot write any supported video format.');
    this.mime = mime;

    this.setState('starting');
    try {
      await this.checkStorage();
    } catch (error) {
      this.setState('failed');
      throw error;
    }
    if ((this.status as RecorderState) !== 'starting') throw new RecorderError('cancelled', 'Recording was cancelled.');

    const settings = video.getSettings?.() ?? {};
    this.frame = {
      width: typeof settings.width === 'number' ? settings.width : null,
      height: typeof settings.height === 'number' ? settings.height : null,
    };
    this.recordingAudio = this.stream.getAudioTracks().some((track) => track.readyState === 'live');

    let recorder: MediaRecorderLike;
    try {
      recorder = new Ctor(this.stream, {
        mimeType: mime,
        videoBitsPerSecond: this.options.videoBitsPerSecond,
        ...(this.recordingAudio ? { audioBitsPerSecond: this.options.audioBitsPerSecond } : {}),
      });
    } catch (error) {
      this.setState('failed');
      throw new RecorderError('unsupported', `The recorder rejected ${mime}.`, error);
    }
    this.recorder = recorder;

    const started = new Promise<RecorderStartInfo>((resolve, reject) => {
      this.startWaiter = { resolve, reject };
    });
    this.attach(recorder);

    const callPerf = this.deps.now();
    this.startCallPerf = callPerf;
    try {
      recorder.start(this.options.timesliceMs);
    } catch (error) {
      this.teardown();
      this.startWaiter = null;
      this.setState('failed');
      throw new RecorderError('recorder-error', 'The recorder could not start.', error);
    }
    const cancelStartTimeout = this.deps.setTimer(() => {
      // Some engines never fire `start`; if the recorder is running, count from the call.
      if (this.status !== 'starting') return;
      if (recorder.state === 'recording') this.markStarted(callPerf, callPerf);
      else this.failStart(new RecorderError('recorder-error', 'The recorder did not start.'));
    }, START_TIMEOUT_MS);
    this.cleanups.push(cancelStartTimeout);
    return started;
  }

  private reset(): void {
    this.chunks = [];
    this.byteCount = 0;
    this.largestChunk = 0;
    this.stopPerf = null;
    this.reason = null;
    this.recorderErrored = null;
    this.journalId = null;
    this.journalQueue = Promise.resolve();
    this.journalBroken = false;
    this.stopPromise = null;
    this.stopSettle = null;
    this.startPerf = 0;
  }

  private async checkStorage(): Promise<void> {
    this.limitBytes = this.options.maxBytes;
    this.storageState = 'unknown';
    const estimateFn = this.deps.estimateStorage;
    if (!estimateFn) return;
    let estimate: StorageEstimate;
    try {
      estimate = await estimateFn();
    } catch {
      return;
    }
    this.storageState = storagePressure(estimate, MIN_RECORDING_BYTES);
    if (this.storageState === 'critical') {
      throw new RecorderError('storage-full', 'There is not enough free storage to record.');
    }
    if (estimate.usageBytes !== null && estimate.quotaBytes !== null) {
      const free = estimate.quotaBytes - estimate.usageBytes - STORAGE_MARGIN_BYTES;
      // The journal and the saved file both hold a copy until the journal entry is removed.
      const copies = this.deps.journal ? 2 : 1;
      const cap = Math.floor(free / copies);
      this.limitBytes = Math.min(this.options.maxBytes, cap);
      if (this.limitBytes < MIN_RECORDING_BYTES) {
        throw new RecorderError('storage-full', 'There is not enough free storage to record.');
      }
    }
  }

  private attach(recorder: MediaRecorderLike): void {
    const on = (target: ListenerTarget | EventTarget, type: string, listener: (event: Event) => void) => {
      (target as EventTarget).addEventListener(type, listener as EventListener);
      this.cleanups.push(() => (target as EventTarget).removeEventListener(type, listener as EventListener));
    };

    on(recorder, 'start', (event) => this.markStarted(this.startCallPerf, event.timeStamp));
    on(recorder, 'dataavailable', (event) => this.onData((event as BlobEvent).data));
    on(recorder, 'error', (event) => this.onRecorderError(event));
    on(recorder, 'stop', () => void this.finalize());

    for (const track of this.stream.getTracks()) {
      on(track, 'ended', () => {
        if (track.kind === 'video') this.requestStop('device-lost');
        else if (this.status === 'recording' || this.status === 'starting') this.emit('warning', { code: 'audio-lost' });
      });
    }

    if (this.options.stopWhenHidden) {
      const doc = this.deps.document;
      if (doc) {
        const onHidden = () => {
          if (doc.visibilityState === 'hidden') this.requestStop('backgrounded');
        };
        on(doc, 'visibilitychange', onHidden);
        on(doc, 'freeze', () => this.requestStop('backgrounded'));
      }
      if (this.deps.window) on(this.deps.window, 'pagehide', () => this.requestStop('backgrounded'));
    }
  }

  private markStarted(callPerf: number, eventStamp: number): void {
    if (this.status !== 'starting') return;
    const handlerPerf = this.deps.now();
    // `Event.timeStamp` is on the performance clock in every current engine; distrust it if it
    // falls outside [call, handler] (old engines used epoch ms or 0).
    this.startPerf =
      Number.isFinite(eventStamp) && eventStamp >= callPerf - 1 && eventStamp <= handlerPerf + 1 ? eventStamp : handlerPerf;
    this.startWall = this.deps.wallNow() - (handlerPerf - this.startPerf);
    this.setState('recording');

    const journal = this.deps.journal;
    if (journal) {
      const id = newId();
      this.journalId = id;
      activeJournalIds.add(id);
      const context: JournalContext = {
        ...this.options.context,
        width: this.frame.width ?? undefined,
        height: this.frame.height ?? undefined,
        hasAudio: this.recordingAudio,
      };
      this.queueJournal(() => journal.begin({ id, mime: this.mimeType, startedAt: this.startWall, context }));
    }

    this.scheduleTick();
    const info: RecorderStartInfo = {
      startedAtPerfMs: this.startPerf,
      startedAt: this.startWall,
      mime: this.mimeType,
      maxDurationSec: this.options.maxDurationSec,
      maxBytes: this.limitBytes,
      storage: this.storageState,
      journalId: this.journalId,
    };
    const waiter = this.startWaiter;
    this.startWaiter = null;
    waiter?.resolve(info);
    this.emitProgress();
  }

  private failStart(error: RecorderError): void {
    this.teardown();
    try {
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      /* already stopped */
    }
    this.setState('failed');
    const waiter = this.startWaiter;
    this.startWaiter = null;
    waiter?.reject(error);
    this.emit('error', error);
  }

  /** Adds caller context to the crash journal (e.g. `alignOffsetSec`, known only after start). */
  updateContext(patch: Partial<JournalContext>): void {
    const journal = this.deps.journal;
    const id = this.journalId;
    if (!journal || !id) return;
    this.queueJournal(() => journal.setContext(id, patch));
  }

  private queueJournal(task: () => Promise<void>): void {
    if (this.journalBroken) return;
    this.journalQueue = this.journalQueue
      .then(task)
      .catch((error: unknown) => {
        if (this.journalBroken) return;
        this.journalBroken = true;
        this.emit('warning', { code: 'journal-failed', detail: error instanceof Error ? error.message : String(error) });
      });
  }

  /* ------------------------------ recording ----------------------------- */

  private onData(data: Blob | undefined): void {
    if (!data || data.size === 0) return;
    if (this.status === 'cancelled' || this.status === 'failed' || this.status === 'idle') return;
    // Data without a `start` event: the recorder has been running since the call.
    if (this.status === 'starting') this.markStarted(this.startCallPerf, this.startCallPerf);
    const index = this.chunks.length;
    this.chunks.push(data);
    this.byteCount += data.size;
    this.largestChunk = Math.max(this.largestChunk, data.size);
    const journal = this.deps.journal;
    const id = this.journalId;
    if (journal && id) this.queueJournal(() => journal.append(id, index, data));
    this.emitProgress();
    // Stop before the next slice would cross the limit.
    if (this.status === 'recording' && this.byteCount + this.largestChunk > this.limitBytes) this.requestStop('max-bytes');
  }

  private onRecorderError(event: Event): void {
    const detail = (event as Event & { error?: unknown }).error ?? event;
    this.recorderErrored = detail;
    if (this.status === 'starting') {
      this.failStart(new RecorderError('recorder-error', 'The recorder failed to start.', detail));
      return;
    }
    // Per spec an error is followed by a final `dataavailable` and `stop`; keep what we have.
    this.requestStop('recorder-error');
  }

  private scheduleTick(): void {
    this.cancelTick?.();
    const remainingMs = this.options.maxDurationSec * 1000 - (this.deps.now() - this.startPerf);
    if (remainingMs <= 0) {
      this.requestStop('max-duration');
      return;
    }
    const delay = Math.min(this.options.progressIntervalMs, remainingMs);
    this.cancelTick = this.deps.setTimer(() => {
      this.cancelTick = null;
      if (this.status !== 'recording') return;
      this.emitProgress();
      this.scheduleTick();
    }, delay);
  }

  private emitProgress(): void {
    this.emit('progress', {
      elapsedSec: this.elapsedSec,
      bytes: this.byteCount,
      maxDurationSec: this.options.maxDurationSec,
      maxBytes: this.limitBytes,
    });
  }

  /* -------------------------------- stop -------------------------------- */

  /**
   * Stops and resolves with the take. Calling it again (or after a guard stopped the take)
   * returns the same result. Rejects with RecorderError 'empty' when nothing was captured.
   */
  stop(): Promise<RecordingResult> {
    if (this.status === 'stopped' && this.lastResult) return Promise.resolve(this.lastResult);
    if (this.status === 'idle' || this.status === 'cancelled' || this.status === 'failed') {
      return Promise.reject(new RecorderError('empty', 'Nothing is being recorded.'));
    }
    return this.requestStop('user');
  }

  /** Resolves when the current take ends for any reason (user, guard, device loss). */
  whenStopped(): Promise<RecordingResult> {
    if (this.status === 'stopped' && this.lastResult) return Promise.resolve(this.lastResult);
    this.ensureStopPromise();
    return this.stopPromise!;
  }

  private ensureStopPromise(): void {
    if (this.stopPromise) return;
    this.stopPromise = new Promise<RecordingResult>((resolve, reject) => {
      this.stopSettle = { resolve, reject };
    });
    // Avoid unhandled rejections when nobody awaits whenStopped().
    this.stopPromise.catch(() => undefined);
  }

  private requestStop(reason: StopReason): Promise<RecordingResult> {
    this.ensureStopPromise();
    const promise = this.stopPromise!;
    if (this.status === 'starting') {
      // Stopped before the first frame: nothing to keep.
      this.failStart(new RecorderError('empty', 'Stopped before recording began.'));
      this.stopSettle?.reject(new RecorderError('empty', 'Stopped before recording began.'));
      return promise;
    }
    if (this.status !== 'recording') return promise;
    this.reason = reason;
    this.stopPerf = this.deps.now();
    this.cancelTick?.();
    this.cancelTick = null;
    this.setState('stopping');
    if (reason !== 'user') this.emit('autostop', { reason });
    const recorder = this.recorder;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        void this.finalize();
      }
    }
    // An engine that never fires `stop` (or already stopped on its own): finish anyway.
    this.cancelStopTimeout = this.deps.setTimer(() => void this.finalize(), STOP_TIMEOUT_MS);
    return promise;
  }

  private async finalize(): Promise<void> {
    if (this.status === 'recording') {
      // The recorder stopped by itself (track ended before we heard of it, engine decision).
      const trackEnded = this.stream.getVideoTracks().some((track) => track.readyState === 'ended');
      this.reason = this.recorderErrored ? 'recorder-error' : trackEnded ? 'device-lost' : 'interrupted';
      this.stopPerf = this.deps.now();
      this.ensureStopPromise();
      this.setState('stopping');
      this.emit('autostop', { reason: this.reason });
    }
    if (this.status !== 'stopping' || this.finalizing) return;
    this.finalizing = true;
    try {
      this.cancelStopTimeout?.();
      this.cancelStopTimeout = null;
      this.teardown();
      await this.flushJournal();
      if (this.status !== 'stopping') return; // cancelled meanwhile

      if (this.byteCount === 0) {
        const error = this.recorderErrored
          ? new RecorderError('recorder-error', 'The recorder failed before producing any data.', this.recorderErrored)
          : new RecorderError('empty', 'The recording is empty.');
        this.discardJournal();
        this.setState('failed');
        this.stopSettle?.reject(error);
        this.emit('error', error);
        return;
      }

      const mime = this.mimeType || this.mime;
      const blob = new Blob(this.chunks, { type: mime });
      const stoppedAtPerfMs = this.stopPerf ?? this.deps.now();
      const wallClockSec = Math.max(0, (stoppedAtPerfMs - this.startPerf) / 1000);
      let containerDurationSec: number | null = null;
      if (this.deps.resolveDuration) {
        try {
          containerDurationSec = await this.deps.resolveDuration(blob);
        } catch {
          containerDurationSec = null;
        }
      }
      if (this.status !== 'stopping') return;
      const usable = containerDurationSec !== null && Number.isFinite(containerDurationSec) && containerDurationSec > 0;
      if (usable && !durationsAgree(containerDurationSec!, wallClockSec)) {
        this.emit('warning', {
          code: 'duration-mismatch',
          detail: `file ${containerDurationSec!.toFixed(2)} s, clock ${wallClockSec.toFixed(2)} s`,
        });
      }
      const result: RecordingResult = {
        blob,
        mime,
        durationSec: usable ? containerDurationSec! : wallClockSec,
        durationSource: usable ? 'container' : 'wall-clock',
        wallClockSec,
        containerDurationSec: usable ? containerDurationSec : null,
        startedAtPerfMs: this.startPerf,
        stoppedAtPerfMs,
        startedAt: this.startWall,
        bytes: this.byteCount,
        chunks: this.chunks.length,
        reason: this.reason ?? 'user',
        width: this.frame.width,
        height: this.frame.height,
        hasAudio: this.recordingAudio,
        journalId: this.journalId,
      };
      if (this.journalId) activeJournalIds.delete(this.journalId);
      this.lastResult = result;
      this.chunks = [];
      this.setState('stopped');
      this.stopSettle?.resolve(result);
      this.emit('stopped', result);
    } finally {
      this.finalizing = false;
    }
  }

  private async flushJournal(): Promise<void> {
    if (!this.journalId) return;
    let cancel: (() => void) | null = null;
    await Promise.race([
      this.journalQueue,
      new Promise<void>((resolve) => {
        cancel = this.deps.setTimer(resolve, JOURNAL_FLUSH_TIMEOUT_MS);
      }),
    ]);
    (cancel as (() => void) | null)?.();
  }

  private discardJournal(): void {
    const journal = this.deps.journal;
    const id = this.journalId;
    if (!journal || !id) return;
    activeJournalIds.delete(id);
    this.journalQueue = this.journalQueue.then(() => journal.discard(id)).catch(() => undefined);
  }

  private teardown(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.cancelTick?.();
    this.cancelTick = null;
  }

  /* ------------------------------- cancel ------------------------------- */

  /** Throws the take away: stops the recorder, drops the chunks and the journal entry. */
  cancel(): void {
    if (this.status !== 'starting' && this.status !== 'recording' && this.status !== 'stopping') return;
    this.teardown();
    this.cancelStopTimeout?.();
    this.cancelStopTimeout = null;
    this.setState('cancelled');
    try {
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      /* already stopped */
    }
    this.chunks = [];
    this.discardJournal();
    const error = new RecorderError('cancelled', 'Recording was cancelled.');
    const waiter = this.startWaiter;
    this.startWaiter = null;
    waiter?.reject(error);
    this.stopSettle?.reject(error);
  }
}
