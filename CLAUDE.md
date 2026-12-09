# Two-Eight — working notes for agents

Two-Eight is a local-first personal choreography studio (web app / PWA). Slogan: "Make every move yours."
Read `docs/HANDOFF.md` and `docs/IMPLEMENTATION_STATUS.md` first when resuming; they say what is done,
what is verified and what is not.

## Commands

```bash
pnpm install          # also needed once before anything else
pnpm assets           # copies MediaPipe WASM into public/ and downloads pose models (SHA-256 pinned)
pnpm dev              # http://localhost:3000
pnpm typecheck        # tsc --noEmit (strict + noUncheckedIndexedAccess)
pnpm lint             # eslint .
pnpm test             # vitest (node env, fake-indexeddb)
pnpm test:media       # builds synthetic test clips with ffmpeg into e2e/.media (git-ignored)
pnpm e2e              # Playwright, Chromium only (the only browser installed here). Do NOT run `playwright install`.
pnpm build
```

## Non-negotiable product rules

- Core learning (import, play, loop, slow down, sections, counts, history) must work with no AI, no network, no account.
- Never show invented data. No hard-coded scores, no placeholder stats, no artist/difficulty guesses. If something
  cannot be measured, the UI says so ("Insufficient confidence", "Pose not visible", "Analysis unavailable"...).
- A control that does nothing must not exist. Features are gated on *capabilities* (see below), not on source kind or UA.
- Personal videos never leave the device unless the user turned on cloud sync and picked that video.
- YouTube: official IFrame Player API only. No downloading, no frame extraction, no player modification, no ad blocking.
  YouTube sources report `frameAccess: false`, so pose/waveform/mirror features are disabled there with an explanation.
- No secrets in the client bundle or in git. `YOUTUBE_API_KEY` is server-only; `SUPABASE_SERVICE_ROLE_KEY` is never used by the app.
- Do not weaken or delete tests to make them pass. Report what was not tested as not tested.
- The repository is public: no personal details in code, docs or commits.

## Stack

Next.js 16 (App Router) · React 19 · TypeScript strict · Tailwind CSS 4 (CSS-first, tokens in `src/app/globals.css`) ·
Zustand · `idb` · Radix (`radix-ui` unified package) · lucide-react · MediaPipe Tasks Vision (self-hosted) ·
Vitest · Playwright. TypeScript is pinned to 5.9, Playwright to the version matching the preinstalled Chromium.

## Layout

```
src/app/                 routes (thin): /, /library, /import, /studio?id=, /progress, /settings, /api/youtube/search
src/features/<screen>/   screen components (client)
src/components/ui/       primitives: Button, LinkButton, IconButton, Modal, Sheet, Confirm, Slider, SwitchRow,
                         Segmented, Field, TextInput, TextArea, Select, Menu, Tag, ProgressBar, SectionHeading, Notice, toast
src/components/shell/    AppShell (nav rail + bottom tabs), Page frame, logo
src/engines/             framework-free engines, each testable in node:
  video-source/          VideoSource interface + HtmlVideoSource (local/recording/cloud) + YouTubeSource, probe, URL parsing
  playback/              PlaybackController (A-B loop, repeat, rest, count-in), loop math, Metronome
  counts/                eight-count grid (tempo map), tap tempo, grid from detected beats
  practice/              plans (progressive speed, chain, breakdown), PracticeTracker, insights (totals, review suggestions)
  audio/                 waveform peaks, BPM / beat / downbeat-candidate analysis (worker)
  pose/                  MediaPipe pose wrapper, pose sequence types
  comparison/            pose normalisation, lag estimation, DTW, evidence-based feedback
  motion/                motion intensity, key poses, transitions, segmentation
  recording/             MediaRecorder lifecycle
  storage/               IndexedDB (db.ts), blobs in OPFS or IDB (blob-store.ts), library operations, backup/restore, validation
  sync/                  optional Supabase sync (off unless env vars are set)
  capabilities/          feature detection + performance profile
src/stores/              zustand stores (settings in localStorage)
src/hooks/               useLiveQuery (IndexedDB read that re-runs on change), useOnline, useMediaQuery, useCapabilities, useNow
src/i18n/                dictionaries; one namespace file per screen under dict/
src/lib/                 types.ts (domain model), format.ts, util.ts
supabase/                SQL migration + RLS tests (run against local Postgres)
e2e/                     Playwright specs
```

## Conventions

- **i18n**: no user-visible string literals in components. Add keys to `src/i18n/dict/<namespace>.ts` (`en` is the
  source of truth, `const ko: typeof en`), read with `const t = useT()` → `t.namespace.key`. Interpolate with
  `fmt(t.x.y, { n })`. Outside React use `getT()`. Korean must read like natural Korean (해요체), not translated English.
  Dates, numbers, durations, bytes: `src/lib/format.ts` with `useLang()`.
- **Design**: dark default, light supported (`data-theme`). Use the semantic Tailwind colours only: `bg-canvas`, `bg-stage`,
  `bg-surface`, `bg-surface-2`, `border-line`, `border-line-strong`, `text-ink`, `text-ink-2`, `text-ink-3`, `bg-accent`,
  `text-accent-ink`, `text-accent-text`, `bg-accent-soft`, `text-success|warning|danger`, `bg-danger-soft`. No raw hex in components.
  Acid Lime (`accent`) is reserved for meaning: primary action, active count, loop region, "you are here". Never decoration.
  Small radii (`rounded-sm|md|lg`, max 6px), hairline borders and dividers instead of card stacks, no gradients, no glass,
  no decorative icons, no emoji. Numbers use `tnum`; timecodes use `timecode`. Video is the visual protagonist.
- **Touch**: interactive targets at least 44px on touch (`hit-44` helper for small visuals). Works from 320px wide.
- **A11y**: every icon-only control has a label (`IconButton label=`), state is never colour-only, visible focus,
  `prefers-reduced-motion` respected (global CSS already neutralises animation), dialogs via the `Modal`/`Sheet`/`Confirm` primitives.
- **Data**: read with `useLiveQuery(() => listRecords('projects'), [], ['projects'])`; write through
  `src/engines/storage/library.ts` (it cascades deletes, bumps timestamps, emits change events). Every synced record has
  `createdAt/updatedAt/deletedAt` (soft delete tombstones). Never write to IndexedDB directly from components.
- **Engines** have no React imports and take their clocks/schedulers as parameters so tests are deterministic.
- **Errors**: surface them with `Notice` or `toast.error(...)` in plain language plus a next step; technical detail goes
  behind a "Details" disclosure. Never swallow an error silently in a user flow.
- Links that look like buttons use `LinkButton` (never a `<button>` inside an `<a>`).
- Routes use query strings (`/studio?id=...`), not dynamic segments, so one prerendered shell works offline.

## Git

Develop on `claude/wizardly-goldberg-cew9yg`. Do not push elsewhere without the owner's permission.
