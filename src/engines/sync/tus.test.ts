import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeTusServer, type RecordedRequest } from './testing/tus-server';
import { TusError, encodeTusMetadata, tusUpload, type TusUploadOptions } from './tus';
import { gate } from './testing/fakes';

let server: FakeTusServer;
let endpoint: string;

beforeEach(async () => {
  server = new FakeTusServer();
  endpoint = await server.start();
});

afterEach(async () => {
  await server.stop();
});

function randomBlob(size: number, type = 'video/mp4'): { blob: Blob; bytes: Uint8Array } {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + 7) % 251;
  return { blob: new Blob([bytes], { type }), bytes };
}

function options(blob: Blob, extra: Partial<TusUploadOptions> = {}): TusUploadOptions & { sleeps: number[]; urls: Array<string | null>; progress: number[] } {
  const sleeps: number[] = [];
  const urls: Array<string | null> = [];
  const progress: number[] = [];
  return {
    endpoint,
    blob,
    metadata: { bucketName: 'media', objectName: 'user/blob-1', contentType: 'video/mp4', cacheControl: '3600' },
    headers: () => ({ Authorization: 'Bearer token-1', apikey: 'anon-key' }),
    createHeaders: { 'x-upsert': 'false' },
    chunkSize: 1000,
    sleep: async (ms, signal) => {
      sleeps.push(ms);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    },
    onUploadUrl: (url) => {
      urls.push(url);
    },
    onProgress: (sent) => {
      progress.push(sent);
    },
    sleeps,
    urls,
    progress,
    ...extra,
  };
}

const only = (method: string) => server.requests.filter((r: RecordedRequest) => r.method === method);
const stored = () => [...server.uploads.values()];

