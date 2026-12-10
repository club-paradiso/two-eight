import { describe, expect, it } from 'vitest';
import { normalizeUtterance, parseVoiceCommand } from './commands';

describe('parseVoiceCommand', () => {
  it.each([
    ['Play', 'play'],
    ['stop.', 'pause'],
    ['One more time!', 'again'],
    ['slower please', 'slower'],
    ['OK faster', 'faster'],
    ['loop off', 'loop-off'],
    ['Loop', 'loop-on'],
    ['normal speed', 'normal-speed'],
  ])('en: "%s" → %s', (text, type) => {
    expect(parseVoiceCommand(text, 'en')).toEqual({ type });
  });

  it.each([
    ['재생', 'play'],
    ['멈춰', 'pause'],
    ['한 번 더', 'again'],
    ['다시 해줘', 'again'],
    ['천천히', 'slower'],
    ['빠르게 해 줘', 'faster'],
    ['반복 꺼', 'loop-off'],
    ['거울', 'mirror'],
  ])('ko: "%s" → %s', (text, type) => {
    expect(parseVoiceCommand(text, 'ko')).toEqual({ type });
  });

  it('ignores conversation and partial matches', () => {
    expect(parseVoiceCommand('I think we should play this part again later', 'en')).toBeNull();
    expect(parseVoiceCommand('display', 'en')).toBeNull();
    expect(parseVoiceCommand('', 'en')).toBeNull();
    expect(parseVoiceCommand('이 부분 다시 보고 싶은데 어때', 'ko')).toBeNull();
  });

  it('does not mix languages', () => {
    expect(parseVoiceCommand('재생', 'en')).toBeNull();
    expect(parseVoiceCommand('play', 'ko')).toBeNull();
  });

  it('normalises composed Korean and punctuation', () => {
    expect(normalizeUtterance('  다시!  ')).toBe('다시');
    expect(parseVoiceCommand('다시', 'ko')).toEqual({ type: 'again' }); // decomposed jamo
  });
});
