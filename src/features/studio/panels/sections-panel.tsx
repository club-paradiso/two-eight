'use client';

import clsx from 'clsx';
import { Bookmark as BookmarkIcon, Pencil, Plus, Repeat, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui/button';
import { Field, Segmented, Select, SwitchRow, Tag, TextInput } from '@/components/ui/controls';
import { Confirm, Modal } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { addSection, deleteBookmarks, deleteSections, updateSection } from '@/engines/storage/library';
import { STANDARD_RATES } from '@/engines/video-source/types';
import { fmt, useT } from '@/i18n';
import { formatRate, formatTimecode } from '@/lib/format';
import { SECTION_COLORS, SECTION_KINDS, type Section, type SectionKind } from '@/lib/types';
import { errorMessage } from '@/lib/util';
import { useStudio } from '../studio-context';

export function SectionsPanel() {
  const { project, record, controller, snap, sections, bookmarks, analysis, selectedSectionId, loopSection, markHere } = useStudio();
  const t = useT();
  const [editing, setEditing] = useState<Section | null>(null);
  const region = snap?.loop.region ?? null;

  const saveLoop = async () => {
    if (!region) return;
    try {
      const section = await addSection(
        {
          projectId: project.id,
          sourceId: record.id,
          name: fmt(t.studio.sections.defaultName, { n: sections.length + 1 }),
          startSec: region.startSec,
          endSec: region.endSec,
        },
        sections,
      );
      toast.success(t.studio.sections.added);
      setEditing(section);
    } catch (error) {
      toast.error(`${t.studio.sections.saveFailed} ${errorMessage(error)}`);
    }
  };

  const boundaries = analysis.state.status === 'done' ? analysis.state.result.beats.sectionBoundaries : null;
  const duration = snap?.durationSec ?? 0;

  const addSuggested = async () => {
    if (!boundaries || duration <= 0) return;
    const cuts = [0, ...boundaries.map((b) => b.timeSec).filter((x) => x > 1 && x < duration - 1), duration];
    const created: Section[] = [];
    try {
      for (let i = 0; i < cuts.length - 1; i += 1) {
        const start = cuts[i]!;
        const end = cuts[i + 1]!;
        if (end - start < 2) continue;
        created.push(
          await addSection(
            {
              projectId: project.id,
              sourceId: record.id,
              name: fmt(t.studio.sections.defaultName, { n: created.length + 1 }),
              startSec: start,
              endSec: end,
              origin: 'suggested',
            },
            created,
          ),
        );
      }
      toast.success(t.studio.sections.added);
    } catch (error) {
      toast.error(`${t.studio.sections.saveFailed} ${errorMessage(error)}`);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <Button variant="outline" block icon={<Plus />} disabled={!region} onClick={() => void saveLoop()} data-testid="save-loop-section">
          {t.studio.sections.fromLoop}
        </Button>
        {!region ? <p className="mt-1.5 text-xs text-ink-3">{t.studio.sections.needsLoop}</p> : null}
      </div>

      {sections.length === 0 ? (
        <p className="text-[13px] leading-5 text-ink-2">{t.studio.sections.empty}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line" data-testid="section-list">
          {sections.map((section) => {
            const selected = section.id === selectedSectionId;
            return (
              <li key={section.id} className={clsx('flex items-center gap-2 py-2', selected && 'bg-surface-2/60')}>
                <span aria-hidden className="ml-1 h-8 w-1 shrink-0 rounded-full" style={{ background: SECTION_COLORS[section.color] }} />
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => loopSection(section)}>
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{section.name}</span>
                    {section.completed ? <Tag tone="success">{t.studio.sections.learned}</Tag> : null}
                    {section.origin === 'suggested' ? <Tag>{t.studio.sections.suggested}</Tag> : null}
                  </span>
                  <span className="timecode block text-xs text-ink-3">
                    {formatTimecode(section.startSec, { fraction: 1 })}–{formatTimecode(section.endSec, { fraction: 1 })}
                    {section.defaultRate ? ` · ${formatRate(section.defaultRate)}` : ''}
                  </span>
                </button>
                <IconButton label={`${t.studio.sections.loop}: ${section.name}`} active={selected && Boolean(snap?.loop.enabled)} onClick={() => loopSection(section)}>
                  <Repeat />
                </IconButton>
                <IconButton label={`${t.studio.sections.edit}: ${section.name}`} onClick={() => setEditing(section)}>
                  <Pencil />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}

      {sections.length === 0 && boundaries ? (
        <div className="rounded-lg border border-line p-3">
          <p className="text-sm font-medium">{t.studio.sections.suggestTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-2">{t.studio.sections.suggestHint}</p>
          {boundaries.length === 0 ? (
            <p className="mt-2 text-xs text-ink-3">{t.studio.sections.suggestNone}</p>
          ) : (
            <>
              <p className="timecode mt-2 text-xs text-ink-2">{boundaries.map((b) => formatTimecode(b.timeSec, { fraction: 0 })).join(' · ')}</p>
              <Button className="mt-2" size="sm" variant="secondary" onClick={() => void addSuggested()}>
                {t.studio.sections.suggestAdd}
              </Button>
            </>
          )}
        </div>
      ) : null}

      <div>
        <div className="mb-2 flex items-center justify-between">
          <p className="eyebrow">{t.studio.sections.marks}</p>
          <Button size="sm" variant="ghost" icon={<BookmarkIcon />} disabled={!controller} onClick={markHere}>
            {t.studio.sections.markHere}
          </Button>
        </div>
        {bookmarks.length === 0 ? (
          <p className="text-xs text-ink-3">{t.studio.sections.marksEmpty}</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {bookmarks.map((mark) => (
              <li key={mark.id} className="flex items-center gap-2 py-1">
                <button
                  type="button"
                  className="min-h-10 min-w-0 flex-1 truncate text-left text-[13px]"
                  aria-label={fmt(t.studio.sections.goTo, { time: formatTimecode(mark.timeSec) })}
                  onClick={() => controller?.seek(mark.timeSec)}
                >
                  <span className="timecode mr-2 text-ink-2">{formatTimecode(mark.timeSec)}</span>
                  {mark.label}
                </button>
                <IconButton size="sm" label={t.studio.sections.deleteMark} onClick={() => void deleteBookmarks([mark.id])}>
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>

      {editing ? <SectionEditor key={editing.id} section={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function SectionEditor({ section, onClose }: { section: Section; onClose(): void }) {
  const { snap } = useStudio();
  const t = useT();
  const [name, setName] = useState(section.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const region = snap?.loop.region ?? null;

  const patch = async (value: Partial<Section>) => {
    try {
      await updateSection(section.id, value);
    } catch (error) {
      toast.error(`${t.studio.sections.saveFailed} ${errorMessage(error)}`);
    }
  };

  // Read the live record so toggles reflect saved state.
  const { sections } = useStudio();
  const live = sections.find((s) => s.id === section.id) ?? section;

  const commitName = () => {
    const trimmed = name.trim().slice(0, 80);
    if (trimmed && trimmed !== live.name) void patch({ name: trimmed });
  };

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) {
          commitName();
          onClose();
        }
      }}
      title={t.studio.sections.editTitle}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="danger" icon={<Trash2 />} onClick={() => setConfirmDelete(true)}>
            {t.studio.sections.delete}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              commitName();
              onClose();
            }}
          >
            {t.common.done}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label={t.studio.sections.name}>
          {(id) => <TextInput id={id} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onBlur={commitName} />}
        </Field>
        <Field label={t.studio.sections.kind}>
          {(id) => (
            <Select id={id} value={live.kind} onChange={(e) => void patch({ kind: e.target.value as SectionKind })}>
              {SECTION_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t.sectionKind[kind]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t.studio.sections.speed}>
          {(id) => (
            <Select
              id={id}
              value={live.defaultRate ? String(live.defaultRate) : ''}
              onChange={(e) => void patch({ defaultRate: e.target.value ? Number(e.target.value) : undefined })}
            >
              <option value="">{t.studio.sections.speedNone}</option>
              {STANDARD_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {formatRate(rate)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div>
          <p className="mb-1.5 text-[13px] font-medium">{t.studio.sections.confidence}</p>
          <Segmented
            label={t.studio.sections.confidence}
            className="w-full"
            value={live.selfConfidence ?? 0}
            options={[0, 1, 2, 3, 4, 5].map((n) => ({ value: n, label: n === 0 ? '–' : String(n), title: n === 0 ? t.studio.sections.confidenceNone : `${n}/5` }))}
            onChange={(value) => void patch({ selfConfidence: value === 0 ? undefined : (value as 1 | 2 | 3 | 4 | 5) })}
          />
        </div>
        <SwitchRow label={t.studio.sections.markLearned} checked={live.completed === true} onChange={(checked) => void patch({ completed: checked })} />
        <div>
          <p className="timecode text-xs text-ink-3">
            {formatTimecode(live.startSec)}–{formatTimecode(live.endSec)}
          </p>
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            disabled={!region}
            onClick={() => region && void patch({ startSec: region.startSec, endSec: region.endSec })}
          >
            {t.studio.sections.useLoop}
          </Button>
        </div>
      </div>
      <Confirm
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={fmt(t.studio.sections.deleteTitle, { name: live.name })}
        description={t.studio.sections.deleteBody}
        confirmLabel={t.common.delete}
        destructive
        onConfirm={() => {
          void deleteSections([section.id]).then(() => toast.info(t.studio.sections.deleted));
          onClose();
        }}
      />
    </Modal>
  );
}
