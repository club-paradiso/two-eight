'use client';

import clsx from 'clsx';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Page } from '@/components/shell/app-shell';
import { useT } from '@/i18n';
import { useSettingsStore } from '@/stores/settings';
import { AboutSection } from './about-section';
import { AnalysisSection } from './analysis-section';
import { AppearanceSection } from './appearance-section';
import { BackupSection } from './backup-section';
import { CameraSection } from './camera-section';
import { CloudSyncSection } from './cloud-sync-section';
import { GoalsSection } from './goals-section';
import { SECTION_IDS, type SectionId } from './parts';
import { PracticeSection } from './practice-section';
import { PrivacySection } from './privacy-section';
import { StorageSection } from './storage-section';

/** "Saved" appears briefly after any settings change made while this screen is open. */
function SaveState() {
  const t = useT();
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let timer = 0;
    const off = useSettingsStore.subscribe((state, prev) => {
      // Hydration (reading what was stored) is not a change.
      if (!prev.hydrated || state.settings === prev.settings) return;
      setSaved(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSaved(false), 2000);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <p role="status" className="flex h-5 items-center gap-1.5 text-[13px] text-ink-2">
      {saved ? (
        <>
          <Check className="size-3.5" aria-hidden />
          {t.settings.saved}
        </>
      ) : (
        <span className="hidden text-ink-3 sm:inline">{t.settings.autosave}</span>
      )}
    </p>
  );
}

/** The section whose top has passed a line near the top of the viewport. */
function useActiveSection(): SectionId {
  const [active, setActive] = useState<SectionId>(SECTION_IDS[0]);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const line = Math.min(160, window.innerHeight * 0.3);
      let current: SectionId = SECTION_IDS[0];
      for (const id of SECTION_IDS) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top <= line) current = id;
      }
      // At the very bottom the last sections may never reach the line.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = SECTION_IDS[SECTION_IDS.length - 1]!;
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
  return active;
}

function SectionNav() {
  const t = useT();
  const active = useActiveSection();
  return (
    <nav aria-label={t.settings.nav.label} className="sticky top-8 hidden self-start lg:block">
      <ul className="space-y-0.5 border-l border-line">
        {SECTION_IDS.map((id) => (
          <li key={id}>
            <a
              href={`#${id}`}
              aria-current={active === id ? 'location' : undefined}
              className={clsx(
                '-ml-px flex h-8 items-center border-l-2 pl-3 text-[13px] transition-colors',
                active === id ? 'border-accent-text font-medium text-ink' : 'border-transparent text-ink-2 hover:text-ink',
              )}
            >
              {t.settings.nav[id]}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function SettingsScreen() {
  const t = useT();
  return (
    <Page title={t.settings.title} action={<SaveState />}>
      <div className="lg:grid lg:grid-cols-[9.5rem_minmax(0,1fr)] lg:gap-12">
        <SectionNav />
        <div className="min-w-0 max-w-3xl">
          <AppearanceSection />
          <GoalsSection />
          <PracticeSection />
          <CameraSection />
          <AnalysisSection />
          <StorageSection />
          <BackupSection />
          <PrivacySection />
          <CloudSyncSection />
          <AboutSection />
        </div>
      </div>
    </Page>
  );
}
