'use client';

import { Popover as RadixPopover } from 'radix-ui';
import type { ReactNode } from 'react';

/** Small anchored panel for transport settings (speed list, loop options). */
export function Popover({
  trigger,
  children,
  label,
  align = 'center',
  side = 'top',
}: {
  trigger: ReactNode;
  children: ReactNode;
  label: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom';
}) {
  return (
    <RadixPopover.Root>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          aria-label={label}
          side={side}
          align={align}
          sideOffset={8}
          collisionPadding={8}
          className="z-[70] w-[min(20rem,calc(100vw-1rem))] rounded-lg border border-line bg-surface p-3 shadow-2xl outline-none animate-[te-fade-in_100ms_ease-out]"
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
