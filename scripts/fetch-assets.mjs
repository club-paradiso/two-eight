#!/usr/bin/env node
/**
 * Prepares third-party runtime assets that are deliberately NOT committed:
 *
 *  1. MediaPipe Tasks Vision WASM runtime  -> public/mediapipe/   (copied from node_modules, Apache-2.0)
 *  2. Pose Landmarker models               -> public/models/      (downloaded, Apache-2.0, pinned by SHA-256)
 *
 * Self-hosting keeps pose inference fully on-device: at runtime the browser only
 * talks to this origin, never to a model CDN.
 *
 *   node scripts/fetch-assets.mjs          # strict: non-zero exit on failure
 *   node scripts/fetch-assets.mjs --soft   # never fails the build; AI is reported unavailable instead
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const soft = process.argv.includes('--soft');

const MODEL_BASE = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker';
/** Versioned paths (…/float16/1/…), never "latest", so the hash stays meaningful. */
const MODELS = [
  {
    file: 'pose_landmarker_lite.task',
    url: `${MODEL_BASE}/pose_landmarker_lite/float16/1/pose_landmarker_lite.task`,
    sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
  },
  {
    file: 'pose_landmarker_full.task',
    url: `${MODEL_BASE}/pose_landmarker_full/float16/1/pose_landmarker_full.task`,
    sha256: '5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1',
  },
];

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function copyWasm() {
  const pkg = join(root, 'node_modules', '@mediapipe', 'tasks-vision');
  const out = join(root, 'public', 'mediapipe');
  if (!(await exists(pkg))) throw new Error('@mediapipe/tasks-vision is not installed');
  await mkdir(join(out, 'wasm'), { recursive: true });
  await cp(join(pkg, 'wasm'), join(out, 'wasm'), { recursive: true });
  await cp(join(pkg, 'vision_bundle.mjs'), join(out, 'vision_bundle.mjs'));
  const version = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8')).version;
  await writeFile(join(out, 'VERSION'), `${version}\n`);
  console.log(`[assets] mediapipe wasm ${version} -> public/mediapipe`);
}

async function fetchModel(model) {
  const outDir = join(root, 'public', 'models');
  const target = join(outDir, model.file);
  await mkdir(outDir, { recursive: true });
  if (await exists(target)) {
    const digest = sha256(await readFile(target));
    if (digest === model.sha256) {
      console.log(`[assets] ${model.file} ok (cached)`);
      return;
    }
    console.warn(`[assets] ${model.file} hash mismatch, re-downloading`);
  }
  const response = await fetch(model.url);
  if (!response.ok) throw new Error(`${model.file}: HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const digest = sha256(buffer);
  if (digest !== model.sha256) {
    throw new Error(`${model.file}: unexpected SHA-256 ${digest} (expected ${model.sha256})`);
  }
  await writeFile(target, buffer);
  console.log(`[assets] ${model.file} downloaded (${(buffer.length / 1e6).toFixed(1)} MB)`);
}

async function main() {
  const failures = [];
  try {
    await copyWasm();
  } catch (error) {
    failures.push(error);
  }
  for (const model of MODELS) {
    try {
      await fetchModel(model);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    for (const failure of failures) console.warn(`[assets] ${failure.message}`);
    if (!soft) process.exit(1);
    console.warn('[assets] continuing without some AI assets — pose features will report "unavailable".');
  }
}

await main();
