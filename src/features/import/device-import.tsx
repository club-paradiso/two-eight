'use client';

import clsx from 'clsx';
import { CircleAlert, Film, Upload, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState, type DragEvent } from 'react';
import { Button, IconButton, LinkButton } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/controls';
import { toast } from '@/components/ui/toast';
import type { ProbeWarning } from '@/engines/video-source/probe';
import { fmt, getT, useLang, useT } from '@/i18n';
import { formatBytes, formatPercent } from '@/lib/format';
import { studioHref } from '@/lib/routes';
import type { SourceRole } from '@/lib/types';
import { ImportError, importLocalVideo, type ImportErrorCode, type ImportPhase } from './pipeline';

interface Job {
  id: number;
  name: string;
  size: number;
  phase: ImportPhase | 'error';
  ratio: number;
  error?: { code: ImportErrorCode; detail?: string };
  warnings: ProbeWarning[];
  projectId?: string;
  sourceId?: string;
  controller: AbortController;
}

let nextJobId = 1;

export function DeviceImport({ projectId, role }: { projectId?: string; role: SourceRole }) {
  const t = useT();
  const lang = useLang();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [dragging, setDragging] = useState(false);
  const busy = jobs.some((job) => job.phase === 'checking' || job.phase === 'saving');

  const patch = (id: number, next: Partial<Job>) => setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, ...next } : job)));

  const run = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      const created: Job[] = files.map((file) => ({
        id: nextJobId++,
        name: file.name,
        size: file.size,
        phase: 'checking',
        ratio: 0,
        warnings: [],
        controller: new AbortController(),
      }));
      setJobs((prev) => [...prev.filter((job) => job.phase === 'checking' || job.phase === 'saving'), ...created]);

      const done: Job[] = [];
      // One at a time: parallel copies of large videos fight over disk and memory on phones.
      for (const [index, file] of files.entries()) {
        const job = created[index]!;
        if (job.controller.signal.aborted) {
          patch(job.id, { phase: 'error', error: { code: 'cancelled' } });
          continue;
        }
        try {
          const result = await importLocalVideo(file, {
            projectId,
            role,
            signal: job.controller.signal,
            onProgress: ({ phase, ratio }) => patch(job.id, { phase, ratio }),
          });
          const finished = { ...job, phase: 'done' as const, ratio: 1, warnings: result.warnings, projectId: result.project.id, sourceId: result.source.id };
          patch(job.id, finished);
          done.push(finished);
          if (result.persisted === false) toast.info(getT().importing.device.persistDenied);
        } catch (error) {
          const importError = error instanceof ImportError ? error : new ImportError('unknown', String(error));
          patch(job.id, { phase: 'error', error: { code: importError.code, detail: importError.detail } });
        }
      }

      // A single clean import goes straight to practice.
      if (files.length === 1 && done.length === 1 && done[0]?.projectId) {
        router.push(studioHref(done[0].projectId, { sourceId: done[0].sourceId }));
      }
    },
    [projectId, role, router],
  );

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    void run(Array.from(event.dataTransfer.files));
  };

  return (
    <section aria-labelledby="device-import-title">
      <p className="eyebrow mb-1.5">{t.importing.device.eyebrow}</p>
      <h2 id="device-import-title" className="text-xl font-semibold leading-7">
        {t.importing.device.title}
      </h2>
      <p className="mt-1.5 max-w-[56ch] text-sm leading-6 text-ink-2">{t.importing.device.body}</p>

      <div
        onDragOver={(event) => {
          if (Array.from(event.dataTransfer.types).includes('Files')) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={clsx(
          'mt-5 flex flex-col items-center justify-center gap-4 rounded-lg border border-dashed px-5 py-10 text-center transition-colors',
          dragging ? 'border-accent-text bg-accent-soft' : 'border-line-strong bg-stage/40',
        )}
      >
        <Film className="size-7 text-ink-3" aria-hidden />
        <Button variant="primary" size="lg" icon={<Upload />} onClick={() => inputRef.current?.click()}>
          {t.importing.device.choose}
        </Button>
        <p className="hidden text-[13px] text-ink-2 [@media(pointer:fine)]:block">
          {dragging ? t.importing.device.dropActive : t.importing.device.drop}
        </p>
        <input
          ref={inputRef}
          type="file"
          // `video/*` lets phones offer the gallery and the camera; extensions cover galleries that send no MIME type.
          accept="video/*,.mp4,.m4v,.mov,.webm,.mkv,.3gp"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          data-testid="device-file-input"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            void run(files);
          }}
        />
      </div>
      <p className="mt-3 text-[13px] leading-5 text-ink-3">{t.importing.device.formats}</p>

      {jobs.length > 0 ? (
        <ul className="mt-6 divide-y divide-line border-y border-line" aria-live="polite">
          {jobs.map((job) => (
            <li key={job.id} className="py-3">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{job.name}</p>
                  <p className={clsx('tnum mt-0.5 text-[13px]', job.phase === 'error' ? 'text-danger' : 'text-ink-2')}>
                    {job.phase === 'checking'
                      ? t.importing.device.checking
                      : job.phase === 'saving'
                        ? fmt(t.importing.device.saving, { pct: formatPercent(job.ratio, lang) })
                        : job.phase === 'done'
                          ? `${t.importing.device.done} · ${formatBytes(job.size, lang)}`
                          : t.importing.errors[job.error?.code ?? 'unknown']}
                  </p>
                  {job.phase === 'done' && job.warnings.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-[13px] leading-5 text-ink-3">
                      {job.warnings.map((warning) => (
                        <li key={warning}>{t.importing.warnings[warning]}</li>
                      ))}
                    </ul>
                  ) : null}
                  {job.phase === 'error' && job.error?.detail ? (
                    <details className="mt-1 text-xs text-ink-3">
                      <summary className="cursor-pointer">{t.common.details}</summary>
                      <p className="mt-1 break-all font-mono">{job.error.detail}</p>
                    </details>
                  ) : null}
                </div>
                {job.phase === 'checking' || job.phase === 'saving' ? (
                  <IconButton label={t.importing.device.cancel} size="sm" onClick={() => job.controller.abort()}>
                    <X />
                  </IconButton>
                ) : job.phase === 'done' && job.projectId ? (
                  <LinkButton size="sm" variant="secondary" href={studioHref(job.projectId, { sourceId: job.sourceId })}>
                    {t.importing.device.open}
                  </LinkButton>
                ) : job.phase === 'error' ? (
                  <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
                ) : null}
              </div>
              {job.phase === 'saving' || job.phase === 'checking' ? (
                <ProgressBar ratio={job.phase === 'saving' ? job.ratio : 0} label={job.name} className="mt-2" />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {jobs.length > 0 && !busy ? (
        <div className="mt-2 flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => setJobs([])}>
            {t.importing.device.clear}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
