'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Page } from '@/components/shell/app-shell';
import { Field, Notice, Select } from '@/components/ui/controls';
import { getRecord } from '@/engines/storage/db';
import { useOnline } from '@/hooks/use-env';
import { useLiveQuery } from '@/hooks/use-live-query';
import { fmt, useT } from '@/i18n';
import { SOURCE_ROLES, type SourceRole } from '@/lib/types';
import { DeviceImport } from './device-import';
import { YouTubeImport } from './youtube-import';

function ImportBody() {
  const t = useT();
  const online = useOnline();
  const params = useSearchParams();
  const requestedProject = params.get('project') ?? undefined;
  const { data: project, loading } = useLiveQuery(
    () => (requestedProject ? getRecord('projects', requestedProject) : Promise.resolve(undefined)),
    [requestedProject],
    ['projects'],
  );
  const [role, setRole] = useState<SourceRole>('reference');
  const target = project && !project.deletedAt ? project : undefined;
  const missing = Boolean(requestedProject) && !loading && !target;

  return (
    <Page title={t.importing.title} eyebrow={target ? fmt(t.importing.addTo, { title: target.title }) : undefined} wide>
      {missing ? (
        <div className="mb-6">
          <Notice tone="warning">{t.importing.addToMissing}</Notice>
        </div>
      ) : null}
      {target ? (
        <div className="mb-8 max-w-xs">
          <Field label={t.importing.roleLabel}>
            {(id) => (
              <Select id={id} value={role} onChange={(event) => setRole(event.target.value as SourceRole)}>
                {SOURCE_ROLES.map((value) => (
                  <option key={value} value={value}>
                    {t.sourceRole[value]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      ) : null}
      {!online ? (
        <div className="mb-6">
          <Notice tone="info">{t.importing.offline}</Notice>
        </div>
      ) : null}
      <div className="grid gap-x-14 gap-y-12 lg:grid-cols-2">
        <DeviceImport projectId={target?.id} role={target ? role : 'reference'} />
        <YouTubeImport projectId={target?.id} role={target ? role : 'reference'} onRoleHint={target ? setRole : undefined} />
      </div>
    </Page>
  );
}

export function ImportScreen() {
  return (
    <Suspense fallback={null}>
      <ImportBody />
    </Suspense>
  );
}
