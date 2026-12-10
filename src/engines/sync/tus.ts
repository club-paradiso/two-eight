/**
 * Minimal TUS 1.0.0 client (core protocol + creation extension) on top of `fetch`.
 *
 * Written for Supabase Storage's resumable endpoint
 * (`<project url>/storage/v1/upload/resumable`), but it only speaks the protocol:
 *
 *   POST  <endpoint>      Upload-Length, Upload-Metadata        → 201 + Location
 *   HEAD  <upload url>                                          → 200 + Upload-Offset
 *   PATCH <upload url>    Upload-Offset, offset+octet-stream    → 204 + Upload-Offset
 *
 * Guarantees this file is tested for (against a fake server, see tus.test.ts):
 *   - bytes go out in fixed-size chunks and progress is reported after each one;
 *   - a resumed upload asks the server for its offset first and never re-sends
 *     bytes the server already has;
 *   - transient failures (network, 5xx, 429, lock) are retried with backoff, a bounded
 *     number of times in a row, re-reading the server offset before each retry;
 *   - an AbortSignal stops the upload between and during requests;
 *   - the upload URL handed back by the server must stay on the endpoint's origin,
 *     so the bearer token is never sent anywhere else.
 *
 * NOT verified against a live Supabase project.
 */

export const TUS_VERSION = '1.0.0';
/** Supabase requires exactly 6 MiB for every chunk but the last. */
export const TUS_CHUNK_SIZE = 6 * 1024 * 1024;

export type TusPhase = 'create' | 'head' | 'patch';

export class TusError extends Error {
  constructor(
    message: string,
    public readonly phase: TusPhase,
    /** HTTP status, or null for a network-level failure. */
    public readonly status: number | null,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'TusError';
  }
}

export interface TusRetryOptions {
  /** Consecutive failures tolerated before giving up. Default 5. */
  attempts?: number;
  /** Default 500 ms, doubling up to `maxDelayMs` (default 15 s). */
  baseDelayMs?: number;
  maxDelayMs?: number;
}

type HeaderSource = Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);

export interface TusUploadOptions {
  /** The creation endpoint, e.g. `${SUPABASE_URL}/storage/v1/upload/resumable`. */
  endpoint: string;
  blob: Blob;
  /** Sent base64-encoded in `Upload-Metadata` (Supabase: bucketName, objectName, contentType, cacheControl). */
  metadata: Record<string, string>;
  /** Extra headers for every request (Authorization, apikey). A function is called per request, so a refreshed token is picked up. */
  headers?: HeaderSource;
  /** Extra headers for the creation request only (e.g. `x-upsert`). */
  createHeaders?: Record<string, string>;
  /** Upload URL from an earlier, unfinished attempt. */
  resumeUrl?: string | null;
  /** Called with the new upload URL right after creation (persist it), and with null once it is finished or dead. */
  onUploadUrl?: (url: string | null) => void | Promise<void>;
  onProgress?: (sent: number, total: number) => void;
  signal?: AbortSignal;
  chunkSize?: number;
  retry?: TusRetryOptions;
  fetch?: typeof fetch;
  /** Injectable for tests. Must reject with an AbortError when the signal fires. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface TusUploadResult {
  url: string;
  /** Offset the server already had when this call started (0 for a fresh upload). */
  resumedFrom: number;
  /** Bytes the server received from this call (after a forced restart from 0, re-sent bytes count again). */
  bytesSent: number;
}

