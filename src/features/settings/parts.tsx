'use client';

import clsx from 'clsx';
import { useId, type ReactNode } from 'react';
import { Segmented, SwitchRow, type SegmentedOption } from '@/components/ui/controls';

/**
 * Layout pieces local to the settings screen: a section with a hairline rule above it,
 * rows divided by hairlines, and thin wrappers that keep shared controls at 44px on touch.
 */

export const SECTION_IDS = ['appearance', 'goals', 'practice', 'camera', 'analysis', 'storage', 'backup', 'privacy', 'sync', 'about'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export function SettingsSection({
  id,
  title,
  description,
  aside,
  children,
}: {
  id: SectionId;
  title: string;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-6 border-t border-line py-8 first:border-t-0 first:pt-1">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`${id}-heading`} className="text-lg font-semibold leading-6">
          {title}
        </h2>
        {aside}
      </div>
      {description ? <div className="mt-1.5 max-w-[62ch] text-[13px] leading-5 text-ink-2">{description}</div> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** Rows separated by hairlines (the section rule below closes the last one). */
export function Rows({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx('divide-y divide-line border-t border-line', className)}>{children}</div>;
}

/**
 * A labelled setting: text on the left, control on the right on wide screens, stacked on phones.
 * `control` receives the id to put on a single form control (for `<label htmlFor>`); group
 * controls (radiogroups) use `labelId` via aria-labelledby instead.
 */
export function SettingRow({
  label,
  hint,
  note,
  control,
  stack,
}: {
  label: string;
  hint?: ReactNode;
  /** Extra line under the hint, e.g. why the control is unavailable. Never dimmed. */
  note?: ReactNode;
  control: (ids: { controlId: string; labelId: string }) => ReactNode;
  /** Always put the control under the text (for wide controls). */
  stack?: boolean;
}) {
  const controlId = useId();
  const labelId = useId();
  return (
    <div className={clsx('flex flex-col gap-2.5 py-3', !stack && 'sm:flex-row sm:items-center sm:justify-between sm:gap-6')}>
      <div className="min-w-0 sm:flex-1">
        <label id={labelId} htmlFor={controlId} className="block text-sm font-medium leading-5">
          {label}
        </label>
        {hint ? <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{hint}</p> : null}
        {note ? <p className="mt-1 text-[13px] leading-5 text-ink-2">{note}</p> : null}
      </div>
      <div className={clsx('min-w-0', !stack && 'sm:shrink-0')}>{control({ controlId, labelId })}</div>
    </div>
  );
}

/** A switch whose row can carry an undimmed reason when the device lacks the capability. */
export function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  unavailable,
  children,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /**
   * Why this cannot work here: the switch is disabled and shows off. A string is shown under
   * the switch as plain (undimmed) text; `true` disables it when the reason is shown elsewhere.
   */
  unavailable?: string | boolean | null;
  children?: ReactNode;
}) {
  const off = unavailable !== undefined && unavailable !== null && unavailable !== false;
  return (
    <div className="py-0.5">
      <SwitchRow label={label} description={hint} checked={off ? false : checked} onChange={onChange} disabled={off} />
      {typeof unavailable === 'string' && unavailable ? <UnavailableNote>{unavailable}</UnavailableNote> : null}
      {children}
    </div>
  );
}

export function UnavailableNote({ children }: { children: ReactNode }) {
  return <p className="-mt-1 pb-2.5 text-[13px] leading-5 text-ink-2">{children}</p>;
}

/**
 * Segmented, adjusted for this screen: 44px-tall segments on coarse pointers (the shared control
 * is 36px), labels that never clip or break mid-word at 320px, and a light-theme track (the shared
 * control sits on `bg-stage`, which stays dark in the light theme).
 */
export function Choice<T extends string | number>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <Segmented
      options={options}
      value={value}
      onChange={onChange}
      label={label}
      className={clsx(
        'max-w-full [&>button]:min-w-max [&>button]:whitespace-nowrap coarse:[&>button]:h-11',
        'light:bg-surface-2 light:[&>button[aria-checked=true]]:bg-canvas',
        className,
      )}
    />
  );
}

/** Small key–value line used in definition lists. */
export function Fact({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="min-w-0 text-[13px] leading-5 text-ink-2">{term}</dt>
      <dd className="tnum shrink-0 text-right text-[13px] font-medium leading-5">{children}</dd>
    </div>
  );
}

/** Inline result line under an action (replaces a toast for actions on this screen). */
export function InlineStatus({ tone = 'neutral', children }: { tone?: 'neutral' | 'success' | 'danger'; children: ReactNode }) {
  return (
    <p
      role={tone === 'danger' ? 'alert' : 'status'}
      className={clsx('mt-2 text-[13px] leading-5', tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-ink' : 'text-ink-2')}
    >
      {children}
    </p>
  );
}

/** "Details" disclosure for technical error text. */
export function Details({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="mt-1.5 text-[13px] leading-5 text-ink-2">
      <summary className="inline-flex min-h-8 cursor-pointer items-center underline underline-offset-2 hover:text-ink coarse:min-h-11">{summary}</summary>
      <div className="mt-1 break-words font-mono text-xs text-ink-3">{children}</div>
    </details>
  );
}
