# Two-Eight

**Your personal choreography studio.** *Make every move yours.*

Two-Eight helps you learn choreography from a video: loop a few seconds, slow it down, see which of the
eight counts you are on, drill a part with a speed ladder or a chain, record yourself next to the
reference, and keep an honest record of your practice. It runs in the browser as an installable app,
works offline, and needs no account. Your videos stay on your device.

## Quick start

```bash
pnpm install
pnpm assets        # MediaPipe runtime + pose models into public/ (SHA-256 pinned)
pnpm dev           # http://localhost:3000
```

No environment variables are needed. Optional features (YouTube in-app search, cloud sync) are described
in `.env.example`.

## What it does

- **Import** your own videos (MP4, MOV, WebM…; portrait, silent and 4K are fine), stored on the device.
  Or paste a **YouTube** link, which is played through YouTube's official embedded player.
- **Studio**: A–B loop with pass counter, rest and count-in · 0.25–2.0× with pitch kept · frame steps ·
  mirror, zoom, rotate · keyboard shortcuts (press `?`) · screen kept awake · media keys.
- **Counts**: tap the tempo, type it, or detect it from the music on the device; pick which beat is "1";
  fix drift with simple corrections. A 2×8 strip shows the count; optional clicks and spoken count-in.
- **Practice plans**: speed ladder (0.5× → 0.75× → 0.9× → 1.0×), chain (A → B → A+B → C …), breakdown
  by blocks of counts.
- **Sections, marks, timeline** with waveform and the count grid.
- **Progress** from real sessions only: time, passes, speeds, sections, goals, review suggestions.
- **Camera & recording**: practise next to the reference, record, compare side by side or as a ghost.
- **Backup / restore** to a file; optional Supabase sync you switch on yourself.

What it does **not** do: download from YouTube, show invented scores, upload your videos by default,
or require a paid AI service.

## Scripts

| Command | |
|---|---|
| `pnpm dev` / `pnpm build` / `pnpm start` | develop / production build (+ service worker) / serve |
| `pnpm lint` · `pnpm typecheck` · `pnpm test` | ESLint · TypeScript strict · Vitest |
| `pnpm test:media` | generate synthetic test clips with ffmpeg into `e2e/.media` |
| `pnpm e2e` | Playwright (Chromium) against a production build |
| `pnpm doctor` | lint + typecheck + test + build |
| `pnpm build:pages` · `pnpm serve:pages` | static GitHub Pages build into `out/` (set `PAGES_BASE_PATH=/two-eight`) · serve it like Pages does |

## Docs

- `docs/HANDOFF.md`: start here to continue the work
- `docs/IMPLEMENTATION_STATUS.md`: what is implemented, verified, unverified or blocked
- `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/PRODUCT_SPEC.md`
- `docs/TEST_REPORT.md`, `docs/COMPATIBILITY_MATRIX.md`, `docs/MANUAL_DEVICE_CHECKLIST.md`
- `docs/DEPLOY.md`, `docs/YOUTUBE_API.md`, `docs/SUPABASE_SETUP.md`, `docs/TROUBLESHOOTING.md`

## Privacy

Everything is processed on the device: audio analysis, beat detection and pose estimation (MediaPipe,
self-hosted). The app makes no network requests except YouTube (when you use a YouTube video), the
optional YouTube search, and Supabase if you turned sync on. MediaPipe's built-in usage telemetry is blocked.

## Licences

Third-party parts are listed in Settings → About (MediaPipe Tasks Vision and pose models: Apache-2.0;
Pretendard and JetBrains Mono: SIL OFL 1.1; Lucide: ISC; Radix UI: MIT).
