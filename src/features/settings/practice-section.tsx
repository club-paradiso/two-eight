'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, Slider } from '@/components/ui/controls';
import { Metronome, speakCount } from '@/engines/playback/metronome';
import { useCapabilities, useMounted } from '@/hooks/use-env';
import { fmt, useLang, useT } from '@/i18n';
import { formatPercent, formatRate } from '@/lib/format';
import type { Settings } from '@/lib/types';
import { useSettingsStore } from '@/stores/settings';
import { detectPreservePitch } from './device-support';
import { Choice, InlineStatus, Rows, SettingRow, SettingsSection, ToggleRow } from './parts';
import { RATE_OPTIONS, REST_OPTIONS, withCurrent } from './text';

const TEST_BEAT_SEC = 0.5;

/** Four clicks at the chosen volume, through the same engine the studio uses. */
function useTestClicks(volume: number) {
  const metronome = useRef<Metronome | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    metronome.current?.setVolume(volume);
  }, [volume]);

  useEffect(
    () => () => {
      abort.current?.abort();
      void metronome.current?.close();
    },
    [],
  );

  const play = async () => {
    metronome.current ??= new Metronome();
    const engine = metronome.current;
    engine.setVolume(volume);
    const unlocked = await engine.unlock();
    setFailed(!unlocked);
    if (!unlocked) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setPlaying(true);
    try {
      await engine.countIn({ beats: 4, beatSec: TEST_BEAT_SEC }, () => undefined, controller.signal);
    } catch {
      /* cancelled by a newer test or by leaving the screen */
    } finally {
      if (abort.current === controller) setPlaying(false);
    }
  };

  return { play, failed, playing };
}

export function PracticeSection() {
  const t = useT();
  const lang = useLang();
  const s = t.settings.practice;
  const settings = useSettingsStore((state) => state.settings);
  const update = useSettingsStore((state) => state.update);
  const caps = useCapabilities();
  const mounted = useMounted();

  // Volume follows the thumb locally and is stored once the drag ends.
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const volume = volumeDraft ?? settings.metronomeVolume;
  const test = useTestClicks(volume);

  // Capabilities are unknown until mount; treat unknown as available so nothing flashes disabled.
  const noAudio = caps && !caps.webAudio ? s.metronomeUnsupported : null;
  const noSpeech = caps && !caps.speechSynthesis ? s.spokenCountUnsupported : null;
  const noWakeLock = caps && !caps.wakeLock ? s.keepAwakeUnsupported : null;
  const noPitch = mounted && !detectPreservePitch() ? s.preservePitchUnsupported : null;

  const rates = withCurrent(RATE_OPTIONS, settings.defaultRate);
  const rests = withCurrent(REST_OPTIONS, settings.restBetweenLoopsSec);

  return (
    <SettingsSection id="practice" title={s.title} description={s.body}>
      <Rows>
        <SettingRow
          label={s.rate}
          hint={s.rateHint}
          control={({ controlId }) => (
            <Select
              id={controlId}
              value={String(settings.defaultRate)}
              onChange={(event) => update({ defaultRate: Number(event.target.value) })}
              className="tnum w-full sm:w-32 coarse:h-11"
            >
              {rates.map((rate) => (
                <option key={rate} value={String(rate)}>
                  {formatRate(rate)}
                </option>
              ))}
            </Select>
          )}
        />
        <ToggleRow
          label={s.preservePitch}
          hint={s.preservePitchHint}
          checked={settings.preservePitch}
          onChange={(preservePitch) => update({ preservePitch })}
          unavailable={noPitch}
        />
        <SettingRow
          label={s.countIn}
          hint={s.countInHint}
          control={() => (
            <Choice<Settings['countInBeats']>
              label={s.countIn}
              value={settings.countInBeats}
              onChange={(countInBeats) => update({ countInBeats })}
              options={[
                { value: 0, label: s.countInOff },
                { value: 4, label: fmt(s.countInBeats, { n: 4 }) },
                { value: 8, label: fmt(s.countInBeats, { n: 8 }) },
              ]}
            />
          )}
        />
        <ToggleRow
          label={s.metronome}
          hint={s.metronomeHint}
          checked={settings.metronome}
          onChange={(metronome) => update({ metronome })}
          unavailable={noAudio}
        />
        <SettingRow
          label={s.volume}
          hint={s.volumeHint}
          note={noAudio}
          stack
          control={() => (
            <div className="flex max-w-lg flex-wrap items-center gap-x-4 gap-y-2">
              <div className="flex min-w-[12rem] flex-1 items-center gap-3">
                <Slider
                  label={s.volume}
                  min={0}
                  max={1}
                  step={0.05}
                  value={volume}
                  disabled={Boolean(noAudio)}
                  valueText={formatPercent(volume, lang)}
                  onChange={setVolumeDraft}
                  onCommit={(metronomeVolume) => {
                    setVolumeDraft(null);
                    update({ metronomeVolume });
                  }}
                  className="min-w-0 flex-1"
                />
                <span className="tnum w-10 shrink-0 text-right text-[13px] text-ink-2">{formatPercent(volume, lang)}</span>
              </div>
              <Button size="sm" variant="outline" className="coarse:h-11" disabled={Boolean(noAudio) || test.playing} onClick={() => void test.play()}>
                {s.testClick}
              </Button>
              {test.failed ? (
                <div className="w-full">
                  <InlineStatus tone="danger">{s.testClickFailed}</InlineStatus>
                </div>
              ) : null}
            </div>
          )}
        />
        <ToggleRow
          label={s.spokenCount}
          hint={s.spokenCountHint}
          checked={settings.spokenCount}
          onChange={(spokenCount) => update({ spokenCount })}
          unavailable={noSpeech}
        >
          {noSpeech ? null : (
            <div className="pb-3">
              <Button
                size="sm"
                variant="outline"
                className="coarse:h-11"
                onClick={() => {
                  [5, 6, 7, 8].forEach((count, i) => window.setTimeout(() => speakCount(count, lang, 0.6), i * 600));
                }}
              >
                {s.hearIt}
              </Button>
            </div>
          )}
        </ToggleRow>
        <SettingRow
          label={s.rest}
          hint={s.restHint}
          control={({ controlId }) => (
            <Select
              id={controlId}
              value={String(settings.restBetweenLoopsSec)}
              onChange={(event) => update({ restBetweenLoopsSec: Number(event.target.value) })}
              className="tnum w-full sm:w-32 coarse:h-11"
            >
              {rests.map((sec) => (
                <option key={sec} value={String(sec)}>
                  {sec === 0 ? s.restNone : fmt(s.restSeconds, { n: sec })}
                </option>
              ))}
            </Select>
          )}
        />
        <ToggleRow
          label={s.keepAwake}
          hint={s.keepAwakeHint}
          checked={settings.keepAwake}
          onChange={(keepAwake) => update({ keepAwake })}
          unavailable={noWakeLock}
        />
      </Rows>
    </SettingsSection>
  );
}
