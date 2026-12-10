'use client';

import clsx from 'clsx';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Repeat,
  Settings2,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useRef } from 'react';
import { IconButton } from '@/components/ui/button';
import { Segmented, Slider, SwitchRow } from '@/components/ui/controls';
import { toast } from '@/components/ui/toast';
import { stepByCounts } from '@/engines/counts/grid';
import { STANDARD_RATES, nearestRate } from '@/engines/video-source/types';
import { fmt, useT } from '@/i18n';
import { formatRate, formatTimecode } from '@/lib/format';
import { useSettingsStore } from '@/stores/settings';
import { Popover } from './popover';
import { useStudio } from './studio-context';
import { useFrame } from './use-player';

const REPEAT_OPTIONS = ['infinite', 1, 2, 3, 5, 10] as const;
const REST_OPTIONS = [0, 2, 4, 8] as const;

export function Transport({ compact = false }: { compact?: boolean }) {
  const { controller, snap, grid, record } = useStudio();
  const t = useT();
  const timeRef = useRef<HTMLSpanElement>(null);

  useFrame(controller, (timeSec) => {
    if (timeRef.current) timeRef.current.textContent = formatTimecode(timeSec);
  });

  const disabled = !controller || !snap || snap.status === 'error';
  const playing = Boolean(snap?.wantsPlay);
  const frameStep = controller?.source.getFrameStep();
  const canStep = Boolean(frameStep && frameStep.mode !== 'none');
  const frameHint =
    !frameStep || frameStep.mode === 'none'
      ? t.studio.player.frameNone
      : frameStep.mode === 'measured' && frameStep.frameDurationSec
        ? fmt(t.studio.player.frameMeasured, { ms: Math.round(frameStep.frameDurationSec * 1000) })
        : t.studio.player.frameAssumed;

  const step = (direction: 1 | -1) => {
    if (!controller) return;
    if (grid) controller.seek(stepByCounts(grid, controller.getTime(), direction));
    else controller.seekBy(direction * 5);
  };

  return (
    <div className={clsx('flex flex-wrap items-center gap-x-1 gap-y-1 px-2', compact ? 'py-1' : 'py-2')} data-testid="transport">
      <div className="flex items-center gap-0.5">
        <IconButton
          label={grid ? t.studio.player.prevCount : fmt(t.studio.player.back, { n: 5 })}
          disabled={disabled}
          onClick={() => step(-1)}
        >
          <SkipBack />
        </IconButton>
        <IconButton
          label={playing ? t.studio.player.pause : t.studio.player.play}
          variant="primary"
          size="lg"
          disabled={disabled}
          data-testid="play-toggle"
          onClick={() => controller?.toggle()}
        >
          {playing ? <Pause /> : <Play />}
        </IconButton>
        <IconButton
          label={grid ? t.studio.player.nextCount : fmt(t.studio.player.forward, { n: 5 })}
          disabled={disabled}
          onClick={() => step(1)}
        >
          <SkipForward />
        </IconButton>
        {record.kind !== 'youtube' ? (
          <>
            <IconButton label={`${t.studio.player.prevFrame}. ${frameHint}`} size="sm" disabled={disabled || !canStep} onClick={() => controller?.stepFrames(-1)}>
              <ChevronLeft />
            </IconButton>
            <IconButton label={`${t.studio.player.nextFrame}. ${frameHint}`} size="sm" disabled={disabled || !canStep} onClick={() => controller?.stepFrames(1)}>
              <ChevronRight />
            </IconButton>
          </>
        ) : null}
      </div>

      <p className="timecode px-1.5 text-[13px] text-ink-2" aria-label={t.studio.player.position}>
        <span ref={timeRef} className="text-ink" data-testid="time-readout">
          0:00.00
        </span>
        <span className="text-ink-3"> / {formatTimecode(snap?.durationSec ?? 0, { fraction: 0 })}</span>
      </p>

      <div className="ml-auto flex items-center gap-0.5">
        <SpeedControl />
        <VolumeControl />
        <LoopControls />
      </div>
    </div>
  );
}

