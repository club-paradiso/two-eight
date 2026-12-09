'use client';

import clsx from 'clsx';
import { X } from 'lucide-react';
import { AlertDialog, Dialog as RadixDialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { useT } from '@/i18n';
import { Button } from './button';

/**
 * Modal dialog and sheet, both built on Radix Dialog (focus trap, Escape, aria wiring).
 * A sheet docks to the bottom on phones and to the right edge on wide screens, so the
 * video stays visible while a tool panel is open.
 */

interface BaseProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}

function Header({ title, description }: { title: string; description?: string }) {
  const t = useT();
  return (
    <div className="flex items-start gap-3 border-b border-line px-4 py-3">
      <div className="min-w-0 flex-1">
        <RadixDialog.Title className="text-[15px] font-semibold leading-6">{title}</RadixDialog.Title>
        {description ? (
          <RadixDialog.Description className="mt-0.5 text-[13px] leading-5 text-ink-2">{description}</RadixDialog.Description>
        ) : (
          <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
        )}
      </div>
      <RadixDialog.Close
        aria-label={t.common.close}
        className="hit-44 -mr-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-surface-2 hover:text-ink"
      >
        <X className="size-4" />
      </RadixDialog.Close>
    </div>
  );
}

export function Modal({ open, onOpenChange, title, description, children, footer, wide }: BaseProps & { wide?: boolean }) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-[te-fade-in_120ms_ease-out]" />
        <RadixDialog.Content
          className={clsx(
            'fixed z-50 flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden border border-line bg-surface shadow-2xl',
            'left-1/2 top-1/2 w-[calc(100vw-1.5rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl',
            'animate-[te-fade-in_120ms_ease-out]',
            wide ? 'max-w-2xl' : 'max-w-md',
          )}
        >
          <Header title={title} description={description} />
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">{footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function Sheet({ open, onOpenChange, title, description, children, footer, modal = true }: BaseProps & { modal?: boolean }) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <RadixDialog.Portal>
        {modal ? <RadixDialog.Overlay className="fixed inset-0 z-40 bg-scrim animate-[te-fade-in_120ms_ease-out]" /> : null}
        <RadixDialog.Content
          onInteractOutside={modal ? undefined : (event) => event.preventDefault()}
          className={clsx(
            'fixed z-50 flex flex-col overflow-hidden border-line bg-surface shadow-2xl animate-[te-sheet-up_140ms_ease-out]',
            // phone: bottom sheet
            'inset-x-0 bottom-0 max-h-[78dvh] rounded-t-xl border-t pb-safe',
            // wide: right-hand panel
            'md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[380px] md:rounded-none md:border-l md:border-t-0',
          )}
        >
          <Header title={title} description={description} />
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">{footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface ConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
  destructive?: boolean;
}

/** Blocking confirmation for destructive actions (role="alertdialog"). */
export function Confirm({ open, onOpenChange, title, description, confirmLabel, onConfirm, destructive }: ConfirmProps) {
  const t = useT();
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[60] bg-scrim animate-[te-fade-in_120ms_ease-out]" />
        <AlertDialog.Content className="fixed left-1/2 top-1/2 z-[60] w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-line bg-surface p-5 shadow-2xl animate-[te-fade-in_120ms_ease-out]">
          <AlertDialog.Title className="text-[15px] font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm leading-6 text-ink-2">{description}</AlertDialog.Description>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="ghost">{t.common.cancel}</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button variant={destructive ? 'danger' : 'primary'} onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
