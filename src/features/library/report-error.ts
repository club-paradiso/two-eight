'use client';

import { toast } from '@/components/ui/toast';
import { isQuotaError } from '@/engines/storage/db';
import { getT } from '@/i18n';

/** Shows a storage failure in plain language and keeps the technical detail in the console for debugging. */
export function reportError(error: unknown, message: string): void {
  console.error(error);
  toast.error(isQuotaError(error) ? getT().library.errors.quota : message);
}
