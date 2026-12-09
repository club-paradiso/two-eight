'use client';

import clsx from 'clsx';
import { Check, Info, TriangleAlert, X } from 'lucide-react';
import { create } from 'zustand';
import { useT } from '@/i18n';

export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  /** 0..1 shows a determinate bar (e.g. saving a large video). */
  progress?: number;
  action?: { label: string; onClick: () => void };
  sticky?: boolean;
}

interface ToastStore {
  items: ToastItem[];
  push(item: Omit<ToastItem, 'id'> & { id?: number }): number;
  update(id: number, patch: Partial<ToastItem>): void;
  dismiss(id: number): void;
}

let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function schedule(id: number, sticky: boolean | undefined, tone: ToastTone, dismiss: (id: number) => void) {
  const existing = timers.get(id);
  if (existing) clearTimeout(existing);
  if (sticky) return;
  timers.set(
    id,
    setTimeout(() => dismiss(id), tone === 'danger' || tone === 'warning' ? 8000 : 4000),
  );
}

export const useToastStore = create<ToastStore>((set, get) => ({
  items: [],
  push(item) {
    const id = item.id ?? nextId++;
    const full: ToastItem = { ...item, id };
    set((state) => ({ items: [...state.items.filter((t) => t.id !== id), full].slice(-4) }));
    schedule(id, full.sticky, full.tone, get().dismiss);
    return id;
  },
  update(id, patch) {
    set((state) => ({ items: state.items.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
    const item = get().items.find((t) => t.id === id);
    if (item) schedule(id, item.sticky, item.tone, get().dismiss);
  },
  dismiss(id) {
    const timer = timers.get(id);
    if (timer) clearTimeout(timer);
    timers.delete(id);
    set((state) => ({ items: state.items.filter((t) => t.id !== id) }));
  },
}));

/** Imperative helpers usable from engines' callers and event handlers. */
export const toast = {
  info: (message: string, extra: Partial<ToastItem> = {}) => useToastStore.getState().push({ tone: 'info', message, ...extra }),
  success: (message: string, extra: Partial<ToastItem> = {}) => useToastStore.getState().push({ tone: 'success', message, ...extra }),
  warning: (message: string, extra: Partial<ToastItem> = {}) => useToastStore.getState().push({ tone: 'warning', message, ...extra }),
  error: (message: string, extra: Partial<ToastItem> = {}) => useToastStore.getState().push({ tone: 'danger', message, ...extra }),
  update: (id: number, patch: Partial<ToastItem>) => useToastStore.getState().update(id, patch),
  dismiss: (id: number) => useToastStore.getState().dismiss(id),
};

const icons = {
  info: <Info />,
  success: <Check />,
  warning: <TriangleAlert />,
  danger: <TriangleAlert />,
} as const;

const iconTone = { info: 'text-ink-2', success: 'text-success', warning: 'text-warning', danger: 'text-danger' } as const;

export function Toaster() {
  const items = useToastStore((state) => state.items);
  const dismiss = useToastStore((state) => state.dismiss);
  const t = useT();
  return (
    <div
      aria-live="polite"
      aria-relevant="additions text"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] z-[80] flex flex-col items-center gap-2 px-3 lg:bottom-6"
    >
      {items.map((item) => (
        <div
          key={item.id}
          role={item.tone === 'danger' ? 'alert' : 'status'}
          className="pointer-events-auto w-full max-w-sm overflow-hidden rounded-lg border border-line bg-surface shadow-2xl animate-[te-sheet-up_140ms_ease-out]"
        >
          <div className="flex items-start gap-2.5 px-3 py-2.5">
            <span className={clsx('mt-0.5 shrink-0 [&>svg]:size-4', iconTone[item.tone])}>{icons[item.tone]}</span>
            <p className="min-w-0 flex-1 text-[13px] leading-5">{item.message}</p>
            {item.action ? (
              <button
                type="button"
                className="shrink-0 rounded-sm px-1.5 text-[13px] font-semibold text-accent-text hover:underline"
                onClick={() => {
                  item.action?.onClick();
                  dismiss(item.id);
                }}
              >
                {item.action.label}
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t.common.dismiss}
              className="hit-44 -mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:text-ink"
              onClick={() => dismiss(item.id)}
            >
              <X className="size-3.5" />
            </button>
          </div>
          {item.progress !== undefined ? (
            <div className="h-0.5 bg-line">
              <div className="h-full bg-accent transition-[width] duration-200" style={{ width: `${Math.round(item.progress * 100)}%` }} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
