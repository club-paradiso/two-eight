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

## GitHub Pages (static site, no server)

The repository ships a workflow, `.github/workflows/pages.yml`, that builds a fully static copy and
publishes it to `https://<owner>.github.io/<repo>/` (for this repository:
`https://club-paradiso.github.io/two-eight/`). It runs on every push to `main` and on demand.

One-time setup by a repository admin (the agent that wrote this could not do it; the API refused):

1. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. The `github-pages` environment only accepts deployments from allowed branches. If a deploy is
   rejected, set the default branch to `main` (Settings → Branches) or add the branch under
   Settings → Environments → github-pages → Deployment branches.
3. Merge the pull request that adds the workflow into `main`, or run it from the Actions tab.

Build locally: `PAGES_BASE_PATH=/two-eight pnpm build:pages`, then `pnpm serve:pages` (port 3300) and open
`http://localhost:3300/two-eight/`. `E2E_BASE=/two-eight E2E_PORT=3300 pnpm e2e` runs the Playwright specs
against that build.

What differs from a server deploy (by design, because Pages serves files only):

- No HTTP security headers. The Content-Security-Policy is delivered in a `<meta>` tag instead
  (`frame-ancestors` cannot be set that way, so the page can be framed by other sites).
- No `/api/*` routes: YouTube title lookup and in-app YouTube search are off. Pasting a link still works
  (the title is typed by hand) and the search panel opens YouTube instead.
- Cloud sync is off unless the build was made with the Supabase variables (they are not set in the workflow).
- The build runs `pnpm assets` strictly (pinned SHA-256) and the workflow stops if the pose models are missing.
