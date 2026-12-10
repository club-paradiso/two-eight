'use client';

import { ChevronRight, Loader2, RotateCcw } from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Notice, ProgressBar, SwitchRow } from '@/components/ui/controls';
import { toast } from '@/components/ui/toast';
import { POSE_BUDGETS, canRunPose, resolveProfile } from '@/engines/capabilities';
import { comparePoses, type ComparisonResult, type FeedbackItem } from '@/engines/comparison';
import {
  analyzeVideoPoses,
  cachePoses,
  createPoseEstimator,
  getCachedPoses,
  isAbortError,
  isPoseError,
  type PoseCacheParams,
  type PoseEstimator,
  type PoseSequence,
} from '@/engines/pose';
import { loadBlob } from '@/engines/storage/blob-store';
import { useCapabilities } from '@/hooks/use-env';
import { fmt, useLang, useT } from '@/i18n';
import { formatNumber, formatPercent, formatTimecode } from '@/lib/format';
import type { SourceRecord } from '@/lib/types';
import { errorMessage } from '@/lib/util';
import { useSettingsStore } from '@/stores/settings';
import { useStudio } from '../studio-context';
import {
  REFERENCE_PAD_SEC,
  buildPoseReport,
  compareRange,
  countLabellerFromGrid,
  countText,
  failureKind,
  feedbackText,
  referenceRangeFor,
  sequenceSpan,
  type PoseFailureKind,
  type PoseReport,
} from './pose-compare-logic';

type Step = 'reference' | 'take';

type Phase =
  | { status: 'idle'; cancelled?: boolean }
  | { status: 'running'; step: Step; starting: boolean; ratio: number }
  | { status: 'failed'; kind: PoseFailureKind; details: string[] }
  | { status: 'missing'; which: Step }
  | { status: 'ready'; reference: PoseSequence; take: PoseSequence };

const VIDEO_MODE = 'VIDEO' as const;

function errorDetails(error: unknown): string[] {
  if (isPoseError(error)) return [`${error.code}: ${error.message}`, ...error.details];
  return [errorMessage(error)];
}

/** Cached sequence for any of `ranges` (first that the cache can answer), or null. */
async function lookup(sourceId: string, base: Pick<PoseCacheParams, 'model' | 'sampleFps'>, ranges: Array<{ startSec: number; endSec: number | undefined }>) {
  for (const range of ranges) {
    if (range.endSec === undefined) continue;
    const hit = await getCachedPoses(sourceId, { ...base, startSec: range.startSec, endSec: range.endSec, runningMode: VIDEO_MODE });
    if (hit) return hit;
  }
  return null;
}

/**
 * Movement analysis of a reference video against a recorded take: on-device pose estimation of both
 * (cached per source), then `comparePoses`. Starts only when the user asks; shows only what the
 * comparison engine measured.
 */
