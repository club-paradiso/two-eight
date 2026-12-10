'use client';

import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { Page } from '@/components/shell/app-shell';
import { Button, LinkButton } from '@/components/ui/button';
import { Notice } from '@/components/ui/controls';
import { Confirm } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { listRecords } from '@/engines/storage/db';
import { deleteCollection, deleteProject, duplicateProject, updateProject } from '@/engines/storage/library';
import { useNow } from '@/hooks/use-env';
import { useLiveQuery } from '@/hooks/use-live-query';
import { fmt, useLang, useT, type Dictionary } from '@/i18n';
import { formatBytes, formatDuration } from '@/lib/format';
import { importHref, studioHref } from '@/lib/routes';
import type { Collection, Language } from '@/lib/types';
import { errorMessage } from '@/lib/util';
import { NewCollectionDialog, ProjectCollectionsDialog } from './collection-dialogs';
import { EditDetailsDialog } from './edit-details-dialog';
import {
  buildEntries,
  clearFilters,
  collectTags,
  collectionSize,
  hasActiveFilters,
  presentSourceKinds,
  queryLibrary,
  sortCollections,
  type LibraryEntry,
  type LibraryQuery,
} from './filter';
import { deletionImpact, type DeletionImpact } from './impact';
import { ProjectCard, type ProjectCardActions } from './project-card';
import { reportError } from './report-error';
import { CollectionBar, FilterBar, SearchField, SortSelect } from './toolbar';
import { useLibraryQuery } from './use-library-query';

const pick = (forms: { one: string; other: string }, n: number) => (n === 1 ? forms.one : forms.other);

const COUNT_ID = 'library-result-count';

/**
 * Dialogs opened from an item menu mount while the menu is closing, so Radix cannot hand focus
 * back to the menu button and it falls to <body>. Put it back on the card's menu button (or the
 * result count when the card is gone), unless the user has already moved focus somewhere.
 */
function returnFocus(projectId: string | null) {
  window.setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const trigger = projectId
      ? document.querySelector<HTMLElement>(`li[data-project-id="${CSS.escape(projectId)}"] [data-card-menu]`)
      : null;
    // Not the search field: focusing an input would pop up the keyboard on phones.
    (trigger ?? document.getElementById(COUNT_ID))?.focus();
  }, 30);
}

function deleteDescription(t: Dictionary, lang: Language, impact: DeletionImpact): string {
  const r = t.library.remove;
  const parts: string[] = [r.base];
  if (impact.storedFiles > 0) {
    const forms = impact.storedBytes !== null && impact.storedBytes > 0 ? r.filesSized : r.files;
    parts.push(fmt(pick(forms, impact.storedFiles), { n: impact.storedFiles, size: formatBytes(impact.storedBytes ?? 0, lang) }));
    if (impact.storedRecordings > 0) parts.push(fmt(pick(r.recordings, impact.storedRecordings), { n: impact.storedRecordings }));
  }
  if (impact.linkedFiles > 0) parts.push(r.linked);
  if (impact.sessionCount > 0) {
    parts.push(fmt(pick(r.sessions, impact.sessionCount), { n: impact.sessionCount, time: formatDuration(impact.practiceSec, lang) }));
  }
  if (impact.sharedWith.length > 0) {
    // The template wraps the list in quotes; close and reopen them between titles.
    parts.push(fmt(r.shared, { titles: impact.sharedWith.join(lang === 'ko' ? '’, ‘' : '”, “') }));
  }
  parts.push(r.final);
  return parts.join(' ');
}

/** Shown while the client reads the URL and IndexedDB. Never an empty state, so nothing flashes. */
export function LibraryFallback() {
  const t = useT();
  return (
    <Page title={t.library.title} wide>
      <div aria-busy="true" className="h-40" />
    </Page>
  );
}

function EmptyLibrary() {
  const t = useT();
  return (
    <div className="max-w-[56ch] border-t border-line pt-8">
      <h2 className="text-xl font-semibold leading-7 tracking-tight">{t.library.emptyTitle}</h2>
      <p className="mt-3 text-[15px] leading-7 text-ink-2">{t.library.emptyBody}</p>
      <div className="mt-6">
        <LinkButton href="/import" variant="primary" size="lg" icon={<Plus />}>
          {t.library.emptyAction}
        </LinkButton>
      </div>
      <p className="mt-5 text-[13px] leading-6 text-ink-3">{t.library.emptyPrivacy}</p>
    </div>
  );
}

function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useT();
  return (
    <div className="space-y-3">
      <Notice
        tone="danger"
        title={t.library.loadErrorTitle}
        action={
          <Button variant="outline" size="sm" icon={<RotateCcw />} onClick={onRetry} className="hit-44">
            {t.common.retry}
          </Button>
        }
      >
        {t.library.loadErrorBody}
      </Notice>
      <details className="text-[13px] text-ink-3">
        <summary className="cursor-pointer select-none py-2">{t.common.details}</summary>
        <pre className="whitespace-pre-wrap break-words font-mono text-xs">{errorMessage(error)}</pre>
      </details>
    </div>
  );
}

