'use client';

import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button, IconButton } from '@/components/ui/button';
import { Notice, ProgressBar, Segmented, Select, SwitchRow } from '@/components/ui/controls';
import { buildBreakdownPlan, buildChainPlan, buildPerformancePlan, buildProgressivePlan, DEFAULT_SPEED_LADDER, fitLadderToSource, planTotals, type PlanStep, type PracticePlan } from '@/engines/practice/plans';
import { nearestRate } from '@/engines/video-source/types';
import { fmt, useLang, useT } from '@/i18n';
import { formatDuration, formatRate, formatTimecode } from '@/lib/format';
import { useStudio } from '../studio-context';

type Mode = 'free' | 'progressive' | 'chain' | 'breakdown' | 'performance';

const RATE_OPTIONS = [0.5, 0.6, 0.75, 0.9, 1];

export function PracticePanel() {
  const { plan } = useStudio();
  const t = useT();
  const [mode, setMode] = useState<Mode>('progressive');

  if (plan.run) return <RunningPlan />;

  return (
    <div className="space-y-4" data-testid="practice-panel">
      <Segmented
        label={t.studio.practice.title}
        className="w-full"
        value={mode}
        options={(['free', 'progressive', 'chain', 'breakdown', 'performance'] as const).map((value) => ({ value, label: t.studio.practice.modes[value] }))}
        onChange={setMode}
      />
      <p className="text-[13px] leading-5 text-ink-2">{t.studio.practice.modeHint[mode]}</p>
      {mode === 'free' ? <FreeMode /> : null}
      {mode === 'progressive' ? <ProgressiveMode /> : null}
      {mode === 'chain' ? <ChainMode /> : null}
      {mode === 'breakdown' ? <BreakdownMode /> : null}
      {mode === 'performance' ? <PerformanceMode /> : null}
    </div>
  );
}

/** The part a plan works on: the loop if one is set, else the selected section. */
function useRange() {
  const { snap, sections, selectedSectionId } = useStudio();
  const t = useT();
  const region = snap?.loop.region ?? null;
  const selected = sections.find((s) => s.id === selectedSectionId) ?? null;
  const useSection =
    selected !== null &&
    (!region || (Math.abs(region.startSec - selected.startSec) < 1e-3 && Math.abs(region.endSec - selected.endSec) < 1e-3));
  const start = useSection ? selected.startSec : region?.startSec;
  const end = useSection ? selected.endSec : region?.endSec;
  const sectionId = useSection ? selected.id : null;
  const sectionName = useSection ? selected.name : null;
  // Memoised on plain values so plans are not rebuilt on every frame of the snapshot.
  const range = useMemo(() => {
    if (start === undefined || end === undefined) return null;
    return sectionId && sectionName !== null
      ? { startSec: start, endSec: end, sectionIds: [sectionId], names: [sectionName] }
      : { startSec: start, endSec: end };
  }, [start, end, sectionId, sectionName]);
  const text =
    sectionName ??
    (start !== undefined && end !== undefined
      ? fmt(t.studio.practice.rangeLoop, { start: formatTimecode(start), end: formatTimecode(end) })
      : null);
  return { range, text };
}

function RangeLine() {
  const t = useT();
  const { text } = useRange();
  if (!text) return <Notice tone="info">{t.studio.practice.rangeNone}</Notice>;
  return (
    <p className="text-[13px] text-ink-2">
      {t.studio.practice.range}: <span className="font-medium text-ink">{text}</span>
    </p>
  );
}

function PlanPreview({ planValue }: { planValue: PracticePlan | null }) {
  const { plan } = useStudio();
  const t = useT();
  const lang = useLang();
  if (!planValue) return null;
  if (planValue.steps.length === 0) return <Notice tone="warning">{t.studio.practice.noSteps}</Notice>;
  const totals = planTotals(planValue);
  return (
    <div className="space-y-3">
      <p className="tnum text-xs text-ink-3">
        {planValue.steps.length === 1 ? t.studio.practice.stepsOne : fmt(t.studio.practice.steps, { n: planValue.steps.length })} · {fmt(t.studio.practice.total, { time: formatDuration(totals.seconds, lang) })}
      </p>
      <Button variant="primary" size="lg" block onClick={() => plan.start(planValue)} data-testid="plan-start">
        {t.studio.practice.start}
      </Button>
    </div>
  );
}