function SpeedControl() {
  const { controller, snap } = useStudio();
  const t = useT();
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const caps = snap?.capabilities;
  const rate = snap?.rate ?? 1;
  const rates = caps ? (caps.continuousRate ? [...STANDARD_RATES] : caps.rates) : [...STANDARD_RATES];

  return (
    <Popover
      label={t.studio.player.speed}
      align="end"
      trigger={
        <button
          type="button"
          disabled={!controller}
          aria-label={fmt(t.studio.player.speedValue, { rate: formatRate(rate) })}
          data-testid="speed-button"
          className={clsx(
            'hit-44 tnum inline-flex h-10 min-w-14 items-center justify-center rounded-md px-2 text-sm font-semibold disabled:opacity-40',
            rate !== 1 ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
          )}
        >
          {formatRate(rate)}
        </button>
      }
    >
      <p className="eyebrow mb-2">{t.studio.player.speed}</p>
      <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label={t.studio.player.speed}>
        {rates.map((value) => {
          const selected = Math.abs(value - rate) < 1e-6;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => controller?.setRate(caps ? nearestRate(value, caps) : value)}
              className={clsx(
                'tnum h-10 rounded-md text-[13px] font-medium',
                selected ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-ink hover:bg-line',
              )}
            >
              {formatRate(value)}
            </button>
          );
        })}
      </div>
      {caps && !caps.continuousRate ? <p className="mt-2 text-xs text-ink-3">{t.studio.player.speedOnlyListed}</p> : null}
      {caps?.continuousRate ? (
        <div className="mt-3 border-t border-line pt-2">
          <SwitchRow
            label={t.studio.player.preservePitch}
            description={caps.preservesPitch === null ? t.studio.player.pitchUnknown : t.studio.player.preservePitchHint}
            checked={settings.preservePitch}
            onChange={(checked) => {
              update({ preservePitch: checked });
              controller?.setPreservePitch(checked);
            }}
          />
        </div>
      ) : null}
    </Popover>
  );
}

function VolumeControl() {
  const { controller, snap } = useStudio();
  const t = useT();
  if (!snap?.capabilities.volumeControl) return null;
  const muted = snap.muted || snap.volume === 0;
  return (
    <Popover
      label={t.studio.player.volume}
      align="end"
      trigger={
        <IconButton label={t.studio.player.volume} disabled={!controller}>
          {muted ? <VolumeX /> : <Volume2 />}
        </IconButton>
      }
    >
      <div className="flex items-center gap-2">
        <IconButton label={muted ? t.studio.player.unmute : t.studio.player.mute} size="sm" onClick={() => controller?.setMuted(!snap.muted)}>
          {muted ? <VolumeX /> : <Volume2 />}
        </IconButton>
        <Slider
          label={t.studio.player.volume}
          value={Math.round(snap.volume * 100)}
          min={0}
          max={100}
          valueText={`${Math.round(snap.volume * 100)}%`}
          onChange={(value) => {
            controller?.setVolume(value / 100);
            if (snap.muted && value > 0) controller?.setMuted(false);
          }}
        />
      </div>
    </Popover>
  );
}

