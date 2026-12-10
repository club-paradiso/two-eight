'use client';

import { Copy, FolderPlus, MoreHorizontal, Pencil, Play, Plus, Star, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { ProjectThumb } from '@/components/project-thumb';
import { IconButton } from '@/components/ui/button';
import { Menu, ProgressBar, Tag } from '@/components/ui/controls';
import { fmt, useLang, useT } from '@/i18n';
import { formatDuration, formatRelative } from '@/lib/format';
import { studioHref } from '@/lib/routes';
import type { LibraryEntry } from './filter';

const MAX_VISIBLE_TAGS = 3;

export interface ProjectCardActions {
  onOpen: (entry: LibraryEntry) => void;
  onToggleFavorite: (entry: LibraryEntry) => void;
  onEdit: (entry: LibraryEntry) => void;
  onAddVideo: (entry: LibraryEntry) => void;
  onCollections: (entry: LibraryEntry) => void;
  onDuplicate: (entry: LibraryEntry) => void;
  onDelete: (entry: LibraryEntry) => void;
}

export function ProjectCard({ entry, now, actions }: { entry: LibraryEntry; now: number; actions: ProjectCardActions }) {
  const t = useT();
  const lang = useLang();
  const { project, progress } = entry;
  const title = project.title || t.common.untitled;

  // Only what the user entered; nothing is guessed.
  const about = [
    project.songTitle,
    project.artist,
    project.targetMember ? fmt(t.library.member, { name: project.targetMember }) : undefined,
    project.difficulty ? fmt(t.library.difficulty, { n: project.difficulty }) : undefined,
  ].filter(Boolean);

  const kinds = entry.sourceKinds.length > 0 ? entry.sourceKinds.map((kind) => t.sourceKind[kind]).join(' · ') : t.library.noVideo;
  const practicedLabel =
    entry.lastPracticedAt === undefined
      ? t.library.notPracticed
      : now - entry.lastPracticedAt < 60_000
        ? t.library.practicedJustNow
        : fmt(t.library.lastPracticed, { when: formatRelative(entry.lastPracticedAt, lang, now) });

  const visibleTags = project.tags.slice(0, MAX_VISIBLE_TAGS);
  const hiddenTags = project.tags.length - visibleTags.length;

  return (
    <li className="group relative flex min-w-0 flex-col" data-project-id={project.id}>
      <ProjectThumb src={project.thumbnail} className="transition-opacity group-hover:opacity-90" />

      <div className="mt-3 flex items-start gap-1">
        <div className="min-w-0 flex-1 pt-0.5">
          <h3 className="line-clamp-2 text-[15px] font-medium leading-5">
            {/* The stretched link makes the whole card open the studio with a single tab stop. */}
            <Link
              href={studioHref(project.id)}
              className="outline-none after:absolute after:inset-0 after:rounded-md after:content-[''] group-hover:underline group-hover:underline-offset-4 focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-[var(--te-focus)]"
            >
              {title}
            </Link>
          </h3>
          {about.length > 0 ? <p className="mt-0.5 truncate text-[13px] leading-5 text-ink-2">{about.join(' · ')}</p> : null}
        </div>
        <div className="relative z-10 -mr-2 -my-2 flex shrink-0 items-center">
          <IconButton
            label={fmt(t.library.favorite, { title })}
            aria-pressed={project.favorite}
            onClick={() => actions.onToggleFavorite(entry)}
            // Ink, not lime: a favorite is a personal marker, not an action or the active state.
            className={project.favorite ? '!text-ink' : '!text-ink-3 hover:!text-ink'}
          >
            <Star className={project.favorite ? 'fill-current' : undefined} aria-hidden />
          </IconButton>
          <Menu
            trigger={
              <IconButton label={fmt(t.library.actionsFor, { title })} data-card-menu="">
                <MoreHorizontal aria-hidden />
              </IconButton>
            }
            items={[
              { key: 'open', label: t.library.menu.open, icon: <Play />, onSelect: () => actions.onOpen(entry) },
              { key: 'edit', label: t.library.menu.edit, icon: <Pencil />, onSelect: () => actions.onEdit(entry) },
              { key: 'video', label: t.library.menu.addVideo, icon: <Plus />, onSelect: () => actions.onAddVideo(entry) },
              { key: 'collections', label: t.library.menu.collections, icon: <FolderPlus />, onSelect: () => actions.onCollections(entry) },
              { key: 'duplicate', label: t.library.menu.duplicate, icon: <Copy />, onSelect: () => actions.onDuplicate(entry) },
              {
                key: 'delete',
                label: t.library.menu.delete,
                icon: <Trash2 />,
                danger: true,
                separatorBefore: true,
                onSelect: () => actions.onDelete(entry),
              },
            ]}
          />
        </div>
      </div>

      <p className="tnum mt-1 truncate text-xs leading-5 text-ink-3">
        {kinds} · {practicedLabel}
      </p>

      <div className="mt-2.5">
        {progress.ratio !== null ? (
          <ProgressBar ratio={progress.ratio} label={fmt(t.library.sectionsProgress, { title })} />
        ) : null}
        <div className="tnum mt-1.5 flex items-baseline justify-between gap-3 text-xs leading-5 text-ink-2">
          <span className="truncate">
            {progress.sectionCount > 0
              ? fmt(t.library.sectionsDone, { done: progress.completedCount, total: progress.sectionCount })
              : t.library.noSections}
          </span>
          {entry.practiceSec > 0 ? (
            <span className="shrink-0">{fmt(t.library.practiced, { time: formatDuration(entry.practiceSec, lang) })}</span>
          ) : null}
        </div>
      </div>

      <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-1.5">
        <Tag tone={project.status === 'completed' ? 'success' : 'neutral'}>{t.status[project.status]}</Tag>
        {visibleTags.length > 0 ? (
          <ul aria-label={t.library.tagsLabel} className="contents">
            {visibleTags.map((tag) => (
              <li key={tag} className="min-w-0 max-w-full">
                <span className="inline-block h-5 max-w-full truncate rounded-sm bg-surface px-1.5 text-[11px] font-medium leading-5 text-ink-2">
                  {tag}
                </span>
              </li>
            ))}
            {hiddenTags > 0 ? (
              <li className="tnum text-[11px] font-medium text-ink-3">{fmt(t.library.moreTags, { n: hiddenTags })}</li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </li>
  );
}
