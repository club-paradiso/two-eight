import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A tiny TUS 1.0.0 server (core + creation) on a real HTTP socket, for the TUS client
 * tests. It follows the protocol strictly (offset checks, 409 on mismatch, 404 for
 * unknown uploads) and can misbehave on request: fail with a status, cut the
 * connection part-way through a PATCH body, or hold a response.
 */

export interface FakeUpload {
  id: string;
  length: number;
  offset: number;
  metadata: Record<string, string>;
  createHeaders: Record<string, string | string[] | undefined>;
  bytes: Buffer;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  /** Body bytes the server read (and, for PATCH, stored). */
  bodyBytes: number;
  uploadOffset: number | null;
}

export type Misbehaviour =
  | { status: number }
  /** PATCH only: store this many body bytes, then drop the connection without answering. */
  | { cutAfter: number }
  /** Answer normally, but only once this promise settles. */
  | { holdUntil: Promise<void> }
  /** POST only: answer 201 with this Location. */
  | { location: string }
  /** HEAD only: report this Upload-Length instead of the real one. */
  | { reportLength: number }
  /** PATCH only: report this Upload-Offset instead of the real one. */
  | { reportOffset: number };

export class FakeTusServer {
  readonly uploads = new Map<string, FakeUpload>();
  readonly requests: RecordedRequest[] = [];
  /** Decide per request whether to misbehave. */
  misbehave: ((request: RecordedRequest, upload: FakeUpload | undefined) => Misbehaviour | void) | null = null;
  private server: Server | null = null;
  private nextId = 1;
  origin = '';

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;
    this.origin = `http://127.0.0.1:${port}`;
    return `${this.origin}/storage/v1/upload/resumable`;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', this.origin).pathname;
    const offsetHeader = req.headers['upload-offset'];
    const record: RecordedRequest = {
      method: req.method ?? '',
      path,
      headers: { ...req.headers },
      bodyBytes: 0,
      uploadOffset: typeof offsetHeader === 'string' ? Number(offsetHeader) : null,
    };
    this.requests.push(record);
    const id = path.startsWith('/storage/v1/upload/resumable/') ? path.slice('/storage/v1/upload/resumable/'.length) : null;
    const upload = id ? this.uploads.get(id) : undefined;
    const twist = this.misbehave?.(record, upload) ?? undefined;

    if (req.headers['tus-resumable'] !== '1.0.0') return this.reply(res, 412, {}, req);
    if (twist && 'status' in twist) return this.reply(res, twist.status, {}, req);

    if (req.method === 'POST' && path === '/storage/v1/upload/resumable') {
      const length = Number(req.headers['upload-length']);
      if (!Number.isSafeInteger(length) || length <= 0) return this.reply(res, 400, {}, req);
      const metadata: Record<string, string> = {};
      for (const pair of String(req.headers['upload-metadata'] ?? '').split(',')) {
        const [key, value] = pair.trim().split(' ');
        if (key) metadata[key] = Buffer.from(value ?? '', 'base64').toString('utf8');
      }
      const newId = `u${this.nextId++}`;
      this.uploads.set(newId, { id: newId, length, offset: 0, metadata, createHeaders: { ...req.headers }, bytes: Buffer.alloc(0) });
      const location = twist && 'location' in twist ? twist.location : `${this.origin}/storage/v1/upload/resumable/${newId}`;
      return this.reply(res, 201, { Location: location }, req, twist);
    }

    if (!upload) return this.reply(res, 404, {}, req);

    if (req.method === 'HEAD') {
      const length = twist && 'reportLength' in twist ? twist.reportLength : upload.length;
      return this.reply(res, 200, { 'Upload-Offset': String(upload.offset), 'Upload-Length': String(length), 'Cache-Control': 'no-store' }, req, twist);
    }

    if (req.method === 'PATCH') {
      if (req.headers['content-type'] !== 'application/offset+octet-stream') return this.reply(res, 415, {}, req);
      if (record.uploadOffset !== upload.offset) return this.reply(res, 409, {}, req);
      const cutAfter = twist && 'cutAfter' in twist ? twist.cutAfter : null;
      const chunks: Buffer[] = [];
      let received = 0;
      let cut = false;
      await new Promise<void>((resolve) => {
        req.on('data', (chunk: Buffer) => {
          if (cut) return;
          if (cutAfter !== null && received + chunk.length >= cutAfter) {
            chunks.push(chunk.subarray(0, cutAfter - received));
            received = cutAfter;
            cut = true;
            resolve();
            return;
          }
          chunks.push(chunk);
          received += chunk.length;
        });
        req.on('end', () => resolve());
        req.on('error', () => resolve());
      });
      const body = Buffer.concat(chunks);
      if (upload.offset + body.length > upload.length) return this.reply(res, 400, {}, req);
      upload.bytes = Buffer.concat([upload.bytes, body]);
      upload.offset += body.length;
      record.bodyBytes = body.length;
      if (cut) {
        req.socket.destroy();
        return;
      }
      const reported = twist && 'reportOffset' in twist ? twist.reportOffset : upload.offset;
      return this.reply(res, 204, { 'Upload-Offset': String(reported) }, req, twist);
    }

    return this.reply(res, 405, {}, req);
  }

  private async reply(
    res: ServerResponse,
    status: number,
    headers: Record<string, string>,
    req: IncomingMessage,
    twist?: Misbehaviour,
  ): Promise<void> {
    if (twist && 'holdUntil' in twist) await twist.holdUntil.catch(() => undefined);
    // Drain an unread body so the connection can be reused.
    req.resume();
    if (res.destroyed) return;
    res.writeHead(status, { 'Tus-Resumable': '1.0.0', ...headers });
    res.end();
  }
}
