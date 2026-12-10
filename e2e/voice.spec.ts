import { expect, test, type Page } from '@playwright/test';
import { importAndOpen, openApp } from './support/app';

/**
 * Headless Chromium has no working speech service, so a stand-in recogniser replaces the Web Speech
 * API and `__say(text)` delivers a final result. What is tested is everything on our side: consent,
 * start/stop, language, command parsing and the transport actions.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const rec = { started: 0, aborted: 0, lang: '', inst: null as null | { onresult: (e: unknown) => void } };
    w.__rec = rec;
    class FakeRecognition {
      lang = '';
      onresult: ((e: unknown) => void) | null = null;
      constructor() {
        rec.inst = this as never;
      }
      start() {
        rec.started += 1;
        rec.lang = this.lang;
      }
      stop() {}
      abort() {
        rec.aborted += 1;
      }
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
    w.__say = (text: string) => {
      const result = Object.assign([{ transcript: text }], { isFinal: true });
      rec.inst!.onresult({ resultIndex: 0, results: [result] });
    };
  });
});

const say = (page: Page, text: string) =>
  page.evaluate((t) => (window as unknown as { __say: (t: string) => void }).__say(t), text);
const rec = (page: Page) =>
  page.evaluate(() => (window as unknown as { __rec: { started: number; aborted: number; lang: string } }).__rec);

test('voice commands: consent first, then commands drive the player', async ({ page }) => {
  await openApp(page, '/');
  await importAndOpen(page, 'count-120.mp4');
  const toggle = page.getByTestId('voice-toggle');

  // Nothing listens before consent; cancelling keeps it off.
  await toggle.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  expect((await rec(page)).started).toBe(0);

  await toggle.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Allow and listen' }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(await rec(page)).toMatchObject({ started: 1, lang: 'en-US' });

  await say(page, 'slower');
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!.playbackRate)).toBe(0.9);

  // Conversation is not a command.
  await say(page, 'what should we have for dinner tonight');
  await say(page, 'loop');
  await expect(page.getByText('There is no loop to turn on yet. Set A and B first.')).toBeVisible();

  await say(page, 'play');
  await expect.poll(() => page.evaluate(() => !document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!.paused)).toBe(true);
  await say(page, 'stop');
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="stage"] video')!.paused)).toBe(true);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect((await rec(page)).aborted).toBe(1);

  // Consent is remembered: no dialog the second time.
  await toggle.click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect((await rec(page)).started).toBe(2);
});
