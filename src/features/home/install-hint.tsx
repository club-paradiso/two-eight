'use client';

import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/controls';
import { useCapabilities } from '@/hooks/use-env';
import { useT } from '@/i18n';
import { useSettingsStore } from '@/stores/settings';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'install-hint';

/**
 * Offers installation only when it can actually happen: either the browser fired
 * `beforeinstallprompt`, or this is a touch Safari without that event, where the
 * only route is the Share sheet (detected by capability, not by user agent).
 */
export function InstallHint() {
  const t = useT();
  const caps = useCapabilities();
  const dismissed = useSettingsStore((state) => Boolean(state.settings.dismissed[DISMISS_KEY]));
  const dismiss = useSettingsStore((state) => state.dismiss);
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setPromptEvent(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (!caps || caps.standalone || dismissed) return null;
  // `navigator.standalone` only exists on iOS/iPadOS Safari: the manual Share-sheet route applies there.
  const manualRoute = !promptEvent && typeof navigator !== 'undefined' && 'standalone' in navigator && caps.touch;
  if (!promptEvent && !manualRoute) return null;

  return (
    <div className="mt-12">
      <Notice
        icon={<Download />}
        title={t.home.installTitle}
        action={
          <div className="flex items-center gap-1">
            {promptEvent ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  await promptEvent.prompt();
                  const choice = await promptEvent.userChoice.catch(() => null);
                  if (choice?.outcome === 'accepted') setPromptEvent(null);
                }}
              >
                {t.home.installAction}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => dismiss(DISMISS_KEY)}>
              {t.common.dismiss}
            </Button>
          </div>
        }
      >
        {promptEvent ? t.home.installBody : t.home.installIos}
      </Notice>
    </div>
  );
}
