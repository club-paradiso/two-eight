import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/lib/types';
import { SYNC_META, SyncEngine, type SyncEngineOptions } from './engine';
import { MAX_SYNCED_THUMBNAIL_BYTES } from './payload';
import { FakeCloud, MemoryDevice, gate, type FakeConnection } from './testing/fakes';
import { ALICE, BIG_JPEG, BOB, bookmark, keyframe, project, section, source } from './testing/fixtures';
import { SyncRemoteError, type RemoteAdapter, type SyncUser } from './types';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function engineFor(device: MemoryDevice, remote: FakeConnection, opts: SyncEngineOptions = {}): SyncEngine {
  return new SyncEngine(device, remote, {
    user: ALICE,
    isEnabled: () => true,
    isOnline: () => true,
    events: null,
    adoptLocalData: true,
    debounceMs: 0,
    pollIntervalMs: 0,
    random: () => 0.5,
    ...opts,
  });
}

/** A device signed in as Alice, already synced with the cloud once. */
async function device(cloud: FakeCloud, opts: SyncEngineOptions = {}, user: SyncUser = ALICE) {
  const local = new MemoryDevice();
  const remote = cloud.connect(user.id);
  const engine = engineFor(local, remote, { user, ...opts });
  return { local, remote, engine };
}

const keys = (rows: Array<{ store: string; id: string }>) => rows.map((row) => `${row.store}:${row.id}`).sort();

afterEach(() => {
  vi.useRealTimers();
});

/* ------------------------------------------------------------------ */
/* first sync                                                          */
/* ------------------------------------------------------------------ */

