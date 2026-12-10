'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { loadBlob } from '@/engines/storage/blob-store';
import {
  dropCloudMediaRemovals,
  flushCloudMediaRemovals,
  forgetCloudCopiesOf,
  markCloudCopy,
  setCloudMediaRemover,
} from '@/engines/storage/cloud-media';
import { getRecord } from '@/engines/storage/db';
import { isCloudConfigured } from '@/engines/sync/config';
import { CloudSyncController, type CloudSyncSnapshot } from '@/engines/sync/controller';
import { SyncEngine } from '@/engines/sync/engine';
import { createIndexedDbLocalAdapter } from '@/engines/sync/local-indexeddb';
import { useSettingsStore } from '@/stores/settings';

/**
 * The app's single cloud-sync controller. Null when the deployment has no (valid)
 * Supabase configuration — then nothing of the cloud is loaded or requested.
 * supabase-js itself is only fetched (a separate chunk, from this origin) by `connect()`.
 */
let instance: CloudSyncController | null | undefined;

const syncSwitchOn = () => isCloudConfigured() && useSettingsStore.getState().settings.cloudSyncEnabled;

export function getCloudSync(): CloudSyncController | null {
  if (instance !== undefined) return instance;
  if (!isCloudConfigured()) {
    instance = null;
    return instance;
  }
  instance = new CloudSyncController({
    loadBackend: async () => (await import('@/engines/sync/supabase-backend')).createSupabaseBackend(),
    createEngine: (remote) =>
      new SyncEngine(
        createIndexedDbLocalAdapter({
          getSettings: () => useSettingsStore.getState().settings,
          applySettings: (settings) => useSettingsStore.getState().replace(settings),
          subscribeSettings: (listener) =>
            useSettingsStore.subscribe((state, previous) => {
              if (state.settings !== previous.settings) listener();
            }),
        }),
        remote,
        { isEnabled: syncSwitchOn },
      ),
    isEnabled: syncSwitchOn,
    setEnabled: (on) => useSettingsStore.getState().update({ cloudSyncEnabled: on }),
    storage: {
      async loadVideo(sourceId) {
        const source = await getRecord('sources', sourceId);
        if (!source?.blobKey || (source.storage !== 'opfs' && source.storage !== 'idb')) return null;
        const blob = await loadBlob(source.storage, source.blobKey);
        if (!blob) return null;
        // Stored files often carry no type of their own; the bucket only takes video/*.
        const type = source.mime || blob.type;
        return { blobKey: source.blobKey, blob: blob.type === type ? blob : new Blob([blob], { type }) };
      },
      async getSource(sourceId) {
        const source = await getRecord('sources', sourceId);
        return source ? { blobKey: source.blobKey, cloudPath: source.cloudPath } : null;
      },
      markCloudCopy,
      forgetCloudCopiesOf,
      setRemover: setCloudMediaRemover,
      flushRemovals: flushCloudMediaRemovals,
      dropRemovals: dropCloudMediaRemovals,
    },
  });
  return instance;
}

const NOT_CONFIGURED: CloudSyncSnapshot = { phase: 'idle', loadError: null, userKnown: false, user: null, sync: null, uploads: {} };
const noopSubscribe = () => () => undefined;

/** The controller (null when not configured) and its current snapshot. */
export function useCloudSync(): { cloud: CloudSyncController | null; snapshot: CloudSyncSnapshot } {
  // Same answer on the server and in the browser (the env values are inlined at build time).
  const cloud = getCloudSync();
  const snapshot = useSyncExternalStore(
    cloud ? cloud.subscribe : noopSubscribe,
    cloud ? cloud.getSnapshot : () => NOT_CONFIGURED,
    () => NOT_CONFIGURED,
  );
  return { cloud, snapshot };
}

/**
 * Mounted once by the app shell: when sync is switched on for this device, loads the
 * backend and lets the engine run in the background on every screen.
 */
export function useCloudSyncRunner(): void {
  const hydrated = useSettingsStore((state) => state.hydrated);
  const on = useSettingsStore((state) => state.settings.cloudSyncEnabled);
  useEffect(() => {
    if (!hydrated || !on) return;
    void getCloudSync()?.connect();
  }, [hydrated, on]);
}
