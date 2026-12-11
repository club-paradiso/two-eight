# Handoff

Read this, then `IMPLEMENTATION_STATUS.md`, then `TEST_REPORT.md`. Conventions are in `CLAUDE.md`.

## Where things are

- The work lives on branch `claude/wizardly-goldberg-cew9yg`, in draft pull request #1 into `main`.
  `main` was created at the first (foundation) commit so the pull request shows the rest of the work.
- A GitHub Pages workflow (`.github/workflows/pages.yml`) was added on request. It has not run on GitHub yet:
  it needs Settings → Pages → Source = "GitHub Actions" and the workflow on `main` (see `docs/DEPLOY.md`).
  Nothing else is deployed; a server deploy (Vercel/Node) still needs the owner's approval.
- Generated, git-ignored files: `public/sw.js` (built by `pnpm build`), `public/mediapipe/*` and
  `public/models/*` (fetched by `pnpm assets`, SHA-256 pinned), `e2e/.media/*` (built by `pnpm test:media`).

## How to check that it still works

```bash
pnpm install
```

```bash
pnpm assets
```

```bash
pnpm typecheck && pnpm lint && pnpm test
```

```bash
pnpm test:media && pnpm e2e
```

`pnpm e2e` builds and serves a production build on port 3200. To run it against a dev server you already
have on port 3000, set `E2E_PORT=3000`.

## Open work, in priority order

1. **Pose comparison on real dancing**: the panel works end to end, but only synthetic input was available.
   Record a real take against a real dance video and check that findings match what a teacher would say.
   The pose cache keeps one analysis per source, so comparing a different part of the same reference
   re-analyses it.
2. **Real-device pass** with `MANUAL_DEVICE_CHECKLIST.md` on iPhone (Safari), iPad, a Mac and an Android
   phone. Safari is the biggest unknown: MediaRecorder formats, OPFS, Web Speech, wake lock and fullscreen
   all differ there. Update `COMPATIBILITY_MATRIX.md` with what was actually seen.
3. **Cloud video playback** is wired (`use-player.ts` → `CloudSyncController.playbackUrl`) but was never
   run against a real bucket: check streaming, seeking and link expiry with a Supabase project.
4. **YouTube end to end** with network access: link import, IFrame playback, loop and speed.
5. **Supabase against a real project**: apply `supabase/` migrations, run the RLS tests, sign in with the
   emailed code, sync two browsers. See `SUPABASE_SETUP.md`.
6. Bundle size: every route ships about 320 KB of JavaScript, mostly React and Next.js runtime (see `TEST_REPORT.md`). `/settings` is the slowest page on a throttled CPU.
7. Not implemented: a "Quick" practice mode; motion breakdown and key poses in the UI.

## Things that bite

- Next.js 16 with Turbopack: a production build refuses a `node_modules` that is a symlink outside the
  project. Use a real install (`pnpm install --offline` is fast from the store).
- `listByIndex` only exists for stores that have that index (types enforce it). Beat grids are keyed by
  source id: use `getRecord('beatGrids', sourceId)`.
- The studio layout must stay a single tree: if the stage remounts, the player restarts.
- Browsers start audio only after a gesture; the studio unlocks the metronome on the first tap or key.
- `--use-fake-ui-for-media-stream` grants the camera at once, so the camera explanation is skipped in E2E;
  the spec handles both paths.
- Headless Chromium has no speech service: `e2e/voice.spec.ts` uses a stand-in recogniser.