describe('first sync up', () => {
  it('uploads every record and the shared settings, without device-local fields', async () => {
    const cloud = new FakeCloud();
    const { local, engine } = await device(cloud);
    local.put('projects', project('p1', 100, { thumbnail: BIG_JPEG }));
    local.put('projects', project('p2', 100, { thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg' }));
    local.put('sources', source('s1', 'p1', 100, { storage: 'opfs' }));
    local.put('sections', section('sec1', 'p1', 's1', 100));
    local.put('keyframes', keyframe('k1', 'p1', 's1', 100));
    local.put('bookmarks', bookmark('b1', 'p1', 's1', 100));
    local.softDelete('bookmarks', 'b1', 150);
    local.editSettings({
      theme: 'light',
      cloudSyncEnabled: true,
      voiceCommandsConsent: true,
      profile: 'lite',
      camera: { deviceId: 'cam-1', facing: 'user', mirrorPreview: false, recordAudio: false },
      updatedAt: 120,
    });

    const report = await engine.syncNow();

    expect(report).toMatchObject({ pushed: 7, pulled: 0, rejectedByRemote: 0, invalidDropped: 0, unsyncable: 0, heldBack: 0, error: null, aborted: false });
    const rows = cloud.rowsOf(ALICE.id);
    expect(keys(rows)).toEqual(
      ['bookmarks:b1', 'keyframes:k1', 'projects:p1', 'projects:p2', 'sections:sec1', 'settings:app', 'sources:s1'].sort(),
    );
    const data = (store: string, id: string) => cloud.row(ALICE.id, store, id)?.data as Record<string, unknown>;
    expect(data('sources', 's1')).not.toHaveProperty('storage');
    expect(data('sources', 's1')).toMatchObject({ blobKey: 'blob-s1', kind: 'local' });
    expect(data('keyframes', 'k1')).not.toHaveProperty('thumb');
    expect(data('projects', 'p1')).not.toHaveProperty('thumbnail'); // too big to sync
    expect(data('projects', 'p2').thumbnail).toBe('https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
    // A tombstone travels with identity, timestamps and parent ids only.
    expect(cloud.row(ALICE.id, 'bookmarks', 'b1')).toMatchObject({ updatedAt: 150, deletedAt: 150 });
    expect(data('bookmarks', 'b1')).toEqual({ id: 'b1', createdAt: 1, updatedAt: 150, deletedAt: 150, projectId: 'p1', sourceId: 's1' });
    // Settings: shared preferences only.
    const settings = data('settings', 'app');
    expect(settings.theme).toBe('light');
    expect(settings.updatedAt).toBe(120);
    for (const deviceOnly of ['cloudSyncEnabled', 'voiceCommandsConsent', 'profile']) expect(settings).not.toHaveProperty(deviceOnly);
    expect(settings.camera).toEqual({ facing: 'user', mirrorPreview: false, recordAudio: false });

    const state = engine.getState();
    expect(state).toMatchObject({ status: 'idle', pendingPush: 0, heldBack: 0, lastError: null });
    expect(state.lastSyncedAt).not.toBeNull();
    expect(state.lastReport).toBe(report);
  });

  it('holds back records that were on the device before the account was linked until the user confirms', async () => {
    const cloud = new FakeCloud();
    const { local, engine } = await device(cloud, { adoptLocalData: false });
    local.put('projects', project('p1', 100));
    local.put('sources', source('s1', 'p1', 100));
    local.editSettings({ theme: 'dark', updatedAt: 50 });

    const first = await engine.syncNow();
    // Settings are preferences, not content, and are never held.
    expect(first).toMatchObject({ pushed: 1, heldBack: 2 });
    expect(keys(cloud.rowsOf(ALICE.id))).toEqual(['settings:app']);
    expect(engine.getState().heldBack).toBe(2);

    // Something created after linking is this account's and goes up without asking.
    local.put('projects', project('p2', 200));
    const second = await engine.syncNow();
    expect(second).toMatchObject({ pushed: 1, heldBack: 2 });
    // Editing a held record does not release it.
    local.put('projects', project('p1', 300, { title: 'edited' }));
    expect(await engine.syncNow()).toMatchObject({ pushed: 0, heldBack: 2 });
    expect(keys(cloud.rowsOf(ALICE.id))).toEqual(['projects:p2', 'settings:app']);

    const adopted = await engine.adoptLocalData();
    expect(adopted).toMatchObject({ pushed: 2, heldBack: 0 });
    expect(keys(cloud.rowsOf(ALICE.id))).toEqual(['projects:p1', 'projects:p2', 'settings:app', 'sources:s1']);
    expect(cloud.row(ALICE.id, 'projects', 'p1')?.updatedAt).toBe(300);
    expect(engine.getState().heldBack).toBe(0);
  });
});

describe('first sync down', () => {
  it('fills an empty device, re-attaching only what is true on this device', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    a.local.put('projects', project('p1', 100));
    a.local.put('sources', source('s1', 'p1', 100)); // bytes not on device B
    a.local.put('sources', source('s3', 'p1', 100)); // bytes ARE on device B
    a.local.put('sources', source('yt', 'p1', 100, { kind: 'youtube', youtubeId: 'abcdefghijk', storage: undefined, blobKey: undefined }));
    a.local.put('keyframes', keyframe('k1', 'p1', 's1', 100));
    a.local.put('bookmarks', bookmark('gone', 'p1', 's1', 90));
    a.local.softDelete('bookmarks', 'gone', 110);
    a.local.editSettings({ theme: 'light', language: 'en', updatedAt: 70 });
    await a.engine.syncNow();

    const b = await device(cloud);
    b.local.blobs.set('blob-s3', 'idb');
    b.local.editSettings({ cloudSyncEnabled: true });
    const report = await b.engine.syncNow();

    expect(report).toMatchObject({ pulled: 6, pushed: 0, invalidDropped: 0, error: null });
    expect(b.local.record('projects', 'p1')).toEqual(a.local.record('projects', 'p1'));
    expect(b.local.record('sources', 's1')?.storage).toBe('none');
    expect(b.local.record('sources', 's3')?.storage).toBe('idb');
    expect(b.local.record('sources', 'yt')).not.toHaveProperty('storage');
    expect(b.local.record('keyframes', 'k1')).not.toHaveProperty('thumb');
    // A deletion of something this device never had is not stored.
    expect(b.local.record('bookmarks', 'gone')).toBeUndefined();
    expect(b.local.settings).toMatchObject({ theme: 'light', language: 'en', updatedAt: 70, cloudSyncEnabled: true });
    expect(b.engine.getState()).toMatchObject({ status: 'idle', pendingPush: 0, heldBack: 0 });
    // Nothing that was pulled bounces back up.
    expect(await b.engine.syncNow()).toMatchObject({ pushed: 0, pulled: 0 });
  });
});

/* ------------------------------------------------------------------ */
/* conflicts                                                           */
/* ------------------------------------------------------------------ */

describe('two devices editing the same record', () => {
  async function pair() {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    const b = await device(cloud);
    a.local.put('projects', project('p1', 100));
    a.local.put('projects', project('p2', 100));
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(b.local.record('projects', 'p1')?.updatedAt).toBe(100);
    return { cloud, a, b };
  }

  it('the newer edit wins, whichever device syncs first', async () => {
    const { cloud, a, b } = await pair();

    // B's edit is newer, A syncs first.
    a.local.put('projects', project('p1', 200, { title: 'from A' }));
    b.local.put('projects', project('p1', 300, { title: 'from B' }));
    await a.engine.syncNow();
    const bReport = await b.engine.syncNow();
    expect(bReport).toMatchObject({ conflictsKeptLocal: 1, pushed: 1 });
    await a.engine.syncNow();
    expect(a.local.record('projects', 'p1')?.title).toBe('from B');
    expect(b.local.record('projects', 'p1')?.title).toBe('from B');
    expect(cloud.row(ALICE.id, 'projects', 'p1')?.updatedAt).toBe(300);

    // A's edit is newer, the older device syncs first.
    a.local.put('projects', project('p1', 500, { title: 'A again' }));
    b.local.put('projects', project('p1', 400, { title: 'B again' }));
    await b.engine.syncNow();
    expect(cloud.row(ALICE.id, 'projects', 'p1')?.updatedAt).toBe(400);
    const aReport = await a.engine.syncNow();
    expect(aReport).toMatchObject({ conflictsKeptLocal: 1, pushed: 1 });
    await b.engine.syncNow();
    expect(a.local.record('projects', 'p1')).toEqual(b.local.record('projects', 'p1'));
    expect(b.local.record('projects', 'p1')?.title).toBe('A again');
  });

  it('an exact tie converges on the copy the server already holds', async () => {
    const { cloud, a, b } = await pair();
    a.local.put('projects', project('p1', 700, { title: 'A' }));
    b.local.put('projects', project('p1', 700, { title: 'B' }));
    await a.engine.syncNow();
    const report = await b.engine.syncNow();
    expect(report).toMatchObject({ pulled: 1, pushed: 0 });
    await a.engine.syncNow();
    expect(cloud.row(ALICE.id, 'projects', 'p1')?.data).toMatchObject({ title: 'A' });
    expect(a.local.record('projects', 'p1')?.title).toBe('A');
    expect(b.local.record('projects', 'p1')?.title).toBe('A');
  });

  it('on an exact tie a deletion beats an edit, in both sync orders', async () => {
    const { cloud, a, b } = await pair();
    // Order 1: the editing device syncs first.
    a.local.softDelete('projects', 'p1', 800);
    b.local.put('projects', project('p1', 800, { title: 'edited' }));
    await b.engine.syncNow();
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(cloud.row(ALICE.id, 'projects', 'p1')?.deletedAt).toBe(800);
    expect(a.local.record('projects', 'p1')?.deletedAt).toBe(800);
    expect(b.local.record('projects', 'p1')?.deletedAt).toBe(800);

    // Order 2: the deleting device syncs first.
    a.local.softDelete('projects', 'p2', 900);
    b.local.put('projects', project('p2', 900, { title: 'edited' }));
    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect(cloud.row(ALICE.id, 'projects', 'p2')?.deletedAt).toBe(900);
    expect(a.local.record('projects', 'p2')?.deletedAt).toBe(900);
    expect(b.local.record('projects', 'p2')?.deletedAt).toBe(900);
  });

  it('a device whose clock runs behind loses its edit and converges (documented limit of LWW)', async () => {
    const { a, b } = await pair();
    // B already pulled p1@100; its clock says 90 when the user edits.
    b.local.put('projects', project('p1', 90, { title: 'late' }));
    const report = await b.engine.syncNow();
    expect(report).toMatchObject({ rejectedByRemote: 1, pushed: 0, error: null });
    expect(b.local.record('projects', 'p1')).toEqual(a.local.record('projects', 'p1'));
    expect(b.engine.getState().pendingPush).toBe(0);
    expect(await b.engine.syncNow()).toMatchObject({ pushed: 0, pulled: 0, rejectedByRemote: 0 });
  });
});

describe('deletions', () => {
  it('propagate as tombstones and are not undone by an older offline edit', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    const b = await device(cloud);
    a.local.put('projects', project('p1', 100));
    a.local.put('sources', source('s1', 'p1', 100));
    await a.engine.syncNow();
    await b.engine.syncNow();

    b.local.put('sources', source('s1', 'p1', 250, { title: 'offline rename' }));
    a.local.softDelete('sources', 's1', 300);
    await a.engine.syncNow();
    await b.engine.syncNow();

    const tombstone = { id: 's1', createdAt: 1, updatedAt: 300, deletedAt: 300, projectId: 'p1' };
    expect(b.local.record('sources', 's1')).toEqual(tombstone);
    expect(cloud.row(ALICE.id, 'sources', 's1')).toMatchObject({ deletedAt: 300, data: tombstone });
    expect(await b.engine.syncNow()).toMatchObject({ pushed: 0, pulled: 0 });
  });

  it('a newer edit after a deletion brings the record back everywhere', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    const b = await device(cloud);
    a.local.put('projects', project('p1', 100));
    await a.engine.syncNow();
    await b.engine.syncNow();
    a.local.softDelete('projects', 'p1', 200);
    await a.engine.syncNow();
    b.local.put('projects', project('p1', 300, { title: 'restored' }));
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect(a.local.record('projects', 'p1')).toMatchObject({ title: 'restored', updatedAt: 300 });
    expect(a.local.record('projects', 'p1')).not.toHaveProperty('deletedAt');
  });
});

/* ------------------------------------------------------------------ */
/* offline                                                             */
/* ------------------------------------------------------------------ */

describe('offline', () => {
  it('queues local edits without touching the network and pushes them once online', async () => {
    const cloud = new FakeCloud();
    let online = false;
    const { local, engine } = await device(cloud, { isOnline: () => online });
    local.put('projects', project('p1', 100));
    local.put('projects', project('p2', 110));

    const offline = await engine.syncNow();
    expect(offline).toMatchObject({ skipped: 'offline', pushed: 0 });
    expect(cloud.calls).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ status: 'offline', pendingPush: 2 });

    local.softDelete('projects', 'p2', 120);
    online = true;
    const report = await engine.syncNow();
    expect(report).toMatchObject({ pushed: 2, skipped: null });
    expect(cloud.row(ALICE.id, 'projects', 'p2')?.deletedAt).toBe(120);
    expect(engine.getState()).toMatchObject({ status: 'idle', pendingPush: 0 });
  });

  it('syncs by itself when the browser reports it is back online', async () => {
    const cloud = new FakeCloud();
    let online = false;
    const events = new EventTarget();
    const { local, engine } = await device(cloud, { isOnline: () => online, events });
    engine.start();
    local.put('projects', project('p1', 100));
    await vi.waitFor(() => expect(engine.getState().status).toBe('offline'));
    expect(cloud.calls).toHaveLength(0);

    online = true;
    events.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(cloud.row(ALICE.id, 'projects', 'p1')).toBeDefined());
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    engine.stop();
  });
});

