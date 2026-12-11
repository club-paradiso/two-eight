import { expect, test } from '@playwright/test';
import { BASE, importAndOpen, openApp, seekVideo, videoTime, waitForVideo } from './support/app';

/**
 * The core learning journey, with no network services, no AI service and no account.
 * count-120.mp4: 16 s, 120 BPM click track, first beat at 0.50 s, the current count burned into the picture.
 */
test('import → loop → counts → section → speed ladder → finish → progress → reload @phone', async ({ page }) => {
  // 1. Open the app.
  await openApp(page, '/');
  await expect(page.locator('main')).toBeVisible();

  // 2–3. Import a personal video; the studio opens with it.
  const studioUrl = await importAndOpen(page, 'count-120.mp4');
  await expect(page.getByTestId('studio')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('count-120');

  // 4–5. Play and pause.
  await page.getByTestId('play-toggle').click();
  await expect.poll(() => videoTime(page)).toBeGreaterThan(0.4);
  await page.getByTestId('play-toggle').click();
  const pausedAt = await videoTime(page);
  await page.waitForTimeout(400);
  expect(await videoTime(page)).toBeCloseTo(pausedAt, 2);

  // 6. Set an A–B loop with the keyboard: 2.0 s → 4.0 s.
  await seekVideo(page, 2);
  // Focus the page without touching the stage (a click on the video toggles play).
  await page.getByRole('heading', { level: 1 }).click();
  await page.keyboard.press('a');
  await seekVideo(page, 4);
  await page.keyboard.press('b');
  await expect(page.getByTestId('loop-toggle')).toHaveAttribute('aria-pressed', 'true');

  // 7. The loop wraps back to A and counts passes.
  await seekVideo(page, 3.6);
  await page.getByTestId('play-toggle').click();
  await expect(page.getByTestId('pass-count')).toContainText('1', { timeout: 5_000 });
  const t = await videoTime(page);
  expect(t).toBeGreaterThanOrEqual(1.95);
  expect(t).toBeLessThan(4.05);
  await page.getByTestId('play-toggle').click();

  // 8. Slow down to 0.5×.
  await page.getByTestId('speed-button').click();
  await page.getByRole('radio', { name: /^0\.5×$/ }).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => document.querySelector('video')?.playbackRate)).toBe(0.5);

  // 9–10. Detect counts from the music, on this device, and use them.
  await page.getByTestId('tab-counts').click();
  const result = page.getByTestId('detect-result');
  if (!(await result.isVisible().catch(() => false))) {
    const run = page.getByTestId('detect-run');
    if (await run.isVisible().catch(() => false)) await run.click();
  }
  await expect(result).toBeVisible({ timeout: 40_000 });
  await expect(result.getByRole('radio', { name: /^120 BPM/ })).toHaveAttribute('aria-checked', 'true');
  await expect(result.getByRole('radio').filter({ hasText: '0:00.50' }).first()).toBeVisible();
  await page.getByTestId('detect-apply').click();
  await expect(page.getByTestId('count-strip')).toBeVisible();
  // At 2.6 s the burned-in count is "5" (beats at 0.5, 1.0, … → 2.5 s is the 5th).
  await seekVideo(page, 2.6);
  await expect(page.getByTestId('count-strip')).toContainText('5');

  // 11. Save the loop as a section.
  await page.getByTestId('tab-sections').click();
  await page.getByTestId('save-loop-section').click();
  // Saving opens the section editor; close it without changes.
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByTestId('section-list')).toContainText('Part 1');

  // 12. Run the speed ladder on the loop: starts at 0.5× and advances passes.
  await page.getByTestId('tab-practice').click();
  await page.getByRole('radio', { name: 'Speed ladder' }).click();
  await page.getByTestId('plan-start').click();
  await expect(page.getByTestId('plan-running')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.querySelector('video')?.playbackRate)).toBe(0.5);
  await expect(page.getByTestId('plan-progress')).toContainText('pass 2 of 3', { timeout: 12_000 });
  await page.getByTestId('plan-stop').click();

  // 13. Finish the session with a rating.
  await page.getByTestId('finish').click();
  await page.getByRole('dialog').getByRole('radio', { name: '4' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('arms on 5');
  await page.getByTestId('finish-save').click();
  await expect(page.getByText('Practice saved.')).toBeVisible();

  // 14. Progress shows the real session (no invented numbers).
  await page.goto(`${BASE}/progress`);
  await expect(page.locator('main')).toContainText('count-120');

  // 15. The library lists the project.
  await page.goto(`${BASE}/library`);
  await expect(page.locator('main')).toContainText('count-120');

  // 16. Everything survives a reload: section and counts are still there.
  await page.goto(studioUrl);
  await waitForVideo(page);
  await expect(page.getByTestId('section-list')).toContainText('Part 1');
  await expect(page.getByTestId('count-strip')).not.toContainText('No counts yet');
});

test('rejects files that are not playable videos, with a reason', async ({ page }) => {
  await openApp(page, '/import');
  await page.setInputFiles('[data-testid="device-file-input"]', 'e2e/.media/not-a-video.txt');
  await expect(page.locator('main')).toContainText('This does not look like a video file.');
});

test('studio without a project id explains what to do @phone', async ({ page }) => {
  await openApp(page, '/studio');
  await expect(page.getByRole('heading', { name: 'No project selected' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to library' })).toBeVisible();
});
