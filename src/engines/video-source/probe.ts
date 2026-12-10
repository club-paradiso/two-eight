import { mapMediaError } from './local';
import type { SourceError } from './types';

/**
 * Decides whether this browser can really play a file — by trying.
 *
 * Extensions and MIME types lie (a `.mov` can hold H.264 or HEVC or ProRes), so the
 * verdict comes from loading the file into a detached <video> and waiting for a
 * decoded picture. The file is read lazily by the browser; nothing is copied.
 */

export interface ProbeResult {
  ok: boolean;
  error?: SourceError;
  durationSec: number | null;
  width: number;
  height: number;
  /** null = this browser does not expose it. */
  hasAudio: boolean | null;
  /** Small JPEG data URL of an early frame, when one could be captured. */
  thumbnail?: string;
  /** Non-fatal observations the import screen explains to the user. */
  warnings: ProbeWarning[];
  /** What `canPlayType` said for the declared MIME type — a hint only. */
  declaredSupport: '' | 'maybe' | 'probably';
}

export type ProbeWarning =
  /** Larger than 1080p: plays, but analysis and seeking are heavier. */
  | 'high-resolution'
  /** Portrait picture. */
  | 'portrait'
  /** Longer than 30 minutes. */
  | 'long'
  /** File is larger than 1 GB. */
  | 'large-file'
  /** MediaRecorder-style file with no duration in the header. */
  | 'no-duration'
  | 'no-audio'
  /** The picture at the end of the file could not be decoded: probably cut off (incomplete download/copy). */
  | 'truncated';

export const MAX_IMPORT_BYTES = 8 * 1024 * 1024 * 1024; // 8 GB hard stop

const VIDEO_EXTENSIONS = /\.(mp4|m4v|mov|webm|mkv|ogv|ogg|3gp|3g2|avi|ts|mts|m2ts)$/i;

/** Cheap pre-filter for the file picker / drop zone. Not a playability verdict. */
export function looksLikeVideo(file: { name: string; type: string }): boolean {
  if (file.type.startsWith('video/')) return true;
  // iOS and some Android galleries hand over files with an empty type.
  return file.type === '' && VIDEO_EXTENSIONS.test(file.name);
}

type AudioHintVideo = HTMLVideoElement & {
  audioTracks?: { length: number };
  mozHasAudio?: boolean;
  webkitAudioDecodedByteCount?: number;
};

function detectAudio(video: AudioHintVideo): boolean | null {
  if (video.audioTracks && typeof video.audioTracks.length === 'number') return video.audioTracks.length > 0;
  if (typeof video.mozHasAudio === 'boolean') return video.mozHasAudio;
  // Chromium only counts bytes after decoding has started; 0 right after load is inconclusive.
  if (typeof video.webkitAudioDecodedByteCount === 'number' && video.webkitAudioDecodedByteCount > 0) return true;
  return null;
}

export function captureThumbnail(video: HTMLVideoElement, maxEdge = 320, quality = 0.7): string | undefined {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return undefined;
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  } catch {
    return undefined; // tainted canvas or decoder hiccup: a thumbnail is optional
  }
}

export interface ProbeOptions {
  timeoutMs?: number;
  thumbnail?: boolean;
  /** Also check that an MP4/MOV container is not cut off (default true). */
  checkEnd?: boolean;
  signal?: AbortSignal;
}

