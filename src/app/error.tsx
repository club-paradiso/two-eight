'use client';

import { useEffect } from 'react';
import { Page } from '@/components/shell/app-shell';
import { Button, LinkButton } from '@/components/ui/button';
import { useT } from '@/i18n';

export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT();
  useEffect(() => {
    console.error('[two-eight] screen error', error);
  }, [error]);
  return (
    <Page title={t.shell.crashTitle}>
      <p className="max-w-[60ch] text-[15px] leading-7 text-ink-2">{t.shell.crashBody}</p>
      <details className="mt-4 max-w-[60ch] text-[13px] text-ink-3">
        <summary className="cursor-pointer">{t.common.details}</summary>
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-md border border-line bg-stage p-3 font-mono text-xs">{error.message}</pre>
      </details>
      <div className="mt-6 flex gap-2">
        <Button variant="primary" onClick={reset}>
          {t.common.retry}
        </Button>
        <LinkButton href="/" variant="ghost">
          {t.shell.goHome}
        </LinkButton>
      </div>
    </Page>
  );
}
