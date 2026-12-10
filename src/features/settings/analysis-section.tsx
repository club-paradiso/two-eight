'use client';

import clsx from 'clsx';
import { POSE_BUDGETS, canRunPose, resolveProfile, type Capabilities } from '@/engines/capabilities';
import { useCapabilities } from '@/hooks/use-env';
import { fmt, useT } from '@/i18n';
import type { PerformanceProfile, Settings } from '@/lib/types';
import { useSettingsStore } from '@/stores/settings';
import { Notice } from '@/components/ui/controls';
import { autoProfileReason } from './device-support';
import { Choice, Fact, Rows, SettingRow, SettingsSection } from './parts';

const LEVELS: PerformanceProfile[] = ['lite', 'balanced', 'advanced'];

function CapabilityFacts({ caps }: { caps: Capabilities }) {
  const t = useT();
  const s = t.settings.analysis;
  const yesNo = (value: boolean) => (value ? s.yes : s.no);
  return (
    <div className="mt-6">
      <h3 className="text-sm font-medium leading-5">{s.capsTitle}</h3>
      <dl className="mt-2 divide-y divide-line border-y border-line">
        <Fact term={s.wasm}>{yesNo(caps.wasm)}</Fact>
        <Fact term={s.webgl2}>{yesNo(caps.webgl2)}</Fact>
        <Fact term={s.workers}>{yesNo(caps.moduleWorker)}</Fact>
        <Fact term={s.offscreen}>{yesNo(caps.offscreenCanvas)}</Fact>
        <Fact term={s.threads}>{caps.hardwareConcurrency !== null ? caps.hardwareConcurrency : <span className="font-normal text-ink-2">{s.notReported}</span>}</Fact>
        <Fact term={s.memory}>
          {caps.deviceMemoryGb !== null ? fmt(s.memoryValue, { n: caps.deviceMemoryGb }) : <span className="font-normal text-ink-2">{s.notReported}</span>}
        </Fact>
      </dl>
    </div>
  );
}

export function AnalysisSection() {
  const t = useT();
  const s = t.settings.analysis;
  const profile = useSettingsStore((state) => state.settings.profile);
  const update = useSettingsStore((state) => state.update);
  const caps = useCapabilities();
  const autoProfile = caps ? resolveProfile('auto', caps) : null;
  const effective: PerformanceProfile | null = profile === 'auto' ? autoProfile : profile;
  const levelName = (level: PerformanceProfile) => s[level];

  return (
    <SettingsSection id="analysis" title={s.title} description={s.body}>
      {caps && !canRunPose(caps) ? (
        <div className="mb-4">
          <Notice tone="warning" title={t.common.unavailable}>
            {s.poseUnavailable}
          </Notice>
        </div>
      ) : null}
      <Rows>
        <SettingRow
          label={s.profile}
          hint={effective ? s.profileHint[effective] : undefined}
          note={
            profile === 'auto' && caps && autoProfile ? (
              <>
                <span className="font-medium text-ink">{fmt(s.autoResolves, { profile: levelName(autoProfile) })}</span>
                <span className="block">{s.autoReason[autoProfileReason(caps)]}</span>
              </>
            ) : undefined
          }
          stack
          control={() => (
            <Choice<Settings['profile']>
              label={s.profile}
              value={profile}
              onChange={(next) => update({ profile: next })}
              options={[
                { value: 'auto', label: s.auto },
                { value: 'lite', label: s.lite },
                { value: 'balanced', label: s.balanced },
                { value: 'advanced', label: s.advanced },
              ]}
              className="w-full sm:w-auto"
            />
          )}
        />
      </Rows>

      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-[18rem] border-collapse text-left text-[13px] leading-5">
          <caption className="mb-2 text-left text-sm font-medium leading-5 text-ink">{s.compareCaption}</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="py-2 pr-3 font-normal text-ink-2">
                <span className="sr-only">{s.level}</span>
              </th>
              {LEVELS.map((level) => (
                <th
                  key={level}
                  scope="col"
                  aria-current={level === effective ? 'true' : undefined}
                  className={clsx('whitespace-nowrap px-1.5 py-2 text-right font-medium sm:px-2', level === effective ? 'text-ink underline decoration-accent-text decoration-2 underline-offset-[6px]' : 'text-ink-2')}
                >
                  {levelName(level)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="tnum">
            <tr className="border-b border-line">
              <th scope="row" className="py-2 pr-3 font-normal text-ink-2">
                {s.model}
              </th>
              {LEVELS.map((level) => (
                <td key={level} className="whitespace-nowrap px-1.5 py-2 text-right sm:px-2">
                  {POSE_BUDGETS[level].model === 'full' ? s.modelFull : s.modelLite}
                </td>
              ))}
            </tr>
            <tr className="border-b border-line">
              <th scope="row" className="py-2 pr-3 font-normal text-ink-2">
                {s.liveRate}
              </th>
              {LEVELS.map((level) => (
                <td key={level} className="whitespace-nowrap px-1.5 py-2 text-right sm:px-2">
                  {fmt(s.perSecond, { n: POSE_BUDGETS[level].liveFps })}
                </td>
              ))}
            </tr>
            <tr className="border-b border-line">
              <th scope="row" className="py-2 pr-3 font-normal text-ink-2">
                {s.analysisRate}
              </th>
              {LEVELS.map((level) => (
                <td key={level} className="whitespace-nowrap px-1.5 py-2 text-right sm:px-2">
                  {fmt(s.perSecond, { n: POSE_BUDGETS[level].analysisFps })}
                </td>
              ))}
            </tr>
            <tr className="border-b border-line">
              <th scope="row" className="py-2 pr-3 font-normal text-ink-2">
                {s.inputSize}
              </th>
              {LEVELS.map((level) => (
                <td key={level} className="whitespace-nowrap px-1.5 py-2 text-right sm:px-2">
                  {fmt(s.pixels, { n: POSE_BUDGETS[level].inputEdge })}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
        <p className="mt-2 text-xs leading-5 text-ink-3">{s.rateNote}</p>
      </div>

      {caps ? <CapabilityFacts caps={caps} /> : null}
    </SettingsSection>
  );
}