export function PoseComparison({ referenceId, takeId, offsetSec }: { referenceId: string; takeId: string; offsetSec: number }) {
  const { record, sources, project, snap, controller, grid } = useStudio();
  const t = useT();
  const p = t.analysis.pose;
  const lang = useLang();
  const caps = useCapabilities();
  const profileSetting = useSettingsStore((s) => s.settings.profile);
  const reference: SourceRecord | undefined = record.id === referenceId ? record : sources.find((s) => s.id === referenceId);
  const take = sources.find((s) => s.id === takeId);

  const [phase, setPhase] = useState<Phase>({ status: 'idle' });
  const [userMirrored, setUserMirrored] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const budget = caps ? POSE_BUDGETS[resolveProfile(profileSetting, caps)] : null;
  const noFrames = reference?.kind === 'youtube' || snap?.capabilities.frameAccess === false;
  const supported = caps ? canRunPose(caps) : false;

  // The ranges are fixed when analysis starts; later nudges of the offset are absorbed by the padding.
  const ranges = useCallback(
    (offset: number) => {
      if (!reference || !take) return null;
      const input = { referenceDurationSec: reference.durationSec, takeDurationSec: take.durationSec, offsetSec: offset };
      const padded = referenceRangeFor({ ...input, padSec: REFERENCE_PAD_SEC });
      const exact = referenceRangeFor(input);
      const takeEnd = take.durationSec !== undefined && Number.isFinite(take.durationSec) && take.durationSec > 0 ? take.durationSec : undefined;
      return padded && exact ? { padded, exact, take: { startSec: 0, endSec: takeEnd } } : null;
    },
    [reference, take],
  );
  const overlaps = ranges(offsetSec) !== null;

  const offsetRef = useRef(offsetSec);
  useEffect(() => {
    offsetRef.current = offsetSec;
  });

  // Abort whatever is running when the panel goes away.
  useEffect(() => () => abortRef.current?.abort(), []);

  // A second open is instant: when both sequences are already cached, show the result at once.
  const peekKey = budget && reference && take && supported && !noFrames ? `${reference.id}|${take.id}|${budget.model}|${budget.analysisFps}` : null;
  useEffect(() => {
    if (!peekKey || !budget || !reference || !take) return;
    const planned = ranges(offsetRef.current);
    if (!planned) return;
    let cancelled = false;
    const base = { model: budget.model, sampleFps: budget.analysisFps };
    void Promise.all([lookup(reference.id, base, [planned.padded, planned.exact]), lookup(take.id, base, [planned.take])])
      .then(([ref, tk]) => {
        if (cancelled || !ref || !tk) return;
        setPhase((current) => (current.status === 'idle' ? { status: 'ready', reference: ref, take: tk } : current));
      })
      .catch(() => undefined); // A failed peek only means "not cached": the button stays.
    return () => {
      cancelled = true;
    };
    // peekKey covers what is looked up
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peekKey]);

  const run = useCallback(async () => {
    if (!budget || !reference || !take) return;
    const planned = ranges(offsetRef.current);
    if (!planned) return;
    abortRef.current?.abort();
    const controllerAbort = new AbortController();
    abortRef.current = controllerAbort;
    const { signal } = controllerAbort;
    const base = { model: budget.model, sampleFps: budget.analysisFps };
    let estimator: PoseEstimator | null = null;
    let cacheWarned = false;

    const getEstimator = async (step: Step) => {
      if (estimator) return estimator;
      setPhase({ status: 'running', step, starting: true, ratio: 0 });
      estimator = await createPoseEstimator({ model: budget.model, inputEdge: budget.inputEdge, signal });
      return estimator;
    };
    const store = (source: SourceRecord, params: PoseCacheParams, seq: PoseSequence) =>
      cachePoses(source.id, project.id, params, seq).catch(() => {
        if (cacheWarned) return;
        cacheWarned = true;
        toast.warning(p.cacheFailed);
      });
    const analyse = async (source: SourceRecord, step: Step, range: { startSec: number; endSec: number | undefined }, mirrored: boolean) => {
      const blob = await loadBlob(source.storage, source.blobKey);
      if (!blob) return 'missing' as const;
      const est = await getEstimator(step);
      setPhase({ status: 'running', step, starting: false, ratio: 0 });
      let durationSec: number | null = null;
      const seq = await analyzeVideoPoses(blob, {
        estimator: est,
        startSec: range.startSec,
        endSec: range.endSec,
        sampleFps: budget.analysisFps,
        inputEdge: budget.inputEdge,
        mirrored,
        signal,
        onProgress: (ratio) => setPhase({ status: 'running', step, starting: false, ratio }),
        onStats: (stats) => {
          durationSec = stats.durationSec;
        },
      });
      const endSec = range.endSec ?? durationSec;
      if (endSec !== null) await store(source, { ...base, startSec: range.startSec, endSec, runningMode: VIDEO_MODE }, seq);
      return seq;
    };

    setPhase({ status: 'running', step: 'reference', starting: true, ratio: 0 });
    try {
      let ref = await lookup(reference.id, base, [planned.padded, planned.exact]);
      if (!ref) {
        const result = await analyse(reference, 'reference', planned.padded, false);
        if (result === 'missing') return setPhase({ status: 'missing', which: 'reference' });
        ref = result;
      }
      let tk = await lookup(take.id, base, [planned.take]);
      if (!tk) {
        const result = await analyse(take, 'take', planned.take, take.recordedMirrored === true);
        if (result === 'missing') return setPhase({ status: 'missing', which: 'take' });
        tk = result;
      }
      if (!signal.aborted) setPhase({ status: 'ready', reference: ref, take: tk });
    } catch (error) {
      if (isAbortError(error) || signal.aborted) {
        if (abortRef.current === controllerAbort) setPhase({ status: 'idle', cancelled: true });
        return;
      }
      setPhase({ status: 'failed', kind: failureKind(isPoseError(error) ? error.code : null), details: errorDetails(error) });
    } finally {
      (estimator as PoseEstimator | null)?.close();
      if (abortRef.current === controllerAbort) abortRef.current = null;
    }
  }, [budget, reference, take, ranges, project.id, p.cacheFailed]);

  const cancel = () => abortRef.current?.abort();

  // Comparison is pure and fast; a deferred offset keeps nudging responsive on long takes.
  const deferredOffset = useDeferredValue(offsetSec);
  const countAt = useMemo(() => countLabellerFromGrid(grid), [grid]);
  const comparison = useMemo((): { range: { startSec: number; endSec: number } | null; result: ComparisonResult | null; error: string[] | null } | null => {
    if (phase.status !== 'ready') return null;
    const range = compareRange(sequenceSpan(phase.reference), sequenceSpan(phase.take), deferredOffset);
    if (!range) return { range: null, result: null, error: null };
    try {
      const result = comparePoses(phase.reference, phase.take, {
        refStartSec: range.startSec,
        refEndSec: range.endSec,
        offsetSec: deferredOffset,
        userMirrored,
        countAt,
      });
      return { range, result, error: null };
    } catch (error) {
      return { range, result: null, error: errorDetails(error) };
    }
  }, [phase, deferredOffset, userMirrored, countAt]);

  if (!caps || !reference || !take) return null;

  const frame = (children: ReactNode) => (
    // A disclosure, so the results never have to push the videos off screen: collapse it to get them back.
    <details open className="group mt-2 border-t border-line" data-testid="pose-compare">
      <summary className="flex min-h-11 cursor-pointer list-none select-none items-center gap-1.5 text-[13px] font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-ink-3 transition-transform group-open:rotate-90" aria-hidden />
        {p.title}
      </summary>
      <div className="max-h-[min(25dvh,14rem)] overflow-y-auto overscroll-contain pb-2">{children}</div>
    </details>
  );
  const plain = (text: string, testId: string) => frame(<p className="mt-1 text-xs leading-5 text-ink-3" data-testid={testId}>{text}</p>);

  if (noFrames) return plain(reference.kind === 'youtube' ? p.youtube : p.noFrames, 'pose-unavailable');
  if (!supported) return plain(p.unsupported, 'pose-unavailable');
  if (!reference.blobKey) return plain(p.referenceMissing, 'pose-unavailable');
  if (!take.blobKey) return plain(p.takeMissing, 'pose-unavailable');

  if (phase.status === 'running') {
    const pct = formatPercent(phase.ratio, lang);
    const label = phase.starting ? p.starting : fmt(phase.step === 'reference' ? p.readingReference : p.readingTake, { pct });
    return frame(
      <div className="mt-2" data-testid="pose-running">
        <div className="flex items-center gap-2">
          <Loader2 className="size-4 shrink-0 animate-spin text-ink-2" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] text-ink-2" role="status" aria-live="polite">
              {label}
            </p>
            <p className="tnum text-xs text-ink-3">{fmt(p.stepOf, { n: phase.step === 'reference' ? 1 : 2 })}</p>
          </div>
          <Button size="sm" variant="ghost" onClick={cancel} data-testid="pose-cancel">
            {p.cancel}
          </Button>
        </div>
        <ProgressBar className="mt-2" ratio={phase.ratio} label={phase.step === 'reference' ? p.progressReference : p.progressTake} />
      </div>,
    );
  }

  if (phase.status !== 'ready') {
    return frame(
      <div className="mt-1 space-y-2">
        {phase.status === 'failed' ? (
          <div data-testid="pose-error">
            <Notice tone="warning">{p.errors[phase.kind]}</Notice>
            <Details label={t.common.details} lines={phase.details} />
          </div>
        ) : null}
        {phase.status === 'missing' ? (
          <Notice tone="warning">{phase.which === 'reference' ? p.referenceMissing : p.takeMissing}</Notice>
        ) : null}
        {phase.status === 'idle' && phase.cancelled ? <p className="text-xs leading-5 text-ink-3">{p.cancelled}</p> : null}
        {overlaps ? (
          <>
            <p className="text-xs leading-5 text-ink-3">{p.intro}</p>
            <Button
              size="sm"
              variant="secondary"
              icon={phase.status === 'failed' ? <RotateCcw /> : undefined}
              onClick={() => void run()}
              data-testid="pose-run"
            >
              {phase.status === 'failed' ? p.retry : p.run}
            </Button>
          </>
        ) : (
          <p className="text-xs leading-5 text-ink-3">{p.noOverlap}</p>
        )}
      </div>,
    );
  }

  // Ready: show what the engine measured.
  if (!comparison || !comparison.range) return plain(p.noOverlap, 'pose-no-overlap');
  if (comparison.error || !comparison.result) {
    return frame(
      <div className="mt-1" data-testid="pose-error">
        <Notice tone="warning">{p.errors.compare}</Notice>
        <Details label={t.common.details} lines={comparison.error ?? []} />
      </div>,
    );
  }
  const report = buildPoseReport(comparison.result);
  return frame(
    <PoseResults
      report={report}
      range={comparison.range}
      seek={(timeSec) => controller?.seek(timeSec, { precise: true })}
      mirrored={userMirrored}
      onMirroredChange={setUserMirrored}
    />,
  );
}

