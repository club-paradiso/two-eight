// Builds the static site for GitHub Pages into out/.
//
//   PAGES_BASE_PATH=/two-eight node scripts/build-pages.mjs
//
// A static export cannot contain server routes, so the YouTube API routes and the developer-only
// check pages are moved aside for the duration of the build and always moved back (even on failure).
// The app itself already works without them: on the static site the YouTube title lookup and in-app
// search are switched off (IS_STATIC_SITE) and the UI says so.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const aside = join(root, '.pages-aside');
const moved = [];

function restore() {
  for (const { from, to } of moved.reverse()) {
    if (existsSync(to)) renameSync(to, from);
  }
  moved.length = 0;
  rmSync(aside, { recursive: true, force: true });
}

function run(cmd, args, env) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${result.status}`);
}

const basePath = (process.env.PAGES_BASE_PATH ?? '').replace(/\/+$/, '');
const env = { DEPLOY_TARGET: 'pages', PAGES_BASE_PATH: basePath };

try {
  mkdirSync(aside, { recursive: true });
  for (const rel of ['src/app/api', 'src/app/dev']) {
    const from = join(root, rel);
    if (!existsSync(from)) continue;
    const to = join(aside, rel.replaceAll('/', '__'));
    renameSync(from, to);
    moved.push({ from, to });
  }
  rmSync(join(root, 'out'), { recursive: true, force: true });
  rmSync(join(root, '.next'), { recursive: true, force: true });
  run('node', ['scripts/fetch-assets.mjs', '--soft'], env);
  run('node', ['scripts/build-sw.mjs'], env);
  run('pnpm', ['exec', 'next', 'build'], env);
  // GitHub Pages runs Jekyll unless told not to, and Jekyll hides folders starting with "_" (like _next).
  run('node', ['-e', "require('fs').writeFileSync('out/.nojekyll','')"], env);
} finally {
  restore();
  // The regular build must not inherit a Pages-flavoured worker.
  spawnSync('node', ['scripts/build-sw.mjs'], { cwd: root, stdio: 'ignore' });
}
console.log(`static site written to out/ (base path "${basePath || '/'}")`);
