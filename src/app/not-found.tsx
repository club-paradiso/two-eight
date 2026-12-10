'use client';

import { Page } from '@/components/shell/app-shell';
import { LinkButton } from '@/components/ui/button';
import { useT } from '@/i18n';

export default function NotFound() {
  const t = useT();
  return (
    <Page title={t.shell.notFoundTitle}>
      <p className="text-[15px] text-ink-2">{t.shell.notFoundBody}</p>
      <div className="mt-6">
        <LinkButton href="/" variant="secondary">
          {t.shell.goHome}
        </LinkButton>
      </div>
    </Page>
  );
}
