import type { VoiceCommand } from '@/engines/voice/commands';

/** The part of PlaybackController a voice command needs (kept narrow so it can be faked in tests). */
export type VoiceTransport = {
  play(): unknown;
  pause(): void;
  seek(timeSec: number): void;
  seekBy(deltaSec: number): void;
  nudgeRate(direction: 1 | -1): number;
  setRate(rate: number): number;
  setLoopEnabled(enabled: boolean): void;
  getSnapshot(): { rate: number; loop: { enabled: boolean; region: { startSec: number; endSec: number } | null } };
};

/** What the user is told after a command: done (with what), or why nothing happened. */
export type VoiceOutcome =
  | { kind: 'done'; what: VoiceCommand['type']; rate?: number }
  | { kind: 'no-loop' }
  | { kind: 'no-mirror' };

export const VOICE_BACK_SEC = 5;

export function applyVoiceCommand(
  command: VoiceCommand,
  transport: VoiceTransport,
  view: { canTransform: boolean; toggleMirror: () => void },
): VoiceOutcome {
  const snap = transport.getSnapshot();
  switch (command.type) {
    case 'play':
      void transport.play();
      break;
    case 'pause':
      transport.pause();
      break;
    case 'again':
      // "Again" means the part being practised: the loop start if there is one, else the beginning.
      transport.seek(snap.loop.region?.startSec ?? 0);
      void transport.play();
      break;
    case 'slower':
      return { kind: 'done', what: command.type, rate: transport.nudgeRate(-1) };
    case 'faster':
      return { kind: 'done', what: command.type, rate: transport.nudgeRate(1) };
    case 'normal-speed':
      return { kind: 'done', what: command.type, rate: transport.setRate(1) };
    case 'loop-on':
      if (!snap.loop.region) return { kind: 'no-loop' };
      transport.setLoopEnabled(true);
      break;
    case 'loop-off':
      transport.setLoopEnabled(false);
      break;
    case 'back':
      transport.seekBy(-VOICE_BACK_SEC);
      break;
    case 'mirror':
      if (!view.canTransform) return { kind: 'no-mirror' };
      view.toggleMirror();
      break;
  }
  return { kind: 'done', what: command.type };
}
