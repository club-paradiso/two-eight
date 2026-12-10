# Architecture

Two-Eight is a static-first Next.js app (App Router) that does all of its real work in the browser.
The server side is two tiny route handlers for YouTube metadata/search. Everything else (playback,
counting, analysis, storage, practice history) runs on the device.

```
┌──────────────────────── Browser ────────────────────────┐
│ Screens (src/features/*)  React 19 client components     │
│   Home · Library · Import · Studio · Progress · Settings │
│        │ useLiveQuery (re-reads on change events)        │
│        ▼                                                 │
│ Engines (src/engines/*)  framework-free, node-testable   │
│   video-source ─► playback (PlaybackController, loop,    │
│                   metronome) ◄─ counts (tempo grid)      │
│   practice (plans, tracker, insights)                    │
│   audio (worker: waveform, BPM, beats, downbeats)        │
│   pose (MediaPipe in a worker) ─► motion, comparison     │
│   recording (camera, MediaRecorder, crash journal)       │
│   storage (IndexedDB records + OPFS/IDB blobs, backup)   │
│   sync (optional Supabase, off unless configured)        │
│   capabilities (feature detection, perf profile)         │
│        │                                                 │
│ Service worker (public/sw.js): offline shell + assets    │
└────────┼─────────────────────────────────────────────────┘
         │ only when the user acts:
         ├─ YouTube IFrame Player API (official embed)
         ├─ /api/youtube/oembed, /api/youtube/search (server, key stays server-side)
         └─ Supabase (only if env set AND the user turns sync on)
```

## Key ideas

- **VideoSource interface** (`engines/video-source/types.ts`). `HtmlVideoSource` (local files, recordings,
  cloud copies) and `YouTubeSource` (IFrame API) implement the same API and report **capabilities**
  (`frameAccess`, `audioAnalysis`, `visualTransform`, `rates`, `seekPrecision`...). The UI enables features
  from capabilities, never from source kind or user agent. YouTube reports `frameAccess:false`,
  `visualTransform:false`, so mirror, waveform and pose are disabled there with an explanation.
- **PlaybackController** wraps a source and owns A-B looping (pass counting, repeat count, rest, count-in),
  rate stepping and a per-frame tick. Clock and scheduler are injected, so loop behaviour is unit-tested.
  A `pass` listener may move or stop the loop: practice plans are built on that.
- **Tempo grid** (`engines/counts/grid.ts`): segments of constant BPM plus count offset and lead-in.
  Every count/eight label is computed from the grid, so manual, tapped and detected tempos share one model.
- **Audio analysis** runs in a module worker on PCM decoded by `AudioContext.decodeAudioData`. Results are
  cached per source in IndexedDB (`analyses` store, versioned).
- **Storage**: records (projects, sources, sections, beat grids, bookmarks, keyframes, sessions,
  collections) in IndexedDB with `createdAt/updatedAt/deletedAt` tombstones for sync; video bytes in OPFS
  (fallback: IndexedDB blobs). All writes go through `engines/storage/library.ts`, which emits change
  events over BroadcastChannel so every open tab re-reads.
- **Pose**: MediaPipe Pose Landmarker (self-hosted WASM + models, SHA-256 pinned) in a worker with
  CPU/GPU fallback. MediaPipe's usage telemetry request is blocked (worker: all other origins; main
  thread: that one host) and CSP would block it as well.
- **Studio layout**: a single component tree for all widths. The stage must never remount, because that
  recreates the player and loses loop state.

## Routes

`/`, `/library`, `/import`, `/studio?id=&source=&section=`, `/progress`, `/settings` are prerendered
shells; data comes from IndexedDB. Query strings instead of dynamic segments let one cached shell
work offline. `/dev/*` check pages return 404 in production.

## Security headers

`next.config.ts` sets a strict CSP in production (self + YouTube embed + optional Supabase origin),
`Permissions-Policy` (camera/mic self only), `X-Frame-Options: DENY`, `nosniff`.
