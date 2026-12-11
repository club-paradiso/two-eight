// Serves out/ the way GitHub Pages would: mounted under a sub-path, directory index files,
// redirect to the trailing slash, 404.html for misses, no custom headers. For local verification only.
//
//   node scripts/serve-pages.mjs [port] [basePath]
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');
const port = Number(process.argv[2] ?? process.env.PORT ?? 3300);
const base = (process.argv[3] ?? process.env.PAGES_BASE_PATH ?? '/two-eight').replace(/\/+$/, '');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

function send(res, status, file) {
  res.writeHead(status, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=600' });
  createReadStream(file).pipe(res);
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const notFound = () => (existsSync(join(root, '404.html')) ? send(res, 404, join(root, '404.html')) : (res.writeHead(404), res.end('not found')));
  if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return notFound();
  const rel = normalize(decodeURIComponent(url.pathname.slice(base.length))).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, rel);
  if (!file.startsWith(root)) return notFound();
  if (existsSync(file) && statSync(file).isDirectory()) {
    if (!url.pathname.endsWith('/')) {
      res.writeHead(301, { location: `${url.pathname}/${url.search}` });
      return res.end();
    }
    const index = join(file, 'index.html');
    return existsSync(index) ? send(res, 200, index) : notFound();
  }
  if (existsSync(file)) return send(res, 200, file);
  if (existsSync(`${file}.html`)) return send(res, 200, `${file}.html`);
  return notFound();
}).listen(port, () => console.log(`serving out/ at http://localhost:${port}${base}/`));
