# Implementation status

States used here:

- **Verified**: implemented and checked by automated tests and/or by driving it in Chromium (see `TEST_REPORT.md`).
- **Implemented**: code exists and has unit tests, but the user-facing flow was not driven end to end.
- **Unverified**: implemented, but needs something this environment does not have (a real device, a browser
  other than Chromium, a network service, credentials).
- **Not implemented**: absent. The UI does not show a control for it.

Chromium is the only browser that was available. Nothing below is verified on Safari, Firefox, Samsung
Internet or a real phone or tablet; see `COMPATIBILITY_MATRIX.md`.

## P0: core learning (no AI, no network, no account)

| Feature | State | Notes |
| --- | --- | --- |
| Import a personal video (file picker, drag and drop) | Verified | Probe refuses non-video and undecodable files with a plain reason (E2E). |
| Library (projects, sources, search/sort, favourite, duplicate, delete) | Verified (Chromium) | Unit tests on library operations; E2E checks the project is listed. |
| Player: play/pause, seek, ±5 s, frame step, 0.25–2.0×, pitch preserved | Verified (Chromium) | Frame step length is measured from playback; before that it says so (1/30 s). |
| A-B loop, repeat count, rest between passes, count-in | Verified | Controller has 23 unit tests; E2E checks wrap and pass count. |
| Mirror, zoom, pan (drag), rotate, fit, keep screen awake | Verified (Chromium) | Scripted check of each transform, drag does not toggle play, view kept per video after leaving the studio. A change made less than 0.6 s before reloading or closing the tab can be lost. Disabled with an explanation for YouTube (no frame access). |
| Fullscreen, media keys (Media Session) | Implemented | Not driven in a test; media keys not tested with hardware keys. |
| Keyboard shortcuts | Verified (Chromium) | Help dialog lists them; only shown with a fine pointer. |
| Timeline: waveform, beat grid, sections, marks, zoom, follow playhead | Verified (Chromium) | |
| Eight-count grid: detect BPM and downbeat on device, choose candidates, tempo changes | Verified | 120 BPM clip: 120 BPM, first downbeat 0.50 s (ground truth). Tempo-change junction fix has a failing-before test. |
| Manual counts: BPM entry, tap tempo, half/double, "make this moment 1", nudge, relabel | Verified (Chromium) | |
| Metronome clicks and spoken count (device voice) | Verified (clicks), Implemented (voice) | Metronome has 7 timing tests; audio unlock on first gesture checked. Spoken count timing is approximate and says so. |
| Sections: save loop as section, edit, suggested boundaries from the audio | Verified | Suggestions are labelled as guesses. |
| Practice plans: progressive speed (0.5×3 → 0.75×3 → 0.9×2 → 1.0×3), chain (A → B → A+B …), breakdown | Verified | E2E runs the ladder; plan builders unit-tested. |
| Practice history, finish with a rating, progress page, review suggestions | Verified | Progress shows only recorded sessions; no placeholder stats. |
| Storage: IndexedDB records, video bytes in OPFS (IDB fallback), persistent storage request | Verified (Chromium) | |
| Backup / restore / relink missing files | Implemented | Unit tests (validation, round trip); restore UI not driven in E2E. |
| Erase everything on this device | Implemented | Includes the recording crash journal. |
| PWA: install manifest, offline app shell, offline playback of stored videos | Verified (Chromium) | Service worker generated per build. iOS "Add to Home Screen" not tested. |
| Korean and English | Verified (screens reviewed in both) | Korean written as 해요체. |
| Light / dark / follow system | Verified (Chromium) | |

## P1: camera, comparison, hands-free, sync

| Feature | State | Notes |
| --- | --- | --- |
| Camera beside the reference (side by side, stacked, small window), mirrored preview | Verified (fake camera) | Explanation before the permission prompt. Real cameras not tested. |
| Record & review: record while the reference plays, review, save as a take, recover interrupted takes | Verified (fake camera) | E2E. Takes stay on the device. |
| Compare: take beside or over the reference (ghost), one transport, measured offset, nudge | Verified (fake camera) | Offset measured while recording; otherwise the UI says it is not measured. |
| Pose analysis (MediaPipe, on device, self-hosted model) | Verified (Chromium, CPU/SwiftShader) | Used by the comparison panel; model and sampling rate follow the performance profile. |
| Pose comparison feedback (timing vs. shape, honest "not visible / insufficient confidence" states) | Verified in Chromium on synthetic input | Runs only on request, on the device, with progress and cancel; cached. Shows timing and body-part findings with clickable time ranges, or the reason it cannot judge. No score number. E2E: fake camera (no person) reports "pose not visible". A person photo clip and an edited pose were used to check the findings. **Accuracy on real dancing is not verified** (no video of a moving person here). |
| Voice commands (Web Speech API) with consent | Verified with a stand-in recogniser | Real recognition not tested. Chromium sends audio to a cloud recogniser; the consent text says so. |
| Member focus | Implemented as a video role | A project can hold a "member focus" (fancam) video next to the main one. No automatic per-member tracking. |
| Cloud sync (Supabase): emailed sign-in code, sync of records, chosen videos uploaded, cloud copy deletion | Implemented | Unit-tested against an in-memory fake backend. Never run against a real Supabase project. Off unless the deployment sets the env vars. |
| Play a cloud-only video in the studio (signed URL) | Implemented | When the bytes are not on the device and the signed-in owner has a cloud copy, the studio streams it. Otherwise it says why (signed out, other account, unreachable) and offers to choose the file. Controller unit-tested; not driven in a browser (needs a Supabase project). Pose and waveform are off for streamed videos. |
| Static build for GitHub Pages (sub-path, offline worker, meta CSP) | Verified locally; not yet run on GitHub | `pnpm build:pages`; the E2E specs pass against it under `/two-eight/` on a local imitation of Pages. YouTube title lookup and in-app search are off there (no server). The workflow needs the repo admin to set Pages source to GitHub Actions. |
| YouTube: add by link, play through the official IFrame API, loop/speed via the API | Unverified | Needs network access to YouTube. Pose, waveform, mirror are disabled there with an explanation. |
| YouTube search (server route, `YOUTUBE_API_KEY` server-only) | Unverified | Needs a key. Without one, search falls back to opening the search on YouTube in a new tab; pasting a link still works. |
| Performance profiles Lite / Balanced / Advanced | Implemented | Auto-chosen from device capabilities or set in Settings. Lite skips automatic audio analysis; pose sampling has per-profile budgets. |

## P2

| Feature | State |
| --- | --- |
| "Full run" (performance) practice mode: the whole video or the chosen part once at full speed, no looping; recorded as a performance session | Verified (E2E `practice.spec.ts`) |
| "Quick" practice mode | Not implemented |
| Automatic motion breakdown / key poses in the UI | Not implemented in the UI (engine `src/engines/motion` exists with tests) |
| Native apps | Not planned; the PWA is the product |
