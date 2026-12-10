import { expect, test } from '@playwright/test';
import { importAndOpen, openApp } from './support/app';

const video = '[data-testid="stage"] video';

test('full run: the whole video once at full speed from the start, then done', async ({ page }) => {
  await openApp(page, '/');
  await importAndOpen(page, 'count-120.mp4');
  await page.waitForFunction((sel) => (document.querySelector<HTMLVideoElement>(sel)?.readyState ?? 0) >= 2, video);
  // Start from somewhere else at another speed: the run must reset both.
  await page.evaluate((sel) => {
    const v = document.querySelector<HTMLVideoElement>(sel)!;
    v.currentTime = 7;
    v.playbackRate = 0.5;
  }, video);

  await page.getByRole('tab', { name: 'Practice' }).click();
  await page.getByRole('radio', { name: 'Full run' }).click();
  await expect(page.getByText('1 step ·')).toBeVisible();
  await page.getByTestId('plan-start').click();
  await expect(page.getByTestId('plan-running')).toContainText('pass 1 of 1');
  await expect
    .poll(() => page.evaluate((sel) => document.querySelector<HTMLVideoElement>(sel)!.currentTime, video))
    .toBeLessThan(3);
  expect(await page.evaluate((sel) => document.querySelector<HTMLVideoElement>(sel)!.playbackRate, video)).toBe(1);

  await expect(page.getByTestId('plan-done')).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate((sel) => document.querySelector<HTMLVideoElement>(sel)!.paused, video)).toBe(true);
});
