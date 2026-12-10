import type { PerformanceProfile } from '@/lib/types';

/**
 * Capability detection by feature test, never by User-Agent string.
 *
 * `detectCapabilities()` answers "does this API exist and respond here?".
 * `suggestProfile()` turns that plus cheap device hints into a starting profile,
 * which `refineProfileFromMeasurement()` then corrects with real inference timings.
 */

export interface Capabilities {
  indexedDb: boolean;
  /** `navigator.storage.getDirectory` exists (write support is probed separately by the blob store). */
  opfs: boolean;
  storageEstimate: boolean;
  persistentStorage: boolean;
  serviceWorker: boolean;
  /** Camera/microphone API present AND the context is secure. */
  mediaDevices: boolean;
  mediaRecorder: boolean;
  /** Best recording container this browser can produce, or null. */
  recordingMime: string | null;
  webAudio: boolean;
  /** Web Workers with ES modules. */
  moduleWorker: boolean;
  offscreenCanvas: boolean;
  webgl2: boolean;
  webgpu: boolean;
  wasm: boolean;
  webCodecs: boolean;
  requestVideoFrameCallback: boolean;
  wakeLock: boolean;
  fullscreen: boolean;
  /** iOS Safari only exposes fullscreen on the <video> element itself. */
  videoOnlyFullscreen: boolean;
  pictureInPicture: boolean;
  /** Web Speech recognition. On Chromium this streams audio to a cloud service. */
  speechRecognition: boolean;
  speechSynthesis: boolean;
  mediaSession: boolean;
  fileSystemAccess: boolean;
  share: boolean;
  /** Installed / launched as a standalone app. */
  standalone: boolean;
  touch: boolean;
  /** Hints, not measurements. Both may be undefined (Safari hides them). */
  hardwareConcurrency: number | null;
  deviceMemoryGb: number | null;
  saveData: boolean;
  online: boolean;
}

/** Ordered by how widely the resulting file plays elsewhere. */
export const RECORDING_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=h264,opus',
  'video/webm',
] as const;

export function pickRecordingMime(isSupported: (mime: string) => boolean): string | null {
  for (const mime of RECORDING_MIME_CANDIDATES) {
    try {
      if (isSupported(mime)) return mime;
    } catch {
      /* some browsers throw on unknown strings */
    }
  }
  return null;
}

export function fileExtensionForMime(mime: string | null | undefined): string {
  if (!mime) return 'webm';
  if (mime.startsWith('video/mp4')) return 'mp4';
  if (mime.startsWith('video/webm')) return 'webm';
  if (mime.startsWith('video/quicktime')) return 'mov';
  if (mime.startsWith('video/x-matroska')) return 'mkv';
  return 'webm';
}

const SERVER_CAPABILITIES: Capabilities = {
  indexedDb: false,
  opfs: false,
  storageEstimate: false,
  persistentStorage: false,
  serviceWorker: false,
  mediaDevices: false,
  mediaRecorder: false,
  recordingMime: null,
  webAudio: false,
  moduleWorker: false,
  offscreenCanvas: false,
  webgl2: false,
  webgpu: false,
  wasm: false,
  webCodecs: false,
  requestVideoFrameCallback: false,
  wakeLock: false,
  fullscreen: false,
  videoOnlyFullscreen: false,
  pictureInPicture: false,
  speechRecognition: false,
  speechSynthesis: false,
  mediaSession: false,
  fileSystemAccess: false,
  share: false,
  standalone: false,
  touch: false,
  hardwareConcurrency: null,
  deviceMemoryGb: null,
  saveData: false,
  online: true,
};

let cached: Capabilities | null = null;

function hasWebgl2(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    const ok = gl !== null;
    // Release the context immediately; mobile browsers cap the number of live GL contexts.
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return ok;
  } catch {
    return false;
  }
}