/* ------------------------------------------------------------------ */
/* untrusted remote data                                               */
/* ------------------------------------------------------------------ */

describe('validation of pulled rows', () => {
  it('drops and counts invalid rows, applies the valid ones and never re-reads the bad ones', async () => {
    const cloud = new FakeCloud();
    const good = project('good', 100);
    const base = { deletedAt: null };
    cloud.injectRaw(ALICE.id, { ...base, store: 'projects', id: 'bad1', updatedAt: 100, data: { ...project('bad1', 100), title: 42 } });
    cloud.injectRaw(ALICE.id, { ...base, store: 'analyses', id: 'x', updatedAt: 100, data: { id: 'x', createdAt: 1, updatedAt: 100 } });
    cloud.injectRaw(ALICE.id, { ...base, store: 'projects', id: 'bad3', updatedAt: 100, data: project('someone-else', 100) });
    cloud.injectRaw(ALICE.id, { ...base, store: 'projects', id: 'bad4', updatedAt: 100, data: project('bad4', 100, { thumbnail: 'javascript:alert(1)' }) });
    cloud.injectRaw(ALICE.id, { ...base, store: 'projects', id: 'bad5', updatedAt: 999, data: project('bad5', 100) });
    cloud.injectRaw(ALICE.id, { ...base, store: 'sources', id: 'bad6', updatedAt: 100, data: source('bad6', 'p', 100, { kind: 'youtube', youtubeId: '"><script>' }) });
    cloud.injectRaw(ALICE.id, { ...base, store: 'projects', id: 'good', updatedAt: 100, data: good });
    cloud.injectRaw(ALICE.id, { store: 'projects', id: 'bad8', updatedAt: 'soon', deletedAt: null, data: {} });
    cloud.injectRaw(ALICE.id, { store: 'settings', id: 'app', updatedAt: 5, deletedAt: 5, data: { theme: 'dark', updatedAt: 5 } });
    cloud.injectRaw(ALICE.id, { ...base, store: 'sections', id: '../../etc', updatedAt: 100, data: { id: '../../etc' } });

    const { local, engine } = await device(cloud);
    const report = await engine.syncNow();

    expect(report).toMatchObject({ invalidDropped: 9, pulled: 1, error: null });
    expect(local.all('projects')).toEqual([good]);
    expect(local.all('sources')).toEqual([]);
    expect(local.all('sections')).toEqual([]);
    expect(local.settings.theme).toBe('system');
    // The cursor moved past every row, the malformed ones included.
    expect(local.meta.get(SYNC_META.cursor(ALICE.id))).toBe(cloud.headSeq);
    expect(await engine.syncNow()).toMatchObject({ invalidDropped: 0, pulled: 0 });
  });

  it('steps over a malformed row even when it is the newest one', async () => {
    const cloud = new FakeCloud();
    cloud.injectRaw(ALICE.id, { store: 'projects', id: 'ok', updatedAt: 1, deletedAt: null, data: project('ok', 1) });
    cloud.injectRaw(ALICE.id, { store: 'projects', id: 'broken', updatedAt: null, deletedAt: 'never', data: 'x' });
    const { local, engine } = await device(cloud);
    expect(await engine.syncNow()).toMatchObject({ pulled: 1, invalidDropped: 1, error: null });
    expect(local.meta.get(SYNC_META.cursor(ALICE.id))).toBe(cloud.headSeq);
    expect(await engine.syncNow()).toMatchObject({ pulled: 0, invalidDropped: 0, error: null });
  });

  it('reports an error instead of looping when the remote sends rows without a usable cursor', async () => {
    const broken: RemoteAdapter = {
      pull: async () => [{ store: 'projects', id: 'p', updatedAt: 1, deletedAt: null, data: project('p', 1), seq: 'x' as unknown as number }],
      push: async () => [],
    };
    const engine = new SyncEngine(new MemoryDevice(), broken, { user: ALICE, isEnabled: () => true, isOnline: () => true, events: null });
    const report = await engine.syncNow();
    expect(report.error).toMatch(/cursor/);
    expect(engine.getState().status).toBe('error');
  });

  it('does not let a pulled settings row switch device-local choices', async () => {
    const cloud = new FakeCloud();
    cloud.injectRaw(ALICE.id, {
      store: 'settings',
      id: 'app',
      updatedAt: 5000,
      deletedAt: null,
      data: {
        theme: 'neon',
        dailyGoalMin: 1e9,
        language: 'en',
        cloudSyncEnabled: false,
        voiceCommandsConsent: true,
        profile: 'advanced',
        camera: { deviceId: 'their-camera', facing: 'environment', mirrorPreview: true, recordAudio: true },
        updatedAt: 5000,
      },
    });
    const { local, engine } = await device(cloud);
    local.editSettings({ cloudSyncEnabled: true, voiceCommandsConsent: false, profile: 'lite', camera: { deviceId: 'mine', facing: 'user', mirrorPreview: true, recordAudio: false }, updatedAt: 10 });
    const report = await engine.syncNow();
    expect(report.pulled).toBe(1);
    const expected: Partial<Settings> = {
      theme: 'system', // unknown value -> default, never stored as given
      dailyGoalMin: 600, // clamped
      language: 'en',
      cloudSyncEnabled: true,
      voiceCommandsConsent: false,
      profile: 'lite',
      updatedAt: 5000,
    };
    expect(local.settings).toMatchObject(expected);
    expect(local.settings.camera).toEqual({ deviceId: 'mine', facing: 'environment', mirrorPreview: true, recordAudio: true });
  });
});

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */

