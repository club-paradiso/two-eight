// Writes public/sw.js from scripts/sw.template.js with a per-build version, so every deploy
// ships a byte-different worker and browsers notice the update.
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let version = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12);
if (!version) {
  try {
    version = execSync('git rev-parse --short=12 HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    version = '';
  }
}
version = `${version || 'local'}-${Date.now().toString(36)}`;
const template = readFileSync(join(root, 'scripts/sw.template.js'), 'utf8');
writeFileSync(join(root, 'public/sw.js'), template.replace('__VERSION__', version));
console.log(`service worker version ${version}`);
