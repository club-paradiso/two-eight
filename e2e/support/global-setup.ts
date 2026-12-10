import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Builds the synthetic clips once (needs ffmpeg). */
export default function globalSetup(): void {
  const marker = join(process.cwd(), 'e2e/.media/count-120.mp4');
  if (existsSync(marker)) return;
  execFileSync('node', ['scripts/make-test-media.mjs'], { stdio: 'inherit' });
}