describe('tusUpload', () => {
  it('creates the upload and sends the file in fixed-size PATCH chunks', async () => {
    const { blob, bytes } = randomBlob(2500);
    const opts = options(blob);
    const result = await tusUpload(opts);

    const [create] = only('POST');
    expect(create?.headers).toMatchObject({
      'tus-resumable': '1.0.0',
      'upload-length': '2500',
      authorization: 'Bearer token-1',
      apikey: 'anon-key',
      'x-upsert': 'false',
    });
    const upload = stored()[0]!;
    expect(upload.metadata).toEqual({ bucketName: 'media', objectName: 'user/blob-1', contentType: 'video/mp4', cacheControl: '3600' });
    expect(only('PATCH').map((r) => [r.uploadOffset, r.bodyBytes])).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 500],
    ]);
    expect(only('PATCH').every((r) => r.headers.authorization === 'Bearer token-1' && r.headers['x-upsert'] === undefined)).toBe(true);
    expect(new Uint8Array(upload.bytes)).toEqual(bytes);
    expect(upload.offset).toBe(2500);
    expect(opts.progress).toEqual([0, 1000, 2000, 2500]);
    expect(opts.urls).toEqual([`${server.origin}/storage/v1/upload/resumable/u1`, null]);
    expect(result).toEqual({ url: `${server.origin}/storage/v1/upload/resumable/u1`, resumedFrom: 0, bytesSent: 2500 });
  });

  it('after a connection drop mid-chunk, asks the server for its offset and sends only the missing bytes', async () => {
    const { blob, bytes } = randomBlob(2500);
    let patches = 0;
    server.misbehave = (request) => {
      if (request.method !== 'PATCH') return;
      patches += 1;
      if (patches === 2) return { cutAfter: 300 };
    };
    const opts = options(blob);
    const result = await tusUpload(opts);

    expect(server.requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'PATCH', 'HEAD', 'PATCH', 'PATCH']);
    expect(only('PATCH').map((r) => [r.uploadOffset, r.bodyBytes])).toEqual([
      [0, 1000],
      [1000, 300],
      [1300, 1000],
      [2300, 200],
    ]);
    // Every byte reached the server exactly once, in order.
    expect(only('PATCH').reduce((sum, r) => sum + r.bodyBytes, 0)).toBe(2500);
    expect(new Uint8Array(stored()[0]!.bytes)).toEqual(bytes);
    expect(opts.sleeps).toEqual([500]);
    expect(result.bytesSent).toBe(2500);
  });

  it('can be aborted mid-upload and resumed later from the server offset', async () => {
    const { blob, bytes } = randomBlob(2500);
    const controller = new AbortController();
    const hold = gate();
    let patches = 0;
    server.misbehave = (request) => {
      if (request.method !== 'PATCH') return;
      patches += 1;
      if (patches === 2) {
        // The server stores chunk 2 but the answer never arrives: the client aborts first.
        setTimeout(() => controller.abort(), 50);
        return { holdUntil: hold.promise };
      }
    };
    const first = options(blob, { signal: controller.signal });
    await expect(tusUpload(first)).rejects.toMatchObject({ name: 'AbortError' });
    hold.open();
    // The upload URL was persisted and NOT cleared, so it can be resumed.
    expect(first.urls).toEqual([`${server.origin}/storage/v1/upload/resumable/u1`]);
    const requestsBefore = server.requests.length;
    expect(stored()[0]!.offset).toBe(2000);

    server.misbehave = null;
    const second = options(blob, { resumeUrl: first.urls[0] });
    const result = await tusUpload(second);
    expect(server.requests.slice(requestsBefore).map((r) => [r.method, r.uploadOffset, r.bodyBytes])).toEqual([
      ['HEAD', null, 0],
      ['PATCH', 2000, 500],
    ]);
    expect(result).toMatchObject({ resumedFrom: 2000, bytesSent: 500 });
    expect(second.progress).toEqual([2000, 2500]);
    expect(stored()).toHaveLength(1);
    expect(new Uint8Array(stored()[0]!.bytes)).toEqual(bytes);
    expect(second.urls).toEqual([null]);
  });

  it('an already aborted signal sends nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(tusUpload(options(randomBlob(10).blob, { signal: controller.signal }))).rejects.toMatchObject({ name: 'AbortError' });
    expect(server.requests).toHaveLength(0);
  });

  it('abort during a backoff wait stops immediately', async () => {
    const controller = new AbortController();
    server.misbehave = (request) => (request.method === 'POST' ? { status: 503 } : undefined);
    const opts = options(randomBlob(10).blob, {
      signal: controller.signal,
      sleep: () => {
        controller.abort();
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      },
    });
    await expect(tusUpload(opts)).rejects.toMatchObject({ name: 'AbortError' });
    expect(server.requests).toHaveLength(1);
  });

  it('starts a new upload when the saved one has expired on the server', async () => {
    const { blob, bytes } = randomBlob(1500);
    const opts = options(blob, { resumeUrl: `${server.origin}/storage/v1/upload/resumable/expired` });
    const result = await tusUpload(opts);
    expect(server.requests.map((r) => r.method)).toEqual(['HEAD', 'POST', 'PATCH', 'PATCH']);
    expect(opts.urls).toEqual([null, `${server.origin}/storage/v1/upload/resumable/u1`, null]);
    expect(result.resumedFrom).toBe(0);
    expect(new Uint8Array(stored()[0]!.bytes)).toEqual(bytes);
  });

  it('does not continue an upload URL that belongs to a file of another size', async () => {
    const other = await tusUpload(options(randomBlob(800).blob, { chunkSize: 300, onProgress: undefined }));
    server.uploads.get('u1')!.offset = 300; // pretend it was unfinished
    const { blob } = randomBlob(1500);
    const opts = options(blob, { resumeUrl: other.url });
    const result = await tusUpload(opts);
    expect(result.resumedFrom).toBe(0);
    expect(server.uploads.get('u2')?.offset).toBe(1500);
  });

  it('recreates the upload once when a PATCH finds it gone', async () => {
    const { blob, bytes } = randomBlob(2500);
    let patches = 0;
    server.misbehave = (request) => {
      if (request.method === 'PATCH' && (patches += 1) === 2) return { status: 404 };
    };
    const opts = options(blob);
    await tusUpload(opts);
    expect(server.requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'PATCH', 'POST', 'PATCH', 'PATCH', 'PATCH']);
    expect(new Uint8Array(server.uploads.get('u2')!.bytes)).toEqual(bytes);
    expect(opts.progress).toEqual([0, 1000, 0, 1000, 2000, 2500]);
  });

  it('re-reads the offset after a 409 and carries on', async () => {
    const { blob, bytes } = randomBlob(2500);
    let patches = 0;
    server.misbehave = (request) => {
      if (request.method === 'PATCH' && (patches += 1) === 2) return { status: 409 };
    };
    await tusUpload(options(blob));
    expect(server.requests.map((r) => r.method)).toEqual(['POST', 'PATCH', 'PATCH', 'HEAD', 'PATCH', 'PATCH']);
    expect(new Uint8Array(stored()[0]!.bytes)).toEqual(bytes);
  });

  it('gives up after a bounded number of consecutive transient failures, with exponential delays', async () => {
    server.misbehave = (request) => (request.method === 'POST' ? { status: 503 } : undefined);
    const opts = options(randomBlob(10).blob, { retry: { attempts: 4, baseDelayMs: 100, maxDelayMs: 300 } });
    const error = await tusUpload(opts).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TusError);
    expect(error).toMatchObject({ phase: 'create', status: 503, retryable: true });
    expect(server.requests).toHaveLength(5);
    expect(opts.sleeps).toEqual([100, 200, 300, 300]);
  });

  it('does not retry a permanent failure', async () => {
    server.misbehave = (request) => (request.method === 'POST' ? { status: 403 } : undefined);
    const opts = options(randomBlob(10).blob);
    await expect(tusUpload(opts)).rejects.toMatchObject({ phase: 'create', status: 403, retryable: false });
    expect(server.requests).toHaveLength(1);
    expect(opts.sleeps).toEqual([]);
  });

  it('never follows an upload URL to another origin (the token stays with the endpoint)', async () => {
    server.misbehave = (request) => (request.method === 'POST' ? { location: 'https://elsewhere.example/upload/1' } : undefined);
    const opts = options(randomBlob(10).blob);
    await expect(tusUpload(opts)).rejects.toMatchObject({ phase: 'create', retryable: false });
    expect(server.requests.map((r) => r.method)).toEqual(['POST']);
    // A saved URL on another origin is ignored as well.
    server.misbehave = null;
    const resumed = options(randomBlob(10).blob, { resumeUrl: 'https://elsewhere.example/upload/1' });
    await tusUpload(resumed);
    expect(server.requests.map((r) => r.method)).toEqual(['POST', 'POST', 'PATCH']);
  });

  it('rejects an impossible offset from the server', async () => {
    server.misbehave = (request) => (request.method === 'PATCH' ? { reportOffset: 99_999 } : undefined);
    await expect(tusUpload(options(randomBlob(2500).blob))).rejects.toMatchObject({ phase: 'patch', retryable: false });
  });

  it('accepts a relative Location on the same origin', async () => {
    server.misbehave = (request) => (request.method === 'POST' ? { location: '/storage/v1/upload/resumable/u1' } : undefined);
    const result = await tusUpload(options(randomBlob(10).blob));
    expect(result.url).toBe(`${server.origin}/storage/v1/upload/resumable/u1`);
  });

  it('refuses an empty file', async () => {
    await expect(tusUpload(options(new Blob([])))).rejects.toThrow(/empty/);
    expect(server.requests).toHaveLength(0);
  });
});

describe('encodeTusMetadata', () => {
  it('base64-encodes UTF-8 values and rejects unsafe keys', () => {
    const encoded = encodeTusMetadata({ objectName: '안무/연습 1.mp4', bucketName: 'media' });
    const [first, second] = encoded.split(',');
    expect(first?.split(' ')[0]).toBe('objectName');
    expect(Buffer.from(first!.split(' ')[1]!, 'base64').toString('utf8')).toBe('안무/연습 1.mp4');
    expect(second).toBe(`bucketName ${Buffer.from('media').toString('base64')}`);
    expect(() => encodeTusMetadata({ 'bad key': 'x' })).toThrow();
    expect(() => encodeTusMetadata({ 'a,b': 'x' })).toThrow();
  });
});
