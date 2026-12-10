'use client';

import { Tag } from '@/components/ui/controls';
import { fmt, useT } from '@/i18n';
import { SettingsSection } from './parts';

/**
 * Cloud sync status. Deliberately self-contained: it only reads the two public env values
 * (inlined at build time) and does not import the sync engine. When sync is configured,
 * `data-sync-slot` marks where the sign-in / sync controls are to be wired.
 */

const SETUP_DOC = 'docs/SUPABASE_SETUP.md';

function configuredHost(): string | null {
  // Written out literally: Next.js inlines `process.env.NEXT_PUBLIC_*` only for static member access.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function CloudSyncSection() {
  const t = useT();
  const s = t.settings.sync;
  const host = configuredHost();
  const [before = '', after = ''] = s.setupPointer.split('{doc}');

  return (
    <SettingsSection id="sync" title={s.title} aside={<Tag>{s.optional}</Tag>}>
      {host === null ? (
        <div className="max-w-[62ch] space-y-1.5 text-[13px] leading-5 text-ink-2">
          <p className="text-sm text-ink">{s.notConfigured}</p>
          <p>
            {before}
            <code className="font-mono text-xs text-ink">{SETUP_DOC}</code>
            {after}
          </p>
        </div>
      ) : (
        <div className="max-w-[62ch] space-y-1.5 text-[13px] leading-5 text-ink-2">
          <p className="text-sm text-ink">{fmt(s.configured, { host })}</p>
          <div data-sync-slot className="border-y border-line py-3">
            <p>{s.notConnected}</p>
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
