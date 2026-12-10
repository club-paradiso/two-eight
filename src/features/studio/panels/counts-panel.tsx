'use client';

import clsx from 'clsx';
import { Ear, Loader2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui/button';
import { Field, Notice, Segmented, Slider, SwitchRow, Tag, TextInput } from '@/components/ui/controls';
import { Confirm } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import {
  MAX_BPM,
  MIN_BPM,
  bpmAtTime,
  createGrid,
  gridFromDetection,
  rotateCounts,
  scaleTempo,
  setBpm,
  setCountAt,
  shiftGrid,
  tempoFromTaps,
  type GridLike,
} from '@/engines/counts/grid';
import { isSpeechSynthesisSupported } from '@/engines/playback/metronome';
import { deleteBeatGrid, saveBeatGrid } from '@/engines/storage/library';
import { fmt, useT } from '@/i18n';
import { formatTimecode } from '@/lib/format';
import type { BeatGrid } from '@/lib/types';
import { errorMessage } from '@/lib/util';
import { useSettingsStore } from '@/stores/settings';
import { useStudio } from '../studio-context';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clarityOf(confidence: number): 'high' | 'medium' | 'low' {
  if (confidence >= 0.6) return 'high';
  if (confidence >= 0.35) return 'medium';
  return 'low';
}

export function CountsPanel() {
  const { project, record, grid, controller } = useStudio();
  const t = useT();

  const save = async (next: GridLike, origin: BeatGrid['origin'], confidence?: number) => {
    try {
      await saveBeatGrid({
        projectId: project.id,
        sourceId: record.id,
        segments: next.segments,
        countsPerPhrase: next.countsPerPhrase,
        countOffset: next.countOffset,
        pickupCounts: next.pickupCounts,
        origin,
        ...(confidence !== undefined ? { confidence } : {}),
      });
      return true;
    } catch (error) {
      toast.error(`${t.studio.counts.saveFailed} ${errorMessage(error)}`);
      return false;
    }
  };

  return (
    <div className="space-y-5" data-testid="counts-panel">
      <p className="text-[13px] leading-5 text-ink-2">{t.studio.counts.explain}</p>
      {grid ? <GridEditor grid={grid} save={save} /> : <ManualEntry save={save} />}
      <TapTempo save={save} hasGrid={Boolean(grid)} />
      <Detect save={save} />
      <ClickOptions />
      {!controller ? null : null}
    </div>
  );
}

type SaveFn = (next: GridLike, origin: BeatGrid['origin'], confidence?: number) => Promise<boolean>;

function GridEditor({ grid, save }: { grid: BeatGrid; save: SaveFn }) {
  const { controller } = useStudio();
  const t = useT();
  const [bpmText, setBpmText] = useState(String(round1(grid.segments[0]!.bpm)));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const now = () => controller?.getTime() ?? 0;
  const currentBpm = bpmAtTime(grid, now());
  const frameMs = Math.round((controller?.source.getFrameStep().frameDurationSec ?? 1 / 30) * 1000);

  const applyBpm = () => {
    const value = Number(bpmText.replace(',', '.'));
    if (!Number.isFinite(value) || value < MIN_BPM || value > MAX_BPM) {
      toast.warning(fmt(t.studio.counts.manualInvalid, { min: MIN_BPM, max: MAX_BPM }));
      return;
    }
    void save(setBpm(grid, value, now()), 'manual');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="tnum text-2xl font-semibold">{fmt(t.studio.counts.bpm, { bpm: round1(currentBpm) })}</p>
        <Tag>{t.studio.counts.origin[grid.origin]}</Tag>
        {grid.origin === 'auto' && grid.confidence !== undefined ? (
          <Tag tone={clarityOf(grid.confidence) === 'low' ? 'warning' : 'neutral'}>{t.studio.counts.clarity[clarityOf(grid.confidence)]}</Tag>
        ) : null}
        {grid.segments.length > 1 ? <Tag>{fmt(t.studio.counts.tempoChanges, { n: grid.segments.length - 1 })}</Tag> : null}
      </div>
      {grid.origin === 'auto' && grid.confidence !== undefined && clarityOf(grid.confidence) === 'low' ? (
        <Notice tone="warning">{t.studio.counts.clarityLowWarn}</Notice>
      ) : null}

      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Field label={t.studio.counts.bpmLabel}>
            {(id) => (
              <TextInput
                id={id}
                inputMode="decimal"
                value={bpmText}
                onChange={(e) => setBpmText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyBpm();
                }}
              />
            )}
          </Field>
        </div>
        <Button variant="secondary" onClick={applyBpm}>
          {t.studio.counts.apply}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void save(scaleTempo(grid, 0.5), 'manual')}>
          {t.studio.counts.halve}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void save(scaleTempo(grid, 2), 'manual')}>
          {t.studio.counts.double}
        </Button>
      </div>

      <div>
        <Button block variant="secondary" disabled={!controller} onClick={() => void save(setCountAt(grid, now(), 1), 'manual')} data-testid="set-one-here">
          {t.studio.counts.oneHere}
        </Button>
        <p className="mt-1.5 text-xs leading-5 text-ink-3">{t.studio.counts.oneHereHint}</p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {[
          { label: t.studio.counts.nudgeEarlier, delta: -0.01 },
          { label: t.studio.counts.nudgeLater, delta: 0.01 },
          { label: t.studio.counts.nudgeEarlier, delta: -frameMs / 1000 },
          { label: t.studio.counts.nudgeLater, delta: frameMs / 1000 },
        ].map(({ label, delta }, i) => (
          <Button key={i} size="sm" variant="outline" onClick={() => void save(shiftGrid(grid, delta), 'manual')}>
            {label} · {fmt(t.studio.counts.nudgeStep, { ms: Math.round(Math.abs(delta) * 1000) })}
          </Button>
        ))}
      </div>

      <div>
        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" variant="outline" onClick={() => void save(rotateCounts(grid, -1), 'manual')}>
            {t.studio.counts.labelsBack}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void save(rotateCounts(grid, 1), 'manual')}>
            {t.studio.counts.labelsForward}
          </Button>
        </div>
        <p className="mt-1.5 text-xs text-ink-3">{t.studio.counts.labelsHint}</p>
      </div>

      <div>
        <p className="mb-1.5 text-[13px] font-medium">{t.studio.counts.leadIn}</p>
        <Segmented
          label={t.studio.counts.leadIn}
          className="w-full"
          value={grid.pickupCounts}
          options={[0, 2, 4, 8].map((n) => ({ value: n, label: String(n) }))}
          onChange={(value) => void save({ ...grid, pickupCounts: value }, grid.origin, grid.confidence)}
        />
        <p className="mt-1.5 text-xs leading-5 text-ink-3">{t.studio.counts.leadInHint}</p>
      </div>

      <Button variant="ghost" size="sm" icon={<Trash2 />} onClick={() => setConfirmRemove(true)}>
        {t.studio.counts.remove}
      </Button>
      <Confirm
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t.studio.counts.removeTitle}
        description={t.studio.counts.removeBody}
        confirmLabel={t.common.remove}
        destructive
        onConfirm={() => void deleteBeatGrid(grid.sourceId).then(() => toast.info(t.studio.counts.removed))}
      />
    </div>
  );
}

