import type { Capabilities } from '@/engines/capabilities';
import type { PerformanceProfile } from '@/lib/types';

/** Whether `<video>` can keep pitch while slowed down (standard or prefixed property). */
export function supportsPreservePitch(mediaPrototype: object | null | undefined): boolean {
  if (!mediaPrototype) return false;
  return 'preservesPitch' in mediaPrototype || 'webkitPreservesPitch' in mediaPrototype || 'mozPreservesPitch' in mediaPrototype;
}

export function detectPreservePitch(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && supportsPreservePitch(HTMLMediaElement.prototype);
}

/** Why "Auto" lands where it does. Same order of checks as `suggestProfile`. */
export type AutoReason = 'no-wasm' | 'save-data' | 'low-memory' | 'few-cores' | 'no-webgl2' | 'strong' | 'default';

export function autoProfileReason(
  caps: Pick<Capabilities, 'wasm' | 'webgl2' | 'hardwareConcurrency' | 'deviceMemoryGb' | 'saveData'>,
): AutoReason {
  if (!caps.wasm) return 'no-wasm';
  if (caps.saveData) return 'save-data';
  const cores = caps.hardwareConcurrency;
  const memory = caps.deviceMemoryGb;
  if (memory !== null && memory <= 2) return 'low-memory';
  if (cores !== null && cores <= 2) return 'few-cores';
  if (!caps.webgl2) return 'no-webgl2';
  if (memory !== null && memory >= 8 && cores !== null && cores >= 8) return 'strong';
  return 'default';
}

/** The profile each reason implies; used by tests to keep this in step with `suggestProfile`. */
export const PROFILE_FOR_REASON: Record<AutoReason, PerformanceProfile> = {
  'no-wasm': 'lite',
  'save-data': 'lite',
  'low-memory': 'lite',
  'few-cores': 'lite',
  'no-webgl2': 'lite',
  strong: 'advanced',
  default: 'balanced',
};
