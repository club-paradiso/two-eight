'use client';

import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '@/components/ui/button';
import { fmt, useLang, useT } from '@/i18n';
import { formatDuration } from '@/lib/format';
import { useSettingsStore } from '@/stores/settings';
import { GOAL_LIMITS, GOAL_PRESETS, parseGoalInput, stepGoal, weeklyFromDaily, type GoalKind } from './goals';
import { Choice, Rows, SettingRow, SettingsSection } from './parts';

/** `label` is the goal's name as used inside a sentence ("daily goal"), for accessible names. */
function GoalControl({ kind, label, value, onChange }: { kind: GoalKind; label: string; value: number; onChange: (minutes: number) => void }) {
  const t = useT();
  const lang = useLang();
  const s = t.settings.goals;
  const limits = GOAL_LIMITS[kind];
  // Text being typed; null = show the stored value.
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);

  const commit = () => {
    if (draft === null) return;
    const parsed = parseGoalInput(kind, draft);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(null);
    if (parsed !== value) onChange(parsed);
  };

  const presetOptions = GOAL_PRESETS[kind].map((minutes) => ({
    value: minutes,
    label: minutes === 0 ? s.noGoal : formatDuration(minutes * 60, lang),
  }));

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <IconButton
          label={fmt(s.decrease, { label })}
          variant="outline"
          disabled={value <= limits.min}
          onClick={() => {
            setDraft(null);
            setInvalid(false);
            onChange(stepGoal(kind, value, -1));
          }}
        >
          <Minus />
        </IconButton>
        <div className="relative">
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label={fmt(s.minutesField, { label })}
            aria-invalid={invalid || undefined}
            value={draft ?? String(value)}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commit();
              } else if (event.key === 'Escape') {
                setDraft(null);
                setInvalid(false);
              } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                setDraft(null);
                onChange(stepGoal(kind, value, event.key === 'ArrowUp' ? 1 : -1));
              }
            }}
            className="tnum h-10 w-[5.5rem] rounded-md border border-line bg-stage/60 pl-3 pr-9 text-right text-sm font-medium text-ink outline-none transition-colors focus:border-line-strong aria-[invalid]:border-danger light:bg-canvas coarse:h-11"
          />
          <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[13px] text-ink-3">
            {s.minutes}
          </span>
        </div>
        <IconButton
          label={fmt(s.increase, { label })}
          variant="outline"
          disabled={value >= limits.max}
          onClick={() => {
            setDraft(null);
            setInvalid(false);
            onChange(stepGoal(kind, value, 1));
          }}
        >
          <Plus />
        </IconButton>
        <span className="tnum min-w-0 truncate pl-1 text-[13px] text-ink-2" aria-live="polite">
          {value === 0 ? s.noGoal : value >= 60 ? formatDuration(value * 60, lang) : null}
        </span>
      </div>
      {invalid ? (
        <p role="alert" className="text-[13px] leading-5 text-danger">
          {fmt(s.invalid, { max: limits.max })}
        </p>
      ) : null}
      <Choice<number>
        label={fmt(s.presets, { label })}
        value={value}
        onChange={(minutes) => {
          setDraft(null);
          setInvalid(false);
          onChange(minutes);
        }}
        options={presetOptions}
        className="w-full sm:w-auto"
      />
    </div>
  );
}

export function GoalsSection() {
  const t = useT();
  const lang = useLang();
  const s = t.settings.goals;
  const daily = useSettingsStore((state) => state.settings.dailyGoalMin);
  const weekly = useSettingsStore((state) => state.settings.weeklyGoalMin);
  const update = useSettingsStore((state) => state.update);
  const dailyWeek = weeklyFromDaily(daily);

  return (
    <SettingsSection id="goals" title={s.title} description={s.body}>
      <Rows>
        <SettingRow
          label={s.daily}
          stack
          control={() => <GoalControl kind="daily" label={s.dailyName} value={daily} onChange={(dailyGoalMin) => update({ dailyGoalMin })} />}
        />
        <SettingRow
          label={s.weekly}
          stack
          hint={dailyWeek > 0 ? fmt(s.dailyAddsUp, { total: formatDuration(dailyWeek * 60, lang) }) : undefined}
          control={() => <GoalControl kind="weekly" label={s.weeklyName} value={weekly} onChange={(weeklyGoalMin) => update({ weeklyGoalMin })} />}
        />
      </Rows>
    </SettingsSection>
  );
}
