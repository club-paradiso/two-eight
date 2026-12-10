'use client';

import clsx from 'clsx';
import { Crosshair, Magnet, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { IconButton } from '@/components/ui/button';
import { peaksForColumns } from '@/engines/audio';
import { gridLines, snapToBeat } from '@/engines/counts/grid';
import { MIN_LOOP_SEC, moveEdge, slideRegion, type LoopRegion } from '@/engines/playback/loop';
import { fmt, useT } from '@/i18n';
import { formatTimecode } from '@/lib/format';
import { SECTION_COLORS } from '@/lib/types';
import { clamp } from '@/lib/util';
import { useStudio } from './studio-context';
import { useFrame } from './use-player';

/**
 * The precision timeline: sections lane, waveform with the eight-count grid, loop region with
 * draggable edges, marks and the playhead. Drawing is canvas (waveform, grid) plus a few DOM
 * elements (sections, loop, playhead) so touch targets and focus stay real elements.
 *
 * Gestures on the waveform lane: drag = scrub; Shift-drag = draw a new loop; drag a loop edge
 * = resize; drag inside the loop (on the sections lane) = slide it.
 */

const MIN_WINDOW_SEC = 1;

type DragMode =
  | { kind: 'scrub' }
  | { kind: 'create'; anchor: number }
  | { kind: 'edge'; edge: 'start' | 'end'; region: LoopRegion }
  | { kind: 'slide'; region: LoopRegion; fromSec: number };

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

export function Timeline({ compact = false }: { compact?: boolean }) {
  const { controller, snap, grid, sections, bookmarks, analysis, selectedSectionId, loopSection } = useStudio();
  const t = useT();
  const duration = snap?.durationSec ?? 0;
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [win, setWin] = useState<{ start: number; end: number } | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  const [follow, setFollow] = useState(true);
  const dragRef = useRef<DragMode | null>(null);
  const [draft, setDraft] = useState<LoopRegion | null>(null);

  const view = win && duration > 0 ? { start: clamp(win.start, 0, duration), end: clamp(win.end, 0, duration) } : { start: 0, end: duration };
  const span = Math.max(1e-6, view.end - view.start);
  const peaks = analysis.state.status === 'done' ? analysis.state.result.peaks : null;
  const waveHeight = compact ? 48 : 64;
  const laneHeight = compact ? 24 : 28;

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const toX = (sec: number) => ((sec - view.start) / span) * width;
  const toSec = (x: number) => clamp(view.start + (x / Math.max(1, width)) * span, 0, duration || 0);
  const snapTime = (sec: number, bypass: boolean) => (grid && snapOn && !bypass ? clamp(snapToBeat(grid, sec), 0, duration) : sec);

  // Waveform + grid.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(waveHeight * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, waveHeight);
    const ink3 = cssVar('--te-ink-3');
    const line = cssVar('--te-line');
    const lineStrong = cssVar('--te-line-strong');
    const ink2 = cssVar('--te-ink-2');

    if (grid && duration > 0) {
      const { lines } = gridLines(grid, view.start, view.end, Math.max(8, Math.floor(width / 6)));
      for (const gl of lines) {
        const x = Math.round(toX(gl.timeSec)) + 0.5;
        ctx.fillStyle = gl.isPairStart ? ink2 : gl.isPhraseStart ? lineStrong : line;
        ctx.fillRect(x, 0, 1, waveHeight);
      }
    }

    if (peaks && duration > 0) {
      const columns = Math.floor(width);
      const { min, max } = peaksForColumns(peaks, view.start, view.end, columns);
      let scale = 0;
      for (let i = 0; i < columns; i += 1) scale = Math.max(scale, Math.abs(min[i]!), Math.abs(max[i]!));
      const mid = waveHeight / 2;
      const gain = scale > 0 ? (mid - 2) / Math.max(scale, 0.05) : 0;
      ctx.fillStyle = ink3;
      for (let i = 0; i < columns; i += 1) {
        const top = mid - max[i]! * gain;
        const bottom = mid - min[i]! * gain;
        ctx.fillRect(i, top, 1, Math.max(1, bottom - top));
      }
    }
    // toX depends on view/width which are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peaks, grid, view.start, view.end, width, waveHeight, duration]);

  // Playhead, imperatively, plus "follow" scrolling when zoomed in.
  useFrame(controller, (timeSec, _d, playing) => {
    const el = playheadRef.current;
    if (!el || width <= 0) return;
    const x = ((timeSec - view.start) / span) * width;
    el.style.transform = `translateX(${x}px)`;
    el.style.visibility = x < -1 || x > width + 1 ? 'hidden' : 'visible';
    const track = trackRef.current;
    if (track) {
      track.setAttribute('aria-valuenow', String(Math.round(timeSec)));
      track.setAttribute('aria-valuetext', formatTimecode(timeSec, { fraction: 0 }));
    }
    if (playing && follow && win && (timeSec > view.end || timeSec < view.start) && !dragRef.current) {
      const len = view.end - view.start;
      const start = clamp(timeSec - len * 0.1, 0, Math.max(0, duration - len));
      setWin({ start, end: start + len });
    }
  });

  const zoom = (factor: number, centerSec?: number) => {
    if (duration <= 0) return;
    const len = clamp(span * factor, Math.min(MIN_WINDOW_SEC, duration), duration);
    const center = centerSec ?? controller?.getTime() ?? (view.start + view.end) / 2;
    if (len >= duration - 1e-6) {
      setWin(null);
      return;
    }
    const start = clamp(center - len / 2, 0, duration - len);
    setWin({ start, end: start + len });
  };

  const localX = (event: { clientX: number }) => {
    const rect = trackRef.current?.getBoundingClientRect();
    return rect ? event.clientX - rect.left : 0;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>, mode: DragMode | null = null) => {
    if (!controller || duration <= 0 || event.button !== 0) return;
    event.stopPropagation();
    const sec = toSec(localX(event));
    const next: DragMode = mode ?? (event.shiftKey ? { kind: 'create', anchor: snapTime(sec, event.altKey) } : { kind: 'scrub' });
    dragRef.current = next;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (next.kind === 'scrub') controller.seek(sec, { precise: false });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const mode = dragRef.current;
    if (!mode || !controller) return;
    const sec = toSec(localX(event));
    switch (mode.kind) {
      case 'scrub':
        controller.seek(sec, { precise: false });
        break;
      case 'create': {
        const b = snapTime(sec, event.altKey);
        setDraft({ startSec: Math.min(mode.anchor, b), endSec: Math.max(mode.anchor, b) });
        break;
      }
      case 'edge':
        setDraft(moveEdge(mode.region, mode.edge, snapTime(sec, event.altKey), duration));
        break;
      case 'slide': {
        const moved = slideRegion(mode.region, sec - mode.fromSec, duration);
        const snappedStart = snapTime(moved.startSec, event.altKey);
        setDraft(slideRegion(moved, snappedStart - moved.startSec, duration));
        break;
      }
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const mode = dragRef.current;
    dragRef.current = null;
    if (!mode || !controller) return;
    if (mode.kind === 'scrub') {
      controller.seek(toSec(localX(event)), { precise: true });
      return;
    }
    const region = draft;
    setDraft(null);
    if (region && region.endSec - region.startSec >= MIN_LOOP_SEC) {
      controller.setLoop(region.startSec, region.endSec, { enable: snap?.loop.enabled || mode.kind === 'create' });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!controller) return;
    const delta = event.shiftKey ? 5 : 1;
    if (event.key === 'ArrowLeft') controller.seekBy(-delta);
    else if (event.key === 'ArrowRight') controller.seekBy(delta);
    else if (event.key === 'Home') controller.seek(0);
    else if (event.key === 'End') controller.seek(duration);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    if (event.ctrlKey || event.metaKey) {
      zoom(event.deltaY > 0 ? 1.25 : 0.8, toSec(localX(event)));
      return;
    }
    if (!win || Math.abs(event.deltaX) < Math.abs(event.deltaY)) return;
    const len = view.end - view.start;
    const start = clamp(view.start + (event.deltaX / Math.max(1, width)) * len, 0, duration - len);
    setWin({ start, end: start + len });
  };

  const region = draft ?? snap?.loop.region ?? null;
  const loopOn = Boolean(snap?.loop.enabled);
  const pendingA = snap?.pendingA ?? null;
  const noWave = analysis.state.status !== 'done';

  return (
    <div className="select-none px-3 pb-2 pt-1" data-testid="timeline">
      <div className="mb-1 flex items-center gap-1">
        <p className="eyebrow mr-auto">{t.studio.timeline.label}</p>
        {grid ? (
          <IconButton size="sm" label={t.studio.timeline.snap} active={snapOn} onClick={() => setSnapOn((v) => !v)}>
            <Magnet />
          </IconButton>
        ) : null}
        <IconButton size="sm" label={t.studio.timeline.follow} active={follow} onClick={() => setFollow((v) => !v)}>
          <Crosshair />
        </IconButton>
        <IconButton size="sm" label={t.studio.timeline.zoomOut} disabled={!win} onClick={() => zoom(2)}>
          <ZoomOut />
        </IconButton>
        <IconButton size="sm" label={t.studio.timeline.zoomIn} disabled={duration <= 0 || span <= MIN_WINDOW_SEC + 1e-6} onClick={() => zoom(0.5)}>
          <ZoomIn />
        </IconButton>
        <IconButton size="sm" label={t.studio.timeline.zoomFit} disabled={!win} onClick={() => setWin(null)}>
          <Maximize2 />
        </IconButton>
      </div>

      <div
        ref={trackRef}
        className="relative touch-none rounded-md bg-surface outline-none focus-visible:ring-2 focus-visible:ring-accent"
        style={{ height: laneHeight + waveHeight }}
        role="slider"
        tabIndex={0}
        aria-label={t.studio.player.position}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        // Kept current per frame by the playhead painter; this is the first-paint value.
        aria-valuenow={0}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => onPointerDown(e)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
          setDraft(null);
        }}
        onWheel={onWheel}
      >
        {/* Sections lane */}
        <div className="absolute inset-x-0 top-0 border-b border-line" style={{ height: laneHeight }}>
          {width > 0 && duration > 0
            ? sections.map((section) => {
                const left = toX(section.startSec);
                const right = toX(section.endSec);
                if (right < 0 || left > width) return null;
                const selected = section.id === selectedSectionId;
                return (
                  <button
                    key={section.id}
                    type="button"
                    tabIndex={-1}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => loopSection(section)}
                    title={`${section.name} · ${formatTimecode(section.startSec, { fraction: 0 })}–${formatTimecode(section.endSec, { fraction: 0 })}`}
                    className={clsx(
                      'absolute top-1 bottom-1 overflow-hidden rounded-sm px-1.5 text-left text-[11px] font-medium leading-none text-accent-ink',
                      selected ? 'ring-2 ring-ink' : 'opacity-85 hover:opacity-100',
                    )}
                    style={{ left: Math.max(0, left), width: Math.max(2, Math.min(width, right) - Math.max(0, left) - 1), background: SECTION_COLORS[section.color] }}
                  >
                    <span className="block truncate pt-[3px]">{section.name}</span>
                  </button>
                );
              })
            : null}
        </div>

        {/* Waveform + grid */}
        <canvas ref={canvasRef} className="absolute inset-x-0 bottom-0" style={{ height: waveHeight, width: '100%' }} aria-hidden />
        {noWave ? <WaveformNote height={waveHeight} /> : null}

        {/* Marks */}
        {width > 0 && duration > 0
          ? bookmarks.map((mark) => {
              const x = toX(mark.timeSec);
              if (x < 0 || x > width) return null;
              return <span key={mark.id} aria-hidden className="pointer-events-none absolute bottom-0 h-2 w-px bg-ink-2" style={{ left: x }} />;
            })
          : null}

        {/* Loop region */}
        {region && width > 0 ? (
          <LoopOverlay
            left={toX(region.startSec)}
            right={toX(region.endSec)}
            laneHeight={laneHeight}
            active={loopOn || draft !== null}
            label={fmt(t.studio.loop.region, { start: formatTimecode(region.startSec), end: formatTimecode(region.endSec) })}
            startLabel={t.studio.loop.startHandle}
            endLabel={t.studio.loop.endHandle}
            onEdgeDown={(edge, e) => region && onPointerDown(e, { kind: 'edge', edge, region })}
            onBodyDown={(e) => region && onPointerDown(e, { kind: 'slide', region, fromSec: toSec(localX(e)) })}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
        ) : null}
        {pendingA !== null && width > 0 ? (
          <span aria-hidden className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-accent/60" style={{ left: toX(pendingA) }} />
        ) : null}

        {/* Playhead: "you are here" */}
        <div ref={playheadRef} aria-hidden className="pointer-events-none absolute top-0 bottom-0 left-0 w-0.5 -translate-x-px bg-accent shadow-[0_0_0_1px_var(--te-stage)]" />
      </div>

      <div className="mt-0.5 flex justify-between text-[10px] text-ink-3">
        <span className="timecode">{formatTimecode(view.start, { fraction: 0 })}</span>
        <span className="timecode">{formatTimecode(view.end, { fraction: 0 })}</span>
      </div>
    </div>
  );
}

