'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { forwardRef, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
type Size = 'sm' | 'md' | 'lg';

const base =
  'inline-flex items-center justify-center gap-2 select-none whitespace-nowrap font-medium rounded-md ' +
  'transition-[background-color,border-color,color,opacity,transform] duration-100 ease-out-quick ' +
  'disabled:opacity-40 disabled:pointer-events-none active:translate-y-px';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-95',
  secondary: 'bg-surface-2 text-ink hover:bg-line',
  outline: 'border border-line-strong text-ink hover:bg-surface-2',
  ghost: 'text-ink-2 hover:text-ink hover:bg-surface-2',
  danger: 'bg-danger-soft text-danger hover:brightness-110',
};

const sizes: Record<Size, string> = {
  sm: 'h-8 px-2.5 text-[13px] hit-44',
  md: 'h-10 px-3.5 text-sm coarse:h-11',
  lg: 'h-12 px-5 text-[15px]',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  block?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, block, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={clsx(base, variants[variant], sizes[size], block && 'w-full', className)}
      {...rest}
    >
      {icon ? <span className="shrink-0 [&>svg]:size-4">{icon}</span> : null}
      {children}
    </button>
  );
});

/** A navigation link that looks like a button (never nest a <button> inside an <a>). */
export function LinkButton({
  variant = 'secondary',
  size = 'md',
  icon,
  block,
  className,
  children,
  ...rest
}: ComponentProps<typeof Link> & { variant?: Variant; size?: Size; icon?: ReactNode; block?: boolean }) {
  return (
    <Link className={clsx(base, variants[variant], sizes[size], block && 'w-full', className)} {...rest}>
      {icon ? <span className="shrink-0 [&>svg]:size-4">{icon}</span> : null}
      {children}
    </Link>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required: icon-only buttons must have an accessible name. */
  label: string;
  variant?: Variant;
  size?: Size | 'xl';
  active?: boolean;
}

const iconSizes: Record<Size | 'xl', string> = {
  sm: 'size-8 [&>svg]:size-4',
  md: 'size-10 [&>svg]:size-[18px]',
  lg: 'size-12 [&>svg]:size-5',
  xl: 'size-16 [&>svg]:size-7',
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = 'ghost', size = 'md', active, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      aria-pressed={active === undefined ? undefined : active}
      className={clsx(
        base,
        'hit-44 shrink-0',
        variants[variant],
        iconSizes[size],
        active && variant !== 'primary' && 'bg-accent-soft !text-accent-text',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});
