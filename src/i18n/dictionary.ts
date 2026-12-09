import { common } from './dict/common';
import { home } from './dict/home';
import { importing } from './dict/importing';
import { library } from './dict/library';
import { progress } from './dict/progress';
import { settings } from './dict/settings';
import { studio } from './dict/studio';
import { analysis } from './dict/analysis';

/**
 * One namespace per screen, each in its own file with `en` as the source of truth and
 * `ko` typed as `typeof en`, so a missing or extra Korean key fails the type check.
 */
export const dictionaries = {
  en: {
    ...common.en,
    home: home.en,
    importing: importing.en,
    library: library.en,
    studio: studio.en,
    analysis: analysis.en,
    progress: progress.en,
    settings: settings.en,
  },
  ko: {
    ...common.ko,
    home: home.ko,
    importing: importing.ko,
    library: library.ko,
    studio: studio.ko,
    analysis: analysis.ko,
    progress: progress.ko,
    settings: settings.ko,
  },
};

export type Dictionary = typeof dictionaries.en;
