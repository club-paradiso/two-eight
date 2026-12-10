'use client';

import clsx from 'clsx';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui/button';
import { Notice, Tag } from '@/components/ui/controls';
import { Confirm } from '@/components/ui/dialog';
import { estimateStorage, requestPersistence, storagePressure, type StorageEstimate } from '@/engines/storage/blob-store';
import { getRecord, listByIndex, listRecords } from '@/engines/storage/db';
import { deleteSource } from '@/engines/storage/library';
import { useCapabilities } from '@/hooks/use-env';
import { useLiveQuery } from '@/hooks/use-live-query';
import { fmt, useLang, useT } from '@/i18n';
import { formatBytes, formatPercent } from '@/lib/format';
import { clearAnalysisCache, countAnalysisCache } from './analysis-cache';
import { loadBlobInventory } from './inventory';
import { Details, InlineStatus, SettingsSection } from './parts';
import { buildStoredVideos, cascadeParts, totalStoredBytes, type StoredVideo } from './storage-logic';
import { joinList, plural } from './text';

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function UsageMeter({ estimate }: { estimate: StorageEstimate }) {
  const t = useT();
  const lang = useLang();
  const s = t.settings.storage;
  const pressure = storagePressure(estimate);
  if (estimate.usageBytes === null || estimate.quotaBytes === null || estimate.quotaBytes <= 0) {
    return <p className="text-[13px] leading-5 text-ink-2">{s.usageUnknown}</p>;
  }
  const ratio = Math.min(1, Math.max(0, estimate.usageBytes / estimate.quotaBytes));
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <p className="tnum text-sm font-medium leading-5">
          {fmt(s.usage, { used: formatBytes(estimate.usageBytes, lang), quota: formatBytes(estimate.quotaBytes, lang) })}
        </p>
        <p className="tnum text-[13px] text-ink-2">{formatPercent(ratio, lang)}</p>
      </div>
      <div
        role="meter"
        aria-label={s.usageMeter}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuetext={formatPercent(ratio, lang)}
        className="mt-2 h-1 w-full overflow-hidden rounded-full bg-line"
      >
        <div
          className={clsx('h-full', pressure === 'critical' ? 'bg-danger' : pressure === 'low' ? 'bg-warning' : 'bg-ink-2')}
          style={{ width: `${Math.max(ratio * 100, ratio > 0 ? 1 : 0)}%` }}
        />
      </div>
      <p className="mt-2 text-[13px] leading-5 text-ink-3">{s.usageNote}</p>
      {pressure === 'low' || pressure === 'critical' ? (
        <div className="mt-3">
          <Notice tone={pressure === 'critical' ? 'danger' : 'warning'} title={pressure === 'critical' ? s.criticalTitle : s.lowTitle}>
            {pressure === 'critical' ? s.criticalBody : s.lowBody}
          </Notice>
        </div>
      ) : null}
    </div>
  );
}

function Persistence({ estimate, onChanged }: { estimate: StorageEstimate; onChanged: () => void }) {
  const t = useT();
  const s = t.settings.storage;
  const caps = useCapabilities();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<boolean | null | undefined>(undefined);
  const canAsk = caps ? caps.persistentStorage : true;

  let state: string;
  if (estimate.persisted === true) state = s.persistedYes;
  else if (estimate.persisted === false) state = s.persistedNo;
  else state = canAsk ? s.persistedUnknown : s.persistUnsupported;

  return (
    <div>
      <h3 className="text-sm font-medium leading-5">{s.persistTitle}</h3>
      <p className="mt-0.5 max-w-[62ch] text-[13px] leading-5 text-ink-2">{state}</p>
      {estimate.persisted !== true && canAsk ? (
        <Button
          variant="outline"
          size="md"
          className="mt-3 coarse:h-11"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const granted = await requestPersistence();
            setResult(granted);
            setBusy(false);
            onChanged();
          }}
        >
          {s.persistAction}
        </Button>
      ) : null}
      {result !== undefined ? (
        <InlineStatus tone={result ? 'success' : 'neutral'}>
          {result === true ? s.persistGranted : result === false ? s.persistDenied : s.persistUnsupported}
        </InlineStatus>
      ) : null}
    </div>
  );
}

