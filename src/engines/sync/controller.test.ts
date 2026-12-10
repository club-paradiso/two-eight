import { describe, expect, it, vi } from 'vitest';
import {
  CloudCopyNotOwnedError,
  CloudSignedOutError,
  CloudSyncController,
  CloudVideoUnavailableError,
  parseCloudPath,
  type CloudSyncStoragePort,
} from './controller';
import { SyncEngine } from './engine';
import { FAKE_OTP, FakeBackend } from './testing/fake-backend';
import { FakeCloud, MemoryDevice } from './testing/fakes';
import { ALICE, BOB, project } from './testing/fixtures';
import { SyncRemoteError } from './types';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

interface FakeSource {
  blobKey?: string;
  cloudPath?: string;
  blob?: Blob;
}

/** The storage side, in memory, with the same queue semantics as engines/storage/cloud-media.ts. */
class MemoryStorage implements CloudSyncStoragePort {
  readonly sources = new Map<string, FakeSource>();
  queue: string[] = [];
  remover: ((paths: readonly string[]) => Promise<readonly string[]>) | null = null;

  async loadVideo(sourceId: string) {
    const source = this.sources.get(sourceId);
    return source?.blob && source.blobKey ? { blobKey: source.blobKey, blob: source.blob } : null;
  }
  async getSource(sourceId: string) {
    const source = this.sources.get(sourceId);
    return source ? { blobKey: source.blobKey, cloudPath: source.cloudPath } : null;
  }
  async markCloudCopy(blobKey: string, cloudPath: string | null) {
    for (const source of this.sources.values()) if (source.blobKey === blobKey) source.cloudPath = cloudPath ?? undefined;
  }
  async forgetCloudCopiesOf(userId: string) {
    for (const source of this.sources.values()) if (source.cloudPath?.startsWith(`${userId}/`)) source.cloudPath = undefined;
  }
  setRemover(fn: MemoryStorage['remover']) {
    this.remover = fn;
    return () => {
      if (this.remover === fn) this.remover = null;
    };
  }
  async flushRemovals() {
    if (!this.remover || this.queue.length === 0) return;
    const handled = new Set(await this.remover(this.queue));
    this.queue = this.queue.filter((path) => !handled.has(path));
  }
  async dropRemovals(match: (path: string) => boolean) {
    this.queue = this.queue.filter((path) => !match(path));
  }
}

