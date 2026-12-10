/**
 * Deterministic stand-ins for MediaStreamTrack, MediaStream, MediaRecorder and timers.
 * Used by the recording tests only (node has EventTarget but none of the media APIs).
 */

export class FakeClock {
  time = 1000;
  private timers: Array<{ id: number; at: number; fn: () => void }> = [];
  private nextId = 1;

  now = (): number => this.time;
  wallNow = (): number => 1_700_000_000_000 + this.time;

  setTimer = (fn: () => void, ms: number): (() => void) => {
    const id = this.nextId++;
    this.timers.push({ id, at: this.time + Math.max(0, ms), fn });
    return () => {
      this.timers = this.timers.filter((t) => t.id !== id);
    };
  };

  /** Advances time, running due timers in order, and lets promise callbacks settle between them. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      await flush();
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.time = Math.max(this.time, next.at);
      next.fn();
    }
    this.time = end;
    await flush();
  }

  get pending(): number {
    return this.timers.length;
  }
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

function stamped(type: string, timeStamp: number, extra: Record<string, unknown> = {}): Event {
  const event = new Event(type);
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  for (const [key, value] of Object.entries(extra)) Object.defineProperty(event, key, { value });
  return event;
}

export class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  stopped = false;
  constructor(
    readonly kind: 'video' | 'audio',
    readonly label = `${kind} device`,
    private readonly trackSettings: MediaTrackSettings = kind === 'video' ? { width: 1280, height: 720, frameRate: 30, deviceId: 'cam-1' } : {},
  ) {
    super();
  }
  getSettings(): MediaTrackSettings {
    return this.trackSettings;
  }
  stop(): void {
    this.readyState = 'ended';
    this.stopped = true;
  }
  /** What the browser does when the camera is unplugged / revoked. */
  lose(): void {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

export class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks(): FakeTrack[] {
    return [...this.tracks];
  }
  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  asStream(): MediaStream {
    return this as unknown as MediaStream;
  }
}

export function fakeStream(options: { audio?: boolean; settings?: MediaTrackSettings } = {}): FakeStream {
  const tracks = [new FakeTrack('video', 'Fake camera', options.settings)];
  if (options.audio) tracks.push(new FakeTrack('audio', 'Fake mic'));
  return new FakeStream(tracks);
}

export interface FakeRecorderControl {
  instances: FakeMediaRecorder[];
  supported: Set<string>;
  /** Bytes per timeslice chunk. */
  chunkBytes: number;
  /** Delay between start() and the start event, ms. */
  startDelayMs: number;
  /** Never fire `start` (some engines). */
  silentStart: boolean;
}

export class FakeMediaRecorder extends EventTarget {
  static control: FakeRecorderControl;
  static clock: FakeClock;
  static isTypeSupported(mime: string): boolean {
    return FakeMediaRecorder.control.supported.has(mime);
  }

  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  mimeType: string;
  timeslice = 0;
  startedAt = 0;
  private cancelSlice: (() => void) | null = null;
  private sliceStart = 0;

  constructor(
    readonly stream: MediaStream,
    readonly options: MediaRecorderOptions = {},
  ) {
    super();
    this.mimeType = options.mimeType ?? '';
    FakeMediaRecorder.control.instances.push(this);
  }

  start(timeslice?: number): void {
    if (this.state !== 'inactive') throw new DOMException('busy', 'InvalidStateError');
    this.state = 'recording';
    this.timeslice = timeslice ?? 0;
    const clock = FakeMediaRecorder.clock;
    const control = FakeMediaRecorder.control;
    clock.setTimer(() => {
      this.startedAt = clock.now();
      this.sliceStart = clock.now();
      if (!control.silentStart) this.dispatchEvent(stamped('start', clock.now()));
      this.scheduleSlice();
    }, control.startDelayMs);
  }

  private scheduleSlice(): void {
    if (!this.timeslice) return;
    const clock = FakeMediaRecorder.clock;
    this.cancelSlice = clock.setTimer(() => {
      if (this.state !== 'recording') return;
      this.sliceStart = clock.now();
      this.emitData(FakeMediaRecorder.control.chunkBytes);
      this.scheduleSlice();
    }, this.timeslice);
  }

  emitData(bytes: number): void {
    const data = new Blob([new Uint8Array(bytes)], { type: this.mimeType });
    this.dispatchEvent(stamped('dataavailable', FakeMediaRecorder.clock.now(), { data }));
  }

  stop(): void {
    if (this.state === 'inactive') throw new DOMException('inactive', 'InvalidStateError');
    this.state = 'inactive';
    this.cancelSlice?.();
    const clock = FakeMediaRecorder.clock;
    // Remainder of the current slice, proportional to the time it covered.
    const partial = Math.round((FakeMediaRecorder.control.chunkBytes * (clock.now() - this.sliceStart)) / (this.timeslice || 1000));
    queueMicrotask(() => {
      if (partial > 0) this.emitData(partial);
      this.dispatchEvent(stamped('stop', clock.now()));
    });
  }

  /** The engine stops by itself (e.g. all tracks ended). */
  selfStop(): void {
    this.stop();
  }

  fail(): void {
    this.dispatchEvent(stamped('error', FakeMediaRecorder.clock.now(), { error: new DOMException('encoder', 'UnknownError') }));
  }
}

export function installFakeRecorder(clock: FakeClock, overrides: Partial<FakeRecorderControl> = {}): FakeRecorderControl {
  const control: FakeRecorderControl = {
    instances: [],
    supported: new Set(['video/webm;codecs=vp8,opus', 'video/webm']),
    chunkBytes: 100_000,
    startDelayMs: 30,
    silentStart: false,
    ...overrides,
  };
  FakeMediaRecorder.control = control;
  FakeMediaRecorder.clock = clock;
  return control;
}

/** Visibility target for the backgrounded guard. */
export class FakeDocument extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
  hide(): void {
    this.visibilityState = 'hidden';
    this.dispatchEvent(new Event('visibilitychange'));
  }
}
