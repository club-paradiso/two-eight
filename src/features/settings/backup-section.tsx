'use client';

import clsx from 'clsx';
import { Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Notice, SwitchRow } from '@/components/ui/controls';
import { Confirm, Modal } from '@/components/ui/dialog';
import {
  MAX_BACKUP_BYTES,
  backupFileName,
  createBackup,
  parseBackup,
  restoreBackup,
  type ParsedBackup,
  type RestoreMode,
  type RestoreReport,
} from '@/engines/storage/backup';
import { fmt, useLang, useT } from '@/i18n';
import { formatBytes, formatDateTime, formatNumber } from '@/lib/format';
import { useSettingsStore } from '@/stores/settings';
import { backupProblemOf, fileSizeProblem, mergeRestoredSettings, summarizeBackup, type BackupProblem, type BackupSummary } from './backup-logic';
import { Details, Fact, InlineStatus, SettingsSection } from './parts';
import { plural } from './text';

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

type ImportStage =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'problem'; problem: BackupProblem; detail?: string }
  | { kind: 'preview'; fileName: string; parsed: ParsedBackup; summary: BackupSummary }
  | { kind: 'restoring'; fileName: string; parsed: ParsedBackup; summary: BackupSummary }
  | { kind: 'restore-failed'; detail: string }
  | { kind: 'done'; report: RestoreReport; settingsApplied: boolean };

function downloadJson(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoked later: some browsers start reading the URL only after click() returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function ExportBackup() {
  const t = useT();
  const s = t.settings.backup;
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'busy' } | { kind: 'done'; file: string } | { kind: 'failed'; detail: string }>({
    kind: 'idle',
  });

  return (
    <div>
      <Button
        variant="secondary"
        icon={<Download />}
        className="coarse:h-11"
        disabled={state.kind === 'busy'}
        onClick={async () => {
          setState({ kind: 'busy' });
          try {
            const backup = await createBackup(useSettingsStore.getState().settings);
            const file = backupFileName(backup.exportedAt);
            downloadJson(JSON.stringify(backup), file);
            setState({ kind: 'done', file });
          } catch (error) {
            setState({ kind: 'failed', detail: errorText(error) });
          }
        }}
      >
        {state.kind === 'busy' ? s.exporting : s.export}
      </Button>
      {state.kind === 'done' ? <InlineStatus tone="success">{fmt(s.exported, { file: state.file })}</InlineStatus> : null}
      {state.kind === 'failed' ? (
        <>
          <InlineStatus tone="danger">{s.exportFailed}</InlineStatus>
          <Details summary={t.common.details}>{state.detail}</Details>
        </>
      ) : null}
    </div>
  );
}

