import { describe, expect, it } from 'vitest';
import { remoteAccepts, resolveConflict } from './conflict';

type V = { id: string; createdAt: number; updatedAt: number; deletedAt?: number };
const live = (updatedAt: number): V => ({ id: 'x', createdAt: 0, updatedAt });
const dead = (updatedAt: number): V => ({ id: 'x', createdAt: 0, updatedAt, deletedAt: updatedAt });

describe('resolveConflict (device side)', () => {
  it('takes a remote record the device does not have', () => {
    expect(resolveConflict(undefined, live(1))).toBe('take-remote');
    expect(resolveConflict(undefined, dead(1))).toBe('take-remote');
  });

  it('newer updatedAt wins, live or deleted', () => {
    expect(resolveConflict(live(1), live(2))).toBe('take-remote');
    expect(resolveConflict(live(2), live(1))).toBe('keep-local');
    expect(resolveConflict(live(1), dead(2))).toBe('take-remote');
    expect(resolveConflict(dead(2), live(1))).toBe('keep-local');
    expect(resolveConflict(dead(1), live(2))).toBe('take-remote');
  });

  it('on an exact tie a tombstone wins, otherwise the remote copy', () => {
    expect(resolveConflict(dead(5), live(5))).toBe('keep-local');
    expect(resolveConflict(live(5), dead(5))).toBe('take-remote');
    expect(resolveConflict(live(5), live(5))).toBe('take-remote');
    expect(resolveConflict(dead(5), dead(5))).toBe('take-remote');
  });
});

describe('remoteAccepts (server side, mirrors push_records)', () => {
  it('accepts new rows and strictly newer writes, keeps the stored row on a tie unless a tombstone arrives', () => {
    expect(remoteAccepts(undefined, live(1))).toBe(true);
    expect(remoteAccepts(live(1), live(2))).toBe(true);
    expect(remoteAccepts(live(2), live(1))).toBe(false);
    expect(remoteAccepts(live(5), live(5))).toBe(false);
    expect(remoteAccepts(live(5), dead(5))).toBe(true);
    expect(remoteAccepts(dead(5), live(5))).toBe(false);
    expect(remoteAccepts(dead(5), dead(5))).toBe(false);
    expect(remoteAccepts(dead(5), live(6))).toBe(true);
  });

  it('agrees with the device rule: a device keeps its copy exactly when the server would accept it', () => {
    const versions: V[] = [live(1), live(2), dead(1), dead(2)];
    for (const local of versions) {
      for (const remote of versions) {
        const keeps = resolveConflict(local, remote) === 'keep-local';
        expect(keeps, `local ${JSON.stringify(local)} remote ${JSON.stringify(remote)}`).toBe(remoteAccepts(remote, local));
      }
    }
  });
});
