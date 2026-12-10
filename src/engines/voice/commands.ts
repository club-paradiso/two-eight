/**
 * Voice command parsing for hands-free practice. Pure: takes recognised text, returns a command.
 * Recognition itself (Web Speech API) lives in the studio hook and is off until the user consents,
 * because Chromium-based browsers stream the audio to a cloud recogniser.
 *
 * Matching is deliberately small and literal: a short phrase list per command, so a sentence the
 * dancer says to a friend is unlikely to trigger anything. Longer utterances are ignored.
 */

export type VoiceCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'again' }
  | { type: 'slower' }
  | { type: 'faster' }
  | { type: 'normal-speed' }
  | { type: 'loop-on' }
  | { type: 'loop-off' }
  | { type: 'back' }
  | { type: 'mirror' };

type Type = VoiceCommand['type'];

const PHRASES: Record<'ko' | 'en', Record<Type, string[]>> = {
  en: {
    play: ['play', 'start', 'go', 'resume'],
    pause: ['stop', 'pause', 'wait', 'hold on'],
    again: ['again', 'one more time', 'repeat', 'from the top', 'restart'],
    slower: ['slower', 'slow down', 'slow'],
    faster: ['faster', 'speed up', 'fast'],
    'normal-speed': ['normal speed', 'full speed', 'normal'],
    'loop-on': ['loop', 'loop on'],
    'loop-off': ['loop off', 'stop looping', 'no loop'],
    back: ['back', 'go back', 'rewind'],
    mirror: ['mirror', 'flip'],
  },
  ko: {
    play: ['재생', '시작', '틀어', '틀어줘', '가자', '계속'],
    pause: ['멈춰', '정지', '스톱', '잠깐', '일시정지', '그만'],
    again: ['다시', '한 번 더', '한번 더', '처음부터', '다시 해'],
    slower: ['느리게', '천천히', '더 느리게'],
    faster: ['빠르게', '더 빠르게', '빨리'],
    'normal-speed': ['원래 속도', '보통 속도', '정속'],
    'loop-on': ['반복', '반복 켜', '구간 반복'],
    'loop-off': ['반복 꺼', '반복 끄기', '반복 해제'],
    back: ['뒤로', '되감기'],
    mirror: ['거울', '좌우 반전', '반전'],
  },
};

/** More words than this and the utterance is treated as conversation, not a command. */
const MAX_WORDS = 4;

export function normalizeUtterance(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[.,!?。、"'“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns the command for a recognised phrase, or null. Exact phrase matches only, after
 * normalisation, with "please"/"줘"-style politeness tolerated. Longer phrases win
 * ("loop off" beats "loop").
 */
export function parseVoiceCommand(text: string, language: 'ko' | 'en'): VoiceCommand | null {
  let phrase = normalizeUtterance(text);
  if (!phrase) return null;
  if (phrase.split(' ').length > MAX_WORDS) return null;
  if (language === 'en') phrase = phrase.replace(/^(please|ok|okay)\s+/, '').replace(/\s+please$/, '');
  else phrase = phrase.replace(/\s*(해\s*줘|줘|요)$/, '').trim();

  let best: { type: Type; length: number } | null = null;
  for (const [type, phrases] of Object.entries(PHRASES[language]) as Array<[Type, string[]]>) {
    for (const candidate of phrases) {
      const c = normalizeUtterance(candidate);
      if (phrase === c && (!best || c.length > best.length)) best = { type, length: c.length };
    }
  }
  return best ? ({ type: best.type } as VoiceCommand) : null;
}

/** The phrases to show in the help list, per command. */
export function voicePhrases(language: 'ko' | 'en'): Record<Type, string[]> {
  return PHRASES[language];
}
