# Compatibility matrix

Legend: **Verified** = exercised in that browser by automated tests or scripted checks in this repo ·
**Expected** = relies only on APIs the browser documents as supported, not run here ·
**Untested** = not run, no claim · **N/A** = not offered there by design.

Only headless **Chromium 158 on Linux** is installed in the development environment. Every other
column is a claim about APIs, not a test result. Use `docs/MANUAL_DEVICE_CHECKLIST.md` on real devices
(target: MacBook Air M1, iPhone 12, iPad Air 4) and replace "Expected/Untested" with what you saw.

| Feature | Chromium (Linux, headless) | Chrome/Edge desktop | Safari macOS | iOS/iPadOS Safari | Android Chrome | Samsung Internet | Firefox |
|---|---|---|---|---|---|---|---|
| Import local MP4/WebM, store in OPFS/IDB | Verified | Expected | Expected | Expected (OPFS iOS 16.4+) | Expected | Expected | Expected |
| HEVC (iPhone) playback | Not supported (codec) | Depends on OS/hardware | Expected | Expected | Device-dependent | Device-dependent | Untested |
| Play, seek, A-B loop, pass counting | Verified (E2E) | Expected | Untested | Untested | Untested | Untested | Untested |
| Rates 0.25–2.0×, pitch preservation | Verified (rate) / pitch untested by ear | Expected | Expected | Expected | Expected | Expected | Expected |
| Frame step (measured with rVFC) | Verified | Expected | Expected (rVFC 15.4+) | Expected | Expected | Expected | Fallback 1/30 s (no rVFC) |
| Waveform + beat detection (worker) | Verified (120 BPM, beat 0.50 s) | Expected | Untested | Untested | Untested | Untested | Untested |
| Metronome / count-in (Web Audio) | Click timing unit-tested on a fake audio clock; not listened to | Expected | Expected | Expected (needs a tap; ring switch mutes) | Expected | Expected | Expected |
| Spoken count | Untested (headless voice) | Expected | Expected | Expected | Expected | Expected | Expected |
| Mirror / zoom / rotate / pan | Verified (scripted) | Expected | Expected | Expected | Expected | Expected | Expected |
| YouTube IFrame playback | Not run (no network to YouTube here) | Expected | Expected | Expected (inline) | Expected | Expected | Expected |
| Wake lock | Untested | Expected | Expected (16.4+) | Expected (16.4+) | Expected | Expected | Untested |
| Media session keys | Untested | Expected | Expected | Expected | Expected | Expected | Expected |
| Full screen | Untested | Expected | Expected | iPad: Expected; iPhone: video element only | Expected | Expected | Expected |
| Camera + MediaRecorder | Verified with fake device (MP4 avc1+opus) | Expected | Untested | Untested (MP4) | Untested | Untested | Untested (WebM) |
| Pose (MediaPipe, worker CPU) | Verified (SwiftShader, no real GPU) | Expected | Untested | Untested | Untested | Untested | Untested |
| Offline (service worker) | Verified (prod build) | Expected | Expected | Expected (installed PWA) | Expected | Expected | Expected |
| Voice commands (Web Speech) | Our side verified with a stand-in recogniser; real recognition untested | Expected (cloud recogniser) | Expected | Expected | Expected | Untested | N/A (no API) |
| Layout 320 px → desktop | Verified at 390×844 and 1440×900 | — | — | — | — | — | — |