export function detectCapabilities(force = false): Capabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return SERVER_CAPABILITIES;
  if (cached && !force) return { ...cached, online: navigator.onLine };

  const w = window as unknown as Record<string, unknown>;
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
    standalone?: boolean;
    gpu?: unknown;
    wakeLock?: unknown;
  };
  const doc = document as Document & { webkitFullscreenEnabled?: boolean };
  const videoProto = typeof HTMLVideoElement !== 'undefined' ? (HTMLVideoElement.prototype as unknown as Record<string, unknown>) : {};
  const mediaRecorder = typeof MediaRecorder !== 'undefined';
  const elementFullscreen = Boolean(doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled);

  cached = {
    indexedDb: 'indexedDB' in window && window.indexedDB !== null,
    opfs: typeof nav.storage?.getDirectory === 'function',
    storageEstimate: typeof nav.storage?.estimate === 'function',
    persistentStorage: typeof nav.storage?.persist === 'function',
    serviceWorker: 'serviceWorker' in nav && window.isSecureContext,
    mediaDevices: typeof nav.mediaDevices?.getUserMedia === 'function' && window.isSecureContext,
    mediaRecorder,
    recordingMime: mediaRecorder ? pickRecordingMime((mime) => MediaRecorder.isTypeSupported(mime)) : null,
    webAudio: 'AudioContext' in window || 'webkitAudioContext' in window,
    moduleWorker: typeof Worker !== 'undefined',
    offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
    webgl2: hasWebgl2(),
    webgpu: typeof nav.gpu !== 'undefined',
    wasm: typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function',
    webCodecs: 'VideoDecoder' in window && 'AudioDecoder' in window,
    requestVideoFrameCallback: 'requestVideoFrameCallback' in videoProto,
    wakeLock: typeof nav.wakeLock !== 'undefined',
    fullscreen: elementFullscreen,
    videoOnlyFullscreen: !elementFullscreen && 'webkitEnterFullscreen' in videoProto,
    pictureInPicture: Boolean(document.pictureInPictureEnabled),
    speechRecognition: 'SpeechRecognition' in w || 'webkitSpeechRecognition' in w,
    speechSynthesis: 'speechSynthesis' in w,
    mediaSession: 'mediaSession' in nav,
    fileSystemAccess: 'showOpenFilePicker' in w,
    share: typeof nav.share === 'function',
    standalone:
      (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
      nav.standalone === true,
    touch: (nav.maxTouchPoints ?? 0) > 0,
    hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    saveData: nav.connection?.saveData === true,
    online: nav.onLine,
  };
  return cached;
}

/** Whether on-device pose analysis can be attempted at all. */
export function canRunPose(caps: Capabilities): boolean {
  return caps.wasm && (caps.webgl2 || caps.moduleWorker);
}

/**
 * Starting profile from static hints. Conservative on purpose: Safari reports
 * neither memory nor (reliably) cores, so unknowns land on "balanced" and the
 * measurement step decides the rest.
 */
export function suggestProfile(caps: Pick<Capabilities, 'wasm' | 'webgl2' | 'hardwareConcurrency' | 'deviceMemoryGb' | 'saveData'>): PerformanceProfile {
  if (!caps.wasm || caps.saveData) return 'lite';
  const cores = caps.hardwareConcurrency;
  const memory = caps.deviceMemoryGb;
  if ((memory !== null && memory <= 2) || (cores !== null && cores <= 2)) return 'lite';
  if (!caps.webgl2) return 'lite';
  if (memory !== null && memory >= 8 && cores !== null && cores >= 8) return 'advanced';
  return 'balanced';
}

/** Per-profile pose settings. Inference rates are targets; the live pipeline adapts below them. */
export interface PoseBudget {
  model: 'lite' | 'full';
  /** Target live inferences per second. */
  liveFps: number;
  /** Sampling rate for offline reference analysis. */
  analysisFps: number;
  /** Longest edge fed to the model, pixels. */
  inputEdge: number;
  ghost: boolean;
  multiPerson: boolean;
}

export const POSE_BUDGETS: Record<PerformanceProfile, PoseBudget> = {
  lite: { model: 'lite', liveFps: 8, analysisFps: 8, inputEdge: 256, ghost: false, multiPerson: false },
  balanced: { model: 'lite', liveFps: 15, analysisFps: 12, inputEdge: 384, ghost: true, multiPerson: true },
  advanced: { model: 'full', liveFps: 30, analysisFps: 20, inputEdge: 512, ghost: true, multiPerson: true },
};

/**
 * Corrects a profile using measured inference latency (median ms per frame on this device).
 * A profile is kept only if the device can run its live rate using at most ~60 % of the frame budget,
 * leaving the rest for video decoding and rendering.
 */
export function refineProfileFromMeasurement(current: PerformanceProfile, medianInferenceMs: number): PerformanceProfile {
  if (!Number.isFinite(medianInferenceMs) || medianInferenceMs <= 0) return current;
  const fits = (profile: PerformanceProfile) => medianInferenceMs <= (1000 / POSE_BUDGETS[profile].liveFps) * 0.6;
  const order: PerformanceProfile[] = ['advanced', 'balanced', 'lite'];
  const start = order.indexOf(current);
  for (let i = start; i < order.length; i += 1) {
    const candidate = order[i]!;
    if (fits(candidate)) return candidate;
  }
  return 'lite';
}

export function resolveProfile(setting: PerformanceProfile | 'auto', caps: Capabilities, measuredMs?: number | null): PerformanceProfile {
  if (setting !== 'auto') return setting;
  const base = suggestProfile(caps);
  return measuredMs ? refineProfileFromMeasurement(base, measuredMs) : base;
}
