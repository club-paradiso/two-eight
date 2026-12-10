'use client';

import { Wordmark } from '@/components/shell/logo';
import { fmt, useT } from '@/i18n';
import packageJson from '../../../package.json';
import { SettingsSection } from './parts';

export function AboutSection() {
  const t = useT();
  const s = t.settings.about;
  return (
    <SettingsSection id="about" title={s.title}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-ink">
          <Wordmark />
        </span>
        <span className="tnum text-[13px] text-ink-2">{fmt(s.version, { version: packageJson.version })}</span>
      </div>
      <p className="mt-1 text-[13px] leading-5 text-ink-2">
        {t.brand.descriptor} {t.brand.slogan}
      </p>
      <h3 className="mt-6 text-sm font-medium leading-5">{s.licensesTitle}</h3>
      <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{s.licensesBody}</p>
      <dl className="mt-2 max-w-md divide-y divide-line border-y border-line">
        {s.parts.map((part) => (
          <div key={part.name} className="flex items-baseline justify-between gap-4 py-2 text-[13px] leading-5">
            <dt className="min-w-0">{part.name}</dt>
            <dd className="shrink-0 text-ink-2">{part.license}</dd>
          </div>
        ))}
      </dl>
    </SettingsSection>
  );
}