function FreeMode() {
  const { snap, controller } = useStudio();
  const t = useT();
  const { range } = useRange();
  const rates = snap?.capabilities.rates ?? RATE_OPTIONS;
  return (
    <div className="space-y-3">
      <RangeLine />
      <div>
        <p className="mb-1.5 text-[13px] font-medium">{t.studio.practice.speed}</p>
        <div className="flex flex-wrap gap-1.5">
          {RATE_OPTIONS.map((r) => {
            const rate = snap ? nearestRate(r, snap.capabilities) : r;
            const active = snap ? Math.abs(snap.rate - rate) < 1e-3 : false;
            return (
              <button
                key={r}
                type="button"
                aria-pressed={active}
                disabled={!controller || !rates.length}
                onClick={() => controller?.setRate(rate)}
                className={clsx('tnum h-10 min-w-14 rounded-md px-3 text-[13px] font-medium', active ? 'bg-accent text-accent-ink' : 'bg-surface-2 hover:bg-line')}
              >
                {formatRate(rate)}
              </button>
            );
          })}
        </div>
      </div>
      <Button
        variant="primary"
        size="lg"
        block
        disabled={!controller || !range}
        onClick={() => {
          if (!controller || !range) return;
          controller.setLoop(range.startSec, range.endSec);
          controller.seek(range.startSec);
          void controller.play();
        }}
      >
        {t.studio.practice.start}
      </Button>
    </div>
  );
}

function PerformanceMode() {
  const { snap } = useStudio();
  const t = useT();
  const { range, text } = useRange();
  const [onlyPart, setOnlyPart] = useState(false);
  const duration = snap?.durationSec ?? 0;
  const capabilities = snap?.capabilities;
  const planValue = useMemo(() => {
    if (!capabilities) return null;
    const target = onlyPart && range ? range : duration > 0 ? { startSec: 0, endSec: duration } : null;
    return target ? buildPerformancePlan(target, nearestRate(1, capabilities)) : null;
  }, [onlyPart, range, duration, capabilities]);

  return (
    <div className="space-y-3">
      {range ? (
        <SwitchRow
          label={t.studio.practice.performanceOnlyPart}
          description={fmt(t.studio.practice.performanceOnlyPartHint, { part: text ?? '' })}
          checked={onlyPart}
          onChange={setOnlyPart}
        />
      ) : null}
      {duration > 0 || (onlyPart && range) ? (
        <PlanPreview planValue={planValue} />
      ) : (
        <Notice tone="info">{t.studio.practice.performanceNoLength}</Notice>
      )}
    </div>
  );
}

function ProgressiveMode() {
  const { snap } = useStudio();
  const t = useT();
  const { range } = useRange();
  const [repeats, setRepeats] = useState(() => DEFAULT_SPEED_LADDER.map((s) => s.repeat));
  const planValue = useMemo(() => {
    if (!range || !snap) return null;
    const ladder = fitLadderToSource(
      DEFAULT_SPEED_LADDER.map((s, i) => ({ rate: s.rate, repeat: repeats[i] ?? s.repeat })),
      (rate) => nearestRate(rate, snap.capabilities),
    );
    return buildProgressivePlan(range, ladder);
  }, [range, snap, repeats]);

  return (
    <div className="space-y-3">
      <RangeLine />
      <ul className="divide-y divide-line border-y border-line">
        {DEFAULT_SPEED_LADDER.map((stage, i) => (
          <li key={stage.rate} className="flex items-center justify-between gap-2 py-1.5">
            <span className="tnum text-[13px]">{formatRate(stage.rate)}</span>
            <label className="flex items-center gap-2 text-xs text-ink-3">
              <span className="sr-only">{fmt(t.studio.practice.repeatsFor, { rate: formatRate(stage.rate) })}</span>
              <Select
                value={repeats[i]}
                onChange={(e) => setRepeats((prev) => prev.map((v, j) => (j === i ? Number(e.target.value) : v)))}
                className="w-24"
              >
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {fmt(t.studio.loop.repeatTimes, { n })}
                  </option>
                ))}
              </Select>
            </label>
          </li>
        ))}
      </ul>
      {range ? <PlanPreview planValue={planValue} /> : null}
    </div>
  );
}

