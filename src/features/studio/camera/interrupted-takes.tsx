'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/controls';
import { toast } from '@/components/ui/toast';
import { discardRecording, listInterruptedRecordings, recoverRecording, saveRecording, type JournalEntry } from '@/engines/recording';
import { getRecord } from '@/engines/storage/db';
import { fmt, useLang, useT } from '@/i18n';
import { formatBytes, formatDateTime } from '@/lib/format';
import { errorMessage } from '@/lib/util';
import { useStudio } from '../studio-context';
import { nextTakeNumber } from './logic';

/**
 * Takes that were still recording when the page died (tab killed, phone locked for good, crash).
 * Offered once per studio visit: recover into a project, or discard.
 */
export function InterruptedTakes() {
  const t = useT();
  const lang = useLang();
  const { project, sources } = useStudio();
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listInterruptedRecordings().then((list) => {
      if (!cancelled) setEntries(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (entries.length === 0) return null;

  const drop = (id: string) => setEntries((list) => list.filter((e) => e.id !== id));

  const recover = async (entry: JournalEntry) => {
    setBusy(entry.id);
    try {
      const take = await recoverRecording(entry.id);
      if (!take) throw new Error('empty journal entry');
      const context = take.context;
      // Back into the project it was recorded for, when that still exists here.
      const owner = context.projectId ? await getRecord('projects', context.projectId) : undefined;
      const projectId = owner && !owner.deletedAt ? owner.id : project.id;
      await saveRecording(take, {
        projectId,
        referenceSourceId: projectId === project.id || owner ? context.referenceSourceId : undefined,
        alignOffsetSec: context.alignOffsetSec,
        alignOrigin: 'capture',
        mirrored: context.mirrored ?? false,
        title: context.title ?? fmt(t.studio.camera.review.defaultTitle, { n: nextTakeNumber(sources) }),
      });
      drop(entry.id);
      toast.success(t.studio.camera.interrupted.recovered);
    } catch (caught) {
      toast.error(`${t.studio.camera.interrupted.failed} ${errorMessage(caught)}`);
    } finally {
      setBusy(null);
    }
  };

  const discard = async (entry: JournalEntry) => {
    setBusy(entry.id);
    await discardRecording({ journalId: entry.id });
    drop(entry.id);
    setBusy(null);
  };

  return (
    <div className="shrink-0 space-y-2 px-3 py-2" data-testid="interrupted-takes">
      {entries.map((entry) => (
        <Notice
          key={entry.id}
          tone="warning"
          title={t.studio.camera.interrupted.title}
          action={
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void discard(entry)}>
                {t.studio.camera.interrupted.discard}
              </Button>
              <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => void recover(entry)}>
                {t.studio.camera.interrupted.recover}
              </Button>
            </div>
          }
        >
          {fmt(t.studio.camera.interrupted.body, { date: formatDateTime(entry.startedAt, lang), size: formatBytes(entry.bytes, lang) })}
        </Notice>
      ))}
    </div>
  );
}
