# Deploying

Two-Eight is a standard Next.js 16 app. Nothing in it requires a paid service. **No production deployment
has been made from this repository by the agent**; doing so needs the owner's go-ahead.

## Requirements

- Node 20.9+ (CI uses 22), pnpm 10.
- HTTPS in production (camera, service worker, wake lock and OPFS require a secure context).

## Steps (Vercel or any Node host)

```bash
pnpm install --frozen-lockfile
pnpm assets      # copies MediaPipe WASM into public/, downloads pose models (SHA-256 checked)
pnpm build       # also generates public/sw.js with a per-build version
pnpm start       # or let the platform run it
```

On Vercel: framework preset Next.js, install `pnpm install`, build `pnpm build` (the `prebuild` script runs
`fetch-assets --soft` and the service-worker generator). If the model download fails, the build still
succeeds and pose analysis reports "Analysis unavailable" instead of failing silently.

## Environment

All optional; see `.env.example`.

| Variable | Where | Effect |
|---|---|---|
| `YOUTUBE_API_KEY` | server only | in-app YouTube search |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | client (public by design) | enables the cloud sync option; also adds the Supabase origin to the CSP |

Never configure `SUPABASE_SERVICE_ROLE_KEY` for this app.

## After deploying

- Open `/settings`: About shows the version; Analysis shows what this device supports; Storage shows usage.
- Install as an app (Chrome/Edge: install icon; iOS Safari: Share → Add to Home Screen).
- Go offline and reopen: library, progress, settings and local videos must still open.