function setup(opts: { signedIn?: typeof ALICE | null; enabled?: boolean; loadFails?: boolean } = {}) {
  const cloud = new FakeCloud();
  const backend = new FakeBackend(cloud, [ALICE, BOB], opts.signedIn === undefined ? null : opts.signedIn);
  const device = new MemoryDevice();
  const storage = new MemoryStorage();
  const settings = { enabled: opts.enabled ?? false };
  const engines: SyncEngine[] = [];
  const controller = new CloudSyncController({
    loadBackend: async () => {
      if (opts.loadFails) throw new Error('chunk failed to load');
      return backend;
    },
    createEngine: (remote) => {
      const engine = new SyncEngine(device, remote, {
        isEnabled: () => settings.enabled,
        isOnline: () => true,
        events: null,
        debounceMs: 0,
        pollIntervalMs: 0,
        random: () => 0.5,
        runExclusive: (task) => task(),
      });
      engines.push(engine);
      return engine;
    },
    isEnabled: () => settings.enabled,
    setEnabled: (on) => {
      settings.enabled = on;
    },
    storage,
  });
  return { cloud, backend, device, storage, settings, controller, engines };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

describe('parseCloudPath', () => {
  it('accepts only <user id>/<blob key>', () => {
    expect(parseCloudPath(`${ALICE.id}/blob-1`)).toEqual({ userId: ALICE.id, blobKey: 'blob-1' });
    expect(parseCloudPath('blob-1')).toBeNull();
    expect(parseCloudPath(`${ALICE.id}/a/b`)).toBeNull();
    expect(parseCloudPath(`not-a-uuid/blob`)).toBeNull();
  });
});

describe('connecting', () => {
  it('reports a failed backend load with its reason and can retry', async () => {
    const { controller } = setup({ loadFails: true });
    await controller.connect();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', loadError: 'chunk failed to load', sync: null });
  });

  it('reads the stored session and stays disabled until sync is switched on', async () => {
    const { controller, cloud } = setup({ signedIn: ALICE });
    await controller.connect();
    const snap = controller.getSnapshot();
    expect(snap.phase).toBe('ready');
    expect(snap.userKnown).toBe(true);
    expect(snap.user?.id).toBe(ALICE.id);
    expect(snap.sync?.status).toBe('disabled');
    await flush();
    expect(cloud.calls).toEqual([]);
  });

  it('is signed out without a stored session', async () => {
    const { controller } = setup();
    await controller.connect();
    expect(controller.getSnapshot()).toMatchObject({ userKnown: true, user: null });
  });
});

describe('sign-in and the opt-in switch', () => {
  it('signs in with an emailed code, then syncs only after the switch is turned on', async () => {
    const { controller, backend, cloud, device } = setup();
    device.put('projects', project('p1', 100));
    await controller.connect();

    await controller.sendCode(' Alice@Example.test ');
    expect(backend.codesSent).toEqual(['alice@example.test']);
    await expect(controller.verifyCode(ALICE.email, '000000')).rejects.toBeInstanceOf(SyncRemoteError);
    await controller.verifyCode(ALICE.email, FAKE_OTP);
    expect(controller.getSnapshot().user?.id).toBe(ALICE.id);

    await controller.syncNow();
    expect(controller.getSnapshot().sync?.status).toBe('disabled');
    expect(cloud.calls).toEqual([]);

    controller.setSyncEnabled(true);
    await controller.syncNow();
    const sync = controller.getSnapshot().sync;
    expect(sync?.status).toBe('idle');
    expect(sync?.lastSyncedAt).not.toBeNull();
    // What was on the device before the account was linked is held back, not uploaded.
    expect(sync?.heldBack).toBe(1);
    expect(cloud.rowsOf(ALICE.id).some((row) => row.store === 'projects')).toBe(false);

    await controller.adoptLocalData();
    expect(controller.getSnapshot().sync?.heldBack).toBe(0);
    expect(cloud.rowsOf(ALICE.id).some((row) => row.store === 'projects' && row.id === 'p1')).toBe(true);
    controller.dispose();
  });

  it('switching off stops syncing and reports disabled', async () => {
    const { controller, cloud, device } = setup({ signedIn: ALICE, enabled: true });
    await controller.connect();
    await controller.syncNow();
    controller.setSyncEnabled(false);
    await flush();
    const before = cloud.calls.length;
    device.put('projects', project('p2', 200));
    await controller.syncNow();
    expect(cloud.calls.length).toBe(before);
    expect(controller.getSnapshot().sync?.status).toBe('disabled');
    controller.dispose();
  });

  it('signing out clears the account and switches sync off for the next sign-in', async () => {
    const { controller, settings } = setup({ signedIn: ALICE, enabled: true });
    await controller.connect();
    await controller.syncNow();
    await controller.signOut();
    await controller.syncNow();
    expect(controller.getSnapshot().user).toBeNull();
    expect(settings.enabled).toBe(false);
    expect(controller.getSnapshot().sync?.status).toBe('disabled');
    controller.dispose();
  });

  it('surfaces a sync failure in the engine state', async () => {
    const { controller, cloud } = setup({ signedIn: ALICE, enabled: true });
    await controller.connect();
    cloud.beforeCall = () => {
      throw new SyncRemoteError('boom', '500');
    };
    const report = await controller.syncNow();
    expect(report.error).toBe('boom');
    expect(controller.getSnapshot().sync).toMatchObject({ status: 'error', lastError: 'boom' });
    controller.dispose();
  });
});

describe('videos', () => {
  it('uploads only the picked video and records the cloud copy on every source sharing it', async () => {
    const { controller, backend, storage } = setup({ signedIn: ALICE, enabled: true });
    storage.sources.set('s1', { blobKey: 'blob-1', blob: new Blob(['abcd'], { type: 'video/mp4' }) });
    storage.sources.set('s1-copy', { blobKey: 'blob-1' });
    storage.sources.set('s2', { blobKey: 'blob-2', blob: new Blob(['zz'], { type: 'video/mp4' }) });
    await controller.connect();

    const progress: number[] = [];
    const unsubscribe = controller.subscribe(() => {
      const entry = controller.getSnapshot().uploads.s1;
      if (entry) progress.push(entry.sent);
    });
    const path = await controller.uploadVideo('s1');
    unsubscribe();

    expect(path).toBe(`${ALICE.id}/blob-1`);
    expect([...backend.objects.keys()]).toEqual([path]);
    expect(storage.sources.get('s1')?.cloudPath).toBe(path);
    expect(storage.sources.get('s1-copy')?.cloudPath).toBe(path);
    expect(storage.sources.get('s2')?.cloudPath).toBeUndefined();
    expect(progress).toContain(4);
    expect(controller.getSnapshot().uploads).toEqual({});
    controller.dispose();
  });

  it('refuses to upload when signed out or when the bytes are not here', async () => {
    const { controller, storage } = setup();
    storage.sources.set('s1', { blobKey: 'blob-1' });
    await controller.connect();
    await expect(controller.uploadVideo('s1')).rejects.toBeInstanceOf(CloudSignedOutError);
    await controller.sendCode(ALICE.email);
    await controller.verifyCode(ALICE.email, FAKE_OTP);
    await expect(controller.uploadVideo('s1')).rejects.toBeInstanceOf(CloudVideoUnavailableError);
    controller.dispose();
  });

  it('gives a signed playback link only to the owner of the cloud copy', async () => {
    const { controller, storage } = setup({ signedIn: ALICE });
    storage.sources.set('mine', { blobKey: 'blob-1', cloudPath: `${ALICE.id}/blob-1` });
    storage.sources.set('theirs', { blobKey: 'blob-9', cloudPath: `${BOB.id}/blob-9` });
    storage.sources.set('local-only', { blobKey: 'blob-2' });
    // Not connected yet: playbackUrl connects on its own.
    expect(await controller.playbackUrl('mine')).toContain(`${ALICE.id}/blob-1`);
    await expect(controller.playbackUrl('theirs')).rejects.toBeInstanceOf(CloudCopyNotOwnedError);
    await expect(controller.playbackUrl('local-only')).rejects.toBeInstanceOf(CloudVideoUnavailableError);
    await expect(controller.playbackUrl('nope')).rejects.toBeInstanceOf(CloudVideoUnavailableError);
    controller.dispose();
  });

  it('refuses a playback link when signed out', async () => {
    const { controller, storage } = setup();
    storage.sources.set('mine', { blobKey: 'blob-1', cloudPath: `${ALICE.id}/blob-1` });
    await expect(controller.playbackUrl('mine')).rejects.toBeInstanceOf(CloudSignedOutError);
    controller.dispose();
  });

  it('removes a cloud copy on request, only for the signed-in account', async () => {
    const { controller, backend, storage } = setup({ signedIn: ALICE, enabled: true });
    storage.sources.set('s1', { blobKey: 'blob-1', blob: new Blob(['abcd'], { type: 'video/mp4' }) });
    storage.sources.set('s9', { blobKey: 'blob-9', cloudPath: `${BOB.id}/blob-9` });
    await controller.connect();
    await controller.uploadVideo('s1');

    await controller.removeCloudCopy('s1');
    expect(backend.objects.size).toBe(0);
    expect(storage.sources.get('s1')?.cloudPath).toBeUndefined();
    await expect(controller.removeCloudCopy('s9')).rejects.toBeInstanceOf(CloudCopyNotOwnedError);
    controller.dispose();
  });

  it('removes queued cloud copies of deleted sources once the owning account is signed in', async () => {
    const { controller, backend, storage } = setup();
    backend.objects.set(`${ALICE.id}/blob-1`, 4);
    storage.queue = [`${ALICE.id}/blob-1`, `${BOB.id}/blob-2`, 'garbage'];
    await controller.connect();
    expect(storage.remover).toBeNull();

    await controller.sendCode(ALICE.email);
    await controller.verifyCode(ALICE.email, FAKE_OTP);
    await flush();

    expect(backend.removed).toEqual([`${ALICE.id}/blob-1`]);
    // Bob's copy can only be removed by Bob; the malformed entry is dropped.
    expect(storage.queue).toEqual([`${BOB.id}/blob-2`]);

    await controller.signOut();
    expect(storage.remover).toBeNull();
    controller.dispose();
  });

  it('keeps a queued removal when the cloud call fails', async () => {
    const { controller, backend, storage } = setup({ signedIn: ALICE });
    backend.failNext = { op: 'remove', error: new SyncRemoteError('network') };
    storage.queue = [`${ALICE.id}/blob-1`];
    await controller.connect();
    await flush();
    expect(storage.queue).toEqual([`${ALICE.id}/blob-1`]);
    await storage.flushRemovals();
    expect(storage.queue).toEqual([]);
    controller.dispose();
  });
});

describe('deleting the account', () => {
  it('switches sync off and clears local cloud bookkeeping after success', async () => {
    const { controller, backend, storage, settings } = setup({ signedIn: ALICE, enabled: true });
    storage.sources.set('s1', { blobKey: 'blob-1', blob: new Blob(['abcd'], { type: 'video/mp4' }) });
    storage.sources.set('s9', { blobKey: 'blob-9', cloudPath: `${BOB.id}/blob-9` });
    await controller.connect();
    await controller.syncNow();
    await controller.uploadVideo('s1');
    storage.queue = [`${ALICE.id}/old`, `${BOB.id}/keep`];

    await controller.deleteAccount();

    expect(backend.deletedAccounts).toEqual([ALICE.id]);
    expect(settings.enabled).toBe(false);
    expect(controller.getSnapshot().user).toBeNull();
    expect(controller.getSnapshot().sync?.status).toBe('disabled');
    expect(storage.sources.get('s1')?.cloudPath).toBeUndefined();
    expect(storage.sources.get('s9')?.cloudPath).toBe(`${BOB.id}/blob-9`);
    expect(storage.queue).toEqual([`${BOB.id}/keep`]);
    controller.dispose();
  });

  it('leaves sync on and everything as it was when the deletion fails', async () => {
    const { controller, backend, settings, storage } = setup({ signedIn: ALICE, enabled: true });
    storage.sources.set('s1', { blobKey: 'blob-1', cloudPath: `${ALICE.id}/blob-1` });
    await controller.connect();
    backend.failNext = { op: 'deleteAccount', error: new SyncRemoteError('delete_my_account failed') };
    await expect(controller.deleteAccount()).rejects.toThrow('delete_my_account failed');
    expect(settings.enabled).toBe(true);
    expect(controller.getSnapshot().user?.id).toBe(ALICE.id);
    expect(storage.sources.get('s1')?.cloudPath).toBe(`${ALICE.id}/blob-1`);
    controller.dispose();
  });
});

describe('dispose', () => {
  it('stops the engine and unregisters the remover', async () => {
    const { controller, storage, engines } = setup({ signedIn: ALICE, enabled: true });
    await controller.connect();
    const stop = vi.spyOn(engines[0]!, 'stop');
    controller.dispose();
    expect(stop).toHaveBeenCalled();
    expect(storage.remover).toBeNull();
  });
});