function Preview({
  fileName,
  summary,
  rejectedDetail,
  hasSettings,
  applySettings,
  onApplySettings,
  mode,
  onMode,
}: {
  fileName: string;
  summary: BackupSummary;
  rejectedDetail: string[];
  hasSettings: boolean;
  applySettings: boolean;
  onApplySettings: (value: boolean) => void;
  mode: RestoreMode;
  onMode: (mode: RestoreMode) => void;
}) {
  const t = useT();
  const lang = useLang();
  const s = t.settings.backup;
  const shown = summary.counts.filter((entry) => entry.count > 0);

  return (
    <div className="space-y-5">
      <dl className="divide-y divide-line border-y border-line">
        <Fact term={s.file}>
          <span className="block max-w-[14rem] truncate font-normal sm:max-w-[20rem]" title={fileName}>
            {fileName}
          </span>
        </Fact>
        <Fact term={s.exportedAt}>{summary.exportedAt ? formatDateTime(summary.exportedAt, lang) : s.unknownDate}</Fact>
      </dl>

      <div>
        <h3 className="text-sm font-medium leading-5">{s.contents}</h3>
        {summary.totalLive === 0 ? (
          <p className="mt-1 text-[13px] leading-5 text-ink-2">{s.empty}</p>
        ) : (
          <dl className="mt-1 divide-y divide-line border-y border-line">
            {shown.map((entry) => (
              <Fact key={entry.store} term={s.stores[entry.store]}>
                {formatNumber(entry.count, lang)}
              </Fact>
            ))}
          </dl>
        )}
        <div className="mt-2 space-y-1.5 text-[13px] leading-5 text-ink-2">
          {summary.deletedCount > 0 ? <p>{plural(s.deletions, summary.deletedCount, lang)}</p> : null}
          {summary.videoFiles > 0 ? <p>{plural(s.videoFiles, summary.videoFiles, lang)}</p> : null}
        </div>
        {summary.rejectedTotal > 0 ? (
          <div className="mt-3">
            <Notice tone="warning">
              {plural(s.rejected, summary.rejectedTotal, lang)}
              <Details summary={t.common.details}>
                <ul>
                  {rejectedDetail.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </Details>
            </Notice>
          </div>
        ) : null}
      </div>

      {hasSettings ? (
        <div className="border-y border-line">
          <SwitchRow label={s.applySettings} description={s.applySettingsHint} checked={applySettings} onChange={onApplySettings} />
        </div>
      ) : null}

      <fieldset>
        <legend className="text-sm font-medium leading-5">{s.mode}</legend>
        <div className="mt-1 divide-y divide-line border-y border-line">
          {(['merge', 'replace'] as const).map((option) => (
            <label key={option} className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
              <input
                type="radio"
                name="restore-mode"
                value={option}
                checked={mode === option}
                onChange={() => onMode(option)}
                className="mt-0.5 size-4 shrink-0 accent-ink"
              />
              <span className="min-w-0">
                <span className={clsx('block text-sm font-medium leading-5', option === 'replace' && mode === option && 'text-danger')}>
                  {option === 'merge' ? s.merge : s.replace}
                </span>
                <span className="block text-[13px] leading-5 text-ink-2">{option === 'merge' ? s.mergeHint : s.replaceHint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function RestoreBackup() {
  const t = useT();
  const lang = useLang();
  const s = t.settings.backup;
  const replaceSettings = useSettingsStore((state) => state.replace);
  const input = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<ImportStage>({ kind: 'idle' });
  const [mode, setMode] = useState<RestoreMode>('merge');
  const [applySettings, setApplySettings] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);

  const onFile = async (file: File) => {
    const tooBig = fileSizeProblem(file.size);
    if (tooBig) {
      setStage({ kind: 'problem', problem: tooBig });
      return;
    }
    setStage({ kind: 'reading' });
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      setStage({ kind: 'problem', problem: 'read-failed', detail: errorText(error) });
      return;
    }
    try {
      const parsed = parseBackup(text);
      setMode('merge');
      setApplySettings(false);
      setStage({ kind: 'preview', fileName: file.name, parsed, summary: summarizeBackup(parsed) });
    } catch (error) {
      setStage({ kind: 'problem', problem: backupProblemOf(error), detail: errorText(error) });
    }
  };

  const restore = async () => {
    if (stage.kind !== 'preview') return;
    const { parsed } = stage;
    setStage({ ...stage, kind: 'restoring' });
    try {
      const report = await restoreBackup(parsed.document, mode);
      let settingsApplied = false;
      if (applySettings && parsed.document.settings) {
        replaceSettings(mergeRestoredSettings(useSettingsStore.getState().settings, parsed.document.settings, Date.now()));
        settingsApplied = true;
      }
      setStage({ kind: 'done', report, settingsApplied });
    } catch (error) {
      setStage({ kind: 'restore-failed', detail: errorText(error) });
    }
  };

  const previewing = stage.kind === 'preview' || stage.kind === 'restoring' ? stage : null;
  const rejectedDetail = previewing
    ? summarizeRejected(previewing.summary, (store) => s.stores[store], (store, reasons) => fmt(s.rejectedReason, { store, reasons }))
    : [];

  return (
    <div>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Cleared so choosing the same file again still fires `change`.
          event.target.value = '';
          if (file) void onFile(file);
        }}
      />
      <Button variant="outline" icon={<Upload />} className="coarse:h-11" disabled={stage.kind === 'reading' || stage.kind === 'restoring'} onClick={() => input.current?.click()}>
        {stage.kind === 'reading' ? s.reading : s.import}
      </Button>
      <p className="mt-1.5 text-[13px] leading-5 text-ink-3">{s.importHint}</p>

      {stage.kind === 'problem' ? (
        <div className="mt-3">
          <Notice tone="danger" title={s.errorTitle}>
            {fmt(s.errors[stage.problem], { size: formatBytes(MAX_BACKUP_BYTES, lang) })}
            {stage.detail ? <Details summary={t.common.details}>{stage.detail}</Details> : null}
          </Notice>
        </div>
      ) : null}
      {stage.kind === 'restore-failed' ? (
        <div className="mt-3">
          <Notice tone="danger" title={s.restoreFailed}>
            <Details summary={t.common.details}>{stage.detail}</Details>
          </Notice>
        </div>
      ) : null}
      {stage.kind === 'done' ? (
        <div className="mt-3">
          <Notice tone="success" title={s.doneTitle}>
            <ul className="space-y-0.5">
              <li>{plural(s.written, stage.report.written, lang)}</li>
              {stage.report.skippedOlder > 0 ? <li>{plural(s.skippedOlder, stage.report.skippedOlder, lang)}</li> : null}
              {stage.report.needsRelink > 0 ? <li>{plural(s.needsRelink, stage.report.needsRelink, lang)}</li> : null}
              {stage.settingsApplied ? <li>{s.settingsApplied}</li> : null}
            </ul>
          </Notice>
        </div>
      ) : null}

      <Modal
        open={previewing !== null}
        onOpenChange={(open) => {
          if (!open && stage.kind === 'preview') setStage({ kind: 'idle' });
        }}
        title={s.previewTitle}
        footer={
          <>
            <Button variant="ghost" className="coarse:h-11" disabled={stage.kind === 'restoring'} onClick={() => setStage({ kind: 'idle' })}>
              {t.common.cancel}
            </Button>
            <Button
              variant={mode === 'replace' ? 'danger' : 'primary'}
              className="coarse:h-11"
              disabled={stage.kind === 'restoring'}
              onClick={() => (mode === 'replace' ? setConfirmReplace(true) : void restore())}
            >
              {stage.kind === 'restoring' ? s.restoring : s.restore}
            </Button>
          </>
        }
      >
        {previewing ? (
          <Preview
            fileName={previewing.fileName}
            summary={previewing.summary}
            rejectedDetail={rejectedDetail}
            hasSettings={previewing.summary.hasSettings}
            applySettings={applySettings}
            onApplySettings={setApplySettings}
            mode={mode}
            onMode={setMode}
          />
        ) : null}
      </Modal>

      <Confirm
        open={confirmReplace}
        onOpenChange={setConfirmReplace}
        title={s.replaceConfirmTitle}
        description={s.replaceConfirmBody}
        confirmLabel={s.replaceConfirm}
        destructive
        onConfirm={() => void restore()}
      />
    </div>
  );
}

function summarizeRejected(
  summary: BackupSummary,
  storeName: (store: BackupSummary['rejected'][number]['store']) => string,
  line: (store: string, reasons: string) => string,
): string[] {
  return summary.rejected.map((entry) => line(`${storeName(entry.store)} (${entry.count})`, entry.reasons.join(', ')));
}

export function BackupSection() {
  const t = useT();
  const s = t.settings.backup;
  return (
    <SettingsSection
      id="backup"
      title={s.title}
      description={
        <>
          <p>{s.body}</p>
          <p className="mt-1.5 font-medium text-ink">{s.noVideos}</p>
        </>
      }
    >
      <div className="flex flex-col gap-6 sm:flex-row sm:items-start sm:gap-10">
        <ExportBackup />
        <RestoreBackup />
      </div>
    </SettingsSection>
  );
}