function Details({ label, lines }: { label: string; lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <details className="mt-1 text-[13px] text-ink-3">
      <summary className="cursor-pointer select-none py-2">{label}</summary>
      <pre className="whitespace-pre-wrap break-words font-mono text-xs">{lines.join('\n')}</pre>
    </details>
  );
}

function PoseResults({
  report,
  range,
  seek,
  mirrored,
  onMirroredChange,
}: {
  report: PoseReport;
  range: { startSec: number; endSec: number };
  seek(timeSec: number): void;
  mirrored: boolean;
  onMirroredChange(value: boolean): void;
}) {
  const t = useT();
  const p = t.analysis.pose;
  const lang = useLang();
  const num = (value: number, digits: number) => formatNumber(value, lang, digits);
  const sec = (value: number) => fmt(p.seconds, { n: num(value, 2) });

  const mirrorSwitch = <SwitchRow label={p.mirrored} description={p.mirroredHint} checked={mirrored} onChange={onMirroredChange} />;

  if (report.kind === 'insufficient') {
    const copy = p.insufficient[report.reason];
    return (
      <div className="mt-2" data-testid="pose-insufficient" data-reason={report.reason}>
        <Notice tone="info" title={copy.title}>
          {copy.body}
        </Notice>
      </div>
    );
  }

  const timingLine =
    report.timing.kind === 'behind'
      ? fmt(p.overallBehind, { n: sec(report.timing.sec) })
      : report.timing.kind === 'ahead'
        ? fmt(p.overallAhead, { n: sec(report.timing.sec) })
        : report.timing.kind === 'in-time'
          ? fmt(p.overallInTime, { n: sec(report.timing.withinSec) })
          : p.overallUnmeasured;

  return (
    <div className="mt-1" data-testid="pose-results">
      <p className="tnum text-xs leading-5 text-ink-3">
        {fmt(p.rangeLine, {
          start: formatTimecode(range.startSec, { fraction: 1 }),
          end: formatTimecode(range.endSec, { fraction: 1 }),
          pct: formatPercent(report.coverage, lang),
        })}
      </p>

      <section className="mt-3" aria-label={p.timing}>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-2">{p.timing}</h4>
        <p className="mt-1 text-[13px] leading-5" data-testid="pose-timing">
          {timingLine}
        </p>
        <p className="text-xs leading-5 text-ink-3">{p.timingHint}</p>
        <FindingList items={report.timingRows} empty={report.timing.kind === 'unmeasured' ? null : p.noTimingRows} seek={seek} num={num} />
      </section>

      <section className="mt-3" aria-label={p.shape}>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-2">{p.shape}</h4>
        <p className="text-xs leading-5 text-ink-3">{p.shapeHint}</p>
        <FindingList items={report.shapeRows} empty={p.noShapeRows} seek={seek} num={num} />
        {report.unmeasuredParts.length > 0 ? (
          <p className="mt-1 text-xs leading-5 text-ink-3" data-testid="pose-unmeasured">
            {fmt(p.unmeasuredParts, { parts: report.unmeasuredParts.map((part) => p.bodyParts[part]).join(', ') })}
          </p>
        ) : null}
      </section>

      <div className="mt-2">{mirrorSwitch}</div>

      <details className="text-[13px] text-ink-3">
        <summary className="cursor-pointer select-none py-2">{p.method}</summary>
        <ul className="tnum space-y-0.5 text-xs leading-5">
          <li>{fmt(p.methodVersion, { v: report.methodVersion })}</li>
          <li>{fmt(p.framesCompared, { n: report.framesCompared })}</li>
          <li>{fmt(p.timingConfidence, { n: formatPercent(report.timingConfidence, lang) })}</li>
        </ul>
        <p className="mt-1 text-xs leading-5">{report.methodDescription}</p>
      </details>
    </div>
  );
}