interface PendingDelete {
  video: StoredVideo;
  description: string;
}

function StoredVideos() {
  const t = useT();
  const lang = useLang();
  const s = t.settings.storage;
  const { data, error, loading } = useLiveQuery(
    async () => {
      const [sources, projects, inventory] = await Promise.all([listRecords('sources'), listRecords('projects'), loadBlobInventory()]);
      return { videos: buildStoredVideos(sources, projects, inventory), inventoryKnown: inventory !== null };
    },
    [],
    ['sources', 'projects', 'blobs'],
  );
  const [pending, setPending] = useState<PendingDelete | null>(null);
  const [status, setStatus] = useState<{ tone: 'success' | 'danger'; text: string; detail?: string } | null>(null);

  const untitled = t.common.untitled;
  const titleOf = (video: StoredVideo) => video.title || untitled;
  const projectNames = (video: StoredVideo) =>
    joinList(
      video.sharedWith.map((other) => `“${other.projectTitle ?? s.noProject}”`),
      lang,
    );

  const askDelete = async (video: StoredVideo) => {
    setStatus(null);
    try {
      const [sections, bookmarks, keyframes, grid] = await Promise.all([
        listByIndex('sections', 'sourceId', video.sourceId),
        listByIndex('bookmarks', 'sourceId', video.sourceId),
        listByIndex('keyframes', 'sourceId', video.sourceId),
        getRecord('beatGrids', video.sourceId),
      ]);
      const parts = cascadeParts(
        { sections: sections.length, bookmarks: bookmarks.length, keyframes: keyframes.length, beatGrid: Boolean(grid) },
        {
          sections: (n) => plural(s.partSections, n, lang),
          bookmarks: (n) => plural(s.partBookmarks, n, lang),
          keyframes: (n) => plural(s.partKeyframes, n, lang),
          beatGrid: s.partBeatGrid,
        },
      );
      const title = titleOf(video);
      const lines = [
        video.sharedWith.length > 0 ? fmt(s.confirmRemovesShared, { title, projects: projectNames(video) }) : fmt(s.confirmRemovesFile, { title }),
        parts.length > 0 ? fmt(s.confirmAlsoParts, { parts: joinList(parts, lang) }) : s.confirmAlsoCache,
        video.projectTitle !== null ? fmt(s.confirmKeeps, { project: video.projectTitle || untitled }) : s.confirmKeepsNoProject,
      ];
      setPending({ video, description: lines.join(' ') });
    } catch (err) {
      setStatus({ tone: 'danger', text: s.deleteFailed, detail: errorText(err) });
    }
  };

  const confirmDelete = async () => {
    const target = pending?.video;
    setPending(null);
    if (!target) return;
    try {
      await deleteSource(target.sourceId);
      setStatus({ tone: 'success', text: fmt(s.deleted, { title: titleOf(target) }) });
    } catch (err) {
      setStatus({ tone: 'danger', text: s.deleteFailed, detail: errorText(err) });
    }
  };

  const videos = data?.videos ?? [];
  const total = totalStoredBytes(videos);

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium leading-5">{s.videosTitle}</h3>
        {videos.length > 0 ? (
          <p className="tnum text-[13px] text-ink-2">
            {plural(s.videoCount, videos.length, lang)} · {formatBytes(total, lang)}
          </p>
        ) : null}
      </div>
      {error && !data ? (
        <div className="mt-2">
          <InlineStatus tone="danger">{s.readFailed}</InlineStatus>
          <Details summary={t.common.details}>{errorText(error)}</Details>
        </div>
      ) : loading && !data ? (
        <div aria-busy="true" className="h-12" />
      ) : videos.length === 0 ? (
        <p className="mt-1 max-w-[62ch] text-[13px] leading-5 text-ink-2">{s.videosEmpty}</p>
      ) : (
        <>
          {data && !data.inventoryKnown ? <p className="mt-1 text-[13px] leading-5 text-ink-2">{s.listUnavailable}</p> : null}
          <ul className="mt-2 divide-y divide-line border-y border-line">
            {videos.map((video) => (
              <li key={video.sourceId} className="flex min-h-14 items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium leading-5">{titleOf(video)}</p>
                  <p className="truncate text-[13px] leading-5 text-ink-2">
                    {video.projectTitle === null ? s.noProject : video.projectTitle || untitled} · {t.sourceKind[video.kind]}
                  </p>
                  {video.sharedWith.length > 0 ? (
                    <p className="truncate text-[13px] leading-5 text-ink-3">{fmt(s.sharedWith, { projects: projectNames(video) })}</p>
                  ) : null}
                  {video.missing ? (
                    <Tag tone="warning" className="mt-1">
                      {s.missing}
                    </Tag>
                  ) : null}
                </div>
                <p className="tnum shrink-0 text-right text-[13px] text-ink-2">
                  {video.sizeBytes !== null ? formatBytes(video.sizeBytes, lang) : video.missing ? null : s.sizeUnknown}
                </p>
                <IconButton label={fmt(s.deleteLabel, { title: titleOf(video) })} onClick={() => void askDelete(video)}>
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        </>
      )}
      {status ? (
        <>
          <InlineStatus tone={status.tone}>{status.text}</InlineStatus>
          {status.detail ? <Details summary={t.common.details}>{status.detail}</Details> : null}
        </>
      ) : null}
      <Confirm
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={s.confirmTitle}
        description={pending?.description ?? ''}
        confirmLabel={s.confirmDelete}
        destructive
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

function AnalysisCache() {
  const t = useT();
  const lang = useLang();
  const s = t.settings.storage;
  const { data: count } = useLiveQuery(() => countAnalysisCache(), [], ['analyses']);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'danger'; text: string; detail?: string } | null>(null);

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium leading-5">{s.cacheTitle}</h3>
        {count !== undefined ? <p className="tnum text-[13px] text-ink-2">{plural(s.cacheCount, count, lang)}</p> : null}
      </div>
      <p className="mt-0.5 max-w-[62ch] text-[13px] leading-5 text-ink-2">{s.cacheBody}</p>
      <Button
        variant="outline"
        className="mt-3 coarse:h-11"
        disabled={busy || count === 0}
        onClick={async () => {
          setBusy(true);
          setStatus(null);
          try {
            const removed = await clearAnalysisCache();
            setStatus({ tone: 'success', text: removed > 0 ? plural(s.cacheCleared, removed, lang) : s.cacheAlreadyEmpty });
          } catch (err) {
            setStatus({ tone: 'danger', text: s.cacheFailed, detail: errorText(err) });
          } finally {
            setBusy(false);
          }
        }}
      >
        {s.cacheClear}
      </Button>
      {status ? (
        <>
          <InlineStatus tone={status.tone}>{status.text}</InlineStatus>
          {status.detail ? <Details summary={t.common.details}>{status.detail}</Details> : null}
        </>
      ) : null}
    </div>
  );
}

export function StorageSection() {
  const t = useT();
  const s = t.settings.storage;
  // Re-estimated whenever stored records or media change.
  const { data: estimate, reload } = useLiveQuery(() => estimateStorage(), [], ['sources', 'analyses', 'blobs']);

  return (
    <SettingsSection id="storage" title={s.title}>
      <div className="space-y-8">
        {estimate ? <UsageMeter estimate={estimate} /> : <div aria-busy="true" className="h-10" />}
        {estimate ? <Persistence estimate={estimate} onChanged={reload} /> : null}
        <StoredVideos />
        <AnalysisCache />
      </div>
    </SettingsSection>
  );
}
