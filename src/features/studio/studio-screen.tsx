'use client';

import clsx from 'clsx';
import { ArrowLeft, Columns2, Keyboard, Maximize, Minimize, Plus, Video } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tabs } from 'radix-ui';
import { Button, IconButton, LinkButton } from '@/components/ui/button';
import { Notice, Segmented, Select, TextArea } from '@/components/ui/controls';
import { Modal } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { resolveProfile } from '@/engines/capabilities';
import { beatDurationAt, type GridLike } from '@/engines/counts/grid';
import { Metronome, isMetronomeSupported, speakCount } from '@/engines/playback/metronome';
import { getRecord, listByIndex } from '@/engines/storage/db';
import { addBookmark, saveSourceView } from '@/engines/storage/library';
import { useCapabilities, useMediaQuery } from '@/hooks/use-env';
import { useLiveQuery } from '@/hooks/use-live-query';
import { fmt, getT, useLang, useT } from '@/i18n';
import { formatDuration, formatTimecode } from '@/lib/format';
import { DEFAULT_VIEW, type PracticeMode, type Project, type Section, type SourceRecord, type ViewState } from '@/lib/types';
import { errorMessage } from '@/lib/util';
import { useSettings } from '@/stores/settings';
import { CameraCompanion } from './camera/camera-companion';
import { CompareCompanion, type CompareMode } from './camera/compare-companion';
import { InterruptedTakes } from './camera/interrupted-takes';
import { resolveLayout, takesFor, type CompanionLayoutPreference } from './camera/logic';
import { CountStrip } from './count-strip';
import { CountsPanel } from './panels/counts-panel';
import { PracticePanel } from './panels/practice-panel';
import { SectionsPanel } from './panels/sections-panel';
import { ViewPanel } from './panels/view-panel';
import { Stage } from './stage';
import { StudioContext, type StudioContextValue, type StudioTab } from './studio-context';
import { Timeline } from './timeline';
import { Transport } from './transport';
import { useAudioAnalysis } from './use-audio-analysis';
import { useFullscreen, useMediaSession, usePolled, useWakeLock } from './use-device';
import { usePlanRunner } from './use-plan';
import { useFrame, usePlayerSnapshot, useStudioPlayer } from './use-player';
import { usePracticeSession } from './use-session';
import { VoiceControl } from './voice-control';
import { SHORTCUT_LIST, useStudioShortcuts } from './use-shortcuts';

export function StudioScreen() {
  return (
    <Suspense fallback={<Loading />}>
      <StudioLoader />
    </Suspense>
  );
}

function Loading() {
  const t = useT();
  return <p className="p-6 text-sm text-ink-3" role="status">{t.studio.loading}</p>;
}

function Empty({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  const t = useT();
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 px-6">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm leading-6 text-ink-2">{body}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {action}
        <LinkButton href="/library" variant={action ? 'ghost' : 'primary'}>
          {t.studio.goLibrary}
        </LinkButton>
      </div>
    </div>
  );
}

function StudioLoader() {
  const params = useSearchParams();
  const router = useRouter();
  const t = useT();
  const id = params.get('id') ?? '';
  const sourceParam = params.get('source');
  const sectionParam = params.get('section');

  const project = useLiveQuery(() => (id ? getRecord('projects', id) : Promise.resolve(undefined)), [id], ['projects']);
  const sources = useLiveQuery(
    () => (id ? listByIndex('sources', 'projectId', id) : Promise.resolve([] as SourceRecord[])).then((list) => list.sort((a, b) => a.createdAt - b.createdAt)),
    [id],
    ['sources'],
  );

  if (!id) return <Empty title={t.studio.noIdTitle} body={t.studio.noIdBody} />;
  if (project.loading || sources.loading) return <Loading />;
  if (project.error || sources.error) {
    return (
      <div className="p-6">
        <Notice tone="danger" title={t.common.unknownError}>
          {errorMessage(project.error ?? sources.error)}
        </Notice>
      </div>
    );
  }
  if (!project.data) return <Empty title={t.studio.projectMissingTitle} body={t.studio.projectMissingBody} />;
  const list = sources.data ?? [];
  if (list.length === 0) {
    return (
      <Empty
        title={t.studio.noSourcesTitle}
        body={t.studio.noSourcesBody}
        action={
          <LinkButton href={`/import?project=${encodeURIComponent(id)}`} variant="primary">
            {t.studio.addVideo}
          </LinkButton>
        }
      />
    );
  }
  const record =
    list.find((s) => s.id === sourceParam) ?? list.find((s) => s.id === project.data!.primarySourceId) ?? list[0]!;

  return (
    <Studio
      key={record.id}
      project={project.data}
      sources={list}
      record={record}
      sectionParam={sectionParam}
      onSelectSource={(sourceId) => router.replace(`/studio?id=${encodeURIComponent(id)}&source=${encodeURIComponent(sourceId)}`)}
    />
  );
}