export function probeVideoFile(file: Blob & { name?: string }, options: ProbeOptions = {}): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const type = file.type || '';
  const base: ProbeResult = {
    ok: false,
    durationSec: null,
    width: 0,
    height: 0,
    hasAudio: null,
    warnings: [],
    declaredSupport: '',
  };

  if (file.size === 0) return Promise.resolve({ ...base, error: { code: 'decode', detail: 'The file is empty.' } });
  if (file.size > MAX_IMPORT_BYTES) {
    return Promise.resolve({ ...base, error: { code: 'unsupported', detail: 'File is larger than 8 GB.' } });
  }

  return new Promise<ProbeResult>((resolve) => {
    const video = document.createElement('video') as AudioHintVideo;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    try {
      base.declaredSupport = type ? video.canPlayType(type) : '';
    } catch {
      base.declaredSupport = '';
    }
    const url = URL.createObjectURL(file);
    let done = false;

    const finish = (result: ProbeResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* ignore */
      }
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const onAbort = () => finish({ ...base, error: { code: 'unknown', detail: 'Cancelled.' } });
    options.signal?.addEventListener('abort', onAbort);

    const timer = setTimeout(() => {
      // Metadata but no picture within the time limit: the container opened, the codec did not.
      if (video.readyState >= 1) {
        finish({
          ...base,
          error: { code: 'unsupported', detail: 'Metadata loaded but no frame could be decoded in time.' },
          durationSec: Number.isFinite(video.duration) ? video.duration : null,
          width: video.videoWidth,
          height: video.videoHeight,
        });
      } else {
        finish({ ...base, error: { code: 'unsupported', detail: 'Timed out opening the file.' } });
      }
    }, timeoutMs);

    const succeed = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) {
        finish({
          ...base,
          error: { code: 'unsupported', detail: 'The file has no video track this browser can decode.' },
          durationSec: Number.isFinite(video.duration) ? video.duration : null,
          hasAudio: detectAudio(video),
        });
        return;
      }
      const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const hasAudio = detectAudio(video);
      const warnings: ProbeWarning[] = [];
      if (Math.min(width, height) > 1080) warnings.push('high-resolution');
      if (height > width) warnings.push('portrait');
      if (durationSec !== null && durationSec > 30 * 60) warnings.push('long');
      if (file.size > 1024 * 1024 * 1024) warnings.push('large-file');
      if (durationSec === null) warnings.push('no-duration');
      if (hasAudio === false) warnings.push('no-audio');
      const thumbnail = options.thumbnail === false ? undefined : captureThumbnail(video);
      const result: ProbeResult = { ...base, ok: true, durationSec, width, height, hasAudio, warnings, thumbnail };
      if (options.checkEnd === false) {
        finish(result);
        return;
      }
      void checkContainerComplete(file).then((state) => {
        if (state === 'truncated') warnings.push('truncated');
        finish(result);
      });
    };

    video.addEventListener('error', () => {
      finish({ ...base, error: mapMediaError(video.error, video.networkState) });
    });

    video.addEventListener('loadeddata', () => {
      // Seek a little way in: the very first frame of many dance videos is black.
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const target = duration > 2 ? Math.min(1, duration * 0.1) : 0;
      if (target <= 0 || options.thumbnail === false) {
        succeed();
        return;
      }
      video.addEventListener('seeked', succeed, { once: true });
      try {
        video.currentTime = target;
      } catch {
        succeed();
      }
    });

    video.src = url;
    video.load();
  });
}

const ISO_BMFF_TOP_LEVEL = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'uuid', 'moof', 'mfra', 'meta', 'pdin', 'styp', 'sidx', 'prft']);

/**
 * Walks the top-level boxes of an MP4/MOV file (reading 16 bytes per box) and reports
 * whether one claims to extend past the end of the file. Browsers happily open such
 * files and play until the data runs out, so this is the reliable way to spot an
 * incomplete download or copy. Other containers report 'unknown'.
 */
export async function checkContainerComplete(blob: Blob): Promise<'complete' | 'truncated' | 'unknown'> {
  const total = blob.size;
  let offset = 0;
  for (let i = 0; i < 256 && offset < total; i++) {
    if (total - offset < 8) return i === 0 ? 'unknown' : 'truncated';
    const header = new DataView(await blob.slice(offset, offset + 16).arrayBuffer());
    const type = String.fromCharCode(header.getUint8(4), header.getUint8(5), header.getUint8(6), header.getUint8(7));
    if (i === 0 && type !== 'ftyp' && !ISO_BMFF_TOP_LEVEL.has(type)) return 'unknown';
    if (!/^[\x20-\x7e]{4}$/.test(type)) return i === 0 ? 'unknown' : 'truncated';
    let size = header.getUint32(0);
    if (size === 1) {
      if (header.byteLength < 16) return 'truncated';
      size = Number(header.getBigUint64(8));
    } else if (size === 0) {
      return 'complete'; // box runs to the end of the file by definition
    }
    if (size < 8) return 'unknown';
    if (offset + size > total) return 'truncated';
    offset += size;
  }
  return offset === total ? 'complete' : 'unknown';
}

/**
 * MediaRecorder WebM files usually carry no duration, so `video.duration` is Infinity.
 * Seeking far past the end makes the browser scan the file and report the real value.
 */
export function resolveDuration(blob: Blob, timeoutMs = 8000): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'metadata';
    const url = URL.createObjectURL(blob);
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* ignore */
      }
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const check = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) finish(video.duration);
    };
    video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish(video.duration);
        return;
      }
      video.addEventListener('durationchange', check);
      video.addEventListener('seeked', check);
      try {
        video.currentTime = 1e7;
      } catch {
        finish(null);
      }
    });
    video.addEventListener('error', () => finish(null));
    video.src = url;
  });
}