export function LoopControls() {
  const { controller, snap, grid } = useStudio();
  const t = useT();
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  if (!snap) return null;
  const { loop, pendingA, passesDone } = snap;
  const region = loop.region;

  const markB = () => {
    if (!controller) return;
    const result = controller.markB();
    if (!result) toast.warning(t.studio.loop.bBeforeA);
  };

  const passLabel =
    region && loop.enabled
      ? loop.repeat === 'infinite'
        ? fmt(t.studio.loop.pass, { done: passesDone })
        : fmt(t.studio.loop.passOf, { done: passesDone, total: loop.repeat })
      : null;

  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => controller?.markA()}
        disabled={!controller}
        data-testid="mark-a"
        aria-label={t.studio.loop.markA}
        title={pendingA !== null ? fmt(t.studio.loop.aPending, { time: formatTimecode(pendingA) }) : t.studio.loop.markA}
        className={clsx(
          'hit-44 inline-flex size-10 items-center justify-center rounded-md text-sm font-semibold disabled:opacity-40',
          pendingA !== null ? 'bg-accent-soft text-accent-text' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
        )}
      >
        A
      </button>
      <button
        type="button"
        onClick={markB}
        disabled={!controller || (pendingA === null && !region)}
        data-testid="mark-b"
        aria-label={t.studio.loop.markB}
        title={t.studio.loop.markB}
        className="hit-44 inline-flex size-10 items-center justify-center rounded-md text-sm font-semibold text-ink-2 hover:bg-surface-2 hover:text-ink disabled:opacity-40"
      >
        B
      </button>
      <IconButton
        label={t.studio.loop.toggle}
        active={Boolean(region && loop.enabled)}
        disabled={!region}
        data-testid="loop-toggle"
        onClick={() => controller?.setLoopEnabled(!loop.enabled)}
      >
        <Repeat />
      </IconButton>
      {passLabel ? (
        <span className="tnum min-w-12 px-1 text-xs text-ink-2" aria-live="polite" data-testid="pass-count">
          {passLabel}
        </span>
      ) : null}
      <Popover
        label={t.studio.loop.settings}
        align="end"
        trigger={
          <IconButton label={t.studio.loop.settings} disabled={!controller}>
            <Settings2 />
          </IconButton>
        }
      >
        <div className="space-y-3">
          <div>
            <p className="eyebrow mb-1.5">{t.studio.loop.repeat}</p>
            <Segmented
              label={t.studio.loop.repeat}
              size="sm"
              className="w-full"
              value={String(loop.repeat)}
              options={REPEAT_OPTIONS.map((value) => ({
                value: String(value),
                label: value === 'infinite' ? '∞' : String(value),
                title: value === 'infinite' ? t.studio.loop.repeatInfinite : fmt(t.studio.loop.repeatTimes, { n: value }),
              }))}
              onChange={(value) => controller?.setRepeat(value === 'infinite' ? 'infinite' : Number(value))}
            />
          </div>
          <div>
            <p className="eyebrow mb-1.5">{t.studio.loop.rest}</p>
            <Segmented
              label={t.studio.loop.rest}
              size="sm"
              className="w-full"
              value={loop.restSec}
              options={REST_OPTIONS.map((value) => ({
                value,
                label: value === 0 ? t.studio.loop.restNone : fmt(t.studio.loop.restValue, { n: value }),
              }))}
              onChange={(value) => {
                controller?.setRest(value);
                update({ restBetweenLoopsSec: value });
              }}
            />
          </div>
          <div className="border-t border-line pt-2">
            <SwitchRow
              label={t.studio.loop.countIn}
              description={grid ? t.studio.loop.countInHint : t.studio.loop.countInNeedsGrid}
              checked={loop.countIn && Boolean(grid)}
              disabled={!grid}
              onChange={(checked) => controller?.setLoopCountIn(checked)}
            />
            {grid ? (
              <Segmented
                label={t.studio.loop.countInLength}
                size="sm"
                className="mt-1 w-full"
                value={settings.countInBeats === 8 ? 8 : 4}
                options={[4, 8].map((n) => ({ value: n, label: fmt(t.studio.loop.countInBeats, { n }) }))}
                onChange={(value) => update({ countInBeats: value as 4 | 8 })}
              />
            ) : null}
          </div>
        </div>
      </Popover>
      {region ? (
        <IconButton label={t.studio.loop.clear} size="sm" onClick={() => controller?.clearLoop()} data-testid="loop-clear">
          <X />
        </IconButton>
      ) : null}
    </div>
  );
}