function Studio({
  project,
  sources,
  record,
  sectionParam,
  onSelectSource,
}: {
  project: Project;
  sources: SourceRecord[];
  record: SourceRecord;
  sectionParam: string | null;
  onSelectSource(id: string): void;
}) {
  const t = useT();
  const lang = useLang();
  const settings = useSettings();
  const caps = useCapabilities();
  const wide = useMediaQuery('(min-width: 1024px)');
  const finePointer = useMediaQuery('(pointer: fine) and (min-width: 768px)');
  const landscape = useMediaQuery('(orientation: landscape)');
  const profile = caps ? resolveProfile(settings.profile, caps) : 'balanced';

  const [mountEl, setMountEl] = useState<HTMLDivElement | null>(null);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const player = useStudioPlayer(record, mountEl, { language: lang, defaultRate: settings.defaultRate, preservePitch: settings.preservePitch });
  const controller = player.controller;
  const snap = usePlayerSnapshot(controller);

  const sectionsQuery = useLiveQuery(
    () => listByIndex('sections', 'sourceId', record.id).then((list) => list.sort((a, b) => a.startSec - b.startSec)),
    [record.id],
    ['sections'],
  );
  const bookmarksQuery = useLiveQuery(
    () => listByIndex('bookmarks', 'sourceId', record.id).then((list) => list.sort((a, b) => a.timeSec - b.timeSec)),
    [record.id],
    ['bookmarks'],
  );
  // One grid per source, keyed by the source id (beatGrids has no sourceId index).
  const gridQuery = useLiveQuery(() => getRecord('beatGrids', record.id).then((g) => g ?? null), [record.id], ['beatGrids']);
  const queryError = sectionsQuery.error ?? bookmarksQuery.error ?? gridQuery.error;
  const sections = useMemo(() => sectionsQuery.data ?? [], [sectionsQuery.data]);
  const bookmarks = useMemo(() => bookmarksQuery.data ?? [], [bookmarksQuery.data]);
  const grid = gridQuery.data ?? null;

  const analysis = useAudioAnalysis(record, { auto: true, profile });

  /* ---------------- metronome + count-in ---------------- */
  const [metronome] = useState(() => new Metronome());
  const [audioClicks] = useState(() => isMetronomeSupported());
  useEffect(() => () => void metronome.close(), [metronome]);
  useEffect(() => metronome.setVolume(settings.metronomeVolume), [metronome, settings.metronomeVolume]);

  const live = useRef({ grid: grid as GridLike | null, settings, lang });
  useEffect(() => {
    live.current = { grid, settings, lang };
  });

  useEffect(() => {
    if (!controller) return;
    controller.setCountIn(
      () => {
        const { grid: g, settings: s } = live.current;
        const beats = s.countInBeats;
        if (!g || beats <= 0) return null;
        const at = controller.getSnapshot().loop.region?.startSec ?? controller.getTime();
        return { beats, beatSec: beatDurationAt(g, at) / Math.max(0.05, controller.getSnapshot().rate) };
      },
      audioClicks ? metronome.countIn : null,
      false,
    );
    const offBeat = controller.on('countInBeat', ({ index, total }) => {
      const { grid: g, settings: s, lang: l } = live.current;
      if (!s.spokenCount || !g) return;
      const count = (g.countsPerPhrase || 8) - total + index + 1;
      const beatSec = beatDurationAt(g, controller.getTime()) / Math.max(0.05, controller.getSnapshot().rate);
      speakCount(count, l, beatSec);
    });
    const offJump = controller.on('jump', () => metronome.flush());
    return () => {
      offBeat();
      offJump();
      controller.setCountIn(null, null, false);
    };
  }, [controller, metronome, audioClicks]);

  const wasPlaying = useRef(false);
  useFrame(controller, (timeSec, _delta, playing) => {
    const { grid: g, settings: s } = live.current;
    if (playing !== wasPlaying.current) {
      wasPlaying.current = playing;
      if (!playing) metronome.flush();
    }
    if (!playing || !g || !s.metronome || !audioClicks || !controller) return;
    if (controller.getSnapshot().gap !== 'none') return;
    metronome.scheduleForPlayback(g, timeSec, controller.getSnapshot().rate);
  });
  useEffect(() => {
    if (!settings.metronome) metronome.flush();
  }, [settings.metronome, metronome]);

  // Browsers only start audio after a user gesture. When clicks or a count-in are already on
  // (settings survive a reload), unlock on the first tap or key press anywhere in the studio,
  // not only when the metronome switch is touched.
  const needsAudio = audioClicks && (settings.metronome || settings.countInBeats > 0);
  useEffect(() => {
    if (!needsAudio) return;
    let done = false;
    const onGesture = () => {
      if (done) return;
      void metronome.unlock().then((ok) => {
        if (ok && !done) {
          done = true;
          remove();
        }
      });
    };
    const remove = () => {
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('keydown', onGesture, true);
    };
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
    return () => {
      done = true;
      remove();
    };
  }, [needsAudio, metronome]);

  /* ---------------- device integrations ---------------- */
  useWakeLock(settings.keepAwake && Boolean(snap?.wantsPlay));
  useMediaSession(controller, project.title, project.artist);
  const fullscreen = useFullscreen(rootEl);

  /* ---------------- view ---------------- */
  const [view, setViewState] = useState<ViewState>(() => ({ ...DEFAULT_VIEW, ...record.view }));
  // Saved shortly after the last change, and at the latest when the studio closes or the page is
  // hidden: a change made just before leaving must not be dropped.
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  });
  const viewDirty = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const flushView = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    if (!viewDirty.current) return;
    viewDirty.current = false;
    saveSourceView(record.id, viewRef.current).catch((error: unknown) =>
      toast.error(`${getT().studio.view.saveFailed} ${errorMessage(error)}`),
    );
  }, [record.id]);
  const setView = useCallback(
    (patch: Partial<ViewState>) => {
      setViewState((prev) => ({ ...prev, ...patch }));
      viewDirty.current = true;
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(flushView, 600);
    },
    [flushView],
  );
  useEffect(() => {
    window.addEventListener('pagehide', flushView);
    return () => {
      window.removeEventListener('pagehide', flushView);
      flushView();
    };
  }, [flushView]);
  const canTransform = snap?.capabilities.visualTransform ?? record.kind !== 'youtube';

  /* ---------------- camera + compare companion ---------------- */
  const [companion, setCompanion] = useState<'camera' | 'compare' | null>(null);
  const [companionEl, setCompanionEl] = useState<HTMLDivElement | null>(null);
  const [layoutPref, setLayoutPref] = useState<CompanionLayoutPreference>('auto');
  const [compareMode, setCompareMode] = useState<CompareMode>('side');
  const [ghostOpacity, setGhostOpacity] = useState(0.5);
  const [compareTakeId, setCompareTakeId] = useState<string | null>(null);
  const takes = useMemo(() => takesFor(sources, record.id), [sources, record.id]);
  const canCamera = Boolean(caps?.mediaDevices) && record.kind !== 'recording';
  const canCompare = takes.length > 0 && record.kind !== 'recording';
  const companionLayout =
    companion === 'compare' && compareMode === 'ghost' ? 'ghost' : companion ? resolveLayout(layoutPref, { wide, landscape }) : null;
  const openCompare = useCallback((takeId: string | null) => {
    setCompareTakeId(takeId);
    setCompanion('compare');
  }, []);

  /* ---------------- sections, marks, plan ---------------- */
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(sectionParam);
  const [tab, setTab] = useState<StudioTab>('sections');
  const plan = usePlanRunner(controller);

  const loopSection = useCallback(
    (section: Section) => {
      setSelectedSectionId(section.id);
      if (!controller) return;
      controller.setLoop(section.startSec, section.endSec, { enable: true });
      controller.seek(section.startSec);
      if (section.defaultRate) controller.setRate(section.defaultRate);
    },
    [controller],
  );

  const markHere = useCallback(() => {
    if (!controller) return;
    const timeSec = controller.getTime();
    addBookmark({ projectId: project.id, sourceId: record.id, timeSec, label: fmt(t.studio.sections.markDefault, { time: formatTimecode(timeSec) }) }).then(
      () => toast.success(fmt(t.studio.sections.markDefault, { time: formatTimecode(timeSec) })),
      (error: unknown) => toast.error(`${t.studio.sections.saveFailed} ${errorMessage(error)}`),
    );
  }, [controller, project.id, record.id, t]);

  // ?section= opens the studio looping that section (from Progress review suggestions).
  const sectionApplied = useRef(false);
  useEffect(() => {
    if (sectionApplied.current || !controller || !sectionParam || player.phase !== 'ready') return;
    const section = sections.find((s) => s.id === sectionParam);
    if (!section) return;
    sectionApplied.current = true;
    // The selection was initialised from the same param; only the transport needs setting here.
    controller.setLoop(section.startSec, section.endSec, { enable: true });
    controller.seek(section.startSec);
    if (section.defaultRate) controller.setRate(section.defaultRate);
  }, [controller, sectionParam, sections, player.phase]);

  /* ---------------- session ---------------- */
  const mode: PracticeMode = plan.run ? plan.run.plan.kind : companion === 'camera' ? 'camera' : view.mirror && canTransform ? 'mirror' : 'watch';
  const session = usePracticeSession({ controller, projectId: project.id, sourceId: record.id, sections, mode });
  const activeSec = usePolled(() => session.getActiveSec(), 1000);
  const [finishOpen, setFinishOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  useStudioShortcuts({
    controller,
    grid,
    canTransform,
    frameStep: snap ? snap.capabilities.frameAccess : false,
    toggleMirror: () => setView({ mirror: !view.mirror }),
    toggleFullscreen: () => fullscreen.supported && fullscreen.toggle(),
    markHere,
    showHelp: () => setHelpOpen(true),
    onMarkBInvalid: () => toast.warning(t.studio.loop.bBeforeA),
  });

  const value: StudioContextValue = {
    project,
    record,
    sources,
    controller,
    snap,
    sections,
    grid,
    bookmarks,
    analysis,
    metronome,
    audioClicks,
    view,
    setView,
    canTransform,
    plan,
    selectedSectionId,
    setSelectedSectionId,
    tab,
    setTab,
    loopSection,
    markHere,
  };

  const tabs = (
    <Tabs.Root value={tab} onValueChange={(v) => setTab(v as StudioTab)} className="flex min-h-0 flex-1 flex-col">
      <Tabs.List aria-label={t.studio.tabs.label} className="flex shrink-0 border-b border-line">
        {(['sections', 'counts', 'practice', 'view'] as const).map((key) => (
          <Tabs.Trigger
            key={key}
            value={key}
            data-testid={`tab-${key}`}
            className="relative h-11 flex-1 text-[13px] font-medium text-ink-3 hover:text-ink data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-3 data-[state=active]:after:bottom-0 data-[state=active]:after:h-0.5 data-[state=active]:after:bg-ink"
          >
            {t.studio.tabs[key]}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <Tabs.Content value="sections" className="outline-none">
          <SectionsPanel />
        </Tabs.Content>
        <Tabs.Content value="counts" className="outline-none">
          <CountsPanel />
        </Tabs.Content>
        <Tabs.Content value="practice" className="outline-none">
          <PracticePanel />
        </Tabs.Content>
        <Tabs.Content value="view" className="outline-none">
          <ViewPanel />
        </Tabs.Content>
      </div>
    </Tabs.Root>
  );

  return (
    <StudioContext.Provider value={value}>
      <div ref={setRootEl} className="flex h-dvh flex-col bg-canvas" data-testid="studio">
        {/* Top bar */}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 pt-safe sm:px-3">
          <LinkButton href="/library" variant="ghost" size="md" aria-label={t.studio.back} className="w-11 px-0">
            <ArrowLeft className="size-5" aria-hidden />
          </LinkButton>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[15px] font-semibold leading-5">{project.title}</h1>
            <p className="tnum truncate text-xs text-ink-3" aria-live="off">
              {fmt(t.studio.practised, { time: formatDuration(activeSec, lang) })}
            </p>
          </div>
          {sources.length > 1 ? (
            <label className="hidden sm:block">
              <span className="sr-only">{t.studio.videoLabel}</span>
              <Select value={record.id} onChange={(e) => onSelectSource(e.target.value)} className="max-w-56" data-testid="source-select">
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {fmt(t.studio.sourceOption, { role: t.studio.role[s.role], title: s.title })}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          <LinkButton href={`/import?project=${encodeURIComponent(project.id)}`} variant="ghost" size="md" aria-label={t.studio.addVideo} className="w-11 px-0">
            <Plus className="size-5" aria-hidden />
          </LinkButton>
          {canCamera ? (
            <IconButton
              label={companion === 'camera' ? t.studio.camera.close : t.studio.camera.open}
              active={companion === 'camera'}
              onClick={() => setCompanion((c) => (c === 'camera' ? null : 'camera'))}
              data-testid="camera-toggle"
            >
              <Video />
            </IconButton>
          ) : null}
          {canCompare ? (
            <IconButton
              label={companion === 'compare' ? t.studio.compare.close : t.studio.compare.open}
              active={companion === 'compare'}
              onClick={() => (companion === 'compare' ? setCompanion(null) : openCompare(null))}
              data-testid="compare-toggle"
            >
              <Columns2 />
            </IconButton>
          ) : null}
          <VoiceControl controller={controller} canTransform={canTransform} toggleMirror={() => setView({ mirror: !view.mirror })} />
          {finePointer ? (
            <IconButton label={t.studio.shortcuts} onClick={() => setHelpOpen(true)}>
              <Keyboard />
            </IconButton>
          ) : null}
          {fullscreen.supported ? (
            <IconButton label={fullscreen.active ? t.studio.exitFullscreen : t.studio.fullscreen} onClick={fullscreen.toggle}>
              {fullscreen.active ? <Minimize /> : <Maximize />}
            </IconButton>
          ) : null}
          <Button variant="secondary" onClick={() => setFinishOpen(true)} data-testid="finish">
            {t.studio.finish}
          </Button>
        </header>

        {sources.length > 1 ? (
          <div className="shrink-0 border-b border-line px-3 py-2 sm:hidden">
            <Select value={record.id} onChange={(e) => onSelectSource(e.target.value)} aria-label={t.studio.videoLabel} className="w-full">
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {fmt(t.studio.sourceOption, { role: t.studio.role[s.role], title: s.title })}
                </option>
              ))}
            </Select>
          </div>
        ) : null}

        <InterruptedTakes />

        {queryError ? (
          <div className="shrink-0 px-3 py-2">
            <Notice tone="danger" title={t.common.unknownError}>
              {errorMessage(queryError)}
            </Notice>
          </div>
        ) : null}

        {/* One tree for every width: the stage must never remount, or the player would restart. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
          <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1">
            {/* The stage keeps its place in the tree whatever the companion layout (no remount). */}
            <div
              className={clsx(
                'relative flex shrink-0 lg:min-h-0 lg:flex-1',
                companionLayout === 'side' ? 'flex-row max-h-[45dvh] landscape-short:max-h-[70dvh] lg:max-h-none' : 'flex-col',
              )}
              data-testid="stage-area"
              data-layout={companionLayout ?? 'none'}
            >
              <Stage
                phase={player.phase}
                cloudIssue={player.cloudIssue}
                onMount={setMountEl}
                className={clsx(
                  companionLayout === 'side'
                    ? 'aspect-video min-w-0 flex-1 lg:aspect-auto'
                    : companionLayout === 'stacked'
                      ? 'aspect-video max-h-[30dvh] w-full shrink-0 landscape-short:max-h-[45dvh] lg:aspect-auto lg:max-h-none lg:min-h-0 lg:flex-1 lg:shrink'
                      : 'aspect-video max-h-[45dvh] w-full shrink-0 landscape-short:max-h-[70dvh] lg:aspect-auto lg:max-h-none lg:min-h-0 lg:flex-1 lg:shrink',
                )}
              />
              {companionLayout ? (
                <div
                  ref={setCompanionEl}
                  data-testid="companion"
                  className={clsx(
                    'overflow-hidden bg-stage',
                    companionLayout === 'side' && 'aspect-video min-w-0 flex-1 border-l border-line lg:aspect-auto',
                    companionLayout === 'stacked' &&
                      'aspect-video max-h-[30dvh] w-full shrink-0 border-t border-line landscape-short:max-h-[45dvh] lg:aspect-auto lg:max-h-none lg:min-h-0 lg:flex-1 lg:shrink',
                    companionLayout === 'pip' && 'absolute bottom-2 right-2 z-10 aspect-video w-[34%] max-w-80 rounded-md border border-line-strong',
                    companionLayout === 'ghost' && 'pointer-events-none absolute inset-0 z-[1] bg-transparent',
                  )}
                />
              ) : null}
            </div>
            {companion === 'camera' ? (
              <CameraCompanion
                slot={companionEl}
                layout={layoutPref}
                onLayoutChange={setLayoutPref}
                onClose={() => setCompanion(null)}
                onCompare={openCompare}
              />
            ) : null}
            {companion === 'compare' && canCompare ? (
              <CompareCompanion
                slot={companionEl}
                takeId={compareTakeId}
                onTakeChange={setCompareTakeId}
                mode={compareMode}
                onModeChange={setCompareMode}
                opacity={ghostOpacity}
                onOpacityChange={setGhostOpacity}
                layout={layoutPref}
                onLayoutChange={setLayoutPref}
                onClose={() => setCompanion(null)}
              />
            ) : null}
            <div className="sticky top-0 z-10 shrink-0 border-y border-line bg-canvas lg:static lg:border-b-0">
              <CountStrip compact={!wide} />
              <Transport compact={!wide} />
            </div>
            <div className="shrink-0">
              <Timeline compact={!wide} />
            </div>
          </div>
          <aside className="flex min-h-[60dvh] flex-col lg:min-h-0 lg:w-[360px] lg:shrink-0 lg:border-l lg:border-line xl:w-[400px]">{tabs}</aside>
        </div>
      </div>

      <FinishDialog open={finishOpen} onOpenChange={setFinishOpen} finish={session.finish} />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </StudioContext.Provider>
  );
}

function FinishDialog({
  open,
  onOpenChange,
  finish,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  finish: ReturnType<typeof usePracticeSession>['finish'];
}) {
  const t = useT();
  const [confidence, setConfidence] = useState<0 | 1 | 2 | 3 | 4 | 5>(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const saved = await finish(confidence === 0 ? undefined : confidence, note.trim());
      if (saved) {
        toast.success(t.studio.session.saved);
        setNote('');
        setConfidence(0);
        onOpenChange(false);
      } else toast.info(t.studio.session.tooShort);
    } catch (error) {
      toast.error(`${t.studio.session.saveFailed} ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t.studio.session.finishTitle}
      description={t.studio.session.finishBody}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()} data-testid="finish-save">
            {t.studio.session.save}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <p className="mb-1.5 text-[13px] font-medium">{t.studio.session.confidence}</p>
          <Segmented
            label={t.studio.session.confidence}
            className="w-full"
            value={confidence}
            options={[
              { value: 0, label: '–' },
              ...([1, 2, 3, 4, 5] as const).map((n) => ({ value: n, label: String(n) })),
            ]}
            onChange={setConfidence}
          />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-[13px] font-medium">{t.studio.session.note}</span>
          <TextArea rows={3} value={note} placeholder={t.studio.session.notePlaceholder} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const t = useT();
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={t.studio.shortcutsHelp.title}>
      <dl className="divide-y divide-line">
        {SHORTCUT_LIST.map((item) => (
          <div key={item.action} className="flex items-center justify-between gap-4 py-2 text-[13px]">
            <dt>{t.studio.shortcutsHelp[item.action]}</dt>
            <dd className="flex shrink-0 gap-1">
              {item.keys.map((k) => (
                <kbd key={k} className="rounded-sm border border-line-strong px-1.5 py-0.5 font-mono text-xs text-ink-2">
                  {k}
                </kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