function FindingList({
  items,
  empty,
  seek,
  num,
}: {
  items: FeedbackItem[];
  empty: string | null;
  seek(timeSec: number): void;
  num(value: number, digits: number): string;
}) {
  const t = useT();
  const p = t.analysis.pose;
  if (items.length === 0) return empty ? <p className="mt-1 text-xs leading-5 text-ink-3">{empty}</p> : null;
  return (
    <ul className="mt-1 divide-y divide-line border-y border-line">
      {items.map((item, index) => {
        const text = feedbackText(item, p, num);
        const count = countText(item.countStart, p.count);
        const start = formatTimecode(item.refStartSec, { fraction: 1 });
        const end = formatTimecode(item.refEndSec, { fraction: 1 });
        return (
          <li key={`${item.kind}-${item.refStartSec}-${index}`} className="flex items-start gap-2 py-1.5" data-testid="pose-finding">
            <Button
              size="sm"
              variant="outline"
              className="timecode shrink-0"
              aria-label={fmt(p.seek, { time: `${start}–${end}` })}
              onClick={() => seek(item.refStartSec)}
            >
              {start}–{end}
            </Button>
            <div className="min-w-0 flex-1 pt-1">
              <p className="text-[13px] leading-5">{text.headline}</p>
              {text.detail || count ? (
                <p className="tnum text-xs leading-5 text-ink-3">{[count, text.detail].filter(Boolean).join(' · ')}</p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