export function LibraryScreen() {
  const t = useT();
  const lang = useLang();
  const now = useNow();
  const router = useRouter();
  const { query, update, replace } = useLibraryQuery();

  // While the search box has focus its text is the source of truth; the URL follows it.
  const [searchDraft, setSearchDraft] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [collectionsFor, setCollectionsFor] = useState<string | null>(null);
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [removingCollection, setRemovingCollection] = useState<Collection | null>(null);
  const deleteConfirmed = useRef(false);

  const { data, loading, error, reload } = useLiveQuery(
    async () => {
      const [projects, sources, sections, sessions, collections] = await Promise.all([
        listRecords('projects'),
        listRecords('sources'),
        listRecords('sections'),
        listRecords('sessions'),
        listRecords('collections'),
      ]);
      return { projects, sources, sections, sessions, collections };
    },
    [],
    ['projects', 'sources', 'sections', 'sessions', 'collections'],
  );

  const derived = useMemo(() => {
    if (!data) return null;
    const entries = buildEntries(data);
    const liveIds = new Set(data.projects.map((p) => p.id));
    const collections = sortCollections(data.collections, lang);
    const sizes = new Map(collections.map((c) => [c.id, collectionSize(c, liveIds)] as const));
    return {
      entries,
      liveIds,
      collections,
      sizes,
      byId: new Map(entries.map((e) => [e.project.id, e] as const)),
      tags: collectTags(data.projects, lang),
      sourceKinds: presentSourceKinds(entries),
    };
  }, [data, lang]);

  const searchText = searchDraft ?? query.q;
  const activeCollection = query.collection ? derived?.collections.find((c) => c.id === query.collection) : undefined;
  const effective: LibraryQuery = useMemo(
    () => ({ ...query, q: searchText, collection: activeCollection?.id }),
    [query, searchText, activeCollection],
  );
  const results = useMemo(() => (derived ? queryLibrary(derived.entries, effective, lang) : []), [derived, effective, lang]);

  const setSearch = (value: string) => {
    setSearchDraft(value);
    update({ q: value });
  };

  const actions: ProjectCardActions = {
    onOpen: (entry) => router.push(studioHref(entry.project.id)),
    onAddVideo: (entry) => router.push(importHref(entry.project.id)),
    onEdit: (entry) => setEditId(entry.project.id),
    onCollections: (entry) => setCollectionsFor(entry.project.id),
    onDelete: (entry) => setDeleteId(entry.project.id),
    onToggleFavorite: (entry) => {
      updateProject(entry.project.id, { favorite: !entry.project.favorite }).then(
        (saved) => {
          if (!saved) toast.error(t.library.errors.gone);
        },
        (err: unknown) => reportError(err, t.library.errors.favorite),
      );
    },
    onDuplicate: (entry) => {
      duplicateProject(entry.project.id, t.library.copySuffix).then(
        (copy) => {
          if (!copy) {
            toast.error(t.library.errors.gone);
            return;
          }
          toast.success(fmt(t.library.duplicated, { title: copy.title }), {
            action: { label: t.common.open, onClick: () => router.push(studioHref(copy.id)) },
          });
        },
        (err: unknown) => reportError(err, t.library.errors.duplicate),
      );
    },
  };

  const header = (withAction: boolean) => ({
    title: t.library.title,
    wide: true,
    action: withAction ? (
      <LinkButton href="/import" variant="primary" icon={<Plus />}>
        {t.library.importAction}
      </LinkButton>
    ) : undefined,
  });

  if (!derived || !data) {
    return (
      <Page {...header(false)}>
        {loading || !error ? <div aria-busy="true" className="h-40" /> : <LoadError error={error} onRetry={reload} />}
      </Page>
    );
  }

  if (derived.entries.length === 0) {
    return (
      <Page {...header(false)}>
        <EmptyLibrary />
      </Page>
    );
  }

  const filtered = hasActiveFilters(effective);
  const total = derived.entries.length;
  const countText = filtered ? fmt(t.library.countFiltered, { n: results.length, total }) : fmt(pick(t.library.count, total), { n: total });
  const onlyCollection = activeCollection !== undefined && !hasActiveFilters({ ...effective, collection: undefined });
  const collectionEmpty = activeCollection !== undefined && (derived.sizes.get(activeCollection.id) ?? 0) === 0;

  const editing = editId ? derived.byId.get(editId) : undefined;
  const deleting = deleteId ? derived.byId.get(deleteId) : undefined;
  const collecting = collectionsFor ? derived.byId.get(collectionsFor) : undefined;

  const onClear = () => {
    setSearchDraft(null);
    replace(clearFilters(query));
  };

  const confirmDelete = (entry: LibraryEntry) => {
    const title = entry.project.title;
    deleteProject(entry.project.id).then(
      () => toast.success(fmt(t.library.remove.done, { title })),
      (err: unknown) => reportError(err, t.library.errors.delete),
    );
  };

  return (
    <Page {...header(true)}>
      <CollectionBar
        collections={derived.collections}
        activeId={activeCollection?.id}
        total={total}
        sizes={derived.sizes}
        onSelect={(id) => update({ collection: id })}
        onCreate={() => setCreatingCollection(true)}
      />

      <div className="mt-4 flex gap-2">
        <SearchField value={searchText} onChange={setSearch} onFocus={() => setSearchDraft(query.q)} onBlur={() => setSearchDraft(null)} />
        <div className="hidden sm:block">
          <SortSelect value={query.sort} onChange={(sort) => update({ sort })} />
        </div>
      </div>
      <div className="mt-2">
        <FilterBar
          query={effective}
          tags={derived.tags}
          sourceKinds={derived.sourceKinds}
          onChange={update}
          leading={
            // On phones the sort joins the scrolling filter row to save a line.
            <div className="shrink-0 sm:hidden">
              <SortSelect value={query.sort} onChange={(sort) => update({ sort })} />
            </div>
          }
        />
      </div>

      <div className="mt-5 flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line pb-2">
        <p id={COUNT_ID} tabIndex={-1} aria-live="polite" className="tnum text-[13px] text-ink-2 outline-none">
          {countText}
        </p>
        <div className="-mr-2 flex items-center gap-1">
          {filtered && results.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={onClear} className="hit-44">
              {t.library.clearFilters}
            </Button>
          ) : null}
          {activeCollection ? (
            <Button variant="ghost" size="sm" icon={<Trash2 />} onClick={() => setRemovingCollection(activeCollection)} className="hit-44">
              {t.library.deleteCollection}
            </Button>
          ) : null}
        </div>
      </div>

      {results.length === 0 ? (
        <div className="py-12 text-center">
          {onlyCollection && collectionEmpty ? (
            <>
              <h2 className="text-base font-semibold">{t.library.emptyCollectionTitle}</h2>
              <p className="mx-auto mt-1.5 max-w-[44ch] text-[13px] leading-6 text-ink-2">{t.library.emptyCollectionBody}</p>
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold">{t.library.noResultsTitle}</h2>
              <p className="mx-auto mt-1.5 max-w-[44ch] text-[13px] leading-6 text-ink-2">{t.library.noResultsBody}</p>
              <Button variant="outline" onClick={onClear} className="mt-5">
                {t.library.clearFilters}
              </Button>
            </>
          )}
        </div>
      ) : (
        <ul className="mt-6 grid grid-cols-1 gap-x-5 gap-y-9 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {results.map((entry) => (
            <ProjectCard key={entry.project.id} entry={entry} now={now} actions={actions} />
          ))}
        </ul>
      )}

      {editing ? (
        <EditDetailsDialog
          project={editing.project}
          knownTags={derived.tags.map((tag) => tag.tag)}
          onClose={() => {
            setEditId(null);
            returnFocus(editing.project.id);
          }}
        />
      ) : null}

      {collecting ? (
        <ProjectCollectionsDialog
          project={collecting.project}
          collections={derived.collections}
          liveProjectIds={derived.liveIds}
          onClose={() => {
            setCollectionsFor(null);
            returnFocus(collecting.project.id);
          }}
        />
      ) : null}

      {creatingCollection ? (
        <NewCollectionDialog
          collections={derived.collections}
          onClose={() => setCreatingCollection(false)}
          onCreated={(collection) => update({ collection: collection.id })}
        />
      ) : null}

      <Confirm
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (open) return;
          // After a confirmed delete the card is going away, so focus lands on the result count instead.
          returnFocus(deleteConfirmed.current ? null : deleteId);
          deleteConfirmed.current = false;
          setDeleteId(null);
        }}
        title={deleting ? fmt(t.library.remove.title, { title: deleting.project.title }) : ''}
        description={deleting ? deleteDescription(t, lang, deletionImpact(deleting.project.id, data)) : ''}
        confirmLabel={t.library.remove.action}
        destructive
        onConfirm={() => {
          if (!deleting) return;
          deleteConfirmed.current = true;
          confirmDelete(deleting);
        }}
      />

      <Confirm
        open={removingCollection !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingCollection(null);
        }}
        title={removingCollection ? fmt(t.library.collections.deleteTitle, { name: removingCollection.name }) : ''}
        description={(() => {
          if (!removingCollection) return '';
          const n = derived.sizes.get(removingCollection.id) ?? 0;
          const body = t.library.collections.deleteBody;
          return fmt(n === 0 ? body.zero : pick(body, n), { n });
        })()}
        confirmLabel={t.library.collections.deleteAction}
        destructive
        onConfirm={() => {
          const target = removingCollection;
          if (!target) return;
          deleteCollection(target.id).then(
            () => {
              if (query.collection === target.id) update({ collection: undefined });
              toast.success(fmt(t.library.collections.deleted, { name: target.name }));
            },
            (err: unknown) => reportError(err, t.library.errors.collection),
          );
        }}
      />
    </Page>
  );
}
