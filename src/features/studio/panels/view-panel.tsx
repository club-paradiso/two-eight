'use client';

import { RotateCcw, RotateCw } from 'lucide-react';
import { Button, IconButton } from '@/components/ui/button';
import { Notice, Segmented, Slider, SwitchRow } from '@/components/ui/controls';
import { fmt, useT } from '@/i18n';
import { DEFAULT_VIEW, type ViewState } from '@/lib/types';
import { useSettingsStore } from '@/stores/settings';
import { useStudio } from '../studio-context';
import { isWakeLockSupported } from '../use-device';

export function ViewPanel() {
  const { view, setView, canTransform } = useStudio();
  const t = useT();
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const rotate = (delta: 90 | -90) => setView({ rotation: (((view.rotation + delta) % 360) + 360) % 360 as ViewState['rotation'] });

  return (
    <div className="space-y-4" data-testid="view-panel">
      {!canTransform ? (
        <Notice tone="info">{t.studio.view.youtube}</Notice>
      ) : (
        <>
          <SwitchRow label={t.studio.view.mirror} description={t.studio.view.mirrorHint} checked={view.mirror} onChange={(mirror) => setView({ mirror })} />
          <div className="px-1">
            <p className="text-[13px] font-medium">{t.studio.view.zoom}</p>
            <Slider
              label={t.studio.view.zoom}
              min={100}
              max={400}
              step={10}
              value={Math.round(view.zoom * 100)}
              valueText={fmt(t.studio.view.zoomValue, { n: (view.zoom).toFixed(1) })}
              onChange={(value) => {
                const zoom = value / 100;
                setView(zoom <= 1 ? { zoom: 1, panX: 0, panY: 0 } : { zoom });
              }}
            />
            <p className="mt-1 text-xs text-ink-3">{t.studio.view.panHint}</p>
          </div>
          <div className="flex items-center justify-between gap-2 px-1">
            <p className="text-[13px] font-medium">
              {t.studio.view.rotate} <span className="tnum text-ink-3">{fmt(t.studio.view.rotateValue, { n: view.rotation })}</span>
            </p>
            <div className="flex gap-1">
              <IconButton label={`${t.studio.view.rotate} −90°`} onClick={() => rotate(-90)}>
                <RotateCcw />
              </IconButton>
              <IconButton label={`${t.studio.view.rotate} +90°`} onClick={() => rotate(90)}>
                <RotateCw />
              </IconButton>
            </div>
          </div>
          <div className="px-1">
            <p className="mb-1.5 text-[13px] font-medium">{t.studio.view.fit}</p>
            <Segmented
              label={t.studio.view.fit}
              className="w-full"
              value={view.fit}
              options={[
                { value: 'fit', label: t.studio.view.fitFit },
                { value: 'fill', label: t.studio.view.fitFill },
              ]}
              onChange={(fit) => setView({ fit })}
            />
          </div>
          <Button variant="ghost" size="sm" onClick={() => setView(DEFAULT_VIEW)}>
            {t.studio.view.reset}
          </Button>
        </>
      )}
      <div className="border-t border-line pt-3">
        {isWakeLockSupported() ? (
          <SwitchRow label={t.studio.view.keepAwake} checked={settings.keepAwake} onChange={(keepAwake) => update({ keepAwake })} />
        ) : (
          <p className="text-xs text-ink-3">{t.studio.view.keepAwakeUnsupported}</p>
        )}
      </div>
    </div>
  );
}
