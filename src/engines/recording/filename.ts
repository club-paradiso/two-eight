import { fileExtensionForMime } from '@/engines/capabilities';

/**
 * Safe download / share file name for a take: "<title>_<YYYY-MM-DD>_<HH-mm-ss>.<ext>" in local time.
 * Keeps Korean (and any other letters), removes characters no file system accepts, path
 * separators, control characters, leading dots and trailing dots/spaces, and dodges
 * Windows device names.
 */

const MAX_TITLE_CODE_POINTS = 80;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeFileStem(input: string, fallback = 'two-eight'): string {
  let stem = (input ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    // Zero-width and bidi controls make names that look identical but are not.
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  const codePoints = Array.from(stem);
  if (codePoints.length > MAX_TITLE_CODE_POINTS) stem = codePoints.slice(0, MAX_TITLE_CODE_POINTS).join('').replace(/[. ]+$/, '');
  if (!stem) return fallback;
  if (WINDOWS_RESERVED.test(stem)) stem = `_${stem}`;
  return stem;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function exportFileName(projectTitle: string, createdAt: number | Date, mime: string | null | undefined): string {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  const valid = Number.isFinite(date.getTime());
  const stamp = valid
    ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
    : '';
  const stem = sanitizeFileStem(projectTitle);
  return `${stamp ? `${stem}_${stamp}` : stem}.${fileExtensionForMime(mime)}`;
}
