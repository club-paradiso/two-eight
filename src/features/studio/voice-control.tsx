'use client';

import { Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { IconButton } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { voicePhrases } from '@/engines/voice/commands';
import { fmt, useLang, useT } from '@/i18n';
import { formatRate } from '@/lib/format';
import { useSettingsStore } from '@/stores/settings';
import { useVoiceCommands } from './use-voice';
import { applyVoiceCommand, type VoiceTransport } from './voice-actions';

/**
 * Hands-free control. Shown only where the browser has speech recognition. Nothing listens until
 * the user allows it once (recorded in settings.voiceCommandsConsent, withdrawable under Privacy)
 * and then presses the button; pressing it again stops listening.
 */
export function VoiceControl({
  controller,
  canTransform,
  toggleMirror,
}: {
  controller: VoiceTransport | null;
  canTransform: boolean;
  toggleMirror: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const consent = useSettingsStore((state) => state.settings.voiceCommandsConsent);
  const update = useSettingsStore((state) => state.update);
  const [askOpen, setAskOpen] = useState(false);
  // One feedback toast at a time: each command replaces the last, so they never pile up over the transport.
  const lastToast = useRef<number | null>(null);
  const say = (show: (message: string) => number, message: string) => {
    if (lastToast.current !== null) toast.dismiss(lastToast.current);
    lastToast.current = show(message);
  };

  const voice = useVoiceCommands(lang, (command, heard) => {
    if (!controller) return;
    const outcome = applyVoiceCommand(command, controller, { canTransform, toggleMirror });
    if (outcome.kind === 'no-loop') say(toast.warning, t.studio.voice.noLoop);
    else if (outcome.kind === 'no-mirror') say(toast.warning, t.studio.voice.noMirror);
    else {
      const result = fmt(t.studio.voice.done[outcome.what], { rate: outcome.rate === undefined ? '' : formatRate(outcome.rate) });
      say(toast.info, fmt(t.studio.voice.heard, { heard: heard.trim(), result }));
    }
  });
  const { listening, error, start, stop, supported } = voice;

  // Consent withdrawn in another tab or in Settings: stop at once.
  useEffect(() => {
    if (!consent && listening) stop();
  }, [consent, listening, stop]);

  useEffect(() => {
    if (error) toast.error(t.studio.voice.error[error]);
  }, [error, t]);

  if (!supported) return null;

  const phrases = Object.values(voicePhrases(lang))
    .map((list) => `“${list[0]}”`)
    .join(', ');

  return (
    <>
      <IconButton
        label={listening ? t.studio.voice.stop : t.studio.voice.start}
        active={listening}
        onClick={() => {
          if (listening) stop();
          else if (consent) start();
          else setAskOpen(true);
        }}
        data-testid="voice-toggle"
      >
        <Mic />
      </IconButton>
      {listening ? (
        <span className="sr-only" role="status">
          {t.studio.voice.listening}
        </span>
      ) : null}
      <Confirm
        open={askOpen}
        onOpenChange={setAskOpen}
        title={t.studio.voice.consentTitle}
        description={fmt(t.studio.voice.consentBody, { phrases })}
        confirmLabel={t.studio.voice.consentAllow}
        onConfirm={() => {
          update({ voiceCommandsConsent: true });
          start();
        }}
      />
    </>
  );
}
