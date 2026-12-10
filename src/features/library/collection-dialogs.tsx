'use client';

import clsx from 'clsx';
import { Check } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field, TextInput } from '@/components/ui/controls';
import { Modal } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { createCollection, toggleInCollection } from '@/engines/storage/library';
import { fmt, useT } from '@/i18n';
import type { Collection, Project } from '@/lib/types';
import { LIMITS, validateCollectionName, type CollectionNameError } from './details';
import { collectionSize } from './filter';
import { reportError } from './report-error';

function useNameError(): (error: CollectionNameError | null) => string | undefined {
  const t = useT();
  return (error) => {
    if (!error) return undefined;
    const e = t.library.collections.errors;
    return error === 'tooLong' ? fmt(e.tooLong, { n: LIMITS.collectionName }) : e[error];
  };
}

/** "New collection" from the collection bar. Calls `onCreated` with the new record so the screen can show it. */
export function NewCollectionDialog({
  collections,
  onClose,
  onCreated,
}: {
  collections: readonly Collection[];
  onClose: () => void;
  onCreated: (collection: Collection) => void;
}) {
  const t = useT();
  const nameError = useNameError();
  const [name, setName] = useState('');
  const [error, setError] = useState<CollectionNameError | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const problem = validateCollectionName(name, collections);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      const created = await createCollection(name.trim());
      toast.success(fmt(t.library.collections.created, { name: created.name }));
      onCreated(created);
      onClose();
    } catch (err) {
      reportError(err, t.library.errors.collection);
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={t.library.collections.createTitle}
      description={t.library.collections.createDescription}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" type="submit" form="library-new-collection" disabled={busy}>
            {t.library.collections.create}
          </Button>
        </>
      }
    >
      <form id="library-new-collection" onSubmit={onSubmit} noValidate>
        <Field label={t.library.collections.nameLabel} error={nameError(error)}>
          {(id) => (
            <TextInput
              id={id}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
              placeholder={t.library.collections.namePlaceholder}
              aria-invalid={Boolean(error)}
              autoComplete="off"
              autoFocus
            />
          )}
        </Field>
      </form>
    </Modal>
  );
}

/** Per-project membership: a checkbox per collection, plus "create and add". */
export function ProjectCollectionsDialog({
  project,
  collections,
  liveProjectIds,
  onClose,
}: {
  project: Project;
  collections: readonly Collection[];
  liveProjectIds: ReadonlySet<string>;
  onClose: () => void;
}) {
  const t = useT();
  const nameError = useNameError();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState('');
  const [error, setError] = useState<CollectionNameError | null>(null);
  const [creating, setCreating] = useState(false);

  async function toggle(collection: Collection) {
    if (pending.has(collection.id)) return;
    const wasIn = collection.projectIds.includes(project.id);
    setPending((prev) => new Set(prev).add(collection.id));
    try {
      await toggleInCollection(collection.id, project.id);
      toast.success(fmt(wasIn ? t.library.collections.removed : t.library.collections.added, { name: collection.name }));
    } catch (err) {
      reportError(err, t.library.errors.collection);
    } finally {
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(collection.id);
        return next;
      });
    }
  }

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    if (creating) return;
    const problem = validateCollectionName(name, collections);
    if (problem) {
      setError(problem);
      return;
    }
    setCreating(true);
    try {
      const created = await createCollection(name.trim());
      await toggleInCollection(created.id, project.id);
      toast.success(fmt(t.library.collections.added, { name: created.name }));
      setName('');
    } catch (err) {
      reportError(err, t.library.errors.collection);
    } finally {
      setCreating(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t.library.collections.manageTitle}
      description={project.title}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t.common.done}
        </Button>
      }
    >
      {collections.length === 0 ? (
        <p className="text-[13px] leading-6 text-ink-2">{t.library.collections.none}</p>
      ) : (
        <ul className="-mx-1 divide-y divide-line border-y border-line">
          {collections.map((collection) => {
            const checked = collection.projectIds.includes(project.id);
            const busy = pending.has(collection.id);
            return (
              <li key={collection.id}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  aria-busy={busy || undefined}
                  disabled={busy}
                  onClick={() => void toggle(collection)}
                  className="flex min-h-11 w-full items-center gap-3 rounded-sm px-1 text-left text-sm hover:bg-surface-2 disabled:opacity-60"
                >
                  <span
                    aria-hidden
                    className={clsx(
                      'flex size-5 shrink-0 items-center justify-center rounded-sm border',
                      checked ? 'border-ink bg-ink text-canvas' : 'border-line-strong',
                    )}
                  >
                    {checked ? <Check className="size-3.5" strokeWidth={3} /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{collection.name}</span>
                  <span className="tnum shrink-0 text-xs text-ink-3">{collectionSize(collection, liveProjectIds)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <form onSubmit={onCreate} noValidate className="mt-5">
        <Field label={t.library.collections.newLabel} error={nameError(error)}>
          {(id) => (
            <div className="flex gap-2">
              <TextInput
                id={id}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
                placeholder={t.library.collections.namePlaceholder}
                aria-invalid={Boolean(error)}
                autoComplete="off"
                className="min-w-0 flex-1"
              />
              <Button type="submit" variant="outline" disabled={creating || !name.trim()} className="shrink-0">
                {t.library.collections.createAndAdd}
              </Button>
            </div>
          )}
        </Field>
      </form>
    </Modal>
  );
}
