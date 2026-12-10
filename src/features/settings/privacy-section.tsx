'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { eraseAllLocalData } from '@/engines/storage/backup';
import { useT } from '@/i18n';
import { DEFAULT_SETTINGS } from '@/lib/types';
import { useSettingsStore } from '@/stores/settings';
import { Details, InlineStatus, SettingsSection } from './parts';

function EraseEverything() {
  const t = useT();
  const s = t.settings.privacy;
  const replace = useSettingsStore((state) => state.replace);
  // Step 1 opens the panel, step 2 is the acknowledgement, step 3 the final confirmation.
  const [open, setOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const erase = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await eraseAllLocalData();
      replace({ ...DEFAULT_SETTINGS, updatedAt: Date.now() });
      window.location.reload();
    } catch (error) {
      setFailure(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      setBusy(false);
    }
  };

  return (
    <div>
      <h3 className="text-sm font-medium leading-5">{s.eraseTitle}</h3>
      <p className="mt-0.5 max-w-[62ch] text-[13px] leading-5 text-ink-2">{s.eraseBody}</p>
      <p className="mt-1.5 max-w-[62ch] text-[13px] leading-5 text-ink-2">
        <a href="#backup" className="underline underline-offset-2 hover:text-ink">
          {s.eraseExportFirst}
        </a>
      </p>
      {!open ? (
        <Button variant="danger" className="mt-3 coarse:h-11" onClick={() => setOpen(true)}>
          {s.eraseStart}
        </Button>
      ) : (
        <div className="mt-3 max-w-[62ch] border-l-2 border-danger/60 pl-4">
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5 text-sm leading-5">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-ink"
            />
            <span>{s.eraseAck}</span>
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="ghost"
              className="coarse:h-11"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setAcknowledged(false);
              }}
            >
              {t.common.cancel}
            </Button>
            <Button variant="danger" className="coarse:h-11" disabled={!acknowledged || busy} onClick={() => setConfirming(true)}>
              {busy ? s.erasing : s.eraseContinue}
            </Button>
          </div>
        </div>
      )}
      {failure ? (
        <>
          <InlineStatus tone="danger">{s.eraseFailed}</InlineStatus>
          <Details summary={t.common.details}>{failure}</Details>
        </>
      ) : null}
      <Confirm
        open={confirming}
        onOpenChange={setConfirming}
        title={s.eraseConfirmTitle}
        description={s.eraseConfirmBody}
        confirmLabel={s.eraseConfirm}
        destructive
        onConfirm={() => void erase()}
      />
    </div>
  );
}

function VoiceConsent() {
  const t = useT();
  const s = t.settings.privacy;
  const consent = useSettingsStore((state) => state.settings.voiceCommandsConsent);
  const update = useSettingsStore((state) => state.update);
  const [withdrawn, setWithdrawn] = useState(false);
  if (!consent && !withdrawn) return null;
  return (
    <div className="mt-2">
      {consent ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-[13px] font-medium leading-5 text-ink">{s.voiceAllowed}</span>
          <Button
            size="sm"
            variant="outline"
            className="coarse:h-11"
            onClick={() => {
              update({ voiceCommandsConsent: false });
              setWithdrawn(true);
            }}
          >
            {s.voiceWithdraw}
          </Button>
        </div>
      ) : (
        <InlineStatus>{s.voiceWithdrawn}</InlineStatus>
      )}
    </div>
  );
}

export function PrivacySection() {
  const t = useT();
  const s = t.settings.privacy;
  return (
    <SettingsSection id="privacy" title={s.title}>
      <div className="space-y-8">
        <div className="grid gap-6 sm:grid-cols-2 sm:gap-8">
          <div>
            <h3 className="text-sm font-medium leading-5">{s.staysTitle}</h3>
            <p className="mt-1 text-[13px] leading-5 text-ink-2">{s.staysBody}</p>
          </div>
          <div>
            <h3 className="text-sm font-medium leading-5">{s.leavesTitle}</h3>
            <ul className="mt-1 space-y-2 text-[13px] leading-5 text-ink-2">
              <li>{s.youtube}</li>
              <li>{s.youtubeSearch}</li>
              <li>{s.sync}</li>
              <li>
                {s.voice}
                <VoiceConsent />
              </li>
            </ul>
          </div>
        </div>
        <EraseEverything />
      </div>
    </SettingsSection>
  );
}
