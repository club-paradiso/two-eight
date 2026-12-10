import { describe, expect, it } from 'vitest';
import { checkContainerComplete, looksLikeVideo } from './probe';

function box(type: string, payload: number): Uint8Array {
  const out = new Uint8Array(8 + payload);
  new DataView(out.buffer).setUint32(0, 8 + payload);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Blob {
  return new Blob(parts as BlobPart[]);
}

describe('checkContainerComplete', () => {
  it('accepts a complete MP4 layout', async () => {
    expect(await checkContainerComplete(concat(box('ftyp', 16), box('moov', 100), box('mdat', 1000)))).toBe('complete');
  });

  it('spots a cut-off mdat', async () => {
    const whole = concat(box('ftyp', 16), box('moov', 100), box('mdat', 1000));
    expect(await checkContainerComplete(whole.slice(0, whole.size - 10))).toBe('truncated');
  });

  it('spots a file cut inside a box header', async () => {
    const whole = concat(box('ftyp', 16), box('moov', 100));
    expect(await checkContainerComplete(whole.slice(0, 24 + 4))).toBe('truncated');
  });

  it('treats size 0 as "to the end of file"', async () => {
    const mdat = box('mdat', 50);
    new DataView(mdat.buffer).setUint32(0, 0);
    expect(await checkContainerComplete(concat(box('ftyp', 16), mdat))).toBe('complete');
  });

  it('handles 64-bit box sizes', async () => {
    const big = new Uint8Array(16 + 20);
    const view = new DataView(big.buffer);
    view.setUint32(0, 1);
    for (let i = 0; i < 4; i++) big[4 + i] = 'mdat'.charCodeAt(i);
    view.setBigUint64(8, BigInt(36));
    expect(await checkContainerComplete(concat(box('ftyp', 8), big))).toBe('complete');
    view.setBigUint64(8, BigInt(1_000_000));
    expect(await checkContainerComplete(concat(box('ftyp', 8), big))).toBe('truncated');
  });

  it('says unknown for other containers', async () => {
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await checkContainerComplete(new Blob([webm]))).toBe('unknown');
    expect(await checkContainerComplete(new Blob([]))).toBe('complete');
  });
});

describe('looksLikeVideo', () => {
  it('trusts video MIME types and falls back to extensions only when the type is empty', () => {
    expect(looksLikeVideo({ name: 'a.bin', type: 'video/mp4' })).toBe(true);
    expect(looksLikeVideo({ name: 'IMG_0001.MOV', type: '' })).toBe(true);
    expect(looksLikeVideo({ name: 'notes.txt', type: 'text/plain' })).toBe(false);
    expect(looksLikeVideo({ name: 'clip.mp4', type: 'text/plain' })).toBe(false);
  });
});
