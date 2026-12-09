#!/usr/bin/env node
/**
 * Builds synthetic test videos into e2e/.media (git-ignored) with the local ffmpeg.
 * Everything here is generated, so there are no licensing questions.
 *
 *   count-120.mp4        16 s, 1280x720 H.264/AAC. Click track at exactly 120 BPM, first beat at 0.50 s,
 *                        accented every 8 beats (counts 1). The picture shows the current count 1–8 in big digits.
 *   count-96-portrait.mp4  12 s, 720x1280 H.264/AAC, 96 BPM, first beat at 0.25 s.
 *   silent-portrait.mp4  6 s, 720x1280 H.264, no audio track.
 *   clip.webm            8 s, 640x360 VP9/Opus, 120 BPM.
 *   hevc.mp4             4 s, HEVC/AAC (many Chromium builds cannot decode it: exercises the "unsupported" path).
 *   corrupt.mp4          the first 24 KB of count-120.mp4 (truncated container).
 *   not-a-video.txt      plain text with a .txt name.
 *   pose-still.mp4       6 s of the public MediaPipe sample photo of a person, slowly zooming (needs network
 *                        once to fetch it from storage.googleapis.com; skipped if unreachable).
 *
 * Usage: node scripts/make-test-media.mjs [--force]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'e2e', '.media');
const force = process.argv.includes('--force');
mkdirSync(out, { recursive: true });

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
}

function have(name) {
  return !force && existsSync(join(out, name)) && statSync(join(out, name)).size > 0;
}

const FONT = ['/usr/share/fonts/opentype/inter/Inter-Bold.otf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'].find((f) => existsSync(f));

/** Click track: 1.2 kHz tick, decaying, louder on every 8th beat. */
function clicks(bpm, offset, seconds, rate = 44100) {
  const beat = 60 / bpm;
  const phrase = beat * 8;
  const local = `mod(t-${offset},${beat})`;
  const accent = `if(lt(mod(t-${offset},${phrase}),${beat / 2}),0.9,0.45)`;
  return `aevalsrc='gte(t,${offset})*${accent}*sin(2*PI*1200*t)*exp(-60*${local})':s=${rate}:d=${seconds}`;
}

/** Big count digit 1–8 that changes on every beat, on the brand stage colour. */
function countPicture(bpm, offset, seconds, size, fps = 30) {
  const beat = 60 / bpm;
  const count = `if(lt(t,${offset}),0,mod(floor((t-${offset})/${beat}),8)+1)`;
  const [w, h] = size.split('x').map(Number);
  const fontSize = Math.round(Math.min(w, h) * 0.45);
  const text = FONT
    ? `,drawtext=fontfile=${FONT}:text='%{eif\\:${count}\\:d}':fontsize=${fontSize}:fontcolor=0xF5F5F0:x=(w-tw)/2:y=(h-th)/2` +
      `,drawtext=fontfile=${FONT}:text='%{pts\\:hms}':fontsize=${Math.round(fontSize / 6)}:fontcolor=0xA4A79F:x=24:y=24`
    : '';
  // A box that jumps sideways on every count gives pose-free "motion" for visual checks.
  const box = `,drawbox=x='(${w}/10)+mod(floor((t-${offset})/${beat}),8)*(${w}/10)':y=${h - Math.round(h / 8)}:w=${Math.round(w / 12)}:h=${Math.round(h / 16)}:color=0xD5FA76:t=fill`;
  return `color=c=0x101110:s=${size}:r=${fps}:d=${seconds}${text}${box}`;
}

const made = [];

if (!have('count-120.mp4')) {
  ffmpeg([
    '-f', 'lavfi', '-i', countPicture(120, 0.5, 16, '1280x720'),
    '-f', 'lavfi', '-i', clicks(120, 0.5, 16),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-g', '30', '-crf', '28',
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-shortest',
    join(out, 'count-120.mp4'),
  ]);
  made.push('count-120.mp4');
}

if (!have('count-96-portrait.mp4')) {
  ffmpeg([
    '-f', 'lavfi', '-i', countPicture(96, 0.25, 12, '720x1280'),
    '-f', 'lavfi', '-i', clicks(96, 0.25, 12, 48000),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-crf', '30',
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-shortest',
    join(out, 'count-96-portrait.mp4'),
  ]);
  made.push('count-96-portrait.mp4');
}

if (!have('silent-portrait.mp4')) {
  ffmpeg([
    '-f', 'lavfi', '-i', countPicture(100, 0, 6, '720x1280'),
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '30', '-movflags', '+faststart',
    join(out, 'silent-portrait.mp4'),
  ]);
  made.push('silent-portrait.mp4');
}

if (!have('clip.webm')) {
  ffmpeg([
    '-f', 'lavfi', '-i', countPicture(120, 0.5, 8, '640x360'),
    '-f', 'lavfi', '-i', clicks(120, 0.5, 8, 48000),
    '-c:v', 'libvpx-vp9', '-b:v', '300k', '-deadline', 'realtime', '-cpu-used', '8',
    '-c:a', 'libopus', '-b:a', '64k', '-shortest',
    join(out, 'clip.webm'),
  ]);
  made.push('clip.webm');
}

if (!have('hevc.mp4')) {
  try {
    ffmpeg([
      '-f', 'lavfi', '-i', countPicture(120, 0.5, 4, '640x360'),
      '-f', 'lavfi', '-i', clicks(120, 0.5, 4),
      '-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error',
      '-c:a', 'aac', '-shortest', '-movflags', '+faststart',
      join(out, 'hevc.mp4'),
    ]);
    made.push('hevc.mp4');
  } catch {
    console.warn('libx265 unavailable: hevc.mp4 skipped');
  }
}

if (!have('corrupt.mp4')) {
  writeFileSync(join(out, 'corrupt.mp4'), readFileSync(join(out, 'count-120.mp4')).subarray(0, 24 * 1024));
  made.push('corrupt.mp4');
}

if (!have('not-a-video.txt')) {
  writeFileSync(join(out, 'not-a-video.txt'), 'This is not a video.\n');
  made.push('not-a-video.txt');
}

if (!have('pose-still.mp4')) {
  try {
    const response = await fetch('https://storage.googleapis.com/mediapipe-assets/pose.jpg');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const jpg = join(out, 'pose.jpg');
    writeFileSync(jpg, Buffer.from(await response.arrayBuffer()));
    ffmpeg([
      '-loop', '1', '-i', jpg, '-t', '6', '-r', '30',
      '-vf', "scale=-2:720,zoompan=z='min(zoom+0.0008,1.15)':d=1:s=hd720:fps=30,format=yuv420p",
      '-c:v', 'libx264', '-crf', '28', '-an', '-movflags', '+faststart',
      join(out, 'pose-still.mp4'),
    ]);
    made.push('pose-still.mp4');
  } catch (error) {
    console.warn(`pose-still.mp4 skipped: ${error instanceof Error ? error.message : error}`);
  }
}

console.log(made.length ? `made: ${made.join(', ')}` : 'test media up to date', `→ ${out}`);
