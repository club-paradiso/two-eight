'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Notice, Tag, TextInput } from '@/components/ui/controls';
import { Confirm } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { inspectCloudConfig } from '@/engines/sync/config';
import type { CloudSyncController } from '@/engines/sync/controller';
import type { SyncState, SyncUser } from '@/engines/sync/types';
import { normalizeEmail, normalizeOtp } from '@/engines/sync/validation';
import { useCloudSync } from '@/hooks/use-cloud-sync';
import { useNow } from '@/hooks/use-env';
import { fmt, useLang, useT } from '@/i18n';
import { formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/util';
import { useSettings } from '@/stores/settings';
import { syncStatusView } from './cloud-sync-logic';
import { Details, InlineStatus, SettingsSection, ToggleRow } from './parts';
import { plural } from './text';

/**
 * Optional cloud sync. Without the two public Supabase env values this section only says so
 * and nothing of the cloud is loaded. With them: email-code sign-in, the per-device opt-in
 * switch, a status line from the engine's own state, the held-back decision and account
 * deletion. Per-video uploads live in the Storage section's video list.
 */

const SETUP_DOC = 'docs/SUPABASE_SETUP.md';

type Status = { tone: 'success' | 'danger' | 'neutral'; text: string; detail?: string } | null;

function StatusLine({ status }: { status: Status }) {
  const t = useT();
  if (!status) return null;
  return (
    <>
      <InlineStatus tone={status.tone}>{status.text}</InlineStatus>
      {status.detail ? <Details summary={t.common.details}>{status.detail}</Details> : null}
    </>
  );
}

export function CloudSyncSection() {
  const t = useT();
  const s = t.settings.sync;
  // Env values are inlined at build time, so server and browser agree.
  const { config, problem } = inspectCloudConfig();
  const [before = '', after = ''] = s.setupPointer.split('{doc}');

  return (
    <SettingsSection id="sync" title={s.title} aside={<Tag>{s.optional}</Tag>}>
      {config === null ? (
        <div className="max-w-[62ch] space-y-1.5 text-[13px] leading-5 text-ink-2">
          <p className="text-sm text-ink">{problem === 'missing' || problem === null ? s.notConfigured : s.misconfigured}</p>
          {problem && problem !== 'missing' ? <Details summary={t.common.details}>{s.misconfiguredDetail[problem]}</Details> : null}
          <p>
            {before}
            <code className="font-mono text-xs text-ink">{SETUP_DOC}</code>
            {after}
          </p>
        </div>
      ) : (
        <ConfiguredSync host={new URL(config.url).host} />
      )}
    </SettingsSection>
  );
}

function ConfiguredSync({ host }: { host: string }) {
  const t = useT();
  const s = t.settings.sync;
  const { cloud, snapshot } = useCloudSync();

  useEffect(() => {
    // Loads supabase-js (a chunk from this origin) and reads the stored session. No request
    // goes to the cloud until the user signs in or has switched sync on.
    void cloud?.connect();
  }, [cloud]);

  let body;
  if (!cloud || snapshot.phase === 'failed') {
    body = (
      <div>
        <InlineStatus tone="danger">{s.loadFailed}</InlineStatus>
        {snapshot.loadError ? <Details summary={t.common.details}>{snapshot.loadError}</Details> : null}
        {cloud ? (
          <Button variant="outline" className="mt-3" onClick={() => void cloud.connect()}>
            {s.retry}
          </Button>
        ) : null}
      </div>
    );
  } else if (snapshot.phase !== 'ready' || !snapshot.userKnown) {
    body = (
      <p aria-busy="true" className="text-[13px] leading-5 text-ink-2">
        {s.loading}
      </p>
    );
  } else if (!snapshot.user) {
    body = <SignIn cloud={cloud} />;
  } else {
    body = <SignedIn cloud={cloud} user={snapshot.user} sync={snapshot.sync} />;
  }

  return (
    <div className="max-w-[62ch] space-y-4">
      <p className="text-[13px] leading-5 text-ink-2">{fmt(s.configured, { host })}</p>
      {body}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Sign-in with an emailed one-time code                               */
/* ------------------------------------------------------------------ */

function SignIn({ cloud }: { cloud: CloudSyncController }) {
  const t = useT();
  const s = t.settings.sync;
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const send = async (address: string) => {
    setBusy(true);
    setStatus(null);
    try {
      await cloud.sendCode(address);
      setStep('code');
      setCode('');
      setStatus({ tone: 'neutral', text: fmt(s.codeSent, { email: address }) });
    } catch (error) {
      setStatus({ tone: 'danger', text: s.sendFailed, detail: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const onSubmitEmail = (event: FormEvent) => {
    event.preventDefault();
    const address = normalizeEmail(email);
    if (!address) {
      setFieldError(s.invalidEmail);
      return;
    }
    setFieldError(null);
    setEmail(address);
    void send(address);
  };

  const onSubmitCode = async (event: FormEvent) => {
    event.preventDefault();
    const token = normalizeOtp(code);
    if (!token) {
      setFieldError(s.invalidCode);
      return;
    }
    setFieldError(null);
    setBusy(true);
    setStatus(null);
    try {
      await cloud.verifyCode(email, token);
    } catch (error) {
      setStatus({ tone: 'danger', text: s.verifyFailed, detail: errorMessage(error) });
      setBusy(false);
    }
  };

  return (
    <div>
      <h3 className="text-sm font-medium leading-5">{s.signInTitle}</h3>
      <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{s.signInBody}</p>
      {step === 'email' ? (
        <form className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start" onSubmit={onSubmitEmail} noValidate>
          <div className="min-w-0 flex-1">
            <Field label={s.emailLabel} error={fieldError ?? undefined}>
              {(id) => (
                <TextInput
                  id={id}
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  spellCheck={false}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  aria-invalid={fieldError ? true : undefined}
                />
              )}
            </Field>
          </div>
          <Button type="submit" variant="primary" className="sm:mt-[26px]" disabled={busy}>
            {busy ? s.sending : s.sendCode}
          </Button>
        </form>
      ) : (
        <>
          <form className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start" onSubmit={(event) => void onSubmitCode(event)} noValidate>
            <div className="min-w-0 flex-1">
              <Field label={s.codeLabel} error={fieldError ?? undefined}>
                {(id) => (
                  <TextInput
                    id={id}
                    className="tnum"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={14}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    aria-invalid={fieldError ? true : undefined}
                  />
                )}
              </Field>
            </div>
            <Button type="submit" variant="primary" className="sm:mt-[26px]" disabled={busy}>
              {busy ? s.verifying : s.verify}
            </Button>
          </form>
          <div className="mt-2 flex flex-wrap gap-x-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send(email)}>
              {s.resend}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setStep('email');
                setStatus(null);
                setFieldError(null);
              }}
            >
              {s.otherEmail}
            </Button>
          </div>
        </>
      )}
      <StatusLine status={status} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Signed in                                                           */
/* ------------------------------------------------------------------ */

function SignedIn({ cloud, user, sync }: { cloud: CloudSyncController; user: SyncUser; sync: SyncState | null }) {
  const t = useT();
  const s = t.settings.sync;
  const enabled = useSettings().cloudSyncEnabled;
  const [accountStatus, setAccountStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 border-y border-line py-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 truncate text-sm font-medium leading-5">{user.email ? fmt(s.signedInAs, { email: user.email }) : s.signedIn}</p>
        <Button
          variant="outline"
          className="self-start sm:self-auto"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setAccountStatus(null);
            try {
              await cloud.signOut();
            } catch (error) {
              setAccountStatus({ tone: 'danger', text: s.signOutFailed, detail: errorMessage(error) });
            } finally {
              setBusy(false);
            }
          }}
        >
          {s.signOut}
        </Button>
      </div>
      <StatusLine status={accountStatus} />

      <div>
        <ToggleRow label={s.switchLabel} hint={s.switchHint} checked={enabled} onChange={(on) => cloud.setSyncEnabled(on)} />
        {enabled && sync ? <SyncStatusBlock cloud={cloud} sync={sync} /> : null}
      </div>

      {enabled && sync && sync.heldBack > 0 ? <HeldBack cloud={cloud} count={sync.heldBack} /> : null}

      <DeleteAccount cloud={cloud} user={user} />
    </div>
  );
}

function SyncStatusBlock({ cloud, sync }: { cloud: CloudSyncController; sync: SyncState }) {
  const t = useT();
  const lang = useLang();
  const s = t.settings.sync;
  const now = useNow(30_000);
  const view = syncStatusView(sync);
  const when = (time: number) => formatRelative(time, lang, Math.max(now, time));

  let text: string;
  switch (view.key) {
    case 'off':
      text = s.statusOff;
      break;
    case 'signed-out':
      text = s.statusSignedOut;
      break;
    case 'syncing':
      text = s.statusSyncing;
      break;
    case 'offline':
      text = s.statusOffline;
      break;
    case 'error':
      text = s.statusError;
      break;
    case 'never':
      text = s.statusNever;
      break;
    case 'synced':
      text = fmt(s.statusSynced, { time: when(view.lastSyncedAt ?? now) });
      break;
  }

  return (
    <div className="border-t border-line pt-3">
      <div role="status" className="text-[13px] leading-5">
        <p className={view.tone === 'danger' ? 'text-danger' : 'text-ink'}>{text}</p>
        {view.key === 'error' && view.lastSyncedAt !== null ? (
          <p className="text-ink-2">{fmt(s.statusLastGood, { time: when(view.lastSyncedAt) })}</p>
        ) : null}
        {view.pending > 0 ? <p className="tnum text-ink-2">{plural(s.pending, view.pending, lang)}</p> : null}
      </div>
      {view.detail ? <Details summary={t.common.details}>{view.detail}</Details> : null}
      <Button
        variant="outline"
        className="mt-3"
        disabled={sync.status === 'syncing' || sync.status === 'offline'}
        onClick={() => void cloud.syncNow()}
      >
        {s.syncNow}
      </Button>
    </div>
  );
}

function HeldBack({ cloud, count }: { cloud: CloudSyncController; count: number }) {
  const t = useT();
  const lang = useLang();
  const s = t.settings.sync;
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  return (
    <div>
      <Notice
        tone="warning"
        title={s.heldTitle}
        action={
          <Button
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setStatus(null);
              try {
                const report = await cloud.adoptLocalData();
                if (report.error && !report.aborted) setStatus({ tone: 'danger', text: s.adoptFailed, detail: report.error });
              } catch (error) {
                setStatus({ tone: 'danger', text: s.adoptFailed, detail: errorMessage(error) });
              } finally {
                setBusy(false);
              }
            }}
          >
            {s.heldAdopt}
          </Button>
        }
      >
        {plural(s.heldBody, count, lang)}
      </Notice>
      <StatusLine status={status} />
    </div>
  );
}

function DeleteAccount({ cloud, user }: { cloud: CloudSyncController; user: SyncUser }) {
  const t = useT();
  const s = t.settings.sync;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  return (
    <div className="border-t border-line pt-4">
      <h3 className="text-sm font-medium leading-5">{s.deleteTitle}</h3>
      <p className="mt-0.5 text-[13px] leading-5 text-ink-2">{s.deleteBody}</p>
      <Button variant="danger" className="mt-3" disabled={busy} onClick={() => setOpen(true)}>
        {s.deleteAction}
      </Button>
      <StatusLine status={status} />
      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={s.deleteConfirmTitle}
        description={fmt(s.deleteConfirmBody, { email: user.email ?? '' })}
        confirmLabel={s.deleteConfirm}
        destructive
        onConfirm={async () => {
          setOpen(false);
          setBusy(true);
          setStatus(null);
          try {
            await cloud.deleteAccount();
            // This component unmounts with the account, so the confirmation goes to a toast.
            toast.success(s.deleted);
          } catch (error) {
            setStatus({ tone: 'danger', text: s.deleteFailed, detail: errorMessage(error) });
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
