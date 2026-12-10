import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MEDIA, importAndOpen, openApp } from './support/app';

/** Chromium's synthetic camera and microphone stand in for real devices. */
test.use({
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  permissions: ['camera', 'microphone'],
});

const isReady = () => (sel: string) => (document.querySelector<HTMLVideoElement>(sel)?.readyState ?? 0) >= 2;

test('camera beside the reference: record, review, save, compare in sync', async ({ page }) => {
  await openApp(page, '/');
  await importAndOpen(page, 'count-120.mp4');

  // With access already granted the explanation is skipped and the camera opens at once;
  // otherwise the explanation comes first and its button asks for access.
  await page.getByTestId('camera-toggle').click();
  const turnOn = page.getByTestId('camera-turn-on');
  await expect(turnOn.or(page.getByTestId('record-start'))).toBeVisible();
  if (await turnOn.isVisible()) await turnOn.click();
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeVisible();
  await page.waitForFunction(isReady(), '[data-testid="camera-preview"] video');

  // Record ~2.5 s; the reference plays during the take.
  await page.getByTestId('record-start').click();
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => !document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!.paused)).toBe(true);
  await page.getByTestId('record-stop').click();

  // Review plays back the real take.
  await page.waitForFunction(isReady(), '[data-testid="take-player"]');
  const duration = await page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="take-player"]')!.duration);
  expect(duration).toBeGreaterThan(1.5);
  await page.getByTestId('take-save').click();

  // The take is a new practice video of this project.
  await expect(page.getByTestId('compare-toggle')).toBeVisible();
  await expect(page.getByTestId('source-select').first()).toContainText('Take 1');

  // Compare: one transport drives both videos.
  await page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!.pause());
  await page.getByTestId('camera-close').click();
  await page.getByTestId('compare-toggle').click();
  await page.waitForFunction(isReady(), '[data-testid="compare-video"]');
  await expect(page.getByTestId('compare-timing')).toContainText('Measured while recording');
  await page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!;
    v.currentTime = 0.5;
  });
  await page.getByTestId('play-toggle').click();
  await page.waitForTimeout(1200);
  const both = await page.evaluate(() => ({
    refPaused: document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!.paused,
    takePaused: document.querySelector<HTMLVideoElement>('[data-testid="compare-video"]')!.paused,
  }));
  expect(both).toEqual({ refPaused: false, takePaused: false });
  await page.getByTestId('play-toggle').click();
  await expect
    .poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="compare-video"]')!.paused))
    .toBe(true);
});

test('compare: movement analysis runs on request, can be cancelled, and reports an unseen pose honestly', async ({ page }) => {
  test.skip(!existsSync(join(MEDIA, 'pose-still.mp4')), 'pose-still.mp4 needs network once (pnpm test:media)');
  test.setTimeout(240_000);
  await openApp(page, '/');
  await importAndOpen(page, 'pose-still.mp4');

  await page.getByTestId('camera-toggle').click();
  const turnOn = page.getByTestId('camera-turn-on');
  await expect(turnOn.or(page.getByTestId('record-start'))).toBeVisible();
  if (await turnOn.isVisible()) await turnOn.click();
  await page.waitForFunction(isReady(), '[data-testid="camera-preview"] video');
  await page.getByTestId('record-start').click();
  await page.waitForTimeout(2500);
  await page.getByTestId('record-stop').click();
  await page.waitForFunction(isReady(), '[data-testid="take-player"]');
  await page.getByTestId('take-save').click();
  await expect(page.getByTestId('compare-toggle')).toBeVisible();
  await page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!.pause());
  await page.getByTestId('camera-close').click();
  await page.getByTestId('compare-toggle').click();

  // Nothing runs until asked.
  const panel = page.getByTestId('pose-compare');
  await expect(panel).toContainText('nothing is uploaded');
  await expect(page.getByTestId('pose-running')).toHaveCount(0);

  // Real progress, and Cancel stops it.
  await page.getByTestId('pose-run').click();
  await expect(page.getByTestId('pose-running')).toBeVisible();
  await page.getByTestId('pose-cancel').click();
  await expect(page.getByTestId('pose-run')).toBeVisible();
  await expect(panel).toContainText('Analysis stopped');

  // Chromium's synthetic camera shows no person: the honest outcome is "pose not visible", no numbers.
  await page.getByTestId('pose-run').click();
  const outcome = page.getByTestId('pose-insufficient');
  await expect(outcome).toBeVisible({ timeout: 180_000 });
  await expect(outcome).toHaveAttribute('data-reason', 'pose-not-visible');
  await expect(outcome).toContainText('Step back so your whole body');
  await expect(page.getByTestId('pose-results')).toHaveCount(0);

  // Reopening is instant: both analyses come from the on-device cache.
  await page.getByTestId('compare-close').click();
  await page.getByTestId('compare-toggle').click();
  await expect(page.getByTestId('pose-insufficient')).toBeVisible({ timeout: 5_000 });
});
