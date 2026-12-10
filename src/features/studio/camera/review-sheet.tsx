'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Notice, TextInput } from '@/components/ui/controls';
import { Confirm, Sheet } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { discardRecording, saveRecording, SaveRecordingError, type RecordingResult } from '@/engines/recording';
import { fmt, useLang, useT } from '@/i18n';
import { formatBytes, formatDuration } from '@/lib/format';
import { errorMessage } from '@/lib/util';
import { useStudio } from '../studio-context';

export interface PendingTake {
  result: RecordingResult;
  /** Capture offset (recordingTime = referenceTime + offset); null when the reference never played. */
  offset: number | null;
  jumped: boolean;
  title: string;
}

/** Plays the finished take back; Save stores it as a practice source, Discard deletes it. */
export function ReviewSheet({ pending, onDone }: { pending: PendingTake | null; onDone(savedSourceId: string | null): void }) {
  const t = useT();
  const lang = useLang();
  const { project, record } = useStudio();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [storageFull, setStorageFull] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const blob = pending?.result.blob ?? null;
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  const [shownFor, setShownFor] = useState<PendingTake | null>(null);
  if (pending !== shownFor) {
    setShownFor(pending);
    setTitle(pending?.title ?? '');
    setStorageFull(false);
  }

  const save = async () => {
    if (!pending) return;
    setBusy(true);
    setStorageFull(false);
    try {
      const source = await saveRecording(pending.result, {
        projectId: project.id,
        referenceSourceId: record.id,
        alignOffsetSec: pending.offset ?? undefined,
        alignOrigin: 'capture',
        mirrored: false,
        title: title.trim() || pending.title,
      });
      onDone(source.id);
    } catch (caught) {
      if (caught instanceof SaveRecordingError && caught.code === 'storage-full') setStorageFull(true);
      else toast.error(`${t.studio.camera.review.saveFailed} ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    if (pending) await discardRecording(pending.result);
    onDone(null);
  };

  return (
    <>
      <Sheet
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmDiscard(true);
        }}
        title={t.studio.camera.review.title}
        description={t.studio.camera.review.description}
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmDiscard(true)} data-testid="take-discard">
              {t.studio.camera.review.discard}
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void save()} data-testid="take-save">
              {t.studio.camera.review.save}
            </Button>
          </>
        }
      >
        {pending ? (
          <div className="space-y-3">
            {url ? (
              <video
                src={url}
                controls
                playsInline
                aria-label={t.studio.camera.review.player}
                className="aspect-video w-full rounded-md bg-stage object-contain"
                data-testid="take-player"
              />
            ) : null}
            <p className="tnum text-xs text-ink-3">
              {fmt(t.studio.camera.review.meta, { duration: formatDuration(pending.result.durationSec, lang), size: formatBytes(pending.result.bytes, lang) })}
            </p>
            <Field label={t.studio.camera.review.name}>{(id) => <TextInput id={id} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />}</Field>
            {pending.offset === null ? <Notice tone="info">{t.studio.camera.review.noTiming}</Notice> : null}
            {pending.jumped ? <Notice tone="info">{t.studio.camera.review.jumped}</Notice> : null}
            {storageFull ? <Notice tone="danger">{t.studio.camera.review.storageFull}</Notice> : null}
          </div>
        ) : null}
      </Sheet>
      <Confirm
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title={t.studio.camera.review.discardTitle}
        description={t.studio.camera.review.discardBody}
        confirmLabel={t.studio.camera.review.discard}
        destructive
        onConfirm={() => {
          setConfirmDiscard(false);
          void discard();
        }}
      />
    </>
  );
}