function ManualEntry({ save }: { save: SaveFn }) {
  const { controller } = useStudio();
  const t = useT();
  const [text, setText] = useState('');
  const apply = () => {
    const value = Number(text.replace(',', '.'));
    if (!Number.isFinite(value) || value < MIN_BPM || value > MAX_BPM) {
      toast.warning(fmt(t.studio.counts.manualInvalid, { min: MIN_BPM, max: MAX_BPM }));
      return;
    }
    void save(createGrid(value, controller?.getTime() ?? 0), 'manual').then((ok) => ok && toast.success(t.studio.counts.saved));
  };
  return (
    <section>
      <h3 className="text-sm font-semibold">{t.studio.counts.manualTitle}</h3>
      <p className="mt-0.5 text-xs leading-5 text-ink-3">{t.studio.counts.manualHint}</p>
      <div className="mt-2 flex items-end gap-2">
        <div className="flex-1">
          <Field label={t.studio.counts.bpmLabel}>
            {(id) => (
              <TextInput
                id={id}
                inputMode="decimal"
                placeholder="120"
                value={text}
                data-testid="manual-bpm"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') apply();
                }}
              />
            )}
          </Field>
        </div>
        <Button variant="secondary" disabled={!controller || !text.trim()} onClick={apply} data-testid="manual-bpm-apply">
          {t.studio.counts.apply}
        </Button>
      </div>
    </section>
  );
}

