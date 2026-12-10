'use client';

import { Segmented } from '@/components/ui/controls';
import { useT } from '@/i18n';
import type { CompanionLayoutPreference } from './logic';

/** Where the second video sits next to the reference. Shared by the camera and compare bars. */
export function LayoutPicker<T extends string = CompanionLayoutPreference>({
  value,
  onChange,
  extra = [],
}: {
  value: CompanionLayoutPreference | T;
  onChange: (value: CompanionLayoutPreference | T) => void;
  /** Extra choices after the four layouts (Compare adds "Overlay"). */
  extra?: ReadonlyArray<{ value: T; label: string }>;
}) {
  const t = useT();
  const label = (text: string) => <span className="whitespace-nowrap">{text}</span>;
  return (
    <Segmented<CompanionLayoutPreference | T>
      label={t.studio.camera.layout}
      size="sm"
      value={value}
      onChange={onChange}
      // Size each choice to its label so nothing is clipped or broken mid-word on a phone.
      className="max-w-full overflow-x-auto *:flex-auto"
      options={[
        { value: 'auto', label: label(t.studio.camera.layoutAuto) },
        { value: 'side', label: label(t.studio.camera.layoutSide) },
        { value: 'stacked', label: label(t.studio.camera.layoutStacked) },
        { value: 'pip', label: label(t.studio.camera.layoutPip) },
        ...extra.map((option) => ({ value: option.value, label: label(option.label) })),
      ]}
    />
  );
}
