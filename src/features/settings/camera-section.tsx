'use client';

import { useCapabilities } from '@/hooks/use-env';
import { useT } from '@/i18n';
import type { Settings } from '@/lib/types';
import { useSettingsStore } from '@/stores/settings';
import { Choice, Rows, SettingRow, SettingsSection, ToggleRow, UnavailableNote } from './parts';

export function CameraSection() {
  const t = useT();
  const s = t.settings.camera;
  const camera = useSettingsStore((state) => state.settings.camera);
  const update = useSettingsStore((state) => state.update);
  const caps = useCapabilities();
  const unavailable = caps && !caps.mediaDevices ? s.unsupported : null;
  const setCamera = (patch: Partial<Settings['camera']>) => update({ camera: { ...camera, ...patch } });

  return (
    <SettingsSection id="camera" title={s.title} description={s.body}>
      {unavailable ? <UnavailableNote>{unavailable}</UnavailableNote> : null}
      <Rows>
        <SettingRow
          label={s.facing}
          hint={s.facingHint}
          control={() => (
            <fieldset disabled={Boolean(unavailable)} className="min-w-0 disabled:opacity-40">
              <Choice<Settings['camera']['facing']>
                label={s.facing}
                value={camera.facing}
                onChange={(facing) => setCamera({ facing })}
                options={[
                  { value: 'user', label: s.front },
                  { value: 'environment', label: s.back },
                ]}
              />
            </fieldset>
          )}
        />
        <ToggleRow
          label={s.mirror}
          hint={s.mirrorHint}
          checked={camera.mirrorPreview}
          onChange={(mirrorPreview) => setCamera({ mirrorPreview })}
          unavailable={Boolean(unavailable)}
        />
        <ToggleRow
          label={s.recordAudio}
          hint={s.recordAudioHint}
          checked={camera.recordAudio}
          onChange={(recordAudio) => setCamera({ recordAudio })}
          unavailable={Boolean(unavailable)}
        />
      </Rows>
    </SettingsSection>
  );
}