function LoopOverlay(props: {
  left: number;
  right: number;
  laneHeight: number;
  active: boolean;
  label: string;
  startLabel: string;
  endLabel: string;
  onEdgeDown(edge: 'start' | 'end', event: ReactPointerEvent<HTMLDivElement>): void;
  onBodyDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void;
  onPointerUp(event: ReactPointerEvent<HTMLDivElement>): void;
}) {
  const { left, right, active } = props;
  const width = Math.max(2, right - left);
  return (
    <div
      className={clsx('pointer-events-none absolute top-0 bottom-0 border-x-2', active ? 'border-accent bg-accent/15' : 'border-line-strong bg-ink/5')}
      style={{ left, width }}
      role="img"
      aria-label={props.label}
      data-testid="loop-region"
    >
      {/* Slide handle lives on the sections lane so it does not fight with scrubbing. */}
      <div
        className="pointer-events-auto absolute inset-x-2 top-0 cursor-grab"
        style={{ height: props.laneHeight }}
        onPointerDown={props.onBodyDown}
        onPointerMove={props.onPointerMove}
        onPointerUp={props.onPointerUp}
      />
      {(['start', 'end'] as const).map((edge) => (
        <div
          key={edge}
          aria-label={edge === 'start' ? props.startLabel : props.endLabel}
          className={clsx(
            'pointer-events-auto absolute top-0 bottom-0 w-4 cursor-ew-resize coarse:w-11',
            edge === 'start' ? '-left-2 coarse:-left-[22px]' : '-right-2 coarse:-right-[22px]',
          )}
          onPointerDown={(e) => props.onEdgeDown(edge, e)}
          onPointerMove={props.onPointerMove}
          onPointerUp={props.onPointerUp}
        >
          <span className={clsx('absolute top-1/2 left-1/2 h-6 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full', active ? 'bg-accent' : 'bg-line-strong')} />
        </div>
      ))}
    </div>
  );
}

function WaveformNote({ height }: { height: number }) {
  const { analysis } = useStudio();
  const t = useT();
  const state = analysis.state;
  let text: string | null = null;
  if (state.status === 'unavailable') {
    text = { youtube: t.studio.analysis.youtube, 'no-audio': t.studio.analysis.noAudio, missing: t.studio.analysis.missing, 'too-large': t.studio.analysis.tooLargeShort }[state.reason];
  } else if (state.status === 'running') {
    text = fmt(t.studio.analysis.running, { pct: `${Math.round(state.progress * 100)}%` });
  } else if (state.status === 'failed') {
    text = state.reason === 'decode' ? t.studio.analysis.decodeFailed : t.studio.analysis.failed;
  } else if (state.status === 'idle') {
    return (
      <div className="absolute inset-x-0 bottom-0 flex items-center justify-center" style={{ height }}>
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => analysis.run()}
          className="hit-44 rounded-md px-2 py-1 text-xs font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline"
        >
          {t.studio.analysis.analyse}
        </button>
      </div>
    );
  }
  if (!text) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center px-3" style={{ height }}>
      <p className="line-clamp-2 text-center text-[11px] leading-4 text-ink-3">{text}</p>
    </div>
  );
}