function ChainMode() {
  const { sections, snap } = useStudio();
  const t = useT();
  const [skipLearned, setSkipLearned] = useState(true);
  const [repeatNew, setRepeatNew] = useState(3);
  const [repeatJoined, setRepeatJoined] = useState(2);
  const [rate, setRate] = useState(1);
  const planValue = useMemo(() => {
    if (sections.length < 2) return null;
    const r = snap ? nearestRate(rate, snap.capabilities) : rate;
    return buildChainPlan(sections, { skipLearned, repeatNew, repeatJoined, rate: r });
  }, [sections, skipLearned, repeatNew, repeatJoined, rate, snap]);

  if (sections.length < 2) return <Notice tone="info">{t.studio.practice.chainNeeds}</Notice>;
  return (
    <div className="space-y-3">
      <SwitchRow label={t.studio.practice.chainSkipLearned} checked={skipLearned} onChange={setSkipLearned} />
      <NumberSelect label={t.studio.practice.chainRepeatNew} value={repeatNew} onChange={setRepeatNew} values={[1, 2, 3, 4, 5]} />
      <NumberSelect label={t.studio.practice.chainRepeatJoined} value={repeatJoined} onChange={setRepeatJoined} values={[1, 2, 3, 4, 5]} />
      <RateSelect value={rate} onChange={setRate} />
      <PlanPreview planValue={planValue} />
    </div>
  );
}

function BreakdownMode() {
  const { grid, snap } = useStudio();
  const t = useT();
  const { range } = useRange();
  const [chunk, setChunk] = useState(8);
  const [repeat, setRepeat] = useState(3);
  const [rate, setRate] = useState(0.75);
  const planValue = useMemo(() => {
    if (!grid || !range) return null;
    const r = snap ? nearestRate(rate, snap.capabilities) : rate;
    return buildBreakdownPlan(grid, range, chunk, { rate: r, repeat });
  }, [grid, range, chunk, repeat, rate, snap]);

  if (!grid) return <Notice tone="info">{t.studio.practice.breakdownNeedsGrid}</Notice>;
  return (
    <div className="space-y-3">
      <RangeLine />
      <div>
        <p className="mb-1.5 text-[13px] font-medium">{t.studio.practice.chunk}</p>
        <Segmented
          label={t.studio.practice.chunk}
          className="w-full"
          value={chunk}
          options={[2, 4, 8, 16].map((n) => ({ value: n, label: String(n) }))}
          onChange={setChunk}
        />
      </div>
      <NumberSelect label={t.studio.practice.passes} value={repeat} onChange={setRepeat} values={[1, 2, 3, 4, 5, 8]} />
      <RateSelect value={rate} onChange={setRate} />
      {range ? <PlanPreview planValue={planValue} /> : null}
    </div>
  );
}

function NumberSelect({ label, value, onChange, values }: { label: string; value: number; onChange(v: number): void; values: number[] }) {
  const t = useT();
  return (
    <label className="flex items-center justify-between gap-3 text-[13px]">
      <span>{label}</span>
      <Select value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-24">
        {values.map((n) => (
          <option key={n} value={n}>
            {fmt(t.studio.loop.repeatTimes, { n })}
          </option>
        ))}
      </Select>
    </label>
  );
}

