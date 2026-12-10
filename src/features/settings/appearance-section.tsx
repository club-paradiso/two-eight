'use client';

import { useMediaQuery, useMounted } from '@/hooks/use-env';
import { fmt, useT } from '@/i18n';
import type { Settings } from '@/lib/types';
import { resolveLanguage, useSettingsStore } from '@/stores/settings';
import { Choice, Rows, SettingRow, SettingsSection } from './parts';

export function AppearanceSection() {
  const t = useT();
  const s = t.settings.appearance;
  const settings = useSettingsStore((state) => state.settings);
  const update = useSettingsStore((state) => state.update);
  const mounted = useMounted();
  // Subscribing re-renders when the device preference flips while this screen is open.
  const prefersLight = useMediaQuery('(prefers-color-scheme: light)');
  const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  const deviceLanguage = mounted ? resolveLanguage('system') : null;
  const deviceTheme = mounted ? (prefersLight ? 'light' : 'dark') : null;

  return (
    <SettingsSection id="appearance" title={s.title}>
      <Rows>
        <SettingRow
          label={s.language}
          hint={
            settings.language === 'system' && deviceLanguage
              ? fmt(s.followingDevice, { name: deviceLanguage === 'ko' ? s.korean : s.english })
              : undefined
          }
          control={() => (
            <Choice<Settings['language']>
              label={s.language}
              value={settings.language}
              onChange={(language) => update({ language })}
              options={[
                { value: 'system', label: s.system },
                { value: 'ko', label: <span lang="ko">{s.korean}</span> },
                { value: 'en', label: <span lang="en">{s.english}</span> },
              ]}
            />
          )}
        />
        <SettingRow
          label={s.theme}
          hint={
            settings.theme === 'system' && deviceTheme ? fmt(s.followingDevice, { name: deviceTheme === 'light' ? s.light : s.dark }) : undefined
          }
          control={() => (
            <Choice<Settings['theme']>
              label={s.theme}
              value={settings.theme}
              onChange={(theme) => update({ theme })}
              options={[
                { value: 'system', label: s.system },
                { value: 'dark', label: s.dark },
                { value: 'light', label: s.light },
              ]}
            />
          )}
        />
        <SettingRow
          label={s.motion}
          hint={s.motionHint}
          note={settings.motion === 'system' && prefersReducedMotion ? s.motionDeviceReduces : undefined}
          control={() => (
            <Choice<Settings['motion']>
              label={s.motion}
              value={settings.motion}
              onChange={(motion) => update({ motion })}
              options={[
                { value: 'system', label: s.system },
                { value: 'reduce', label: s.reduce },
              ]}
            />
          )}
        />
      </Rows>
    </SettingsSection>
  );
}
