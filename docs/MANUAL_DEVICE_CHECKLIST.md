# Manual device checklist

Automated tests here run only in headless Chromium on Linux. These checks need real devices
(target: MacBook Air M1, iPhone 12, iPad Air 4). Record results in `docs/COMPATIBILITY_MATRIX.md`.

For each device/browser:

1. Open the site, install it (Add to Home Screen / install icon), open it standalone.
2. Import a phone video (portrait, HEVC on iPhone) and a 1080p MP4 from Files.
3. Studio: play/pause, scrub on the timeline with a finger, A/B, loop wraps without an audible hitch.
4. Speed 0.5× and 0.75×: pitch preserved (listen), video stays in sync.
5. Counts: Detect on a K-pop practice video; check the "1" by ear; tap tempo works with fingers.
6. Metronome clicks stay on the beat at 0.75× for one minute; count-in before each pass.
7. Mirror, zoom + drag to pan, rotate 90°.
8. Speed ladder runs through all steps; Finish saves; Progress shows the session.
9. Screen stays on while playing (wake lock); lock-screen/AirPods play/pause control the video.
10. Rotate the device mid-practice: the player keeps position and loop.
11. Airplane mode: reopen the app; library, studio with a local video, progress work.
12. Camera: permission prompt, front/back switch, record 30 s with the reference playing, save, compare.
13. Background the app while recording: the take is kept and the app says why it stopped.
14. Backup: export, erase everything, restore; videos relink as described.
15. YouTube link: plays inline, loop/speed work; mirror/waveform/pose explain why they are off.
16. VoiceOver/TalkBack: every control in the studio has a name; focus order makes sense.
17. Text size at 200 %: nothing overlaps or is cut off at 320 px wide.
