# Product spec — Two-Eight

*Your personal choreography studio. Make every move yours.*

## Who and why

People learning choreography from a video (K-pop covers, dance classes, routines) on their own:
they need to loop a few seconds, slow it down, know which count they are on, and see progress,
without accounts, uploads or subscriptions. The phone or laptop they already own must be enough.

## Principles

Video first · practice first, AI second · local-first and offline · progressive enhancement by
capability · privacy by default · honest, evidence-based feedback (never invented scores) ·
WCAG 2.2 AA · Korean and English at equal quality.

## Screens

| Screen | Purpose |
|---|---|
| Home `/` | Continue where you left off, review suggestions from real records, import |
| Library `/library` | Projects with search, filters, collections, favourites, duplicate, delete |
| Import `/import` | Local files (drag/drop, multi-file, validation, storage check) and YouTube links/search |
| Studio `/studio?id=` | Player, counts, timeline, sections, practice plans, view, camera, recording, compare |
| Progress `/progress` | Totals, goals, daily chart, speed breakdown, per-project and per-section history |
| Settings `/settings` | Appearance, goals, practice defaults, camera, analysis profile, storage, backup, cloud sync, privacy, about |

## Studio features

- **Player**: play/pause, ±1 s/±5 s, previous/next count, frame step with honest precision label,
  0.25–2.0× (YouTube: its own rate list), pitch preservation, volume, full screen, wake lock, media keys.
- **A–B loop**: set by keys, buttons or timeline drag; edge handles; passes counter; repeat 1–10/∞;
  rest between passes; count-in clicks before each pass.
- **Counts (Two-Eight)**: 2×8 count strip, active count highlighted; tempo grid from manual entry,
  tap tempo (≥4 taps, steadiness shown) or on-device detection (tempo candidates incl. half/double,
  downbeat candidates by accent strength, clarity rating, tempo changes). Corrections: set BPM,
  ½×/2×, "make this moment 1", nudge by 10 ms or one frame, relabel ±1, lead-in counts.
  Metronome clicks at the playback rate; optional spoken count-in (approximate timing, labelled).
- **Timeline**: waveform, count grid lines (eights emphasised), sections lane, marks, loop overlay,
  zoom/fit/follow, snap to counts, touch scrub, keyboard slider semantics.
- **Sections**: save loop as section, name/type/speed/confidence/learned, suggested boundaries from
  the sound (labelled as guesses), marks.
- **Practice plans**: speed ladder (0.5×3 → 0.75×3 → 0.9×2 → 1.0×3, editable), chain
  (A → B → A+B → C → A+B+C, skip learned), breakdown (blocks of 2/4/8/16 counts), free loop.
- **View**: mirror, zoom + pan, rotate, fit/fill (disabled for YouTube with the reason).
- **Sessions**: active practice time, passes, rates, sections covered; finish with confidence 1–5 and a note.
- **Camera, recording, compare**: camera beside the reference, record while the reference plays,
  review, save as a practice video aligned to the reference, side-by-side and ghost overlay playback.
- **Pose analysis** (on-device MediaPipe, local videos only): reports visibility and confidence; when a
  measurement is impossible it says "Pose not visible", "Insufficient confidence", "Reference
  unavailable", "Camera angle mismatch" or "Analysis unavailable" instead of a score.

## Out of scope / not allowed

Downloading or frame-grabbing YouTube, ad blocking, uploading personal videos by default, paid AI
APIs, artist/difficulty guesses, invented statistics.

## Acceptance

See `docs/IMPLEMENTATION_STATUS.md` for the P0/P1/P2 list with the state of each item
(implemented / verified / not verified / blocked).
