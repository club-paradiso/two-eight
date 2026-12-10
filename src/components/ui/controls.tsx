'use client';

import clsx from 'clsx';
import { Check } from 'lucide-react';
import { DropdownMenu, Slider as RadixSlider, Switch as RadixSwitch } from 'radix-ui';
import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

/* ------------------------------------------------------------------ */
/* Slider                                                              */
/* ------------------------------------------------------------------ */

export interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  label: string;
  /** Text read by screen readers instead of the raw number (e.g. "0.75×"). */
  valueText?: string;
  disabled?: boolean;
  className?: string;
}

export function Slider({ value, min, max, step = 1, onChange, onCommit, label, valueText, disabled, className }: SliderProps) {
  return (
    <RadixSlider.Root
      className={clsx('relative flex h-11 w-full touch-none select-none items-center', disabled && 'opacity-40', className)}
      value={[value]}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={(values) => onChange(values[0] ?? value)}
      onValueCommit={(values) => onCommit?.(values[0] ?? value)}
    >
      <RadixSlider.Track className="relative h-1 grow rounded-full bg-line">
        <RadixSlider.Range className="absolute h-full rounded-full bg-ink" />
      </RadixSlider.Track>
      <RadixSlider.Thumb
        aria-label={label}
        aria-valuetext={valueText}
        className="block size-5 rounded-full border-2 border-canvas bg-ink shadow outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      />
    </RadixSlider.Root>
  );
}

/* ------------------------------------------------------------------ */
/* Switch row                                                          */
/* ------------------------------------------------------------------ */

