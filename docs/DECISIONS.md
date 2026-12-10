# Decisions

Short records of choices that are not obvious from the code.

1. **Local-first, no account.** Core learning (import, play, loop, speed, sections, counts, history) works
   offline with no server. Sync is an optional add-on (Supabase), off unless env vars are set and the user
   opts in per video.
2. **Capabilities, not source kinds or UA.** Each source reports what it allows. Prevents YouTube from
   offering mirror/pose, and lets future sources plug in.
3. **YouTube through the official IFrame Player API only.** No download, frame grab, ad blocking or player
   modification. Consequence: no waveform, pose, mirror or frame stepping for YouTube; the UI says why.
   Only YouTube's own rate list is offered.
4. **Query-string routes** (`/studio?id=`) so the prerendered shell can be cached and opened offline.
5. **OPFS for video bytes, IndexedDB fallback.** OPFS handles large files without structured-clone copies.
6. **Tempo grid as the single count model.** Manual entry, tap tempo and detection all produce the same
   segments; corrections (½×, 2×, nudge, "this is 1", relabel) are pure functions with tests.
7. **Detection offers choices instead of a verdict.** Tempo candidates (incl. half/double) and downbeat
   candidates ordered by accent strength, with "listen from here". Clarity (high/medium/low) is shown from
   the measured confidence; low clarity shows a warning. Nothing is applied without the user's confirmation.
8. **Pose thresholds 0.8.** MediaPipe's default 0.5 produced a confident "person" on a large digit in a
   synthetic clip. 0.8 removed it while keeping 100 % on a real person. Lower it if real dancers drop out.
9. **Block MediaPipe telemetry.** tasks-vision 1.3.0 POSTs usage stats to a Google endpoint. The pose engine
   refuses it (worker: every cross-origin request; main thread: that host via a fetch wrapper). Global side
   effect on `window.fetch` is accepted and documented.
10. **Recording crash journal** in its own IndexedDB database (`two-eight-recording-journal`): chunks survive
    a tab kill and are offered for recovery. Not part of backups or sync; cleared by "Erase everything".
11. **Service worker generated per build** (`scripts/build-sw.mjs`) so each deploy ships a byte-different
    worker; updates are offered with a toast, never forced mid-practice.
12. **One studio tree for all widths** after a bug where switching layouts remounted the stage and reset the
    player.
13. **Honest numbers.** No scores where a measurement is impossible; states like "Insufficient confidence",
    "Pose not visible", "Analysis unavailable" are first-class results of the engines.
14. **Pinned toolchain**: TypeScript 5.9, Playwright 1.63 (matches the preinstalled Chromium here).
