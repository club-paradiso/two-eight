'use client';

import { Loader2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, IconButton } from '@/components/ui/button';
import { Notice, Select, Slider, SwitchRow } from '@/components/ui/controls';
import { toast } from '@/components/ui/toast';
import { loadBlob } from '@/engines/storage/blob-store';
import { updateSource } from '@/engines/storage/library';
import { fmt, useLang, useT } from '@/i18n';
import { formatNumber, formatTimecode } from '@/lib/format';
import type { SourceRecord } from '@/lib/types';
import { errorMessage } from '@/lib/util';
import { useSettingsStore } from '@/stores/settings';
import { useStudio } from '../studio-context';
import { useFrame } from '../use-player';
import { LayoutPicker } from './layout-picker';
import { followerCommand, nudgeOffset, takesFor, type CompanionLayoutPreference } from './logic';
import { PoseComparison } from './pose-comparison';

export type CompareMode = 'side' | 'ghost';

/** About one frame at 30 fps, and a tenth of a second. */
const NUDGES = [-0.1, -1 / 30, 1 / 30, 0.1] as const;

/**
 * Record & Review: the reference (the studio's own player) and a saved take, on one transport.
 * The take follows the controller's clock: takeTime = referenceTime + alignOffsetSec, same rate.
 */
export function CompareCompanion({
  slot,
  takeId,
  onTakeChange,
  mode,
  onModeChange,
  opacity,
  onOpacityChange,
  layout,
  onLayoutChange,
  onClose,
}: {
  slot: HTMLElement | null;
  takeId: string | null;
  onTakeChange(id: string): void;
  mode: CompareMode;
  onModeChange(mode: CompareMode): void;
  opacity: number;
  onOpacityChange(opacity: number): void;
  layout: CompanionLayoutPreference;
  onLayoutChange(layout: CompanionLayoutPreference): void;
  onClose(): void;
}) {
  const { record, sources, controller } = useStudio();
  const t = useT();
  const lang = useLang();
  const mirrorDefault = useSettingsStore((s) => s.settings.camera.mirrorPreview);
  const takes = useMemo(() => takesFor(sources, record.id), [sources, record.id]);
  const take: SourceRecord | undefined = takes.find((s) => s.id === takeId) ?? takes[0];

  const [url, setUrl] = useState<{ id: string; url: string | null } | null>(null);
  const [mirror, setMirror] = useState(mirrorDefault);
  const [sound, setSound] = useState(false);
  const [offset, setOffset] = useState<{ id: string; value: number } | null>(null);
  const [outOfRange, setOutOfRange] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const saveTimer = useRef<number | undefined>(undefined);

  const takeKey = take ? `${take.id}|${take.storage ?? ''}|${take.blobKey ?? ''}` : '';
  useEffect(() => {
    if (!take) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void loadBlob(take.storage, take.blobKey).then((blob) => {
      if (cancelled) return;
      objectUrl = blob ? URL.createObjectURL(blob) : null;
      setUrl({ id: take.id, url: objectUrl });
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // takeKey covers what is loaded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takeKey]);

  const currentOffset = take ? (offset?.id === take.id ? offset.value : (take.alignOffsetSec ?? 0)) : 0;
  const origin: 'capture' | 'manual' | 'auto' | 'none' =
    offset?.id === take?.id ? 'manual' : take?.alignOffsetSec === undefined ? 'none' : (take.alignOrigin ?? 'capture');

  const live = useRef({ offset: currentOffset, duration: take?.durationSec ?? Number.POSITIVE_INFINITY });
  useEffect(() => {
    live.current = { offset: currentOffset, duration: take?.durationSec ?? Number.POSITIVE_INFINITY };
  });

  // Follow the reference every frame.
  useFrame(controller, (timeSec, _delta, playing) => {
    const video = videoRef.current;
    if (!video || !controller || video.readyState < 1) return;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : live.current.duration;
    const command = followerCommand(
      { timeSec, playing, rate: controller.getSnapshot().rate },
      live.current.offset,
      { currentTime: video.currentTime, paused: video.paused, playbackRate: video.playbackRate, durationSec: duration },
    );
    if (command.rate !== undefined) video.playbackRate = command.rate;
    if (command.seekTo !== undefined) video.currentTime = command.seekTo;
    if (command.pause) video.pause();
    if (command.play) void video.play().catch(() => undefined);
    setOutOfRange((prev) => (prev === command.outOfRange ? prev : command.outOfRange));
  });

  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  const nudge = (delta: number) => {
    if (!take) return;
    const value = nudgeOffset(currentOffset, delta);
    setOffset({ id: take.id, value });
    window.clearTimeout(saveTimer.current);
    const id = take.id;
    saveTimer.current = window.setTimeout(() => {
      updateSource(id, { alignOffsetSec: value, alignOrigin: 'manual' }).catch((caught: unknown) =>
        toast.error(`${t.studio.compare.timingFailed} ${errorMessage(caught)}`),
      );
    }, 500);
  };

  const ready = take && url?.id === take.id;
  const media =
    slot &&
    take &&
    createPortal(
      <div className="relative size-full" data-testid="compare-take">
        {ready && url.url ? (
          <video
            key={url.url}
            ref={videoRef}
            src={url.url}
            muted={!sound}
            playsInline
            preload="auto"
            aria-label={take.title}
            className="size-full object-contain"
            style={{ transform: mirror ? 'scaleX(-1)' : undefined, opacity: mode === 'ghost' ? opacity : 1 }}
            data-testid="compare-video"
          />
        ) : null}
        {!ready ? (
          <div className="absolute inset-0 grid place-items-center">
            <span className="flex items-center gap-2 rounded-md bg-scrim px-3 py-2 text-sm text-ink-2" role="status">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {t.studio.compare.loading}
            </span>
          </div>
        ) : null}
        {ready && !url.url ? (
          <div className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-ink-2">{t.studio.compare.missing}</div>
        ) : null}
        {ready && url.url && outOfRange && mode === 'side' ? (
          <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
            <span className="rounded-sm bg-scrim px-2 py-1 text-xs text-ink-2">{t.studio.compare.outOfRange}</span>
          </div>
        ) : null}
      </div>,
      slot,
    );

  if (!take) return null;
  const startAt = -currentOffset; // reference time at the take's 0:00
  return (
    <section aria-label={t.studio.compare.panelLabel} className="border-b border-line bg-canvas px-3 py-2" data-testid="compare-bar">
      {media}
      <div className="flex flex-wrap items-center gap-2">
        {takes.length > 1 ? (
          <Select value={take.id} onChange={(e) => onTakeChange(e.target.value)} aria-label={t.studio.compare.take} className="max-w-48" data-testid="compare-take-select">
            {takes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </Select>
        ) : (
          <p className="min-w-0 truncate text-[13px] font-medium">{take.title}</p>
        )}
        <LayoutPicker<'ghost'>
          value={mode === 'ghost' ? 'ghost' : layout}
          extra={[{ value: 'ghost', label: t.studio.compare.modeGhost }]}
          onChange={(value) => {
            if (value === 'ghost') return onModeChange('ghost');
            onModeChange('side');
            onLayoutChange(value);
          }}
        />
        <IconButton label={t.studio.compare.close} onClick={onClose} className="ml-auto self-start" data-testid="compare-close">
          <X />
        </IconButton>
      </div>
      {mode === 'ghost' ? (
        <div className="mt-2 px-1">
          <Slider
            label={t.studio.compare.opacity}
            min={10}
            max={90}
            step={5}
            value={Math.round(opacity * 100)}
            valueText={fmt(t.studio.compare.opacityValue, { n: Math.round(opacity * 100) })}
            onChange={(v) => onOpacityChange(v / 100)}
          />
        </div>
      ) : null}
      <div className="mt-1 grid gap-x-4 sm:grid-cols-2">
        <SwitchRow label={t.studio.compare.mirror} checked={mirror} onChange={setMirror} />
        <SwitchRow label={t.studio.compare.sound} checked={sound} onChange={setSound} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-[13px] font-medium">{t.studio.compare.timing}</p>
          <p className="tnum text-xs text-ink-3" data-testid="compare-timing">
            {startAt >= 0
              ? fmt(t.studio.compare.timingValue, { time: formatTimecode(startAt) })
              : fmt(t.studio.compare.timingBefore, { time: formatTimecode(-startAt) })}
            {' · '}
            {t.studio.compare.origin[origin]}
          </p>
        </div>
        <div className="flex gap-1">
          {NUDGES.map((delta) => {
            const amount = fmt(t.studio.compare.seconds, { n: formatNumber(Math.abs(delta), lang, 2) });
            return (
              <Button
                key={delta}
                size="sm"
                variant="outline"
                className="tnum"
                aria-label={fmt(delta < 0 ? t.studio.compare.later : t.studio.compare.earlier, { n: amount })}
                onClick={() => nudge(delta)}
              >
                {delta < 0 ? '−' : '+'}
                {amount}
              </Button>
            );
          })}
        </div>
      </div>
      {origin === 'none' ? (
        <div className="mt-2">
          <Notice tone="info">{t.studio.compare.origin.none}</Notice>
        </div>
      ) : null}
      <PoseComparisonSlot referenceId={record.id} takeId={take.id} offsetSec={currentOffset} />
    </section>
  );
}

/**
 * Movement analysis of the reference against this take, aligned by `offsetSec`
 * (takeTime = referenceTime + offsetSec). Runs only when the user asks; see `PoseComparison`.
 */
export function PoseComparisonSlot(props: { referenceId: string; takeId: string; offsetSec: number }) {
  return <PoseComparison key={`${props.referenceId}|${props.takeId}`} {...props} />;
}
