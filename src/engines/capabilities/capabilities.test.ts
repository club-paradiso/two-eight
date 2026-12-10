import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  POSE_BUDGETS,
  RECORDING_MIME_CANDIDATES,
  canRunPose,
  detectCapabilities,
  fileExtensionForMime,
  pickRecordingMime,
  refineProfileFromMeasurement,
  resolveProfile,
  suggestProfile,
  type Capabilities,
} from './index';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pickRecordingMime', () => {
  it('asks in the documented order and returns the first supported type', () => {
    const asked: string[] = [];
    const picked = pickRecordingMime((mime) => {
      asked.push(mime);
      return mime.startsWith('video/webm');
    });
    expect(picked).toBe('video/webm;codecs=vp9,opus');
    expect(asked).toEqual(RECORDING_MIME_CANDIDATES.slice(0, 4));
  });

  it('prefers MP4 (plays everywhere) when it is available', () => {
    expect(pickRecordingMime(() => true)).toBe('video/mp4;codecs=avc1.42E01E,mp4a.40.2');
    expect(pickRecordingMime((mime) => mime === 'video/mp4')).toBe('video/mp4');
  });

  it('tolerates a support check that throws for some strings', () => {
    const picked = pickRecordingMime((mime) => {
      if (mime.includes('codecs')) throw new Error('NotSupportedError');
      return mime === 'video/webm';
    });
    expect(picked).toBe('video/webm');
  });

  it('returns null when nothing is supported or every check throws', () => {
    expect(pickRecordingMime(() => false)).toBeNull();
    expect(
      pickRecordingMime(() => {
        throw new Error('boom');
      }),
    ).toBeNull();
  });
});

describe('fileExtensionForMime', () => {
  it.each([
    ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9,opus', 'webm'],
    ['video/webm', 'webm'],
    ['video/quicktime', 'mov'],
    ['video/x-matroska;codecs=avc1', 'mkv'],
    ['audio/ogg', 'webm'],
    ['', 'webm'],
  ])('%s → %s', (mime, ext) => {
    expect(fileExtensionForMime(mime)).toBe(ext);
  });

  it('falls back to webm for a missing type', () => {
    expect(fileExtensionForMime(null)).toBe('webm');
    expect(fileExtensionForMime(undefined)).toBe('webm');
  });
});

describe('suggestProfile', () => {
  const caps = (extra: Partial<Parameters<typeof suggestProfile>[0]> = {}) => ({
    wasm: true,
    webgl2: true,
    hardwareConcurrency: null,
    deviceMemoryGb: null,
    saveData: false,
    ...extra,
  });

  it('is lite without WebAssembly, with Save-Data, or without WebGL2', () => {
    expect(suggestProfile(caps({ wasm: false, hardwareConcurrency: 16, deviceMemoryGb: 16 }))).toBe('lite');
    expect(suggestProfile(caps({ saveData: true, hardwareConcurrency: 16, deviceMemoryGb: 16 }))).toBe('lite');
    expect(suggestProfile(caps({ webgl2: false, hardwareConcurrency: 16, deviceMemoryGb: 16 }))).toBe('lite');
  });

  it('is lite on devices that report ≤ 2 GB or ≤ 2 cores', () => {
    expect(suggestProfile(caps({ deviceMemoryGb: 2, hardwareConcurrency: 8 }))).toBe('lite');
    expect(suggestProfile(caps({ deviceMemoryGb: 0.5 }))).toBe('lite');
    expect(suggestProfile(caps({ hardwareConcurrency: 2, deviceMemoryGb: 8 }))).toBe('lite');
    expect(suggestProfile(caps({ hardwareConcurrency: 1 }))).toBe('lite');
  });

  it('is advanced only when both hints say ≥ 8', () => {
    expect(suggestProfile(caps({ deviceMemoryGb: 8, hardwareConcurrency: 8 }))).toBe('advanced');
    expect(suggestProfile(caps({ deviceMemoryGb: 16, hardwareConcurrency: 12 }))).toBe('advanced');
    expect(suggestProfile(caps({ deviceMemoryGb: 8, hardwareConcurrency: null }))).toBe('balanced');
    expect(suggestProfile(caps({ deviceMemoryGb: null, hardwareConcurrency: 16 }))).toBe('balanced');
    expect(suggestProfile(caps({ deviceMemoryGb: 4, hardwareConcurrency: 16 }))).toBe('balanced');
    expect(suggestProfile(caps({ deviceMemoryGb: 16, hardwareConcurrency: 4 }))).toBe('balanced');
  });

  it('lands unknown hardware (Safari) on balanced', () => {
    expect(suggestProfile(caps())).toBe('balanced');
    expect(suggestProfile(caps({ deviceMemoryGb: 3, hardwareConcurrency: 3 }))).toBe('balanced');
  });
});

