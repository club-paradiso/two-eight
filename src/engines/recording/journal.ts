import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/**
 * Crash journal for recordings in progress.
 *
 * MediaRecorder hands over a chunk every timeslice (1 s). Each chunk is appended here as it
 * arrives, so if the tab is killed, the phone locks for good or the browser crashes, the
 * take up to the last second survives and can be offered back on the next visit
 * (`listInterruptedRecordings` → `recoverRecording`). A prefix of MediaRecorder chunks is a
 * playable file (WebM clusters / fragmented MP4), only its header lacks a duration.
 *
 * It is a separate IndexedDB database on purpose: it is scratch space, not library data, so it
 * stays out of backups, sync and the media inventory. A journal entry is deleted when the
 * take is saved (`saveRecording`) or discarded (`Recorder.cancel`, `discardRecording`).
 */

export const JOURNAL_DB_NAME = 'two-eight-recording-journal';
const JOURNAL_DB_VERSION = 1;

/** Caller context stored with a take so a recovered one can be saved to the right project. */
export interface JournalContext {
  projectId?: string;
  referenceSourceId?: string;
  alignOffsetSec?: number;
  alignOrigin?: 'capture' | 'manual' | 'auto';
  mirrored?: boolean;
  title?: string;
  width?: number;
  height?: number;
  hasAudio?: boolean;
}

export interface JournalEntry {
  id: string;
  mime: string;
  /** Epoch ms when recording started. */
  startedAt: number;
  /** Epoch ms of the last chunk written. */
  updatedAt: number;
  chunkCount: number;
  bytes: number;
  context: JournalContext;
}

export interface RecordingJournal {
  begin(entry: Omit<JournalEntry, 'chunkCount' | 'bytes' | 'updatedAt'>): Promise<void>;
  append(id: string, index: number, chunk: Blob): Promise<void>;
  setContext(id: string, patch: Partial<JournalContext>): Promise<void>;
  list(): Promise<JournalEntry[]>;
  /** Concatenated chunks in order, or null when nothing was journaled under this id. */
  assemble(id: string): Promise<{ entry: JournalEntry; blob: Blob } | null>;
  discard(id: string): Promise<void>;
  clear(): Promise<void>;
}

interface JournalSchema extends DBSchema {
  takes: { key: string; value: JournalEntry };
  chunks: { key: [string, number]; value: { id: string; index: number; blob: Blob } };
}

let dbPromise: Promise<IDBPDatabase<JournalSchema>> | null = null;

function getJournalDB(): Promise<IDBPDatabase<JournalSchema>> {
  dbPromise ??= openDB<JournalSchema>(JOURNAL_DB_NAME, JOURNAL_DB_VERSION, {
    upgrade(db) {
      db.createObjectStore('takes', { keyPath: 'id' });
      db.createObjectStore('chunks', { keyPath: ['id', 'index'] });
    },
    blocking() {
      // Another tab is upgrading: let it.
      void dbPromise?.then((db) => db.close());
      dbPromise = null;
    },
  }).catch((error: unknown) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

export async function closeJournalForTests(): Promise<void> {
  if (dbPromise) {
    try {
      (await dbPromise).close();
    } catch {
      /* already closed */
    }
  }
  dbPromise = null;
}

function chunkRange(id: string): IDBKeyRange {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

export const idbRecordingJournal: RecordingJournal = {
  async begin(entry) {
    const db = await getJournalDB();
    await db.put('takes', { ...entry, chunkCount: 0, bytes: 0, updatedAt: entry.startedAt });
  },
  async append(id, index, chunk) {
    const db = await getJournalDB();
    const tx = db.transaction(['takes', 'chunks'], 'readwrite');
    const takes = tx.objectStore('takes');
    const entry = await takes.get(id);
    if (!entry) {
      tx.abort();
      await tx.done.catch(() => undefined);
      return;
    }
    await tx.objectStore('chunks').put({ id, index, blob: chunk });
    await takes.put({ ...entry, chunkCount: Math.max(entry.chunkCount, index + 1), bytes: entry.bytes + chunk.size, updatedAt: Date.now() });
    await tx.done;
  },
  async setContext(id, patch) {
    const db = await getJournalDB();
    const tx = db.transaction('takes', 'readwrite');
    const entry = await tx.store.get(id);
    if (entry) await tx.store.put({ ...entry, context: { ...entry.context, ...patch } });
    await tx.done;
  },
  async list() {
    const db = await getJournalDB();
    const all = await db.getAll('takes');
    return all.sort((a, b) => b.startedAt - a.startedAt);
  },
  async assemble(id) {
    const db = await getJournalDB();
    const entry = await db.get('takes', id);
    if (!entry) return null;
    const chunks = await db.getAll('chunks', chunkRange(id));
    if (chunks.length === 0) return null;
    chunks.sort((a, b) => a.index - b.index);
    return { entry, blob: new Blob(chunks.map((c) => c.blob), { type: entry.mime }) };
  },
  async discard(id) {
    const db = await getJournalDB();
    const tx = db.transaction(['takes', 'chunks'], 'readwrite');
    await tx.objectStore('chunks').delete(chunkRange(id));
    await tx.objectStore('takes').delete(id);
    await tx.done;
  },
  async clear() {
    const db = await getJournalDB();
    const tx = db.transaction(['takes', 'chunks'], 'readwrite');
    await tx.objectStore('chunks').clear();
    await tx.objectStore('takes').clear();
    await tx.done;
  },
};

/** The journal to use by default: IndexedDB when this runtime has it, otherwise none. */
export function defaultJournal(): RecordingJournal | null {
  return typeof indexedDB !== 'undefined' ? idbRecordingJournal : null;
}

/** Journal ids of takes recording right now in this tab; never offered for recovery. */
export const activeJournalIds = new Set<string>();

/**
 * Takes that were being recorded when the page died (newest first). Empty when nothing is
 * pending. Entries that never received a byte are removed on the way.
 */
export async function listInterruptedRecordings(journal: RecordingJournal | null = defaultJournal()): Promise<JournalEntry[]> {
  if (!journal) return [];
  try {
    const entries = (await journal.list()).filter((entry) => !activeJournalIds.has(entry.id));
    const empty = entries.filter((entry) => entry.bytes === 0 && Date.now() - entry.updatedAt > 60_000);
    for (const entry of empty) await journal.discard(entry.id).catch(() => undefined);
    return entries.filter((entry) => entry.bytes > 0);
  } catch {
    return [];
  }
}

/** Erases every journaled take. For "Erase everything" in Settings. */
export async function clearRecordingJournal(journal: RecordingJournal | null = defaultJournal()): Promise<void> {
  await journal?.clear();
}
