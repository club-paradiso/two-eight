'use client';

import clsx from 'clsx';
import { Circle, Loader2, Square, SwitchCamera, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, IconButton } from '@/components/ui/button';
import { Notice, SwitchRow } from '@/components/ui/controls';
import { toast } from '@/components/ui/toast';
import {
  CameraError,
  CameraSession,
  queryPermission,
  Recorder,
  RecorderError,
  type CameraSettings,
  type RecordingResult,
} from '@/engines/recording';
import { fmt, useLang, useT } from '@/i18n';
import { formatBytes, formatTimecode } from '@/lib/format';
import { errorMessage } from '@/lib/util';
import { useSettingsStore } from '@/stores/settings';
import { useStudio } from '../studio-context';
import { useFrame } from '../use-player';
import { captureOffset, nextTakeNumber, stopNeedsExplaining, type CompanionLayoutPreference } from './logic';
import { LayoutPicker } from './layout-picker';
import { ReviewSheet, type PendingTake } from './review-sheet';

type Phase = 'checking' | 'intro' | 'opening' | 'open' | 'error' | 'ended';

interface TakeState {
  recorder: Recorder;
  startedAtPerfMs: number;
  offset: number | null;
  jumped: boolean;
  offJump: () => void;
}

/**
 * Camera practice: live preview beside the reference (rendered into `slot`), Record / Stop, and
 * the review sheet after each take. Controls render where this component is placed.
 */
