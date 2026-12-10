'use client';

import clsx from 'clsx';
import { ArrowDownUp, Plus, Search, Star, X } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Button, IconButton } from '@/components/ui/button';
import { Select, TextInput } from '@/components/ui/controls';
import { useT } from '@/i18n';
import type { Collection, ProjectStatus, SourceKind } from '@/lib/types';
import { SORT_KEYS, STATUSES, normalizeText, type LibraryQuery, type SortKey, type TagCount } from './filter';

/* ------------------------------------------------------------------ */
/* Collection bar                                                      */
/* ------------------------------------------------------------------ */

export function CollectionBar({
  collections,
  activeId,
  total,
  sizes,
  onSelect,
  onCreate,
}: {
  collections: readonly Collection[];
  activeId: string | undefined;
  total: number;
  sizes: ReadonlyMap<string, number>;
  onSelect: (id: string | undefined) => void;
  onCreate: () => void;
}) {
  const t = useT();
  const tab = (key: string, label: string, count: number, active: boolean, id: string | undefined) => (
    <li key={key} className="shrink-0">
      <button
        type="button"
        aria-pressed={active}
        onClick={() => onSelect(id)}
        className={clsx(
          'relative flex h-11 max-w-56 items-center gap-1.5 px-3 text-sm transition-colors',
          active ? 'font-semibold text-ink' : 'font-medium text-ink-2 hover:text-ink',
        )}
      >
        <span className="truncate">{label}</span>
        <span className="tnum text-xs font-medium text-ink-3">{count}</span>
        {active ? <span aria-hidden className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-accent-text" /> : null}
      </button>
    </li>
  );

  return (
    <nav aria-label={t.library.collectionsLabel} className="-mx-4 border-b border-line sm:mx-0">
      <ul className="no-scrollbar flex items-stretch overflow-x-auto px-1 sm:-ml-3 sm:px-0">
        {tab('all', t.library.allProjects, total, activeId === undefined, undefined)}
        {collections.map((collection) => tab(collection.id, collection.name, sizes.get(collection.id) ?? 0, activeId === collection.id, collection.id))}
        <li className="shrink-0">
          <button
            type="button"
            onClick={onCreate}
            className="flex h-11 items-center gap-1.5 whitespace-nowrap px-3 text-sm font-medium text-ink-3 transition-colors hover:text-ink"
          >
            <Plus className="size-4" aria-hidden />
            {t.library.newCollection}
          </button>
        </li>
      </ul>
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* Search + sort                                                       */
/* ------------------------------------------------------------------ */

export function SearchField({
  value,
  onChange,
  onFocus,
  onBlur,
}: {
  value: string;
  onChange: (value: string) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const t = useT();
  const wrapper = useRef<HTMLDivElement>(null);
  return (
    <div ref={wrapper} role="search" className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
      <TextInput
        type="search"
        aria-label={t.library.searchLabel}
        placeholder={t.library.searchPlaceholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            onChange('');
          }
        }}
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        className="pl-9 pr-10 coarse:h-11 [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value ? (
        // Positioned by a wrapper: IconButton's hit-44 helper sets position: relative.
        <span className="absolute right-1 top-1/2 -translate-y-1/2">
          <IconButton
            label={t.library.clearSearch}
            size="sm"
            onClick={() => {
              onChange('');
              wrapper.current?.querySelector('input')?.focus();
            }}
          >
            <X aria-hidden />
          </IconButton>
        </span>
      ) : null}
    </div>
  );
}

/**
 * The shared Select draws its chevron with a background-image class that Tailwind does not
 * generate (the class contains spaces), so the library adds its own until that is fixed.
 */

export function SortSelect({ value, onChange }: { value: SortKey; onChange: (value: SortKey) => void }) {
  const t = useT();
  return (
    <div className="relative shrink-0">
      <ArrowDownUp className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
      <Select
        aria-label={t.library.sortLabel}
        value={value}
        onChange={(event) => onChange(event.target.value as SortKey)}
        className="pl-9 coarse:h-11 sm:min-w-48"
      >
        {SORT_KEYS.map((key) => (
          <option key={key} value={key}>
            {t.library.sort[key]}
          </option>
        ))}
      </Select>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

function FilterSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="relative shrink-0">
      <Select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={clsx('max-w-56 coarse:h-11', value ? 'border-line-strong font-medium' : 'text-ink-2')}
      >
        {children}
      </Select>
    </div>
  );
}

export function FilterBar({
  query,
  tags,
  sourceKinds,
  onChange,
  leading,
}: {
  query: LibraryQuery;
  tags: readonly TagCount[];
  sourceKinds: readonly SourceKind[];
  onChange: (patch: Partial<LibraryQuery>) => void;
  /** Rendered first in the row (the sort control on phones). */
  leading?: ReactNode;
}) {
  const t = useT();
  // A filter with only one possible answer does nothing, so it is not offered (unless the URL already set it).
  const showSource = sourceKinds.length > 1 || query.source !== undefined;
  const showTags = tags.length > 0 || query.tag !== undefined;
  // Tags match case-insensitively, so map the URL value onto the spelling the options use.
  const selectedTag = query.tag ? (tags.find((entry) => normalizeText(entry.tag) === normalizeText(query.tag ?? ''))?.tag ?? query.tag) : '';
  const tagMissing = selectedTag !== '' && !tags.some((entry) => entry.tag === selectedTag);

  return (
    <div role="group" aria-label={t.library.filtersLabel} className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
      {leading}
      <Button
        variant="outline"
        aria-pressed={query.favorites}
        onClick={() => onChange({ favorites: !query.favorites })}
        icon={<Star className={query.favorites ? 'fill-current' : undefined} aria-hidden />}
        className={clsx('shrink-0 coarse:h-11', query.favorites ? 'border-ink bg-surface-2 text-ink' : 'border-line text-ink-2')}
      >
        {t.library.favoritesOnly}
      </Button>

      <FilterSelect
        label={t.library.statusLabel}
        value={query.status ?? ''}
        onChange={(value) => onChange({ status: (value || undefined) as ProjectStatus | undefined })}
      >
        <option value="">{t.library.anyStatus}</option>
        {STATUSES.map((status) => (
          <option key={status} value={status}>
            {t.status[status]}
          </option>
        ))}
      </FilterSelect>

      {showSource ? (
        <FilterSelect
          label={t.library.sourceLabel}
          value={query.source ?? ''}
          onChange={(value) => onChange({ source: (value || undefined) as SourceKind | undefined })}
        >
          <option value="">{t.library.anySource}</option>
          {(query.source && !sourceKinds.includes(query.source) ? [...sourceKinds, query.source] : sourceKinds).map((kind) => (
            <option key={kind} value={kind}>
              {t.sourceKind[kind]}
            </option>
          ))}
        </FilterSelect>
      ) : null}

      {showTags ? (
        <FilterSelect label={t.library.tagLabel} value={selectedTag} onChange={(value) => onChange({ tag: value || undefined })}>
          <option value="">{t.library.anyTag}</option>
          {tags.map((entry) => (
            <option key={entry.tag} value={entry.tag}>
              {entry.tag} ({entry.count})
            </option>
          ))}
          {tagMissing ? <option value={selectedTag}>{selectedTag}</option> : null}
        </FilterSelect>
      ) : null}
    </div>
  );
}
