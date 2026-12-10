import { describe, expect, it } from 'vitest';
import { acquireStream, CameraSession, queryPermission, type CameraEnvironment } from './camera';
import { RECORDING_AUDIO_CONSTRAINTS, videoConstraintSteps } from './constraints';
import { CameraError, mapGetUserMediaError, type CameraErrorCode } from './errors';
import { FakeStream, FakeTrack } from './test-fakes';

function domError(name: string, message = name): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe('mapGetUserMediaError', () => {
  const table: Array<[string, CameraErrorCode, boolean?]> = [
    ['NotAllowedError', 'permission-denied'],
    ['PermissionDeniedError', 'permission-denied'],
    ['PermissionDismissedError', 'permission-denied'],
    ['SecurityError', 'permission-denied', true],
    ['SecurityError', 'insecure-context', false],
    ['NotFoundError', 'no-device'],
    ['DevicesNotFoundError', 'no-device'],
    ['NotReadableError', 'in-use'],
    ['TrackStartError', 'in-use'],
    ['AbortError', 'in-use'],
    ['OverconstrainedError', 'overconstrained'],
    ['ConstraintNotSatisfiedError', 'overconstrained'],
    ['NotSupportedError', 'unsupported'],
    ['TypeError', 'unsupported', true],
    ['TypeError', 'insecure-context', false],
    ['InvalidStateError', 'unknown'],
    ['SomethingNew', 'unknown'],
  ];
  it.each(table)('%s → %s (secure=%s)', (name, code, secure = true) => {
    const mapped = mapGetUserMediaError(domError(name), { isSecureContext: secure });
    expect(mapped).toBeInstanceOf(CameraError);
    expect(mapped.code).toBe(code);
    expect(mapped.browserName).toBe(name);
  });

  it('keeps the constraint named by OverconstrainedError and accepts odd values', () => {
    const over = Object.assign(domError('OverconstrainedError'), { constraint: 'deviceId' });
    expect(mapGetUserMediaError(over).constraint).toBe('deviceId');
    expect(mapGetUserMediaError(new TypeError('x')).code).toBe('unsupported');
    expect(mapGetUserMediaError('weird').code).toBe('unknown');
    expect(mapGetUserMediaError(undefined).code).toBe('unknown');
    const already = new CameraError('no-device', 'x');
    expect(mapGetUserMediaError(already)).toBe(already);
  });
});

function streamOf(audio: boolean, facing?: 'user' | 'environment', deviceId = 'cam-1'): FakeStream {
  const tracks = [new FakeTrack('video', `Camera ${deviceId}`, { width: 1280, height: 720, frameRate: 30, deviceId, facingMode: facing })];
  if (audio) tracks.push(new FakeTrack('audio', 'Mic'));
  return new FakeStream(tracks);
}

/** A getUserMedia that answers each call with the next scripted outcome. */
function scripted(outcomes: Array<string | ((c: MediaStreamConstraints) => FakeStream)>) {
  const calls: MediaStreamConstraints[] = [];
  const gum = async (constraints: MediaStreamConstraints): Promise<MediaStream> => {
    calls.push(constraints);
    const next = outcomes.shift();
    if (next === undefined) throw new Error('unexpected getUserMedia call');
    if (typeof next === 'string') throw domError(next);
    return next(constraints).asStream();
  };
  return { gum, calls };
}

const ok = (c: MediaStreamConstraints) => streamOf(c.audio !== false);

