import { describe, expect, it, vi } from 'vitest';
import { applyVoiceCommand, VOICE_BACK_SEC, type VoiceTransport } from './voice-actions';

function fakeTransport(region: { startSec: number; endSec: number } | null = null) {
  const calls: string[] = [];
  const t: VoiceTransport = {
    play: () => calls.push('play'),
    pause: () => calls.push('pause'),
    seek: (s) => calls.push(`seek ${s}`),
    seekBy: (d) => calls.push(`seekBy ${d}`),
    nudgeRate: (d) => (calls.push(`nudge ${d}`), d < 0 ? 0.9 : 1.1),
    setRate: (r) => (calls.push(`rate ${r}`), r),
    setLoopEnabled: (on) => calls.push(`loop ${on}`),
    getSnapshot: () => ({ rate: 1, loop: { enabled: false, region } }),
  };
  return { t, calls };
}

const view = (canTransform = true) => ({ canTransform, toggleMirror: vi.fn() });

describe('applyVoiceCommand', () => {
  it('again starts the loop region, or the beginning without one', () => {
    const a = fakeTransport({ startSec: 12, endSec: 20 });
    applyVoiceCommand({ type: 'again' }, a.t, view());
    expect(a.calls).toEqual(['seek 12', 'play']);
    const b = fakeTransport();
    applyVoiceCommand({ type: 'again' }, b.t, view());
    expect(b.calls).toEqual(['seek 0', 'play']);
  });

  it('reports the speed actually applied', () => {
    const { t } = fakeTransport();
    expect(applyVoiceCommand({ type: 'slower' }, t, view())).toEqual({ kind: 'done', what: 'slower', rate: 0.9 });
    expect(applyVoiceCommand({ type: 'faster' }, t, view())).toEqual({ kind: 'done', what: 'faster', rate: 1.1 });
    expect(applyVoiceCommand({ type: 'normal-speed' }, t, view())).toEqual({ kind: 'done', what: 'normal-speed', rate: 1 });
  });

  it('loop on needs a region and does nothing without one', () => {
    const none = fakeTransport();
    expect(applyVoiceCommand({ type: 'loop-on' }, none.t, view())).toEqual({ kind: 'no-loop' });
    expect(none.calls).toEqual([]);
    const some = fakeTransport({ startSec: 1, endSec: 2 });
    expect(applyVoiceCommand({ type: 'loop-on' }, some.t, view()).kind).toBe('done');
    expect(some.calls).toEqual(['loop true']);
  });

  it('mirror is refused where the video cannot be transformed (YouTube)', () => {
    const { t } = fakeTransport();
    const v = view(false);
    expect(applyVoiceCommand({ type: 'mirror' }, t, v)).toEqual({ kind: 'no-mirror' });
    expect(v.toggleMirror).not.toHaveBeenCalled();
    const w = view(true);
    applyVoiceCommand({ type: 'mirror' }, t, w);
    expect(w.toggleMirror).toHaveBeenCalledOnce();
  });

  it('play, pause, back and loop off go straight to the transport', () => {
    const { t, calls } = fakeTransport();
    for (const type of ['play', 'pause', 'back', 'loop-off'] as const) applyVoiceCommand({ type }, t, view());
    expect(calls).toEqual(['play', 'pause', `seekBy ${-VOICE_BACK_SEC}`, 'loop false']);
  });
});