describe('refineProfileFromMeasurement', () => {
  // A profile fits when median inference ≤ 60 % of its live frame budget.
  const limit = (profile: keyof typeof POSE_BUDGETS) => (1000 / POSE_BUDGETS[profile].liveFps) * 0.6;

  it('uses the documented thresholds (advanced 20 ms, balanced 40 ms, lite 75 ms)', () => {
    expect(limit('advanced')).toBeCloseTo(20);
    expect(limit('balanced')).toBeCloseTo(40);
    expect(limit('lite')).toBeCloseTo(75);
  });

  it('keeps a profile the device can sustain', () => {
    expect(refineProfileFromMeasurement('advanced', 19.9)).toBe('advanced');
    expect(refineProfileFromMeasurement('balanced', 39.9)).toBe('balanced');
    expect(refineProfileFromMeasurement('lite', 74.9)).toBe('lite');
  });

  it('steps down until a profile fits', () => {
    expect(refineProfileFromMeasurement('advanced', 20.1)).toBe('balanced');
    expect(refineProfileFromMeasurement('advanced', 40.1)).toBe('lite');
    expect(refineProfileFromMeasurement('balanced', 40.1)).toBe('lite');
  });

  it('ends on lite even when lite does not fit either', () => {
    expect(refineProfileFromMeasurement('advanced', 500)).toBe('lite');
    expect(refineProfileFromMeasurement('lite', 500)).toBe('lite');
  });

  it('never upgrades on a fast measurement', () => {
    expect(refineProfileFromMeasurement('lite', 1)).toBe('lite');
    expect(refineProfileFromMeasurement('balanced', 1)).toBe('balanced');
  });

  it('ignores measurements that are not positive finite numbers', () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(refineProfileFromMeasurement('advanced', bad)).toBe('advanced');
    }
  });
});

describe('resolveProfile / canRunPose', () => {
  const strong: Capabilities = {
    ...detectCapabilities(),
    wasm: true,
    webgl2: true,
    moduleWorker: true,
    hardwareConcurrency: 8,
    deviceMemoryGb: 8,
  };

  it('returns an explicit setting unchanged, whatever the device', () => {
    expect(resolveProfile('lite', strong, 1)).toBe('lite');
    expect(resolveProfile('advanced', { ...strong, wasm: false }, 500)).toBe('advanced');
  });

  it('auto: suggests from hints, then corrects with a measurement when there is one', () => {
    expect(resolveProfile('auto', strong)).toBe('advanced');
    expect(resolveProfile('auto', strong, null)).toBe('advanced');
    expect(resolveProfile('auto', strong, 0)).toBe('advanced');
    expect(resolveProfile('auto', strong, 30)).toBe('balanced');
    expect(resolveProfile('auto', strong, 60)).toBe('lite');
    expect(resolveProfile('auto', { ...strong, saveData: true }, 1)).toBe('lite');
  });

  it('canRunPose needs WebAssembly plus WebGL2 or module workers', () => {
    expect(canRunPose(strong)).toBe(true);
    expect(canRunPose({ ...strong, webgl2: false })).toBe(true);
    expect(canRunPose({ ...strong, moduleWorker: false })).toBe(true);
    expect(canRunPose({ ...strong, webgl2: false, moduleWorker: false })).toBe(false);
    expect(canRunPose({ ...strong, wasm: false })).toBe(false);
  });
});

describe('detectCapabilities', () => {
  it('does not throw in a bare node environment and reports every feature as unavailable', () => {
    expect(typeof window).toBe('undefined');
    const caps = detectCapabilities(true);
    const { recordingMime, hardwareConcurrency, deviceMemoryGb, online, ...flags } = caps;
    expect(Object.entries(flags).filter(([, value]) => value !== false)).toEqual([]);
    expect(recordingMime).toBeNull();
    expect(hardwareConcurrency).toBeNull();
    expect(deviceMemoryGb).toBeNull();
    // Without a navigator to ask, the app assumes it is online (offline is shown only when the browser says so).
    expect(online).toBe(true);
    expect(canRunPose(caps)).toBe(false);
    expect(suggestProfile(caps)).toBe('lite');
    expect(detectCapabilities()).toEqual(caps);
  });

  it('feature-tests a browser-like environment instead of reading the user agent', () => {
    const isTypeSupported = vi.fn((mime: string) => mime.startsWith('video/webm'));
    vi.stubGlobal('window', {
      indexedDB: {},
      isSecureContext: true,
      AudioContext: class {},
      matchMedia: () => ({ matches: true }),
    });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari',
      onLine: false,
      hardwareConcurrency: 6,
      maxTouchPoints: 5,
      storage: { getDirectory: () => undefined, estimate: () => undefined },
      mediaDevices: { getUserMedia: () => undefined },
      connection: { saveData: true },
    });
    vi.stubGlobal('document', {
      createElement: () => ({ getContext: () => null }),
      fullscreenEnabled: false,
      pictureInPictureEnabled: true,
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported });

    const caps = detectCapabilities(true);
    expect(caps).toMatchObject({
      indexedDb: true,
      opfs: true,
      storageEstimate: true,
      persistentStorage: false,
      serviceWorker: false,
      mediaDevices: true,
      mediaRecorder: true,
      recordingMime: 'video/webm;codecs=vp9,opus',
      webAudio: true,
      webgl2: false,
      webgpu: false,
      fullscreen: false,
      pictureInPicture: true,
      speechRecognition: false,
      share: false,
      standalone: true,
      touch: true,
      hardwareConcurrency: 6,
      deviceMemoryGb: null,
      saveData: true,
      online: false,
    });
    expect(isTypeSupported).toHaveBeenCalled();

    // Cached afterwards, except for the live online flag.
    vi.stubGlobal('navigator', { onLine: true });
    const again = detectCapabilities();
    expect(again).toEqual({ ...caps, online: true });
  });

  it('reports no camera outside a secure context', () => {
    vi.stubGlobal('window', { isSecureContext: false });
    vi.stubGlobal('navigator', { onLine: true, mediaDevices: { getUserMedia: () => undefined }, serviceWorker: {} });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const caps = detectCapabilities(true);
    expect(caps.mediaDevices).toBe(false);
    expect(caps.serviceWorker).toBe(false);
    expect(caps.indexedDb).toBe(false);
    expect(caps.mediaRecorder).toBe(false);
    expect(caps.recordingMime).toBeNull();
  });
});
