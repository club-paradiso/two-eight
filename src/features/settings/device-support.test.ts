import { describe, expect, it } from 'vitest';
import { suggestProfile } from '@/engines/capabilities';
import { PROFILE_FOR_REASON, autoProfileReason, supportsPreservePitch } from './device-support';

describe('supportsPreservePitch', () => {
  it('accepts the standard and prefixed properties', () => {
    expect(supportsPreservePitch({ preservesPitch: true })).toBe(true);
    expect(supportsPreservePitch({ webkitPreservesPitch: true })).toBe(true);
    expect(supportsPreservePitch({ mozPreservesPitch: true })).toBe(true);
  });

  it('is false without the property or a prototype', () => {
    expect(supportsPreservePitch({})).toBe(false);
    expect(supportsPreservePitch(null)).toBe(false);
    expect(supportsPreservePitch(undefined)).toBe(false);
  });
});

describe('autoProfileReason', () => {
  it('explains exactly the profile suggestProfile picks, for every combination of hints', () => {
    const bools = [true, false];
    const counts = [null, 1, 2, 4, 8, 16];
    const memories = [null, 0.5, 2, 4, 8];
    let checked = 0;
    for (const wasm of bools)
      for (const webgl2 of bools)
        for (const saveData of bools)
          for (const hardwareConcurrency of counts)
            for (const deviceMemoryGb of memories) {
              const caps = { wasm, webgl2, saveData, hardwareConcurrency, deviceMemoryGb };
              expect(PROFILE_FOR_REASON[autoProfileReason(caps)], JSON.stringify(caps)).toBe(suggestProfile(caps));
              checked += 1;
            }
    expect(checked).toBe(240);
  });

  it('names the deciding hint', () => {
    const base = { wasm: true, webgl2: true, saveData: false, hardwareConcurrency: 4, deviceMemoryGb: 4 };
    expect(autoProfileReason({ ...base, wasm: false })).toBe('no-wasm');
    expect(autoProfileReason({ ...base, saveData: true })).toBe('save-data');
    expect(autoProfileReason({ ...base, deviceMemoryGb: 2 })).toBe('low-memory');
    expect(autoProfileReason({ ...base, hardwareConcurrency: 2 })).toBe('few-cores');
    expect(autoProfileReason({ ...base, webgl2: false })).toBe('no-webgl2');
    expect(autoProfileReason({ ...base, hardwareConcurrency: 8, deviceMemoryGb: 8 })).toBe('strong');
    expect(autoProfileReason({ ...base, hardwareConcurrency: null, deviceMemoryGb: null })).toBe('default');
  });
});