describe('constraint fallback sequence', () => {
  it('builds steps from most to least specific', () => {
    expect(videoConstraintSteps({ facing: 'user', audio: false, deviceId: 'abc', strictFacing: true }).map((s) => s.id)).toEqual([
      'device',
      'facing-exact',
      'facing',
      'reduced',
      'any',
    ]);
    expect(videoConstraintSteps({ facing: 'environment', audio: false, resolution: { width: 640, height: 360 } }).map((s) => s.id)).toEqual(['facing', 'any']);
    const [first] = videoConstraintSteps({ facing: 'user', audio: false, deviceId: 'abc', frameRate: 60 });
    expect(first!.video).toEqual({ deviceId: { exact: 'abc' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } });
  });

  it('opens on the first try when nothing goes wrong, with raw microphone processing off', async () => {
    const { gum, calls } = scripted([ok]);
    const result = await acquireStream(gum, { facing: 'user', audio: true });
    expect(result.step).toBe('facing');
    expect(result.audioIssue).toBeNull();
    expect(calls).toEqual([{ video: { facingMode: { ideal: 'user' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: RECORDING_AUDIO_CONSTRAINTS }]);
    expect(RECORDING_AUDIO_CONSTRAINTS).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  });

  it('drops a vanished device, then relaxes size, then asks for any camera', async () => {
    const { gum, calls } = scripted(['NotFoundError', 'OverconstrainedError', 'NotReadableError', ok]);
    const result = await acquireStream(gum, { facing: 'user', audio: false, deviceId: 'gone' });
    expect(result.step).toBe('any');
    expect(calls.map((c) => c.video)).toEqual([
      expect.objectContaining({ deviceId: { exact: 'gone' } }),
      expect.objectContaining({ facingMode: { ideal: 'user' }, width: { ideal: 1280 } }),
      expect.objectContaining({ width: { ideal: 640 }, height: { ideal: 480 } }),
      true,
    ]);
    expect(result.attempts).toHaveLength(4);
  });

  it('keeps the video when only the microphone is missing or blocked', async () => {
    for (const failure of ['NotFoundError', 'NotAllowedError', 'NotReadableError']) {
      const { gum, calls } = scripted([failure, ok]);
      const result = await acquireStream(gum, { facing: 'user', audio: true });
      expect(result.audioIssue).toBe(mapGetUserMediaError(domError(failure)).code);
      expect(calls.map((c) => c.audio)).toEqual([RECORDING_AUDIO_CONSTRAINTS, false]);
      expect(result.stream.getAudioTracks()).toHaveLength(0);
    }
  });

  it('retries without the microphone on NotSupportedError (Chromium without a prompt UI)', async () => {
    const { gum, calls } = scripted(['NotSupportedError', ok]);
    const result = await acquireStream(gum, { facing: 'user', audio: true });
    expect(result.audioIssue).toBe('unsupported');
    expect(calls).toHaveLength(2);
    const both = scripted(['NotSupportedError', 'NotSupportedError']);
    await expect(acquireStream(both.gum, { facing: 'user', audio: true })).rejects.toMatchObject({ code: 'unsupported' });
    expect(both.calls).toHaveLength(2);
  });

  it('stops at a denied camera and never retries endlessly', async () => {
    const { gum, calls } = scripted(['NotAllowedError', 'NotAllowedError']);
    await expect(acquireStream(gum, { facing: 'user', audio: true })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(calls).toHaveLength(2);
    const video = scripted(['NotAllowedError']);
    await expect(acquireStream(video.gum, { facing: 'user', audio: false })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(video.calls).toHaveLength(1);
  });

  it('reports no-device when there is no camera at all', async () => {
    const { gum, calls } = scripted(['NotFoundError']);
    await expect(acquireStream(gum, { facing: 'user', audio: false })).rejects.toMatchObject({ code: 'no-device' });
    expect(calls).toHaveLength(1);
  });

  it('reports in-use / overconstrained only after every step failed', async () => {
    const busy = scripted(['NotReadableError', 'NotReadableError', 'NotReadableError']);
    await expect(acquireStream(busy.gum, { facing: 'user', audio: false })).rejects.toMatchObject({ code: 'in-use' });
    expect(busy.calls).toHaveLength(3);
    const over = scripted(['OverconstrainedError', 'OverconstrainedError', 'OverconstrainedError']);
    await expect(acquireStream(over.gum, { facing: 'user', audio: false })).rejects.toMatchObject({ code: 'overconstrained' });
  });

  it('stops immediately on insecure context / unsupported', async () => {
    const insecure = scripted(['SecurityError']);
    await expect(acquireStream(insecure.gum, { facing: 'user', audio: true }, { isSecureContext: false })).rejects.toMatchObject({ code: 'insecure-context' });
    expect(insecure.calls).toHaveLength(1);
    const bad = scripted(['TypeError']);
    await expect(acquireStream(bad.gum, { facing: 'user', audio: true })).rejects.toMatchObject({ code: 'unsupported' });
  });
});

class FakeDevices extends EventTarget {
  outcomes: Array<string | ((c: MediaStreamConstraints) => FakeStream)> = [];
  calls: MediaStreamConstraints[] = [];
  devices: Array<{ deviceId: string; groupId: string; kind: MediaDeviceKind; label: string }> = [];
  async getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream> {
    this.calls.push(constraints);
    const next = this.outcomes.shift();
    if (next === undefined) throw new Error('unexpected getUserMedia call');
    if (typeof next === 'string') throw domError(next);
    return next(constraints).asStream();
  }
  async enumerateDevices() {
    return this.devices;
  }
}

function env(devices: FakeDevices | null, extra: Partial<CameraEnvironment> = {}): CameraEnvironment {
  return { mediaDevices: devices, isSecureContext: true, permissions: null, ...extra };
}

describe('CameraSession', () => {
  it('opens, reports actual settings, and closes every track', async () => {
    const devices = new FakeDevices();
    const stream = streamOf(true, 'user');
    devices.outcomes = [() => stream];
    const session = new CameraSession(env(devices));
    const states: string[] = [];
    session.on('state', (s) => states.push(s));
    const settings = await session.open({ facing: 'user', audio: true });
    expect(settings).toEqual({ width: 1280, height: 720, frameRate: 30, facing: 'user', deviceId: 'cam-1', label: 'Camera cam-1', audio: true, audioIssue: null, step: 'facing' });
    expect(session.stream).toBe(stream);
    session.close();
    expect(stream.tracks.every((t) => t.stopped)).toBe(true);
    expect(session.stream).toBeNull();
    expect(states).toEqual(['opening', 'open', 'closed']);
    expect(() => session.settings()).toThrow(CameraError);
  });

  it('stops the previous camera before opening another', async () => {
    const devices = new FakeDevices();
    const first = streamOf(false);
    devices.outcomes = [() => first, ok];
    const session = new CameraSession(env(devices));
    await session.open({ facing: 'user', audio: false });
    await session.open({ facing: 'environment', audio: false });
    expect(first.tracks[0]!.stopped).toBe(true);
  });

  it('emits `ended` when a track ends on its own, not on close()', async () => {
    const devices = new FakeDevices();
    const stream = streamOf(true);
    devices.outcomes = [() => stream];
    const session = new CameraSession(env(devices));
    const ended: string[] = [];
    session.on('ended', (e) => ended.push(e.kind));
    await session.open({ facing: 'user', audio: true });
    stream.tracks[1]!.lose();
    expect(session.state).toBe('open');
    stream.tracks[0]!.lose();
    expect(ended).toEqual(['audio', 'video']);
    expect(session.state).toBe('ended');
    session.close();
    stream.tracks[0]!.dispatchEvent(new Event('ended'));
    expect(ended).toHaveLength(2);
  });

  it('relays devicechange with a fresh list while open', async () => {
    const devices = new FakeDevices();
    devices.outcomes = [ok];
    devices.devices = [
      { deviceId: 'a', groupId: 'g', kind: 'videoinput', label: 'Front' },
      { deviceId: 'm', groupId: 'g', kind: 'audioinput', label: 'Mic' },
    ];
    const session = new CameraSession(env(devices));
    const lists: unknown[] = [];
    session.on('devicechange', (list) => lists.push(list));
    await session.open({ facing: 'user', audio: false });
    devices.dispatchEvent(new Event('devicechange'));
    await new Promise((r) => setTimeout(r, 0));
    expect(lists).toEqual([{ cameras: [{ deviceId: 'a', groupId: 'g', label: 'Front' }], microphones: [{ deviceId: 'm', groupId: 'g', label: 'Mic' }], labelsAvailable: true }]);
    session.close();
    devices.dispatchEvent(new Event('devicechange'));
    await new Promise((r) => setTimeout(r, 0));
    expect(lists).toHaveLength(1);
  });

  it('lists devices without labels before permission', async () => {
    const devices = new FakeDevices();
    devices.devices = [{ deviceId: '', groupId: '', kind: 'videoinput', label: '' }];
    const list = await new CameraSession(env(devices)).listDevices();
    expect(list.labelsAvailable).toBe(false);
    expect(list.cameras).toHaveLength(1);
  });

  it('rejects with insecure-context / unsupported when there is no camera API', async () => {
    await expect(new CameraSession(env(null, { isSecureContext: false })).open({ facing: 'user', audio: false })).rejects.toMatchObject({ code: 'insecure-context' });
    await expect(new CameraSession(env(null)).open({ facing: 'user', audio: false })).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('reports a vague failure as permission-denied when the Permissions API says denied', async () => {
    const devices = new FakeDevices();
    devices.outcomes = ['NotSupportedError'];
    const denied = { query: async () => ({ state: 'denied' }) };
    await expect(new CameraSession(env(devices, { permissions: denied })).open({ facing: 'user', audio: false })).rejects.toMatchObject({
      code: 'permission-denied',
      browserName: 'NotSupportedError',
    });
    devices.outcomes = ['NotSupportedError'];
    const prompt = { query: async () => ({ state: 'prompt' }) };
    await expect(new CameraSession(env(devices, { permissions: prompt })).open({ facing: 'user', audio: false })).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('switchFacing turns to the other side with facingMode exact', async () => {
    const devices = new FakeDevices();
    const front = streamOf(false, 'user', 'front');
    devices.outcomes = [() => front, () => streamOf(false, 'environment', 'back')];
    const session = new CameraSession(env(devices));
    await session.open({ facing: 'user', audio: false });
    const result = await session.switchFacing();
    expect(front.tracks[0]!.stopped).toBe(true);
    expect(result).toMatchObject({ switched: true, settings: { facing: 'environment', deviceId: 'back' } });
    expect(devices.calls[1]!.video).toMatchObject({ facingMode: { exact: 'environment' } });
    expect(session.openOptions?.facing).toBe('environment');
  });

  it('switchFacing cycles devices where facing is not reported (desktop)', async () => {
    const devices = new FakeDevices();
    devices.devices = [
      { deviceId: 'cam-1', groupId: '1', kind: 'videoinput', label: 'Built-in' },
      { deviceId: 'cam-2', groupId: '2', kind: 'videoinput', label: 'USB' },
    ];
    devices.outcomes = [ok, 'OverconstrainedError', () => streamOf(false, undefined, 'cam-2')];
    const session = new CameraSession(env(devices));
    await session.open({ facing: 'user', audio: false });
    const result = await session.switchFacing();
    expect(result).toMatchObject({ switched: true, settings: { deviceId: 'cam-2' } });
    expect(devices.calls[2]!.video).toMatchObject({ deviceId: { exact: 'cam-2' } });
  });

  it('switchFacing reopens the same camera when there is only one', async () => {
    const devices = new FakeDevices();
    devices.devices = [{ deviceId: 'cam-1', groupId: '1', kind: 'videoinput', label: 'Only' }];
    devices.outcomes = [ok, 'OverconstrainedError', ok];
    const session = new CameraSession(env(devices));
    await session.open({ facing: 'user', audio: false });
    const result = await session.switchFacing();
    expect(result).toMatchObject({ switched: false, reason: 'no-other-camera', settings: { deviceId: 'cam-1' } });
    expect(session.state).toBe('open');
  });

  it('a request superseded by close() is aborted and its tracks stopped', async () => {
    const devices = new FakeDevices();
    const late = streamOf(false);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    devices.getUserMedia = async () => {
      await gate;
      return late.asStream();
    };
    const session = new CameraSession(env(devices));
    const opening = session.open({ facing: 'user', audio: false });
    session.close();
    release();
    await expect(opening).rejects.toMatchObject({ code: 'aborted' });
    expect(late.tracks[0]!.stopped).toBe(true);
    expect(session.stream).toBeNull();
  });
});

describe('queryPermission', () => {
  it('maps the Permissions API and its absence', async () => {
    const answer = (state: string) => ({ permissions: { query: async () => ({ state }) } });
    expect(await queryPermission('camera', answer('granted'))).toBe('granted');
    expect(await queryPermission('camera', answer('denied'))).toBe('denied');
    expect(await queryPermission('microphone', answer('prompt'))).toBe('prompt');
    expect(await queryPermission('camera', answer('weird'))).toBe('unknown');
    expect(await queryPermission('camera', { permissions: null })).toBe('unknown');
    // Firefox: TypeError for the 'camera' name.
    expect(await queryPermission('camera', { permissions: { query: async () => Promise.reject(new TypeError('camera')) } })).toBe('unknown');
  });
});
