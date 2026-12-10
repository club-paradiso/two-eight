'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { parseVoiceCommand, type VoiceCommand } from '@/engines/voice/commands';

/**
 * Hands-free control through the Web Speech API. Only ever started by an explicit user action
 * after consent (settings.voiceCommandsConsent): Chromium sends the audio to a cloud recogniser.
 */

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isVoiceSupported(): boolean {
  return recognitionCtor() !== null;
}

export type VoiceError = 'not-allowed' | 'no-microphone' | 'network' | 'unsupported' | 'other';

export function useVoiceCommands(language: 'ko' | 'en', onCommand: (command: VoiceCommand, heard: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<VoiceError | null>(null);
  const recRef = useRef<Recognition | null>(null);
  const wantRef = useRef(false);
  const handler = useRef(onCommand);
  useEffect(() => {
    handler.current = onCommand;
  });

  const stop = useCallback(() => {
    wantRef.current = false;
    recRef.current?.abort();
    recRef.current = null;
    setListening(false);
  }, []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setError('unsupported');
      return;
    }
    setError(null);
    wantRef.current = true;
    const rec = new Ctor();
    rec.lang = language === 'ko' ? 'ko-KR' : 'en-US';
    rec.continuous = true;
    rec.interimResults = false;
    rec.maxAlternatives = 3;
    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i]!;
        if (!result.isFinal) continue;
        for (let a = 0; a < result.length; a += 1) {
          const heard = result[a]!.transcript;
          const command = parseVoiceCommand(heard, language);
          if (command) {
            handler.current(command, heard);
            break;
          }
        }
      }
    };
    rec.onerror = (event) => {
      const code: VoiceError =
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'not-allowed'
          : event.error === 'audio-capture'
            ? 'no-microphone'
            : event.error === 'network'
              ? 'network'
              : event.error === 'no-speech' || event.error === 'aborted'
                ? (null as unknown as VoiceError)
                : 'other';
      if (code) {
        wantRef.current = false;
        setError(code);
      }
    };
    // Recognisers end on silence; keep listening while the user wants it.
    rec.onend = () => {
      if (wantRef.current && recRef.current === rec) {
        try {
          rec.start();
          return;
        } catch {
          /* fall through */
        }
      }
      if (recRef.current === rec) {
        recRef.current = null;
        setListening(false);
      }
    };
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setError('other');
      recRef.current = null;
    }
  }, [language]);

  useEffect(() => stop, [stop]);
  return { listening, error, start, stop, supported: isVoiceSupported() };
}
