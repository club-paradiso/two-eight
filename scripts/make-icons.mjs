// Renders public/icons/*.png from public/icons/icon.svg with the locally installed Chromium.
// Run manually after changing the mark: `node scripts/make-icons.mjs`. The PNGs are committed.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const svg = readFileSync(join(out, 'icon.svg'), 'utf8');
const browser = await chromium.launch();

async function shot(size, file, pad) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  const inner = Math.round(size * (1 - pad * 2));
  await page.setContent(
    `<html><body style="margin:0;background:#101110;display:flex;align-items:center;justify-content:center;width:${size}px;height:${size}px">` +
      `<div style="width:${inner}px;height:${inner}px">${svg.replace('<svg ', '<svg width="100%" height="100%" ')}</div></body></html>`,
  );
  await page.screenshot({ path: join(out, file), type: 'png' });
  await page.close();
}

await shot(192, 'icon-192.png', 0);
await shot(512, 'icon-512.png', 0);
await shot(512, 'icon-maskable-512.png', 0.1);
await shot(180, 'apple-touch-icon.png', 0.04);
await browser.close();
console.log('icons written to', out);
