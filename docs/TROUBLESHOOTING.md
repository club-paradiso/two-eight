# Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| "This browser can't play this video" | Codec not supported (HEVC/H.265 on Chrome/Firefox on many PCs) | Play it in Safari, or export as H.264 ("Most Compatible" on iPhone) |
| "The video file seems damaged" | Truncated or corrupt file | Import the original again |
| Video missing after clearing site data | The browser deleted the stored copy | Studio shows "Choose the file again": pick the same file to relink |
| No waveform / Detect disabled | YouTube source, silent file, or file too large for this device | Use a local copy; set counts by tapping or typing the tempo |
| Counts drift late in the song | Tempo changes or wrong detected tempo | Counts tab: pick another tempo candidate, use "Make this moment 1" near the drift, or nudge |
| No click sound | Audio is locked until a tap, or Web Audio unavailable | Tap play once; check the device is not muted (iOS ring switch mutes Web Audio) |
| Spoken count late | Device speech engines have latency | Use clicks for timing; spoken count is labelled approximate |
| Camera "permission denied" | Blocked for this site | Browser site settings → allow camera, then reload |
| Camera "in use" | Another app or tab uses it | Close it and try again |
| Pose: "Analysis unavailable" | Models not shipped (build could not download) or no WebGL | Run `pnpm assets` and rebuild; on the device, check Settings → Analysis |
| Storage almost full | Large videos | Settings → Storage: remove unused videos; export a backup first |
| Update toast appears | A new version was deployed | Tap Reload when you're not mid-practice |
| YouTube "can only be played on YouTube" | The owner disabled embedding | Open on YouTube or use another upload |