function abortError(): Error {
  return typeof DOMException === 'function' ? new DOMException('Aborted', 'AbortError') : new Error('Aborted');
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError();
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function base64(value: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** `key base64(value)` pairs, comma separated (TUS creation extension). */
export function encodeTusMetadata(metadata: Record<string, string>): string {
  return Object.entries(metadata)
    .map(([key, value]) => {
      if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`Invalid upload metadata key: ${key}`);
      return `${key} ${base64(value)}`;
    })
    .join(',');
}

function parseOffset(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

const RETRYABLE_STATUS = new Set([408, 423, 425, 429, 500, 502, 503, 504]);

/** Sends `blob` to a TUS server, resuming `resumeUrl` when the server still knows it. */
export async function tusUpload(options: TusUploadOptions): Promise<TusUploadResult> {
  const { blob, signal } = options;
  const doFetch = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? defaultSleep;
  const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? TUS_CHUNK_SIZE));
  const maxFailures = Math.max(0, Math.floor(options.retry?.attempts ?? 5));
  const baseDelay = Math.max(0, options.retry?.baseDelayMs ?? 500);
  const maxDelay = Math.max(baseDelay, options.retry?.maxDelayMs ?? 15_000);
  const total = blob.size;
  const endpoint = new URL(options.endpoint);

  if (typeof doFetch !== 'function') throw new Error('fetch is not available.');
  if (total <= 0) throw new Error('Cannot upload an empty file.');

  const sameOrigin = (candidate: string): string | null => {
    try {
      const url = new URL(candidate, endpoint);
      return url.origin === endpoint.origin ? url.toString() : null;
    } catch {
      return null;
    }
  };

  const baseHeaders = async (): Promise<Record<string, string>> => {
    const extra = typeof options.headers === 'function' ? await options.headers() : (options.headers ?? {});
    return { ...extra, 'Tus-Resumable': TUS_VERSION };
  };

  /** One HTTP exchange; network failures become retryable TusErrors, aborts stay aborts. */
  const exchange = async (phase: TusPhase, url: string, init: RequestInit): Promise<Response> => {
    throwIfAborted(signal);
    try {
      return await doFetch(url, { ...init, signal, cache: 'no-store', redirect: 'error' });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw abortError();
      throw new TusError(`Network error during ${phase}.`, phase, null, true);
    }
  };

  const fail = (phase: TusPhase, response: Response): TusError =>
    new TusError(
      `Upload ${phase} failed with HTTP ${response.status}.`,
      phase,
      response.status,
      RETRYABLE_STATUS.has(response.status),
    );

  const create = async (): Promise<string> => {
    const response = await exchange('create', endpoint.toString(), {
      method: 'POST',
      headers: {
        ...(await baseHeaders()),
        ...(options.createHeaders ?? {}),
        'Upload-Length': String(total),
        'Upload-Metadata': encodeTusMetadata(options.metadata),
      },
    });
    if (response.status !== 201) throw fail('create', response);
    const location = response.headers.get('Location');
    const url = location ? sameOrigin(location) : null;
    if (!url) throw new TusError('The server did not return a usable upload URL.', 'create', response.status, false);
    return url;
  };

  /** The server's offset, or null when it no longer knows this upload. */
  const head = async (url: string): Promise<number | null> => {
    const response = await exchange('head', url, { method: 'HEAD', headers: await baseHeaders() });
    if (response.status === 404 || response.status === 410 || response.status === 403) return null;
    if (!response.ok) throw fail('head', response);
    const offset = parseOffset(response.headers.get('Upload-Offset'));
    if (offset === null || offset > total) return null;
    const length = parseOffset(response.headers.get('Upload-Length'));
    // A URL that belongs to an upload of a different size is not ours to continue.
    if (length !== null && length !== total) return null;
    return offset;
  };

  let failures = 0;
  /** Counts a failure and waits; throws the error instead once the budget is used up. */
  const backoff = async (error: unknown): Promise<void> => {
    if (isAbortError(error)) throw error;
    if (!(error instanceof TusError) || !error.retryable) throw error;
    failures += 1;
    if (failures > maxFailures) throw error;
    await sleep(Math.min(maxDelay, baseDelay * 2 ** (failures - 1)), signal);
  };

  /** Runs `step` until it succeeds, within the shared failure budget. */
  const withRetry = async <T>(step: () => Promise<T>): Promise<T> => {
    for (;;) {
      try {
        return await step();
      } catch (error) {
        await backoff(error);
      }
    }
  };

  throwIfAborted(signal);

  let url: string | null = options.resumeUrl ? sameOrigin(options.resumeUrl) : null;
  let offset = 0;
  if (url) {
    const resumeUrl = url;
    const known = await withRetry(() => head(resumeUrl));
    if (known === null) {
      url = null;
      await options.onUploadUrl?.(null);
    } else {
      offset = known;
    }
  }
  if (!url) {
    url = await withRetry(create);
    offset = 0;
    await options.onUploadUrl?.(url);
  }

  const resumedFrom = offset;
  let bytesSent = 0;
  let recreated = false;
  failures = 0;
  options.onProgress?.(offset, total);

  while (offset < total) {
    throwIfAborted(signal);
    const uploadUrl: string = url;
    const end = Math.min(offset + chunkSize, total);
    try {
      const response = await exchange('patch', uploadUrl, {
        method: 'PATCH',
        headers: {
          ...(await baseHeaders()),
          'Upload-Offset': String(offset),
          'Content-Type': 'application/offset+octet-stream',
        },
        body: blob.slice(offset, end),
      });

      if (response.status === 204 || response.status === 200) {
        const next = parseOffset(response.headers.get('Upload-Offset'));
        if (next === null || next <= offset || next > total) {
          throw new TusError('The server reported an impossible upload offset.', 'patch', response.status, false);
        }
        bytesSent += next - offset;
        offset = next;
        failures = 0;
        options.onProgress?.(offset, total);
        continue;
      }

      if (response.status === 404 || response.status === 410) {
        // The server dropped the upload (expired). Start over once, from byte 0.
        if (recreated) throw fail('patch', response);
        recreated = true;
        await options.onUploadUrl?.(null);
        url = await withRetry(create);
        offset = 0;
        await options.onUploadUrl?.(url);
        options.onProgress?.(0, total);
        continue;
      }

      // 409 = our offset is not the server's. Treated like a transient failure: re-read and go on.
      throw response.status === 409
        ? new TusError('Upload offset mismatch.', 'patch', 409, true)
        : fail('patch', response);
    } catch (error) {
      await backoff(error);
      // After a failed PATCH the server may hold more than we think (or less): ask it.
      const known = await withRetry(() => head(uploadUrl));
      if (known === null) {
        if (recreated) throw new TusError('The server lost the upload.', 'head', null, false);
        recreated = true;
        await options.onUploadUrl?.(null);
        url = await withRetry(create);
        offset = 0;
        await options.onUploadUrl?.(url);
      } else {
        // Bytes of the failed PATCH that did arrive count as sent (they will not be sent again).
        if (known > offset) bytesSent += known - offset;
        offset = known;
      }
      options.onProgress?.(offset, total);
    }
  }

  await options.onUploadUrl?.(null);
  return { url, resumedFrom, bytesSent };
}
