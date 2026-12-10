import { clientKey, createRateLimiter, fetchOEmbed } from '@/server/youtube';

const limiter = createRateLimiter(60, 60_000);

/** GET /api/youtube/oembed?v=<videoId> → { title, channel } or 404. Public oEmbed; no API key. */
export async function GET(request: Request) {
  const videoId = new URL(request.url).searchParams.get('v') ?? '';
  const headers = { 'Cache-Control': 'private, max-age=3600' };
  if (!limiter(clientKey(request.headers))) return Response.json({ error: 'rate-limited' }, { status: 429, headers });
  const info = await fetchOEmbed(videoId, fetch);
  if (!info) return Response.json({ error: 'not-found' }, { status: 404, headers });
  return Response.json(info, { headers });
}