export interface SwitchRowProps {
  label: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

export function SwitchRow({ label, description, checked, onChange, disabled }: SwitchRowProps) {
  const id = useId();
  return (
    <div className={clsx('flex items-start gap-3 py-2.5', disabled && 'opacity-50')}>
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-sm font-medium leading-5">
          {label}
        </label>
        {description ? <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{description}</p> : null}
      </div>
      <RadixSwitch.Root
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="hit-44 relative mt-0.5 h-6 w-10 shrink-0 rounded-full bg-line-strong outline-none transition-colors data-[state=checked]:bg-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        <RadixSwitch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-canvas transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-accent-ink" />
      </RadixSwitch.Root>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Segmented control (single choice)                                   */
/* ------------------------------------------------------------------ */

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: ReactNode;
  /** Accessible name when `label` is an icon. */
  title?: string;
  disabled?: boolean;
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
  size = 'md',
  className,
}: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={clsx('inline-flex rounded-md bg-surface p-0.5 ring-1 ring-line', className)}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={option.title}
            title={option.title}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={clsx(
              'tnum min-w-0 flex-1 rounded-sm px-2 py-1 font-medium leading-tight transition-colors disabled:opacity-35',
              size === 'sm' ? 'min-h-7 text-xs coarse:min-h-10' : 'min-h-9 text-[13px] coarse:min-h-11',
              // Selection is shown by an inverted fill plus aria-checked, never by colour alone.
              selected ? 'bg-ink text-canvas' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Fields                                                              */
/* ------------------------------------------------------------------ */

const inputBase =
  'w-full rounded-md border border-line bg-stage/60 px-3 text-sm text-ink placeholder:text-ink-3 ' +
  'outline-none transition-colors focus:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-0 light:bg-canvas';

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[13px] font-medium text-ink-2">
        {label}
      </label>
      {children(id)}
      {error ? (
        <p role="alert" className="text-[13px] leading-5 text-danger">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[13px] leading-5 text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={clsx(inputBase, 'h-10 coarse:h-11', className)} {...rest} />;
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={clsx(inputBase, 'min-h-24 resize-y py-2 leading-6', className)} {...rest} />;
}

/* The chevron is an inline background so it needs no wrapper element (callers size the <select> itself). */
const SELECT_CHEVRON =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23a4a79f' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='m6 9 6 6 6-6'/></svg>\")";

/** Native select: best keyboard, screen-reader and mobile picker behaviour for free. */
export function Select({ className, children, style, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={clsx(inputBase, 'h-10 appearance-none bg-[length:16px] bg-[right_0.6rem_center] bg-no-repeat pr-8 coarse:h-11', className)}
      style={{ backgroundImage: SELECT_CHEVRON, ...style }}
      {...rest}
    >
      {children}
    </select>
  );
}

/* ------------------------------------------------------------------ */
/* Menu                                                                */
/* ------------------------------------------------------------------ */

export interface MenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
}

export function Menu({ trigger, items, align = 'end' }: { trigger: ReactNode; items: MenuItem[]; align?: 'start' | 'end' }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className="z-[70] min-w-44 rounded-lg border border-line bg-surface p-1 shadow-2xl animate-[te-fade-in_100ms_ease-out]"
        >
          {items.map((item) => (
            <div key={item.key}>
              {item.separatorBefore ? <DropdownMenu.Separator className="my-1 h-px bg-line" /> : null}
              <DropdownMenu.Item
                disabled={item.disabled}
                onSelect={item.onSelect}
                className={clsx(
                  'flex min-h-10 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 text-sm outline-none',
                  'data-[disabled]:opacity-40 data-[highlighted]:bg-surface-2',
                  item.danger ? 'text-danger' : 'text-ink',
                )}
              >
                {item.icon ? <span className="text-ink-2 [&>svg]:size-4">{item.icon}</span> : null}
                <span className="flex-1">{item.label}</span>
                {item.checked ? <Check className="size-4 text-accent-text" /> : null}
              </DropdownMenu.Item>
            </div>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/* ------------------------------------------------------------------ */
/* Small display pieces                                                */
/* ------------------------------------------------------------------ */

export function Tag({ children, tone = 'neutral', className }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'warning' | 'danger' | 'success'; className?: string }) {
  const tones = {
    neutral: 'border-line text-ink-2',
    accent: 'border-transparent bg-accent-soft text-accent-text',
    warning: 'border-transparent bg-warning/15 text-warning',
    danger: 'border-transparent bg-danger-soft text-danger',
    success: 'border-transparent bg-success/15 text-success',
  } as const;
  return (
    <span className={clsx('inline-flex h-5 items-center gap-1 rounded-sm border px-1.5 text-[11px] font-medium leading-none', tones[tone], className)}>
      {children}
    </span>
  );
}

export function ProgressBar({ ratio, label, className }: { ratio: number; label: string; className?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={clsx('h-1 w-full overflow-hidden rounded-full bg-line', className)}
    >
      <div className="h-full bg-accent transition-[width] duration-200" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SectionHeading({ eyebrow, title, action }: { eyebrow?: string; title: string; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow ? <p className="eyebrow mb-1">{eyebrow}</p> : null}
        <h2 className="text-lg font-semibold leading-6">{title}</h2>
      </div>
      {action}
    </div>
  );
}

/** An inline notice. `tone` is always paired with an icon and text, never colour alone. */
export function Notice({ tone = 'info', icon, title, children, action }: { tone?: 'info' | 'warning' | 'danger' | 'success'; icon?: ReactNode; title?: string; children?: ReactNode; action?: ReactNode }) {
  const tones = {
    info: 'border-line text-ink',
    warning: 'border-warning/40 text-ink',
    danger: 'border-danger/50 text-ink',
    success: 'border-success/40 text-ink',
  } as const;
  const iconTone = { info: 'text-ink-2', warning: 'text-warning', danger: 'text-danger', success: 'text-success' } as const;
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={clsx('flex gap-3 rounded-lg border bg-surface px-3 py-2.5', tones[tone])}>
      {icon ? <span className={clsx('mt-0.5 shrink-0 [&>svg]:size-4', iconTone[tone])}>{icon}</span> : null}
      <div className="min-w-0 flex-1 text-[13px] leading-5">
        {title ? <p className="font-medium text-ink">{title}</p> : null}
        {children ? <div className="text-ink-2">{children}</div> : null}
      </div>
      {action ? <div className="shrink-0 self-center">{action}</div> : null}
    </div>
  );
}
