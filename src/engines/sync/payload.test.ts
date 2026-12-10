import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/types';
import {
  MAX_REMOTE_ROW_BYTES,
  estimateJsonbBytes,
  isSyncableThumbnail,
  mergePulledRecord,
  mergePulledSettings,
  stableStringify,
  toRemotePayload,
  toRemoteSettings,
  type MergeContext,
} from './payload';
import { BIG_JPEG, SMALL_JPEG, keyframe, project, source } from './testing/fixtures';

const noBlobs: MergeContext = { hasLocalBlob: () => null };

describe('toRemotePayload', () => {
  it('strips device-local fields', () => {
    expect(toRemotePayload('sources', source('s', 'p', 1, { storage: 'handle' }))).not.toHaveProperty('storage');
    expect(toRemotePayload('keyframes', keyframe('k', 'p', 's', 1))).not.toHaveProperty('thumb');
    expect(toRemotePayload('projects', project('p', 1, { thumbnail: BIG_JPEG }))).not.toHaveProperty('thumbnail');
    expect(toRemotePayload('sources', source('s', 'p', 1, { thumbnailUrl: BIG_JPEG }))).not.toHaveProperty('thumbnailUrl');
  });

  it('keeps small thumbnails, YouTube thumbnails and everything else', () => {
    const p = project('p', 1, { thumbnail: SMALL_JPEG, artist: 'someone the user typed' });
    expect(toRemotePayload('projects', p)).toEqual(p);
    const yt = 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg';
    expect(toRemotePayload('projects', project('p', 1, { thumbnail: yt }))).toMatchObject({ thumbnail: yt });
  });

  it('passes tombstones through unchanged', () => {
    const tombstone = { id: 's', createdAt: 1, updatedAt: 2, deletedAt: 2, projectId: 'p' };
    expect(toRemotePayload('sources', tombstone as never)).toEqual(tombstone);
  });
});

describe('isSyncableThumbnail', () => {
  it('allows only small inline images and the YouTube image host', () => {
    expect(isSyncableThumbnail(SMALL_JPEG)).toBe(true);
    expect(isSyncableThumbnail('https://i.ytimg.com/vi/x/default.jpg')).toBe(true);
    expect(isSyncableThumbnail(BIG_JPEG)).toBe(false);
    expect(isSyncableThumbnail('http://i.ytimg.com/vi/x/default.jpg')).toBe(false);
    expect(isSyncableThumbnail('https://tracker.example/pixel.gif')).toBe(false);
    expect(isSyncableThumbnail('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSyncableThumbnail('javascript:alert(1)')).toBe(false);
    expect(isSyncableThumbnail('')).toBe(false);
  });
});

describe('mergePulledRecord', () => {
  it('ignores what a remote row claims about storage and says honestly where the bytes are', () => {
    const remote = source('s', 'p', 2, { storage: 'opfs' });
    expect(mergePulledRecord('sources', remote, undefined, noBlobs).storage).toBe('none');
    expect(mergePulledRecord('sources', remote, undefined, { hasLocalBlob: () => 'idb' }).storage).toBe('idb');
    const local = source('s', 'p', 1, { storage: 'handle' });
    expect(mergePulledRecord('sources', remote, local, noBlobs).storage).toBe('handle');
    const youtube = source('y', 'p', 2, { kind: 'youtube', youtubeId: 'abcdefghijk', storage: undefined, blobKey: undefined });
    expect(mergePulledRecord('sources', youtube, undefined, noBlobs)).not.toHaveProperty('storage');
  });

  it('keeps a local-only thumbnail, but follows a deliberate removal of a synced one', () => {
    const remote = project('p', 2);
    expect(mergePulledRecord('projects', remote, project('p', 1, { thumbnail: BIG_JPEG }), noBlobs).thumbnail).toBe(BIG_JPEG);
    expect(mergePulledRecord('projects', remote, project('p', 1, { thumbnail: SMALL_JPEG }), noBlobs)).not.toHaveProperty('thumbnail');
    const withNew = project('p', 2, { thumbnail: SMALL_JPEG });
    expect(mergePulledRecord('projects', withNew, project('p', 1, { thumbnail: BIG_JPEG }), noBlobs).thumbnail).toBe(SMALL_JPEG);
  });

  it('keeps the local key-frame image and never takes one from the remote', () => {
    const remote = keyframe('k', 'p', 's', 2, { thumb: SMALL_JPEG.replace('/9j', 'AAA') });
    expect(mergePulledRecord('keyframes', remote, undefined, noBlobs)).not.toHaveProperty('thumb');
    expect(mergePulledRecord('keyframes', remote, keyframe('k', 'p', 's', 1), noBlobs).thumb).toBe(SMALL_JPEG);
  });

  it('a pulled tombstone is stored as it is', () => {
    const tombstone = { id: 's', createdAt: 1, updatedAt: 3, deletedAt: 3, projectId: 'p' };
    expect(mergePulledRecord('sources', tombstone as never, source('s', 'p', 1), noBlobs)).toEqual(tombstone);
  });
});

describe('settings', () => {
  const mine: Settings = {
    ...DEFAULT_SETTINGS,
    cloudSyncEnabled: true,
    voiceCommandsConsent: true,
    profile: 'lite',
    camera: { ...DEFAULT_SETTINGS.camera, deviceId: 'cam-1' },
    theme: 'dark',
    updatedAt: 10,
  };

  it('uploads shared preferences only', () => {
    const remote = toRemoteSettings(mine) as Record<string, unknown>;
    expect(remote).not.toHaveProperty('cloudSyncEnabled');
    expect(remote).not.toHaveProperty('voiceCommandsConsent');
    expect(remote).not.toHaveProperty('profile');
    expect(remote.camera).not.toHaveProperty('deviceId');
    expect(remote).toMatchObject({ theme: 'dark', updatedAt: 10 });
  });

  it("applies pulled preferences around this device's own choices", () => {
    const pulled: Settings = { ...DEFAULT_SETTINGS, theme: 'light', updatedAt: 20, cloudSyncEnabled: false, voiceCommandsConsent: false };
    const merged = mergePulledSettings(pulled, mine);
    expect(merged).toMatchObject({ theme: 'light', updatedAt: 20, cloudSyncEnabled: true, voiceCommandsConsent: true, profile: 'lite' });
    expect(merged.camera.deviceId).toBe('cam-1');
  });
});

describe('helpers', () => {
  it('stableStringify ignores key order and undefined', () => {
    expect(stableStringify({ b: 1, a: [1, { d: undefined, c: 2 }] })).toBe(stableStringify({ a: [1, { c: 2 }], b: 1 }));
  });

  it('estimateJsonbBytes is never below the JSON text size', () => {
    const samples = [project('p', 1, { notes: '안무 노트 '.repeat(100), tags: ['a', 'b'] }), source('s', 'p', 1), { n: [1, 2, 3, 4.5] }];
    for (const sample of samples) {
      expect(estimateJsonbBytes(sample)).toBeGreaterThanOrEqual(new TextEncoder().encode(JSON.stringify(sample)).length);
    }
    expect(MAX_REMOTE_ROW_BYTES).toBeLessThan(600_000);
  });
});
