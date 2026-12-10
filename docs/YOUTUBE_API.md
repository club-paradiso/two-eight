# YouTube setup

Two-Eight plays YouTube videos with the **official IFrame Player API** (`youtube.com/iframe_api`) only.
It never downloads, extracts frames from, modifies or ad-blocks the YouTube player.

## What works without any key

- Pasting a link (watch, youtu.be, shorts, embed, `t=` start time). The title and channel are looked up
  with YouTube's public oEmbed endpoint through `/api/youtube/oembed` (no key).
- Playback, speed (YouTube's own list of rates), A-B loop, sections, counts (manual or tap), practice plans.
- Not available for YouTube, by design: waveform, beat detection, mirror/zoom/rotate, frame stepping,
  pose analysis. The UI explains this and suggests adding a mirrored upload or a local video.
- Search: without a key, the import screen builds a query (artist, song, "dance practice", "mirrored"...)
  and opens YouTube search in a new tab.

## Optional: in-app search (YouTube Data API v3)

1. In Google Cloud Console create a project, enable **YouTube Data API v3**, create an **API key**.
2. Restrict the key: *API restrictions* → YouTube Data API v3. Because the key is used server-side,
   use no browser referrer restriction; restrict by IP if your host has fixed egress IPs.
3. Set `YOUTUBE_API_KEY` in the server environment (e.g. Vercel → Project → Settings → Environment
   Variables). Never prefix it with `NEXT_PUBLIC_`.
4. Quota: a search costs 100 units; the default daily quota is 10,000 units (about 100 searches/day).
   The route caps results and returns a plain error when quota is exhausted.

The key is read only in `src/server/youtube.ts` / `src/app/api/youtube/search/route.ts` and never sent to
the browser.
