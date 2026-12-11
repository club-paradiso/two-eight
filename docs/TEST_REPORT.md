# Test report

What was run, where, and what it showed. Anything not listed here was not tested.
Environment for every run below: Linux container, 4 vCPU (Intel Xeon 2.1 GHz), headless Chromium 158
(Playwright 1.63). No real phone, tablet, Safari, Firefox or Samsung Internet was available.

## Automated checks

| Check | Command | Result |
| --- | --- | --- |
| Types | `pnpm typecheck` | passes (strict, noUncheckedIndexedAccess) |
| Lint | `pnpm lint` | passes |
| Unit tests | `pnpm test` | 1103 passed in 60 files (node env, fake IndexedDB) |
| Production build | `pnpm build` | passes; 13 routes, the app routes prerendered as static pages; `/dev/*` routes return 404 in production |
| E2E | `pnpm e2e` | 9 of 9 passed on a production build (desktop + Pixel 7 profile) |
| Static Pages build | `PAGES_BASE_PATH=/two-eight pnpm build:pages` | passes; same 9 E2E specs pass against it under `/two-eight/` via `scripts/serve-pages.mjs` (a local imitation of Pages) |

### What the E2E specs cover

- **journey** (desktop 1440×900 and Pixel 7): import a local video, play/pause, A-B loop set from the keyboard
  wraps and counts passes, 0.5×, detect counts from the music and check the count at 2.6 s, save the loop as a
  section, run the speed ladder, finish with a rating, progress shows the real session, library lists the
  project, section and counts survive a reload. Settings, backup/restore and manual BPM entry are not in E2E
  (backup/restore has unit tests; manual BPM was checked by hand).
  Also: a non-video file is refused with a plain message; `/studio` without an id explains itself.
- **camera**: Chromium's synthetic camera. Turn the camera on (explanation first unless access was already
  granted), record ~2.5 s while the reference plays, review the real take, save it as a practice video,
  open compare, check one transport drives both videos and pause stops both.
- **practice**: "Full run" starts from 0:00 at 1.0× even when the video was elsewhere at 0.5×, shows one pass,
  and ends paused with the plan marked done.
- **camera, movement analysis**: analysis runs only when asked, can be cancelled, and with the fake camera
  (no person in the take) reports "pose not visible" instead of a result.
- **voice**: a stand-in recogniser replaces the Web Speech API (headless Chromium has no working speech
  service). Consent dialog, cancel keeps it off, allow starts listening in the app language, "slower" sets
  0.9×, a long sentence is ignored, "loop" without A-B is refused with a message, play/stop drive the video,
  stop listening aborts the recogniser, consent is remembered. **Real speech recognition was not tested.**

## Checks done by hand in Chromium (scripted, screenshots reviewed)

- Beat detection on the synthetic 120 BPM clip: best tempo 120 BPM, first downbeat 0:00.50 (ground truth);
  the count strip shows 4 at 2.42 s, matching the count burned into the video.
- Offline (production build, service worker, `context.setOffline(true)`): /library, /progress, /settings and
  /studio load from the cache and a stored local video plays.
- Theme follows the system setting when set to "System" (dark → light → dark).
- Metronome after a reload with clicks on: no AudioContext before the first gesture, `running` after one click.
- Cloud sync screens without a Supabase configuration (en/ko, phone/desktop): say sync is not set up, every
  local feature still works, deleting a video explains its cloud copy cannot be removed from here.

## Performance (production build, measured 2026-12-10)

Page loads, phone viewport 390×844, service worker blocked (first visit, no cache), served from localhost
(no network latency). "4× slow" is Chrome DevTools CPU throttling, a rough stand-in for a mid-range phone,
not a measurement on one.

| Route | JS transferred | DOMContentLoaded 1× / 4× | LCP 1× / 4× |
| --- | --- | --- | --- |
| `/` | 321 KB (997 KB decoded) | 43 / 76 ms | 296 / 808 ms |
| `/library` | 321 KB | 73 / 126 ms | 204 / 880 ms |
| `/import` | 321 KB | 28 / 91 ms | 196 / 732 ms |
| `/studio` | 338 KB (1055 KB decoded) | 31 / 94 ms | 184 / 588 ms |
| `/progress` | 321 KB | 72 / 163 ms | 204 / 796 ms |
| `/settings` | 269–321 KB | 32 / 203 ms | 320 / 1816 ms |

Studio, desktop viewport:

| Measurement | 1× | 4× slow |
| --- | --- | --- |
| Import 16 s clip → video ready in the studio | 677 ms | 1704 ms |
| Reopen studio (stored video) → video ready | 276 ms | 744 ms |
| Open studio → beat analysis shown, 16 s clip | 1978 ms | not measured |
| Open studio → beat analysis shown, 3 min clip | 2970 ms | 3702 ms |

Beat analysis runs in a worker; CPU throttling may not fully apply to workers, so the 4× analysis number
is likely optimistic. Pose analysis speed is reported by the pose work (see `IMPLEMENTATION_STATUS.md`);
it was not re-measured on a production build.

Observations: every route ships about the same ~320 KB of JavaScript. On `/library` the largest pieces are
React DOM (~73 KB compressed), the Next.js runtime (~47 KB) and the shared UI chunk with Radix, icons and
`idb` (~89 KB). supabase-js (~65 KB) is a separate chunk that is not loaded unless cloud sync connects.
`/settings` is the slowest page under throttling.

## Static GitHub Pages build (checked locally, Chromium)

- Built output has no doubled base path in the manifest, icon links, or CSS/JS URLs; pose models and WASM are in the artifact.
- The service worker registers with scope `/two-eight/`, precaches the 6 routes, and library, settings and home open offline.
- Pose comparison runs under the sub-path (the camera E2E loads the model from `/two-eight/models/`).
- No 4xx responses while browsing online.

## Not tested

- The live site on github.io: the workflow has not run yet; the checks above use a local server that imitates Pages.

- Any real device: iPhone 12, iPad Air 4, MacBook Air M1, Android phones (see `MANUAL_DEVICE_CHECKLIST.md`).
- Safari / WebKit, Firefox, Samsung Internet (Playwright here has Chromium only).
- YouTube playback end to end (needs network access to YouTube and, for search, an API key).
- Supabase sync against a real project (unit tests use an in-memory fake backend).
- Real speech recognition; real camera hardware; pose accuracy on real dance video.
- Lighthouse / Core Web Vitals in the field.
