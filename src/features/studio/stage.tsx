'use client';

import clsx from 'clsx';
import { FileVideo, Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { fmt, useLang, useT } from '@/i18n';
import { saveBlob } from '@/engines/storage/blob-store';
import { updateSource } from '@/engines/storage/library';
import { looksLikeVideo } from '@/engines/video-source/probe';
import { youTubeWatchUrl } from '@/engines/video-source/youtube-url';
import { formatBytes } from '@/lib/format';
import type { SourceRecord } from '@/lib/types';
import { clamp, errorMessage, newId } from '@/lib/util';
import { useStudio } from './studio-context';
import type { PlayerPhase, CloudIssue } from './use-player';

/**
 * The video, as large as the layout allows, with the user's view transform (mirror, zoom, pan,
 * rotation) and the few overlays that must sit on top of it: loading, errors, re-link, and the
 * rest / count-in countdown between loop passes.
 */
export function Stage({
  phase,
  cloudIssue,
  onMount,
  className,
}: {
  phase: PlayerPhase;
  cloudIssue?: CloudIssue;
  onMount: (el: HTMLDivElement | null) => void;
  className?: string;
}) {
  const { record, controller, snap, view, setView, canTransform } = useStudio();
  const t = useT();
  const frameRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = frameRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Pan by dragging while zoomed. A press that does not move is a click (play / pause).
  const drag = useRef<{ x: number; y: number; panX: number; panY: number; moved: boolean } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, panX: view.panX, panY: view.panY, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !canTransform || view.zoom <= 1 || size.w === 0) return;
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    if (!d.moved) event.currentTarget.setPointerCapture(event.pointerId);
    d.moved = true;
    setView({ panX: clamp(d.panX + (dx / size.w) * 2, -1, 1), panY: clamp(d.panY + (dy / size.h) * 2, -1, 1) });
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !controller || record.kind === 'youtube') return;
    if (snap?.status === 'error') return;
    controller.toggle();
  };

  const rotated = canTransform && (view.rotation === 90 || view.rotation === 270);
  const transform = canTransform
    ? [
        `translate(${(view.panX * size.w) / 2}px, ${(view.panY * size.h) / 2}px)`,
        `rotate(${view.rotation}deg)`,
        `scale(${(view.mirror ? -1 : 1) * view.zoom}, ${view.zoom})`,
      ].join(' ')
    : undefined;
  const boxStyle = rotated
    ? { width: size.h, height: size.w, left: (size.w - size.h) / 2, top: (size.h - size.w) / 2, transform }
    : { inset: 0, transform };

  const status = snap?.status ?? 'loading';
  const error = snap?.status === 'error' ? snap.error : null;
  const showSpinner = phase === 'loading' || (phase === 'ready' && (status === 'idle' || status === 'loading' || status === 'buffering'));

  return (
    <div
      ref={frameRef}
      className={clsx('relative isolate min-h-0 overflow-hidden bg-stage', className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
      data-testid="stage"
    >
      <div
        className={clsx('absolute will-change-transform', view.fit === 'fill' && canTransform && '[&_video]:!object-cover')}
        style={boxStyle}
      >
        <div ref={onMount} className="size-full" />
      </div>

      {showSpinner && !error ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="flex items-center gap-2 rounded-md bg-scrim px-3 py-2 text-sm text-ink-2">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t.studio.player.loading}
          </span>
        </div>
      ) : null}

      <GapOverlay />

      {phase === 'missing' ? <Relink record={record} cloudIssue={cloudIssue} /> : null}

      {error ? (
        <div className="absolute inset-0 grid place-items-center bg-scrim p-4" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
          <div role="alert" className="max-w-sm rounded-lg border border-line bg-surface p-4 text-center">
            <TriangleAlert className="mx-auto mb-2 size-5 text-warning" aria-hidden />
            <p className="font-medium">{t.studio.error[error.code].title}</p>
            <p className="mt-1 text-[13px] leading-5 text-ink-2">{t.studio.error[error.code].body}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {record.kind === 'youtube' && record.youtubeId ? (
                <a
                  className="inline-flex h-10 items-center rounded-md bg-surface-2 px-3.5 text-sm font-medium hover:bg-line"
                  href={youTubeWatchUrl(record.youtubeId)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t.studio.error.openYouTube}
                </a>
              ) : null}
              <Button variant="outline" onClick={() => window.location.reload()}>
                {t.studio.error.reload}
              </Button>
            </div>
            {error.detail ? (
              <details className="mt-3 text-left text-xs text-ink-3">
                <summary className="cursor-pointer">{t.common.details}</summary>
                <p className="mt-1 break-words font-mono">{error.detail}</p>
              </details>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function GapOverlay() {
  const { snap, grid } = useStudio();
  const t = useT();
  if (!snap || snap.gap === 'none') return null;
  if (snap.gap === 'rest') {
    return (
      <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center" aria-live="polite">
        <span className="tnum rounded-md bg-scrim px-3 py-1.5 text-sm text-ink">
          {t.studio.loop.resting} · {fmt(t.studio.loop.restingLeft, { n: snap.gapRemaining })}
        </span>
      </div>
    );
  }
  const phraseLen = grid?.countsPerPhrase ?? 8;
  const count = phraseLen - snap.gapRemaining + 1;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center" aria-live="assertive">
      <div className="text-center">
        <p className="eyebrow mb-1 text-ink-2">{t.studio.loop.countIn}</p>
        <p className="tnum text-[min(28vw,9rem)] font-semibold leading-none text-accent-text">{count}</p>
      </div>
    </div>
  );
}

function Relink({ record, cloudIssue }: { record: SourceRecord; cloudIssue?: CloudIssue }) {
  const t = useT();
  const lang = useLang();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const expected =
    record.fileName || record.sizeBytes
      ? fmt(t.studio.relink.expected, {
          name: record.fileName ?? record.title,
          size: record.sizeBytes ? formatBytes(record.sizeBytes, lang) : '—',
        })
      : null;

  const store = async (file: File) => {
    setBusy(true);
    try {
      const key = `media-${newId()}`;
      const saved = await saveBlob(key, file);
      await updateSource(record.id, {
        storage: saved.location,
        blobKey: saved.key,
        fileName: file.name,
        mime: file.type || record.mime,
        sizeBytes: file.size,
        lastModified: file.lastModified,
        kind: record.kind === 'cloud' ? 'local' : record.kind,
      });
      toast.success(t.studio.relink.done);
    } catch (error) {
      toast.error(`${t.studio.relink.failed} ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const onPick = (file: File | undefined) => {
    if (!file || !looksLikeVideo(file)) return;
    const sizeDiffers = record.sizeBytes !== undefined && record.sizeBytes !== file.size;
    if (sizeDiffers) setPending(file);
    else void store(file);
  };

  return (
    <div className="absolute inset-0 grid place-items-center bg-stage p-4" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
      <div className="max-w-md text-center">
        <FileVideo className="mx-auto mb-3 size-6 text-ink-2" aria-hidden />
        <p className="font-medium">{t.studio.relink.title}</p>
        <p className="mt-1 text-[13px] leading-5 text-ink-2">{cloudIssue ? t.studio.relink.cloud[cloudIssue] : t.studio.relink.body}</p>
        {expected ? <p className="mt-2 break-words text-xs text-ink-3">{expected}</p> : null}
        <Button className="mt-4" variant="primary" disabled={busy} onClick={() => inputRef.current?.click()}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {t.studio.relink.choose}
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept="video/*,.mp4,.m4v,.mov,.webm,.mkv,.3gp"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          data-testid="relink-input"
          onChange={(event) => {
            onPick(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      <Confirm
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={t.studio.relink.mismatchTitle}
        description={fmt(t.studio.relink.mismatchBody, {
          expected: record.sizeBytes ? formatBytes(record.sizeBytes, lang) : '—',
          actual: pending ? formatBytes(pending.size, lang) : '—',
        })}
        confirmLabel={t.studio.relink.useAnyway}
        onConfirm={() => {
          if (pending) void store(pending);
          setPending(null);
        }}
      />
    </div>
  );
}

