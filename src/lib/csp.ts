/**
 * Content-Security-Policy builder, shared by next.config.ts (HTTP header on a server) and the
 * root layout (meta tag on the static GitHub Pages build, where no headers can be set).
 * Plain TypeScript with no imports so next.config.ts can load it.
 */
export function supabaseOrigin(raw = process.env.NEXT_PUBLIC_SUPABASE_URL): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** `meta`: a CSP delivered in a <meta> tag ignores frame-ancestors, so it is left out there. */
export function contentSecurityPolicy(options: { meta?: boolean } = {}): string {
  const supabase = supabaseOrigin();
  const connect = ["'self'", 'blob:', 'data:'];
  if (supabase) {
    connect.push(supabase, supabase.replace(/^http/, 'ws'));
  }
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // Next.js inlines its bootstrap scripts; MediaPipe needs wasm compilation.
    'script-src': ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", 'https://www.youtube.com'],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', 'https://i.ytimg.com'],
    'media-src': ["'self'", 'blob:', ...(supabase ? [supabase] : [])],
    'font-src': ["'self'", 'data:'],
    'connect-src': connect,
    'worker-src': ["'self'", 'blob:'],
    'frame-src': ['https://www.youtube.com', 'https://www.youtube-nocookie.com'],
    ...(options.meta ? {} : { 'frame-ancestors': ["'none'"] }),
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'object-src': ["'none'"],
  };
  return Object.entries(directives)
    .map(([key, values]) => `${key} ${values.join(' ')}`)
    .join('; ');
}
