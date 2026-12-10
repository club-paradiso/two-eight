import { afterEach, describe, expect, it, vi } from 'vitest';
import { Emitter, clamp, debounce, deferred, errorMessage, groupBy, newId, roundTo, uniq } from './util';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('clamp', () => {
  it('limits to [min, max]', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
    expect(clamp(Number.POSITIVE_INFINITY, 0, 10)).toBe(10);
    expect(clamp(Number.NEGATIVE_INFINITY, 0, 10)).toBe(0);
  });

  it('maps NaN to min instead of propagating it', () => {
    expect(clamp(Number.NaN, 0.25, 2)).toBe(0.25);
  });
});

describe('roundTo', () => {
  it('rounds to the nearest step', () => {
    expect(roundTo(0.37, 0.25)).toBe(0.25);
    expect(roundTo(0.38, 0.25)).toBe(0.5);
    expect(roundTo(7, 5)).toBe(5);
    expect(roundTo(7.5, 5)).toBe(10);
    expect(roundTo(-7.6, 5)).toBe(-10);
  });

  it('returns the value unchanged for a non-positive step', () => {
    expect(roundTo(1.234, 0)).toBe(1.234);
    expect(roundTo(1.234, -1)).toBe(1.234);
  });
});

describe('newId', () => {
  it('returns unique v4 UUIDs', () => {
    const ids = Array.from({ length: 2000 }, () => newId());
    expect(ids.every((id) => UUID_V4.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('builds a v4 UUID from getRandomValues when randomUUID is missing (insecure contexts)', () => {
    const getRandomValues = vi.fn(<T extends ArrayBufferView>(array: T): T => {
      new Uint8Array(array.buffer).fill(0xff);
      return array;
    });
    vi.stubGlobal('crypto', { getRandomValues });
    const id = newId();
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(id).toMatch(UUID_V4);
    expect(id).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  it('still produces well-formed, distinct ids without any crypto', () => {
    vi.stubGlobal('crypto', undefined);
    const ids = Array.from({ length: 200 }, () => newId());
    expect(ids.every((id) => UUID_V4.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('groupBy', () => {
  it('groups in input order', () => {
    const items = [
      { p: 'a', n: 1 },
      { p: 'b', n: 2 },
      { p: 'a', n: 3 },
    ];
    expect(groupBy(items, (i) => i.p)).toEqual({ a: [items[0], items[2]], b: [items[1]] });
    expect(groupBy(items, (i) => i.n % 2)).toEqual({ 1: [items[0], items[2]], 0: [items[1]] });
    expect(groupBy([], (i: string) => i)).toEqual({});
  });

  it('handles keys that collide with Object.prototype members', () => {
    const items = ['constructor', 'toString', '__proto__', 'constructor'];
    const grouped = groupBy(items, (i) => i);
    expect(grouped.constructor).toEqual(['constructor', 'constructor']);
    expect(grouped.toString).toEqual(['toString']);
    expect(Object.prototype.hasOwnProperty.call(grouped, '__proto__')).toBe(true);
    expect(grouped['__proto__']).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(grouped)).toBe(Object.prototype);
  });
});

describe('uniq', () => {
  it('keeps the first occurrence, in order', () => {
    expect(uniq([3, 1, 3, 2, 1])).toEqual([3, 1, 2]);
    expect(uniq(['a', 'b', 'a'])).toEqual(['a', 'b']);
    expect(uniq([Number.NaN, Number.NaN])).toEqual([Number.NaN]);
    const obj = { x: 1 };
    expect(uniq([obj, obj, { x: 1 }])).toHaveLength(2);
    expect(uniq([])).toEqual([]);
  });
});

describe('debounce', () => {
  it('runs once, with the latest arguments, after the wait', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 100);
    debounced(1);
    vi.advanceTimersByTime(60);
    debounced(2);
    vi.advanceTimersByTime(60);
    debounced(3);
    vi.advanceTimersByTime(99);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(3);

    debounced(4);
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith(4);
  });

  it('cancel drops the pending call and is safe to repeat', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 50);
    debounced('x');
    debounced.cancel();
    debounced.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
    debounced('y');
    vi.advanceTimersByTime(50);
    expect(fn).toHaveBeenCalledWith('y');
  });
});

describe('deferred', () => {
  it('resolves from outside', async () => {
    const d = deferred<number>();
    d.resolve(42);
    await expect(d.promise).resolves.toBe(42);
  });

  it('rejects from outside', async () => {
    const d = deferred<void>();
    d.reject(new Error('nope'));
    await expect(d.promise).rejects.toThrow('nope');
  });

  it('settles only once', async () => {
    const d = deferred<string>();
    d.resolve('first');
    d.resolve('second');
    d.reject(new Error('late'));
    await expect(d.promise).resolves.toBe('first');
  });
});

describe('errorMessage', () => {
  it('reads messages from errors and strings', () => {
    expect(errorMessage(new Error('Disk full'))).toBe('Disk full');
    expect(errorMessage(new DOMException('Aborted', 'AbortError'))).toBe('Aborted');
    expect(errorMessage('plain')).toBe('plain');
  });

  it('serialises other values', () => {
    expect(errorMessage({ code: 42 })).toBe('{"code":42}');
    expect(errorMessage(null)).toBe('null');
    expect(errorMessage(7)).toBe('7');
  });

  it('falls back to String() when JSON cannot represent the value', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(errorMessage(circular)).toBe('[object Object]');
    expect(errorMessage(BigInt(10))).toBe('10');
  });

  it('always returns a string, even for undefined and symbols', () => {
    expect(errorMessage(undefined)).toBe('undefined');
    expect(errorMessage(Symbol('x'))).toBe('Symbol(x)');
    expect(typeof errorMessage(() => undefined)).toBe('string');
  });
});

describe('Emitter', () => {
  type Events = { tick: number; done: undefined };

  it('delivers payloads to the right listeners and stops after unsubscribe', () => {
    const emitter = new Emitter<Events>();
    const ticks: number[] = [];
    let done = 0;
    const off = emitter.on('tick', (n) => ticks.push(n));
    emitter.on('done', () => {
      done += 1;
    });
    emitter.emit('tick', 1);
    emitter.emit('done', undefined);
    off();
    off();
    emitter.emit('tick', 2);
    expect(ticks).toEqual([1]);
    expect(done).toBe(1);
  });

  it('emitting with no listeners is a no-op', () => {
    const emitter = new Emitter<Events>();
    expect(() => emitter.emit('tick', 1)).not.toThrow();
  });

  it('clear removes every listener; old unsubscribers stay harmless', () => {
    const emitter = new Emitter<Events>();
    const fn = vi.fn();
    const off = emitter.on('tick', fn);
    emitter.clear();
    emitter.emit('tick', 1);
    expect(fn).not.toHaveBeenCalled();
    expect(() => off()).not.toThrow();
    const again = vi.fn();
    emitter.on('tick', again);
    emitter.emit('tick', 2);
    expect(again).toHaveBeenCalledWith(2);
  });

  it('is safe when listeners unsubscribe or subscribe during an emit', () => {
    const emitter = new Emitter<Events>();
    const calls: string[] = [];
    let offB: () => void = () => undefined;
    const offA = emitter.on('tick', () => {
      calls.push('a');
      offA();
      offB();
      emitter.on('tick', () => calls.push('late'));
    });
    offB = emitter.on('tick', () => calls.push('b'));
    const offC = emitter.on('tick', () => calls.push('c'));

    emitter.emit('tick', 1);
    // The listener set is snapshotted per emit: b still runs this time, the late listener does not.
    expect(calls).toEqual(['a', 'b', 'c']);

    calls.length = 0;
    emitter.emit('tick', 2);
    expect(calls).toEqual(['c', 'late']);
    offC();
  });
});