function RateSelect({ value, onChange }: { value: number; onChange(v: number): void }) {
  const t = useT();
  return (
    <label className="flex items-center justify-between gap-3 text-[13px]">
      <span>{t.studio.practice.speed}</span>
      <Select value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-24">
        {RATE_OPTIONS.map((r) => (
          <option key={r} value={r}>
            {formatRate(r)}
          </option>
        ))}
      </Select>
    </label>
  );
}

function stepLabel(step: PlanStep, t: ReturnType<typeof useT>): string {
  if (step.label.kind === 'sections') return step.label.names.join(' + ');
  if (step.label.kind === 'counts') return fmt(t.studio.practice.stepCounts, { n: step.label.index + 1 });
  return t.studio.practice.stepRange;
}

function RunningPlan() {
  const { plan } = useStudio();
  const t = useT();
  const run = plan.run!;
  const { steps } = run.plan;
  const current = steps[run.progress.stepIndex];
  const totals = planTotals(run.plan);
  const passesBefore = steps.slice(0, run.progress.stepIndex).reduce((sum, s) => sum + s.repeat, 0);
  const done = run.progress.finished ? totals.passes : passesBefore + run.progress.passesDone;

  return (
    <div className="space-y-4" data-testid="plan-running">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-semibold">{t.studio.practice.modes[run.plan.kind]}</p>
        <span className="text-xs text-ink-3">{run.progress.finished ? t.studio.practice.done : t.studio.practice.running}</span>
      </div>
      <ProgressBar ratio={totals.passes ? done / totals.passes : 0} label={t.studio.practice.title} />
      {run.progress.finished ? (
        <div className="space-y-3" data-testid="plan-done">
          <p className="text-[13px] text-ink-2">{fmt(t.studio.practice.doneBody, { passes: totals.passes })}</p>
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => plan.start(run.plan)}>
              {t.studio.practice.again}
            </Button>
            <Button variant="ghost" onClick={plan.stop}>
              {t.studio.practice.stop}
            </Button>
          </div>
        </div>
      ) : current ? (
        <>
          <p className="tnum text-[13px]" data-testid="plan-progress">
            {fmt(t.studio.practice.progress, {
              step: run.progress.stepIndex + 1,
              steps: steps.length,
              pass: Math.min(run.progress.passesDone + 1, current.repeat),
              passes: current.repeat,
            })}
          </p>
          <div className="flex items-center gap-1">
            <IconButton label={t.studio.practice.previous} disabled={run.progress.stepIndex === 0} onClick={() => plan.goTo(run.progress.stepIndex - 1)}>
              <ChevronLeft />
            </IconButton>
            <IconButton label={t.studio.practice.next} disabled={run.progress.stepIndex >= steps.length - 1} onClick={() => plan.goTo(run.progress.stepIndex + 1)}>
              <ChevronRight />
            </IconButton>
            <Button variant="outline" icon={<Square />} onClick={plan.stop} className="ml-auto" data-testid="plan-stop">
              {t.studio.practice.stop}
            </Button>
          </div>
        </>
      ) : null}
      <ol className="divide-y divide-line border-y border-line">
        {steps.map((step, i) => {
          const active = !run.progress.finished && i === run.progress.stepIndex;
          const past = run.progress.finished || i < run.progress.stepIndex;
          return (
            <li key={step.id}>
              <button
                type="button"
                onClick={() => plan.goTo(i)}
                aria-current={active ? 'step' : undefined}
                className={clsx('flex min-h-11 w-full items-center gap-3 px-1 text-left text-[13px] hover:bg-surface-2', past && 'text-ink-3')}
              >
                <span className={clsx('h-5 w-1 shrink-0 rounded-sm', active ? 'bg-accent' : 'bg-transparent')} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{stepLabel(step, t)}</span>
                <span className="tnum shrink-0 text-ink-3">
                  {formatRate(step.rate)} · {fmt(t.studio.loop.repeatTimes, { n: step.repeat })}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