function TapTempo({ save, hasGrid }: { save: SaveFn; hasGrid: boolean }) {
  const { controller } = useStudio();
  const t = useT();
  const [taps, setTaps] = useState<number[]>([]);
  const [lastWall, setLastWall] = useState(0);
  const estimate = tempoFromTaps(taps);

  const tap = () => {
    if (!controller) return;
    const wall = performance.now();
    const time = controller.getTime();
    // A pause of more than 2.5 s, or a jump backwards, starts a new measurement.
    const restart = wall - lastWall > 2500 || (taps.length > 0 && time <= taps[taps.length - 1]!);
    setTaps(restart ? [time] : [...taps, time].slice(-32));
    setLastWall(wall);
  };

  return (
    <section className="border-t border-line pt-4">
      <h3 className="text-sm font-semibold">{t.studio.counts.tapTitle}</h3>
      <p className="mt-0.5 text-xs leading-5 text-ink-3">{t.studio.counts.tapHint}</p>
      <div className="mt-2 flex items-center gap-3">
        <button
          type="button"
          disabled={!controller}
          onPointerDown={(e) => {
            e.preventDefault();
            tap();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              tap();
            }
          }}
          className="tnum size-20 shrink-0 rounded-full border-2 border-line-strong text-base font-semibold active:bg-surface-2 disabled:opacity-40"
          data-testid="tap-button"
        >
          {t.studio.counts.tap}
        </button>
        <div className="min-w-0 text-[13px]">
          {estimate ? (
            <>
              <p className="tnum font-medium">{fmt(t.studio.counts.tapResult, { bpm: round1(estimate.bpm), n: estimate.taps })}</p>
              <p className="text-xs text-ink-3">{estimate.jitterBeats < 0.08 ? t.studio.counts.tapSteady : t.studio.counts.tapUnsteady}</p>
            </>
          ) : (
            <p className="text-ink-3">{taps.length > 0 ? fmt(t.studio.counts.tapCount, { n: taps.length }) : t.studio.counts.tapNeedsMore}</p>
          )}
        </div>
      </div>
      <div className="mt-2 flex gap-2">
        <Button
          size="sm"
          variant={hasGrid ? 'secondary' : 'primary'}
          disabled={!estimate}
          onClick={() => {
            if (!estimate) return;
            void save(createGrid(estimate.bpm, estimate.anchorSec), 'tap').then((ok) => {
              if (ok) {
                toast.success(t.studio.counts.saved);
                setTaps([]);
              }
            });
          }}
        >
          {t.studio.counts.tapApply}
        </Button>
        <Button size="sm" variant="ghost" disabled={taps.length === 0} onClick={() => setTaps([])}>
          {t.studio.counts.tapReset}
        </Button>
      </div>
    </section>
  );
}