describe('settings row', () => {
  it('merges last-writer-wins and keeps each device its own device-local choices', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    const b = await device(cloud);
    a.local.editSettings({
      theme: 'light',
      language: 'en',
      dailyGoalMin: 20,
      profile: 'lite',
      voiceCommandsConsent: true,
      cloudSyncEnabled: true,
      camera: { deviceId: 'cam-A', facing: 'user', mirrorPreview: false, recordAudio: false },
      updatedAt: 1000,
    });
    b.local.editSettings({
      cloudSyncEnabled: true,
      profile: 'advanced',
      camera: { deviceId: 'cam-B', facing: 'user', mirrorPreview: true, recordAudio: false },
      updatedAt: 500,
    });
    await a.engine.syncNow();
    const pulled = await b.engine.syncNow();
    expect(pulled).toMatchObject({ pulled: 1, pushed: 0, conflictsKeptLocal: 0 });
    expect(b.local.settings).toMatchObject({
      theme: 'light',
      language: 'en',
      dailyGoalMin: 20,
      profile: 'advanced',
      voiceCommandsConsent: false,
      cloudSyncEnabled: true,
      updatedAt: 1000,
    });
    expect(b.local.settings.camera).toEqual({ deviceId: 'cam-B', facing: 'user', mirrorPreview: false, recordAudio: false });

    const calls = b.local.applySettingsCalls;
    expect(await b.engine.syncNow()).toMatchObject({ pulled: 0, pushed: 0 });
    expect(b.local.applySettingsCalls).toBe(calls);

    // B's newer change reaches A.
    b.local.editSettings({ theme: 'dark', updatedAt: 2000 });
    expect(await b.engine.syncNow()).toMatchObject({ pushed: 1 });
    await a.engine.syncNow();
    expect(a.local.settings).toMatchObject({ theme: 'dark', profile: 'lite', voiceCommandsConsent: true, updatedAt: 2000 });

    // An older remote row does not override a newer local change: the local one wins and goes up.
    a.local.editSettings({ dailyGoalMin: 45, updatedAt: 3000 });
    b.local.editSettings({ dailyGoalMin: 30, updatedAt: 2500 });
    await b.engine.syncNow();
    expect(await a.engine.syncNow()).toMatchObject({ conflictsKeptLocal: 1, pushed: 1 });
    await b.engine.syncNow();
    expect(b.local.settings.dailyGoalMin).toBe(45);
    expect(a.local.settings.dailyGoalMin).toBe(45);
  });

  it('does not upload untouched default settings', async () => {
    const cloud = new FakeCloud();
    const { engine } = await device(cloud);
    expect(await engine.syncNow()).toMatchObject({ pushed: 0 });
    expect(cloud.rowsOf(ALICE.id)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* retry, backoff, scheduling                                          */
/* ------------------------------------------------------------------ */

describe('retry with backoff', () => {
  it('retries a transient failure with exponential backoff and recovers', async () => {
    vi.useFakeTimers({ now: 0 });
    const cloud = new FakeCloud();
    const { local, engine } = await device(cloud, { retryBaseMs: 1000, retryMaxMs: 8000, now: () => Date.now() });
    local.put('projects', project('p1', 100));
    let failuresLeft = 3;
    const attempts: number[] = [];
    cloud.beforeCall = (op) => {
      if (op !== 'pull') return;
      attempts.push(Date.now());
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new SyncRemoteError('503 Service Unavailable');
      }
    };

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.getState()).toMatchObject({ status: 'error', lastError: '503 Service Unavailable' });
    expect(engine.getState().lastReport?.error).toBe('503 Service Unavailable');

    await vi.advanceTimersByTimeAsync(999);
    expect(attempts).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toEqual([0, 1000]);

    // A local change during the backoff does not jump the queue.
    local.put('projects', project('p2', 110));
    await vi.advanceTimersByTimeAsync(1999);
    expect(attempts).toEqual([0, 1000]);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toEqual([0, 1000, 3000]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(attempts).toEqual([0, 1000, 3000, 7000]);

    expect(engine.getState()).toMatchObject({ status: 'idle', lastError: null, pendingPush: 0 });
    expect(keys(cloud.rowsOf(ALICE.id))).toEqual(['projects:p1', 'projects:p2']);
    // Back to normal: no more retries.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts).toHaveLength(4);
    engine.stop();
  });

  it('caps the delay and lets a manual sync bypass the backoff', async () => {
    vi.useFakeTimers({ now: 0 });
    const cloud = new FakeCloud();
    const { engine } = await device(cloud, { retryBaseMs: 1000, retryMaxMs: 4000, now: () => Date.now() });
    const attempts: number[] = [];
    let failing = true;
    cloud.beforeCall = () => {
      attempts.push(Date.now());
      if (failing) throw new SyncRemoteError('timeout');
    };
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000 + 4000 + 4000);
    expect(attempts).toEqual([0, 1000, 3000, 7000, 11000, 15000]);

    failing = false;
    const report = await engine.syncNow();
    expect(report.error).toBeNull();
    expect(attempts.at(-1)).toBe(15000);
    engine.stop();
  });

  it('does not count being offline as a failure', async () => {
    const cloud = new FakeCloud();
    let online = true;
    const { local, engine } = await device(cloud, { isOnline: () => online });
    local.put('projects', project('p1', 100));
    cloud.beforeCall = () => {
      online = false;
      throw new TypeError('Failed to fetch');
    };
    const report = await engine.syncNow();
    expect(report.error).toBe('Failed to fetch');
    expect(engine.getState()).toMatchObject({ status: 'offline', lastError: null });
  });
});

describe('scheduling', () => {
  it('syncs after a debounced local change, and not after its own writes', async () => {
    vi.useFakeTimers({ now: 0 });
    const cloud = new FakeCloud();
    const a = await device(cloud);
    const { local, engine } = await device(cloud, { debounceMs: 2000, now: () => Date.now() });
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    const initial = cloud.calls.length;

    local.put('projects', project('p1', 100));
    await vi.advanceTimersByTimeAsync(1000);
    local.put('projects', project('p2', 100)); // restarts the quiet period
    await vi.advanceTimersByTimeAsync(1999);
    expect(cloud.calls.length).toBe(initial);
    await vi.advanceTimersByTimeAsync(1);
    expect(keys(cloud.rowsOf(ALICE.id))).toEqual(['projects:p1', 'projects:p2']);

    // Another device changes something; this engine's own write of it does not trigger another run.
    await a.engine.syncNow();
    a.local.put('projects', project('p1', 200, { title: 'remote' }));
    await a.engine.syncNow();
    const before = cloud.calls.length;
    await engine.syncNow();
    expect(local.record('projects', 'p1')?.title).toBe('remote');
    const after = cloud.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cloud.calls.length).toBe(after);
    expect(after).toBeGreaterThan(before);
    engine.stop();
  });

  it('a call during a running sync returns that run', async () => {
    const cloud = new FakeCloud();
    const { engine } = await device(cloud);
    const first = engine.syncNow();
    expect(engine.syncNow()).toBe(first);
    await first;
  });

  it('does nothing while disabled or signed out', async () => {
    const cloud = new FakeCloud();
    const disabled = engineFor(new MemoryDevice(), cloud.connect(ALICE.id), { isEnabled: () => false });
    expect(disabled.getState().status).toBe('disabled');
    expect(await disabled.syncNow()).toMatchObject({ skipped: 'disabled' });
    const signedOut = engineFor(new MemoryDevice(), cloud.connect(ALICE.id), { user: null });
    expect(signedOut.getState().status).toBe('signed-out');
    expect(await signedOut.syncNow()).toMatchObject({ skipped: 'signed-out' });
    expect(cloud.calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* stop / abort                                                        */
/* ------------------------------------------------------------------ */

describe('stop and abort', () => {
  it('stop() interrupts a running sync; nothing is retried; a later sync completes it', async () => {
    vi.useFakeTimers({ now: 0 });
    const cloud = new FakeCloud();
    const { local, engine } = await device(cloud, { now: () => Date.now() });
    local.put('projects', project('p1', 100));
    const hold = gate();
    cloud.beforeCall = (op) => (op === 'pull' ? hold.promise : undefined);

    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.getState().status).toBe('syncing');
    const running = engine.syncNow();
    engine.stop();
    const report = await running;
    expect(report).toMatchObject({ aborted: true, error: 'Sync was stopped.', pushed: 0 });
    expect(engine.getState()).toMatchObject({ status: 'idle', lastError: null });
    expect(cloud.rowsOf(ALICE.id)).toEqual([]);

    hold.open();
    cloud.beforeCall = null;
    const calls = cloud.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(cloud.calls.length).toBe(calls); // stopped: no retry, no poll

    expect(await engine.syncNow()).toMatchObject({ pushed: 1, aborted: false });
  });

  it('an interrupted push keeps what was accepted and the next run sends only the rest', async () => {
    const cloud = new FakeCloud();
    const { local, engine } = await device(cloud, { pushBatchSize: 2 });
    for (let i = 1; i <= 5; i += 1) local.put('bookmarks', bookmark(`b${i}`, 'p', 's', 100 + i));
    const hold = gate();
    let pushes = 0;
    cloud.beforeCall = (op) => {
      if (op === 'push') pushes += 1;
      return op === 'push' && pushes === 2 ? hold.promise : undefined;
    };

    const running = engine.syncNow();
    await vi.waitFor(() => expect(pushes).toBe(2));
    engine.stop();
    const report = await running;
    expect(report).toMatchObject({ aborted: true, pushed: 2 });
    expect(cloud.rowsOf(ALICE.id)).toHaveLength(2);
    expect(engine.getState().pendingPush).toBe(3);

    cloud.beforeCall = null;
    const next = await engine.syncNow();
    expect(next).toMatchObject({ pushed: 3, rejectedByRemote: 0 });
    expect(cloud.rowsOf(ALICE.id)).toHaveLength(5);
    expect(cloud.headSeq).toBe(5); // every row was accepted exactly once
  });

  it('a sign-in by another account mid-sync stops the run and never mixes the accounts', async () => {
    const cloud = new FakeCloud();
    const { local, remote, engine } = await device(cloud, { adoptLocalData: false });
    local.put('projects', project('p0', 50)); // on the device before Alice linked it: held
    await engine.syncNow();
    local.put('projects', project('p1', 100)); // Alice's
    const hold = gate();
    cloud.beforeCall = (op) => (op === 'pull' ? hold.promise : undefined);

    const running = engine.syncNow();
    await vi.waitFor(() => expect(cloud.calls.length).toBeGreaterThan(1));
    remote.session = BOB.id;
    engine.setUser(BOB);
    const report = await running;
    expect(report).toMatchObject({ aborted: true, pushed: 0 });
    expect(report.error).toMatch(/account changed/);
    cloud.beforeCall = null;

    // Bob starts from scratch: everything already on this device is held back.
    const bobReport = await engine.syncNow();
    expect(bobReport).toMatchObject({ pushed: 0, heldBack: 2 });
    expect(cloud.rowsOf(BOB.id)).toEqual([]);
    expect(cloud.rowsOf(ALICE.id)).toEqual([]);
    expect(local.meta.has(SYNC_META.cursor(ALICE.id))).toBe(false);
  });

  it('the backend refuses a push for an account the session does not belong to', async () => {
    const cloud = new FakeCloud();
    const local = new MemoryDevice();
    local.put('projects', project('p1', 100));
    // The engine still believes it is Alice, the session already is Bob's.
    const engine = engineFor(local, cloud.connect(BOB.id));
    const report = await engine.syncNow();
    expect(report.error).toMatch(/different user/);
    expect(cloud.rowsOf(BOB.id)).toEqual([]);
    expect(cloud.rowsOf(ALICE.id)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* idempotency, batching, bookkeeping                                  */
/* ------------------------------------------------------------------ */

describe('idempotency', () => {
  it('a second and third sync change nothing, locally or remotely', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    const b = await device(cloud);
    a.local.put('projects', project('p1', 100, { thumbnail: BIG_JPEG }));
    a.local.put('sources', source('s1', 'p1', 100));
    a.local.put('keyframes', keyframe('k1', 'p1', 's1', 100));
    a.local.put('bookmarks', bookmark('b1', 'p1', 's1', 100));
    a.local.softDelete('bookmarks', 'b1', 120);
    a.local.editSettings({ theme: 'light', updatedAt: 90 });
    await a.engine.syncNow();
    await b.engine.syncNow();

    for (const d of [a, b]) {
      // The first follow-up run may read its own pushes back; it must not write anything.
      const snapshot = d.local.snapshot();
      const writes = d.local.syncWrites;
      const seq = cloud.headSeq;
      const settingsCalls = d.local.applySettingsCalls;
      for (let run = 0; run < 2; run += 1) {
        const report = await d.engine.syncNow();
        expect(report).toMatchObject({ pulled: 0, pushed: 0, rejectedByRemote: 0, conflictsKeptLocal: 0, invalidDropped: 0, error: null });
      }
      expect(d.local.snapshot()).toBe(snapshot);
      expect(d.local.syncWrites).toBe(writes);
      expect(d.local.applySettingsCalls).toBe(settingsCalls);
      expect(cloud.headSeq).toBe(seq);
    }
    // Device-local fields survived the round trip of A's own rows.
    expect(a.local.record('projects', 'p1')?.thumbnail).toBe(BIG_JPEG);
    expect(a.local.record('sources', 's1')?.storage).toBe('opfs');
    expect(a.local.record('keyframes', 'k1')?.thumb).toBeDefined();
    expect(BIG_JPEG.length).toBeGreaterThan(MAX_SYNCED_THUMBNAIL_BYTES);

    // The last run only asked for news.
    const calls = cloud.calls.length;
    await a.engine.syncNow();
    expect(cloud.calls.slice(calls)).toEqual([{ op: 'pull', userId: ALICE.id, size: 200 }]);
  });

  it('a field this version does not sync survives its own row coming back', async () => {
    // E.g. a field added to the app before the validators learned about it: it cannot be
    // uploaded, but reading the device's own push back must not erase it either.
    const cloud = new FakeCloud();
    const { local, engine } = await device(cloud);
    const withExtra = { ...project('p1', 100), localOnlyHint: 'keep me' } as ReturnType<typeof project>;
    local.put('projects', withExtra);
    await engine.syncNow();
    expect(cloud.row(ALICE.id, 'projects', 'p1')?.data).not.toHaveProperty('localOnlyHint');
    await engine.syncNow();
    expect(local.record('projects', 'p1')).toEqual(withExtra);
  });

  it('keeps device-local fields when another device changes the record', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    const b = await device(cloud);
    a.local.put('projects', project('p1', 100, { thumbnail: BIG_JPEG }));
    a.local.put('sources', source('s1', 'p1', 100, { storage: 'opfs' }));
    await a.engine.syncNow();
    await b.engine.syncNow();
    b.local.put('projects', { ...b.local.record('projects', 'p1')!, title: 'renamed', updatedAt: 200 });
    b.local.put('sources', { ...b.local.record('sources', 's1')!, title: 'renamed', updatedAt: 200 });
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect(a.local.record('projects', 'p1')).toMatchObject({ title: 'renamed', thumbnail: BIG_JPEG });
    expect(a.local.record('sources', 's1')).toMatchObject({ title: 'renamed', storage: 'opfs' });
    expect(b.local.record('sources', 's1')?.storage).toBe('none');
  });
});

describe('batching', () => {
  it('pushes and pulls in pages and persists the cursor per page', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud, { pushBatchSize: 10 });
    for (let i = 0; i < 25; i += 1) a.local.put('bookmarks', bookmark(`b${String(i).padStart(2, '0')}`, 'p', 's', 100));
    await a.engine.syncNow();
    expect(cloud.calls.filter((c) => c.op === 'push').map((c) => c.size)).toEqual([10, 10, 5]);

    const b = await device(cloud, { pullLimit: 7 });
    const before = cloud.calls.length;
    const report = await b.engine.syncNow();
    expect(report.pulled).toBe(25);
    expect(cloud.calls.slice(before).map((c) => c.op)).toEqual(['pull', 'pull', 'pull', 'pull']);
    expect(b.local.meta.get(SYNC_META.cursor(ALICE.id))).toBe(cloud.headSeq);
  });

  it('never sends more than the server accepts per call', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud, { pushBatchSize: 10_000 });
    for (let i = 0; i < 1203; i += 1) a.local.put('bookmarks', bookmark(`b${i}`, 'p', 's', 100));
    const report = await a.engine.syncNow();
    expect(report).toMatchObject({ pushed: 1203, error: null });
    expect(Math.max(...cloud.calls.filter((c) => c.op === 'push').map((c) => c.size))).toBeLessThanOrEqual(500);
  });

  it('keeps a record that is too large for one row on the device and reports it', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    a.local.put('projects', project('huge', 100, { notes: 'x'.repeat(20_000) }));
    a.local.put('sessions', {
      id: 'sess',
      createdAt: 1,
      updatedAt: 100,
      projectId: 'p',
      sourceId: 's',
      startedAt: 0,
      endedAt: 3_600_000,
      activeSec: 60,
      mode: 'watch',
      loopsCompleted: 0,
      rateSeconds: {},
      // 30 000 sections x ~40 bytes of jsonb: above the 560 kB row limit.
      sections: Object.fromEntries(Array.from({ length: 30_000 }, (_, i) => [`s${i}`, { loops: 1, activeSec: 1, maxRate: 1 }])),
    });
    const report = await a.engine.syncNow();
    expect(report).toMatchObject({ pushed: 1, unsyncable: 1, error: null });
    expect(cloud.row(ALICE.id, 'sessions', 'sess')).toBeUndefined();
  });
});

describe('local failures', () => {
  it('a failed local write does not move the cursor, so the page is pulled again', async () => {
    const cloud = new FakeCloud();
    const a = await device(cloud);
    a.local.put('projects', project('p1', 100));
    await a.engine.syncNow();
    const b = await device(cloud);
    b.local.failNextMerge = true;
    const failed = await b.engine.syncNow();
    expect(failed.error).toBe('local transaction failed');
    expect(b.local.meta.get(SYNC_META.cursor(ALICE.id))).toBeUndefined();
    expect(await b.engine.syncNow()).toMatchObject({ pulled: 1, error: null });
    expect(b.local.record('projects', 'p1')).toEqual(a.local.record('projects', 'p1'));
  });
});

describe('accounts', () => {
  it('sign-out keeps local data and forgets the link; signing in again re-links without re-uploading', async () => {
    const cloud = new FakeCloud();
    const { local, engine } = await device(cloud, { adoptLocalData: false });
    local.put('projects', project('p1', 100));
    await engine.syncNow();
    await engine.adoptLocalData();
    expect(cloud.rowsOf(ALICE.id)).toHaveLength(1);

    engine.setUser(null);
    expect(engine.getState()).toMatchObject({ status: 'signed-out', user: null, lastSyncedAt: null });
    await engine.syncNow();
    expect(local.meta.has(SYNC_META.user)).toBe(false);
    expect(local.meta.has(SYNC_META.cursor(ALICE.id))).toBe(false);
    expect(local.all('projects')).toHaveLength(1);

    local.put('projects', project('p2', 200)); // made while signed out
    engine.setUser(ALICE);
    const report = await engine.syncNow();
    // p1 is in the account, so it is not foreign; p2 is not, so it waits for confirmation.
    expect(report).toMatchObject({ pushed: 0, pulled: 0, heldBack: 1 });
    expect(cloud.headSeq).toBe(1);
  });
});