export function CameraCompanion({
  slot,
  layout,
  onLayoutChange,
  onClose,
  onCompare,
}: {
  slot: HTMLElement | null;
  layout: CompanionLayoutPreference;
  onLayoutChange(layout: CompanionLayoutPreference): void;
  onClose(): void;
  onCompare(takeId: string): void;
}) {
  const { project, record, sources, controller } = useStudio();
  const t = useT();
  const lang = useLang();
  const camera = useSettingsStore((s) => s.settings.camera);
  const update = useSettingsStore((s) => s.update);

  const [session] = useState(() => new CameraSession());
  const [phase, setPhase] = useState<Phase>('checking');
  const [error, setError] = useState<CameraError | null>(null);
  const [settings, setSettings] = useState<CameraSettings | null>(null);
  const [cameraCount, setCameraCount] = useState(0);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [recState, setRecState] = useState<'idle' | 'starting' | 'recording' | 'stopping'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [storageCap, setStorageCap] = useState<number | null>(null);
  const [pending, setPending] = useState<PendingTake | null>(null);
  const take = useRef<TakeState | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraRef = useRef(camera);
  useEffect(() => {
    cameraRef.current = camera;
  });

  const open = useCallback(
    async (audio = cameraRef.current.recordAudio) => {
      setPhase('opening');
      setError(null);
      try {
        const c = cameraRef.current;
        const next = await session.open({ facing: c.facing, deviceId: c.deviceId, audio });
        setSettings(next);
        setStream(session.stream);
        setPhase('open');
        session
          .listDevices()
          .then((list) => setCameraCount(list.cameras.length))
          .catch(() => setCameraCount(1));
      } catch (caught) {
        if (caught instanceof CameraError && caught.code === 'aborted') return;
        setError(caught instanceof CameraError ? caught : new CameraError('unknown', errorMessage(caught), { cause: caught }));
        setPhase('error');
      }
    },
    [session],
  );

  // Explain before asking; skip the explanation when access was already granted.
  useEffect(() => {
    let cancelled = false;
    void queryPermission('camera').then((state) => {
      if (cancelled) return;
      if (state === 'granted') void open();
      else setPhase('intro');
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    const offEnded = session.on('ended', ({ kind }) => {
      if (kind === 'video') setPhase('ended');
    });
    const offDevices = session.on('devicechange', (list) => setCameraCount(list.cameras.length));
    return () => {
      offEnded();
      offDevices();
      // Leaving mid-take: finish the file. The crash journal keeps it, and the next visit offers it.
      const current = take.current;
      if (current && (current.recorder.state === 'recording' || current.recorder.state === 'starting')) void current.recorder.stop().catch(() => undefined);
      current?.offJump();
      session.close();
    };
  }, [session]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
  }, [stream, slot]);

  /* ---------------- alignment sampling ---------------- */
  useFrame(controller, (timeSec) => {
    const current = take.current;
    if (!current || current.offset !== null || !controller) return;
    if (current.recorder.state !== 'recording') return;
    const snap = controller.getSnapshot();
    const offset = captureOffset(current.startedAtPerfMs, {
      timeSec,
      perfMs: performance.now(),
      rate: snap.rate,
      advancing: snap.status === 'playing' && snap.gap === 'none',
    });
    if (offset === null) return;
    current.offset = offset;
    current.recorder.updateContext({ alignOffsetSec: offset });
  });

  /* ---------------- recording ---------------- */
  const startRecording = async () => {
    const s = session.stream;
    if (!s || recState !== 'idle') return;
    setRecState('starting');
    setStorageCap(null);
    const title = fmt(t.studio.camera.review.defaultTitle, { n: nextTakeNumber(sources) });
    const recorder = new Recorder(s, { context: { projectId: project.id, referenceSourceId: record.id, mirrored: false, title } });
    recorder.on('progress', (p) => setElapsed(p.elapsedSec));
    recorder.on('autostop', ({ reason }) => {
      if (stopNeedsExplaining(reason) && reason !== 'user') toast.warning(t.studio.camera.stopped[reason]);
    });
    recorder.on('stopped', (result: RecordingResult) => {
      const current = take.current;
      current?.offJump();
      setRecState('idle');
      setPending({ result, offset: current?.offset ?? null, jumped: current?.jumped ?? false, title });
      take.current = null;
    });
    recorder.on('warning', ({ code, detail }) => {
      // 'duration-mismatch' only affects the stored duration; the review sheet shows the real one.
      if (code === 'duration-mismatch') return;
      if (detail) console.warn(`[recorder] ${code}: ${detail}`);
      toast.warning(t.studio.camera.recorderWarning[code]);
    });
    recorder.on('error', (e) => {
      take.current?.offJump();
      take.current = null;
      setRecState('idle');
      if (e.code !== 'cancelled') toast.error(t.studio.camera.recorderError[e.code]);
    });
    try {
      const info = await recorder.start();
      const offJump = controller
        ? controller.on('jump', () => {
            if (take.current && take.current.offset !== null) take.current.jumped = true;
          })
        : () => {};
      take.current = { recorder, startedAtPerfMs: info.startedAtPerfMs, offset: null, jumped: false, offJump };
      if (info.storage === 'low' || info.storage === 'critical') setStorageCap(info.maxBytes);
      setElapsed(0);
      setRecState('recording');
      // Recording starts the reference too (with its count-in), unless it is already running.
      if (controller && !controller.getSnapshot().wantsPlay) void controller.play({ countIn: true });
    } catch (caught) {
      setRecState('idle');
      if (caught instanceof RecorderError) {
        if (caught.code !== 'cancelled') toast.error(t.studio.camera.recorderError[caught.code]);
      } else toast.error(`${t.studio.camera.recorderError['recorder-error']} ${errorMessage(caught)}`);
    }
  };

  const stopRecording = () => {
    const current = take.current;
    if (!current) return;
    setRecState('stopping');
    current.recorder.stop().catch((caught: unknown) => {
      setRecState('idle');
      if (caught instanceof RecorderError && caught.code !== 'cancelled') toast.error(t.studio.camera.recorderError[caught.code]);
    });
  };

  const recording = recState !== 'idle';

  const toggleMic = (on: boolean) => {
    update({ camera: { ...camera, recordAudio: on } });
    if (phase === 'open' && !recording) void open(on);
  };

  const switchCamera = async () => {
    if (recording) return;
    setPhase('opening');
    try {
      const result = await session.switchFacing();
      setSettings(result.settings);
      setStream(session.stream);
      setPhase('open');
      update({
        camera: {
          ...cameraRef.current,
          facing: result.settings.facing ?? (cameraRef.current.facing === 'user' ? 'environment' : 'user'),
          deviceId: result.settings.deviceId ?? undefined,
        },
      });
    } catch (caught) {
      if (caught instanceof CameraError && caught.code === 'aborted') return;
      setError(caught instanceof CameraError ? caught : new CameraError('unknown', errorMessage(caught)));
      setPhase('error');
    }
  };

  // The selfie preview is mirrored so moving right looks like moving right; a rear camera is not.
  const mirrored = camera.mirrorPreview && (settings?.facing ?? camera.facing) !== 'environment';
  const noSound = camera.recordAudio && settings && !settings.audio ? (settings.audioIssue ?? 'other') : null;

  const media =
    slot &&
    createPortal(
      <div className="relative size-full bg-stage" data-testid="camera-preview">
        {phase === 'open' ? (
          <video
            ref={videoRef}
            muted
            playsInline
            autoPlay
            aria-label={t.studio.camera.preview}
            className="size-full object-contain"
            style={mirrored ? { transform: 'scaleX(-1)' } : undefined}
          />
        ) : null}
        {phase === 'opening' || phase === 'checking' ? (
          <div className="absolute inset-0 grid place-items-center">
            <span className="flex items-center gap-2 rounded-md bg-scrim px-3 py-2 text-sm text-ink-2" role="status">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {t.studio.camera.opening}
            </span>
          </div>
        ) : null}
        {phase === 'intro' ? (
          <div className="absolute inset-0 grid place-items-center overflow-y-auto p-4">
            <div className="max-w-sm text-center">
              <p className="font-medium">{t.studio.camera.introTitle}</p>
              <p className="mt-1 text-[13px] leading-5 text-ink-2">{t.studio.camera.introBody}</p>
              <p className="mt-2 text-xs leading-5 text-ink-3">{t.studio.camera.introPermission}</p>
              <Button className="mt-3" variant="primary" onClick={() => void open()} data-testid="camera-turn-on">
                {t.studio.camera.turnOn}
              </Button>
            </div>
          </div>
        ) : null}
        {(phase === 'error' && error && error.code !== 'aborted') || phase === 'ended' ? (
          <div className="absolute inset-0 grid place-items-center overflow-y-auto p-4">
            <div role="alert" className="max-w-sm text-center" data-testid="camera-error">
              <p className="font-medium">{phase === 'ended' ? t.studio.camera.ended.title : t.studio.camera.error[(error!.code === 'aborted' ? 'unknown' : error!.code)].title}</p>
              <p className="mt-1 text-[13px] leading-5 text-ink-2">
                {phase === 'ended' ? t.studio.camera.ended.body : t.studio.camera.error[(error!.code === 'aborted' ? 'unknown' : error!.code)].body}
              </p>
              <Button className="mt-3" variant="outline" onClick={() => void open()}>
                {t.studio.camera.tryAgain}
              </Button>
              {phase === 'error' && error ? (
                <details className="mt-3 text-left text-xs text-ink-3">
                  <summary className="cursor-pointer">{t.common.details}</summary>
                  <p className="mt-1 break-words font-mono">
                    {error.browserName ?? error.code}: {error.message}
                  </p>
                </details>
              ) : null}
            </div>
          </div>
        ) : null}
        {recording ? (
          <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1.5 rounded-sm bg-scrim px-2 py-1 text-xs font-medium text-ink" aria-hidden>
            <Circle className="size-2.5 fill-danger text-danger" />
            <span>{t.studio.camera.recording}</span>
            <span className="timecode tnum">{formatTimecode(elapsed, { fraction: 0 })}</span>
          </div>
        ) : null}
      </div>,
      slot,
    );

  return (
    <section aria-label={t.studio.camera.panelLabel} className="border-b border-line bg-canvas px-3 py-2" data-testid="camera-bar">
      {media}
      <div className="flex flex-wrap items-center gap-2">
        {recording ? (
          <Button variant="danger" icon={<Square />} onClick={stopRecording} disabled={recState !== 'recording'} data-testid="record-stop">
            {t.studio.camera.stop}
          </Button>
        ) : phase === 'open' ? (
          <Button variant="primary" icon={<Circle className="fill-current" />} onClick={() => void startRecording()} data-testid="record-start">
            {t.studio.camera.record}
          </Button>
        ) : null}
        <span className="timecode tnum min-w-14 text-sm text-ink-2" role="timer" aria-label={fmt(t.studio.camera.elapsed, { time: formatTimecode(elapsed, { fraction: 0 }) })}>
          {recording ? formatTimecode(elapsed, { fraction: 0 }) : null}
        </span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {cameraCount > 1 ? (
            <IconButton label={t.studio.camera.switchCamera} onClick={() => void switchCamera()} disabled={recording || phase !== 'open'}>
              <SwitchCamera />
            </IconButton>
          ) : null}
          <LayoutPicker value={layout} onChange={onLayoutChange} />
          <IconButton label={t.studio.camera.close} onClick={onClose} disabled={recording} data-testid="camera-close">
            <X />
          </IconButton>
        </div>
      </div>
      <div className="mt-1 grid gap-x-4 sm:grid-cols-2">
        <SwitchRow label={t.studio.camera.mic} description={t.studio.camera.micHint} checked={camera.recordAudio} disabled={recording} onChange={toggleMic} />
        <SwitchRow label={t.studio.camera.mirror} checked={camera.mirrorPreview} onChange={(mirrorPreview) => update({ camera: { ...camera, mirrorPreview } })} />
      </div>
      {!recording && phase === 'open' ? <p className="mt-1 text-xs text-ink-3">{t.studio.camera.startsVideo}</p> : null}
      {noSound ? (
        <div className="mt-2">
          <Notice tone="warning">{noSound in t.studio.camera.noSound ? t.studio.camera.noSound[noSound as keyof typeof t.studio.camera.noSound] : t.studio.camera.noSound.other}</Notice>
        </div>
      ) : null}
      {storageCap !== null ? (
        <div className={clsx('mt-2')}>
          <Notice tone="warning">{fmt(t.studio.camera.storageLow, { size: formatBytes(storageCap, lang) })}</Notice>
        </div>
      ) : null}
      <ReviewSheet
        pending={pending}
        onDone={(savedId) => {
          setPending(null);
          if (savedId) {
            toast.success(t.studio.camera.review.saved, { action: { label: t.studio.camera.review.compare, onClick: () => onCompare(savedId) } });
          }
        }}
      />
    </section>
  );
}