function Detect({ save }: { save: SaveFn }) {
  const { analysis, controller } = useStudio();
  const t = useT();
  const [tempoIndex, setTempoIndex] = useState(0);
  const [downbeatIndex, setDownbeatIndex] = useState(0);
  const state = analysis.state;

  if (state.status === 'unavailable') {
    const text = {
      youtube: t.studio.analysis.youtube,
      'no-audio': t.studio.analysis.noAudio,
      missing: t.studio.analysis.missing,
      'too-large': t.studio.analysis.tooLargeShort,
    }[state.reason];
    return (
      <section className="border-t border-line pt-4">
        <h3 className="text-sm font-semibold">{t.studio.counts.detectTitle}</h3>
        <p className="mt-1 text-xs leading-5 text-ink-3">{text}</p>
      </section>
    );
  }

  const beats = state.status === 'done' ? state.result.beats : null;

  return (
    <section className="border-t border-line pt-4">
      <h3 className="text-sm font-semibold">{t.studio.counts.detectTitle}</h3>
      <p className="mt-0.5 text-xs leading-5 text-ink-3">{t.studio.counts.detectHint}</p>

      {state.status === 'running' ? (
        <div className="mt-2 flex items-center gap-2 text-[13px] text-ink-2">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {fmt(t.studio.counts.detecting, { pct: `${Math.round(state.progress * 100)}%` })}
          <Button size="sm" variant="ghost" onClick={analysis.cancel}>
            {t.studio.analysis.cancel}
          </Button>
        </div>
      ) : null}

      {state.status === 'idle' || state.status === 'checking' || state.status === 'failed' ? (
        <div className="mt-2 space-y-2">
          {state.status === 'failed' ? (
            <Notice tone="warning">{state.reason === 'decode' ? t.studio.analysis.decodeFailed : t.studio.analysis.failed}</Notice>
          ) : null}
          <Button size="sm" variant="secondary" disabled={state.status === 'checking'} onClick={() => analysis.run()} data-testid="detect-run">
            {t.studio.counts.detect}
          </Button>
        </div>
      ) : null}

      {beats && beats.bpm === null ? (
        <p className="mt-2 text-[13px] text-ink-2">{beats.silent ? t.studio.counts.detectSilent : t.studio.counts.detectNoBeat}</p>
      ) : null}

      {beats && beats.bpm !== null ? (
        <div className="mt-3 space-y-3" data-testid="detect-result">
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone={clarityOf(beats.tempoConfidence) === 'low' ? 'warning' : 'neutral'}>{t.studio.counts.clarity[clarityOf(beats.tempoConfidence)]}</Tag>
            {beats.tempoSegments.length > 1 ? <Tag>{fmt(t.studio.counts.tempoChanges, { n: beats.tempoSegments.length - 1 })}</Tag> : null}
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium">{t.studio.counts.tempoCandidates}</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t.studio.counts.tempoCandidates}>
              {beats.tempoCandidates.slice(0, 4).map((candidate, i) => (
                <button
                  key={candidate.bpm}
                  type="button"
                  role="radio"
                  aria-checked={tempoIndex === i}
                  onClick={() => setTempoIndex(i)}
                  className={clsx(
                    'tnum h-10 rounded-md px-3 text-[13px] font-medium',
                    tempoIndex === i ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-ink hover:bg-line',
                  )}
                >
                  {fmt(t.studio.counts.tempoCandidate, { bpm: round1(candidate.bpm) })}
                  {i === 0 ? <span className="sr-only"> ({t.studio.counts.tempoMain})</span> : null}
                </button>
              ))}
            </div>
          </div>
          {beats.downbeatCandidates.length > 0 ? (
            <div>
              <p className="text-[13px] font-medium">{t.studio.counts.downbeatTitle}</p>
              <p className="mb-1.5 text-xs leading-5 text-ink-3">{t.studio.counts.downbeatHint}</p>
              <ul className="space-y-1" role="radiogroup" aria-label={t.studio.counts.downbeatTitle}>
                {beats.downbeatCandidates.map((candidate, i) => (
                  <li key={candidate.beatIndex} className="flex items-center gap-1">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={downbeatIndex === i}
                      onClick={() => setDownbeatIndex(i)}
                      className={clsx(
                        'timecode flex h-10 flex-1 items-center rounded-md px-3 text-left text-[13px]',
                        downbeatIndex === i ? 'bg-accent-soft text-accent-text ring-1 ring-accent' : 'bg-surface-2 text-ink hover:bg-line',
                      )}
                    >
                      {fmt(t.studio.counts.downbeatOption, { time: formatTimecode(candidate.timeSec) })}
                    </button>
                    <IconButton
                      label={t.studio.counts.listen}
                      onClick={() => {
                        controller?.seek(Math.max(0, candidate.timeSec - 0.05));
                        void controller?.play();
                      }}
                    >
                      <Ear />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Button
            variant="primary"
            block
            data-testid="detect-apply"
            onClick={() => {
              const anchor = beats.downbeatCandidates[downbeatIndex]?.beatIndex ?? 0;
              let next = gridFromDetection({ beats: beats.beats, tempoSegments: beats.tempoSegments, bpm: beats.bpm }, anchor, 8);
              if (!next) {
                toast.warning(t.studio.counts.detectNoBeat);
                return;
              }
              const chosen = beats.tempoCandidates[tempoIndex]?.bpm;
              if (chosen && beats.bpm && Math.abs(chosen / beats.bpm - 1) > 0.01) next = scaleTempo(next, chosen / beats.bpm);
              void save(next, 'auto', beats.tempoConfidence).then((ok) => ok && toast.success(t.studio.counts.saved));
            }}
          >
            {t.studio.counts.useDetected}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => analysis.run()}>
            {t.studio.counts.detectAgain}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function ClickOptions() {
  const { audioClicks, metronome } = useStudio();
  const t = useT();
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  if (!audioClicks) return <p className="border-t border-line pt-4 text-xs text-ink-3">{t.studio.counts.audioUnavailable}</p>;
  return (
    <section className="space-y-1 border-t border-line pt-3">
      <SwitchRow
        label={t.studio.counts.metronome}
        description={t.studio.counts.metronomeHint}
        checked={settings.metronome}
        onChange={(checked) => {
          if (checked) void metronome.unlock();
          else metronome.flush();
          update({ metronome: checked });
        }}
      />
      <div className="px-1">
        <p className="text-[13px] text-ink-2">{t.studio.counts.metronomeVolume}</p>
        <Slider
          label={t.studio.counts.metronomeVolume}
          min={0}
          max={100}
          value={Math.round(settings.metronomeVolume * 100)}
          valueText={`${Math.round(settings.metronomeVolume * 100)}%`}
          onChange={(value) => {
            metronome.setVolume(value / 100);
            update({ metronomeVolume: value / 100 });
          }}
        />
      </div>
      {isSpeechSynthesisSupported() ? (
        <SwitchRow
          label={t.studio.counts.spoken}
          description={t.studio.counts.spokenHint}
          checked={settings.spokenCount}
          onChange={(checked) => update({ spokenCount: checked })}
        />
      ) : null}
    </section>
  );
}
