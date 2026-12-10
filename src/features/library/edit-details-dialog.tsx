'use client';

import { X } from 'lucide-react';
import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Segmented, TextArea, TextInput } from '@/components/ui/controls';
import { Modal } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { updateProject } from '@/engines/storage/library';
import { fmt, useT } from '@/i18n';
import type { Project, ProjectStatus } from '@/lib/types';
import {
  LIMITS,
  TEXT_FIELDS,
  formFromProject,
  mergeTags,
  parseTagInput,
  patchFromForm,
  validateDetails,
  type DetailsError,
  type DetailsErrors,
  type DetailsForm,
  type Difficulty,
} from './details';
import { reportError } from './report-error';

const FORM_ID = 'library-edit-details';

/** Mounted only while open, so every opening starts from the project's current values. */
export function EditDetailsDialog({ project, knownTags, onClose }: { project: Project; knownTags: readonly string[]; onClose: () => void }) {
  const t = useT();
  const [form, setForm] = useState<DetailsForm>(() => formFromProject(project));
  const [tagText, setTagText] = useState('');
  const [errors, setErrors] = useState<DetailsErrors>({});
  const [saving, setSaving] = useState(false);
  const tagListId = useId();

  const errorText = (key: keyof DetailsForm, error: DetailsError | undefined): string | undefined => {
    if (!error) return undefined;
    const e = t.library.edit.errors;
    switch (error) {
      case 'required':
        return e.required;
      case 'tooLong':
        return fmt(e.tooLong, { n: key === 'title' ? LIMITS.title : key === 'notes' ? LIMITS.notes : LIMITS.field });
      case 'tagTooLong':
        return fmt(e.tagTooLong, { n: LIMITS.tag });
      case 'tooManyTags':
        return fmt(e.tooManyTags, { n: LIMITS.tags });
    }
  };

  function set<K extends keyof DetailsForm>(key: K, value: DetailsForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function setTags(tags: string[]) {
    setForm((prev) => ({ ...prev, tags }));
    // Tag problems are shown as soon as they happen, not only on save.
    setErrors((prev) => ({ ...prev, tags: validateDetails({ ...form, tags }).tags }));
  }

  function onTagText(value: string) {
    const { tags, rest } = parseTagInput(value, false);
    if (tags.length > 0) setTags(mergeTags(form.tags, tags));
    setTagText(rest);
  }

  function onTagKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      // Enter adds the tag instead of submitting the form; an empty field submits as usual.
      if (!tagText.trim()) return;
      event.preventDefault();
      setTags(mergeTags(form.tags, parseTagInput(tagText, true).tags));
      setTagText('');
    } else if (event.key === 'Backspace' && tagText === '' && form.tags.length > 0) {
      setTags(form.tags.slice(0, -1));
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const final: DetailsForm = { ...form, tags: mergeTags(form.tags, parseTagInput(tagText, true).tags) };
    setForm(final);
    setTagText('');
    const found = validateDetails(final);
    if (Object.values(found).some(Boolean)) {
      setErrors(found);
      const first = (Object.keys(found) as Array<keyof DetailsForm>)[0];
      if (first) document.querySelector<HTMLElement>(`#${FORM_ID} [data-field="${first}"]`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const saved = await updateProject(project.id, patchFromForm(final));
      if (!saved) toast.error(t.library.errors.gone);
      else toast.success(t.library.edit.saved);
      onClose();
    } catch (error) {
      reportError(error, t.library.errors.save);
      setSaving(false);
    }
  }

  const f = t.library.edit.fields;
  const statusOptions = (['new', 'learning', 'completed'] as const).map((value) => ({ value, label: t.status[value] }));
  const difficultyOptions: Array<{ value: Difficulty; label: string }> = [
    { value: 0, label: t.common.none },
    ...([1, 2, 3, 4, 5] as const).map((value) => ({ value, label: String(value) })),
  ];

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      title={t.library.edit.title}
      description={project.title}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" type="submit" form={FORM_ID} disabled={saving}>
            {t.common.save}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={onSubmit} noValidate className="space-y-4">
        <Field label={f.title} error={errorText('title', errors.title)}>
          {(id) => (
            <TextInput
              id={id}
              data-field="title"
              value={form.title}
              onChange={(event) => set('title', event.target.value)}
              aria-required
              aria-invalid={Boolean(errors.title)}
              autoComplete="off"
            />
          )}
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          {TEXT_FIELDS.map((key) => (
            <Field
              key={key}
              label={f[key]}
              hint={key === 'targetMember' ? t.library.edit.hints.targetMember : undefined}
              error={errorText(key, errors[key])}
            >
              {(id) => (
                <TextInput
                  id={id}
                  data-field={key}
                  value={form[key]}
                  onChange={(event) => set(key, event.target.value)}
                  aria-invalid={Boolean(errors[key])}
                  autoComplete="off"
                />
              )}
            </Field>
          ))}
        </div>

        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 block text-[13px] font-medium text-ink-2">{f.difficulty}</legend>
          <Segmented<Difficulty>
            label={f.difficulty}
            options={difficultyOptions}
            value={form.difficulty}
            onChange={(value) => set('difficulty', value)}
            className="flex w-full max-w-sm"
          />
          <p className="text-[13px] leading-5 text-ink-3">{t.library.edit.hints.difficulty}</p>
        </fieldset>

        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 block text-[13px] font-medium text-ink-2">{f.status}</legend>
          <Segmented<ProjectStatus>
            label={f.status}
            options={statusOptions}
            value={form.status}
            onChange={(value) => set('status', value)}
            className="flex w-full max-w-sm"
          />
        </fieldset>

        <Field label={f.tags} hint={t.library.edit.hints.tags} error={errorText('tags', errors.tags)}>
          {(id) => (
            <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-line bg-stage/60 px-1.5 py-1.5 focus-within:border-line-strong focus-within:outline-2 focus-within:outline-[var(--te-focus)] light:bg-canvas">
              {form.tags.map((tag) => (
                <span key={tag} className="inline-flex h-7 max-w-full items-center gap-0.5 rounded-sm bg-surface-2 pl-2 text-[13px] text-ink">
                  <span className="truncate">{tag}</span>
                  <button
                    type="button"
                    aria-label={fmt(t.library.edit.removeTag, { tag })}
                    onClick={() => setTags(form.tags.filter((other) => other !== tag))}
                    className="hit-44 inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:text-ink"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                </span>
              ))}
              <input
                id={id}
                data-field="tags"
                value={tagText}
                onChange={(event) => onTagText(event.target.value)}
                onKeyDown={onTagKeyDown}
                onBlur={() => {
                  if (tagText.trim()) {
                    setTags(mergeTags(form.tags, parseTagInput(tagText, true).tags));
                    setTagText('');
                  }
                }}
                list={tagListId}
                placeholder={t.library.edit.tagPlaceholder}
                aria-invalid={Boolean(errors.tags)}
                autoComplete="off"
                enterKeyHint="enter"
                className="h-7 min-w-28 flex-1 bg-transparent px-1.5 text-sm text-ink outline-none placeholder:text-ink-3"
              />
              <datalist id={tagListId}>
                {knownTags
                  .filter((tag) => !form.tags.includes(tag))
                  .map((tag) => (
                    <option key={tag} value={tag} />
                  ))}
              </datalist>
            </div>
          )}
        </Field>

        <Field label={f.notes} error={errorText('notes', errors.notes)}>
          {(id) => (
            <TextArea
              id={id}
              data-field="notes"
              value={form.notes}
              onChange={(event) => set('notes', event.target.value)}
              aria-invalid={Boolean(errors.notes)}
              rows={4}
            />
          )}
        </Field>
      </form>
    </Modal>
  );
}
