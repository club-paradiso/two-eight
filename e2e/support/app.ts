import { expect, type Page } from '@playwright/test';
import { join } from 'node:path';

/** Mount point of the site under test: empty for `next start`, "/two-eight" for the Pages build. */
export const BASE = (process.env.E2E_BASE ?? '').replace(/\/+$/, '');

export const MEDIA = join(process.cwd(), 'e2e/.media');

/** Fresh profile in English, so assertions can use the English copy. */
export async function openApp(page: Page, path = '/'): Promise<void> {
  await page.addInitScript(() => {
    if (!localStorage.getItem('two-eight:settings')) {
      localStorage.setItem('two-eight:settings', JSON.stringify({ language: 'en', theme: 'dark' }));
    }
  });
  await page.goto(BASE + path);
}

/** Imports one local file and waits for the studio it opens. Returns the studio URL. */
export async function importAndOpen(page: Page, file: string): Promise<string> {
  await page.goto(`${BASE}/import`);
  await page.setInputFiles('[data-testid="device-file-input"]', join(MEDIA, file));
  await page.waitForURL(/\/studio\/?\?/, { timeout: 30_000 });
  await waitForVideo(page);
  return new URL(page.url()).pathname + new URL(page.url()).search;
}

export async function waitForVideo(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.querySelector('video')?.readyState ?? 0), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(2);
}

export function videoTime(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector('video')?.currentTime ?? -1);
}

export async function seekVideo(page: Page, sec: number): Promise<void> {
  await page.evaluate((t) => {
    const v = document.querySelector('video');
    if (v) v.currentTime = t;
  }, sec);
  await expect.poll(() => videoTime(page)).toBeCloseTo(sec, 1);
}
