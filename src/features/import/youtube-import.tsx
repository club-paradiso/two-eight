'use client';

import { ClipboardPaste, ExternalLink, Search } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Notice, Segmented, TextInput } from '@/components/ui/controls';
import { toast } from '@/components/ui/toast';
import { buildSearchQuery, parseYouTubeUrl, youTubeSearchPageUrl, youTubeThumbnail, type ParsedYouTube, type SearchPreset } from '@/engines/video-source/youtube-url';
import { useMounted, useOnline } from '@/hooks/use-env';
import { fmt, useT } from '@/i18n';
import { formatTimecode } from '@/lib/format';
import { IS_STATIC_SITE } from '@/lib/base-path';
import { studioHref } from '@/lib/routes';
import type { SourceRole } from '@/lib/types';
import { ImportError, importYouTubeVideo } from './pipeline';

const PRESETS: SearchPreset[] = ['dance-practice', 'mirrored', 'slow', 'tutorial', 'member-focus'];

/** The role a video found with a given preset most likely plays in a project. */
export function roleForPreset(preset: SearchPreset): SourceRole {
  switch (preset) {
    case 'mirrored':
      return 'mirrored';
    case 'slow':
      return 'slow';
    case 'tutorial':
      return 'tutorial';
    case 'member-focus':
      return 'member-focus';
    default:
      return 'reference';
  }
}

interface SearchResult {
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
}

type SearchErrorCode = 'quota' | 'bad-key' | 'rate-limited' | 'upstream' | 'offline';

export function YouTubeImport({ projectId, role, onRoleHint }: { projectId?: string; role: SourceRole; onRoleHint?: (role: SourceRole) => void }) {
  const t = useT();
  const router = useRouter();
  const online = useOnline();
  const mounted = useMounted();
  // Rendered only after hydration: the server cannot know whether the clipboard API exists.
  const canReadClipboard = mounted && typeof navigator.clipboard?.readText === 'function';
  const linkId = useId();
  const [link, setLink] = useState('');
  const [parsed, setParsed] = useState<ParsedYouTube | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [channel, setChannel] = useState<string | null>(null);
  const [lookup, setLookup] = useState<'idle' | 'loading' | 'found' | 'missing'>('idle');
  const [saving, setSaving] = useState(false);
  // Without a target project, a video found with the "Mirrored" preset becomes a mirrored source, and so on.
  const [presetRole, setPresetRole] = useState<SourceRole | null>(null);

  // Title lookup through our own route (official oEmbed; the browser never calls YouTube directly here).
  useEffect(() => {
    if (!parsed) return;
    // The static site has no server route to ask; the title field simply stays manual.
    if (IS_STATIC_SITE) return;
    const controller = new AbortController();
    fetch(`/api/youtube/oembed?v=${encodeURIComponent(parsed.videoId)}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const info = (await response.json()) as { title?: string; channel?: string | null };
        if (!info.title) throw new Error('no title');
        setTitle((current) => current || info.title || '');
        setChannel(info.channel ?? null);
        setLookup('found');
      })
      .catch(() => {
        if (!controller.signal.aborted) setLookup('missing');
      });
    return () => controller.abort();
  }, [parsed]);

  const check = (value: string) => {
    const result = parseYouTubeUrl(value);
    if (!result.ok) {
      setParsed(null);
      setLinkError(t.importing.youtube.errors[result.error]);
      return null;
    }
    setLinkError(null);
    if (result.value.videoId !== parsed?.videoId) {
      setTitle('');
      setChannel(null);
      setLookup('loading');
      setParsed(result.value);
    }
    return result.value;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = parsed ?? check(link);
    if (!value) return;
    setSaving(true);
    try {
      const effectiveRole = projectId ? role : (presetRole ?? role);
      const result = await importYouTubeVideo({ videoId: value.videoId, title: title || value.videoId, channel, projectId, role: effectiveRole });
      router.push(studioHref(result.project.id, { sourceId: result.source.id }));
    } catch (error) {
      setSaving(false);
      const code = error instanceof ImportError ? error.code : 'unknown';
      toast.error(t.importing.errors[code]);
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setLink(text);
      check(text);
    } catch {
      /* Permission denied or unsupported: the field still accepts a normal paste. */
    }
  };

  return (
    <section aria-labelledby="youtube-import-title">
      <p className="eyebrow mb-1.5">{t.importing.youtube.eyebrow}</p>
      <h2 id="youtube-import-title" className="text-xl font-semibold leading-7">
        {t.importing.youtube.title}
      </h2>

      {!online ? (
        <div className="mt-4">
          <Notice tone="warning">{t.importing.search.errors.offline}</Notice>
        </div>
      ) : null}

      <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
        <div className="space-y-1.5">
          <label htmlFor={linkId} className="block text-[13px] font-medium text-ink-2">
            {t.importing.youtube.label}
          </label>
          <div className="flex gap-2">
            <TextInput
              id={linkId}
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={t.importing.youtube.placeholder}
              value={link}
              aria-invalid={linkError ? true : undefined}
              aria-describedby={linkError ? `${linkId}-error` : undefined}
              onChange={(event) => {
                setLink(event.target.value);
                if (linkError) setLinkError(null);
                setPresetRole(null);
                if (parseYouTubeUrl(event.target.value).ok) check(event.target.value);
              }}
              onBlur={() => link && check(link)}
            />
            {canReadClipboard ? (
              <Button variant="outline" icon={<ClipboardPaste />} onClick={pasteFromClipboard} className="shrink-0">
                <span className="sr-only sm:not-sr-only">{t.importing.youtube.paste}</span>
              </Button>
            ) : null}
          </div>
          {linkError ? (
            <p id={`${linkId}-error`} role="alert" className="text-[13px] leading-5 text-danger">
              {linkError}
            </p>
          ) : null}
        </div>

        {parsed ? (
          <div className="flex gap-3 border-y border-line py-3">
            <img
              src={youTubeThumbnail(parsed.videoId, 'mq')}
              alt=""
              referrerPolicy="no-referrer"
              className="aspect-video w-32 shrink-0 rounded-sm bg-stage object-cover sm:w-40"
            />
            <div className="min-w-0 flex-1 space-y-2">
              <Field
                label={t.importing.youtube.titleLabel}
                hint={lookup === 'loading' ? t.importing.youtube.titleLoading : (lookup === 'missing' || IS_STATIC_SITE) && !title ? t.importing.youtube.titleHint : channel ?? undefined}
              >
                {(id) => <TextInput id={id} value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />}
              </Field>
              {parsed.startSec ? (
                <p className="tnum text-xs text-ink-3">{fmt(t.importing.youtube.startsAt, { time: formatTimecode(parsed.startSec) })}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        <Button type="submit" variant={parsed ? 'primary' : 'secondary'} disabled={saving || !link.trim()} block>
          {parsed ? t.importing.youtube.add : t.importing.youtube.check}
        </Button>
      </form>

      <p className="mt-4 text-[13px] leading-6 text-ink-3">{t.importing.youtube.limits}</p>

      <YouTubeSearch
        onPick={(result, preset) => {
          setLink(`https://www.youtube.com/watch?v=${result.videoId}`);
          setLinkError(null);
          setLookup('loading');
          setParsed({ videoId: result.videoId });
          setTitle(result.title);
          setChannel(result.channel || null);
          if (preset) {
            setPresetRole(roleForPreset(preset));
            onRoleHint?.(roleForPreset(preset));
          }
          document.getElementById(linkId)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }}
      />
    </section>
  );
}

function YouTubeSearch({ onPick }: { onPick: (result: SearchResult, preset: SearchPreset | null) => void }) {
  const t = useT();
  const online = useOnline();
  const [configured, setConfigured] = useState<boolean | null>(IS_STATIC_SITE ? false : null);
  const [artist, setArtist] = useState('');
  const [song, setSong] = useState('');
  const [member, setMember] = useState('');
  const [free, setFree] = useState('');
  const [preset, setPreset] = useState<SearchPreset>('dance-practice');
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; results: SearchResult[]; error?: SearchErrorCode }>({
    status: 'idle',
    results: [],
  });

  useEffect(() => {
    let cancelled = false;
    if (IS_STATIC_SITE) return;
    fetch('/api/youtube/search')
      .then((response) => response.json() as Promise<{ configured?: boolean }>)
      .then((body) => {
        if (!cancelled) setConfigured(Boolean(body.configured));
      })
      .catch(() => {
        if (!cancelled) setConfigured(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const query = buildSearchQuery({ artist, song, member, free }, preset);
  const hasWords = Boolean(artist.trim() || song.trim() || free.trim() || (preset === 'member-focus' && member.trim()));

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!hasWords || !configured) return;
    if (!online) {
      setState({ status: 'error', results: [], error: 'offline' });
      return;
    }
    setState({ status: 'loading', results: [] });
    try {
      const response = await fetch(`/api/youtube/search?q=${encodeURIComponent(query)}`);
      const body = (await response.json()) as { results?: SearchResult[]; error?: string };
      if (!response.ok || !body.results) {
        const code = (['quota', 'bad-key', 'rate-limited'] as const).find((c) => c === body.error) ?? 'upstream';
        setState({ status: 'error', results: [], error: code });
        return;
      }
      setState({ status: 'done', results: body.results });
    } catch {
      setState({ status: 'error', results: [], error: 'upstream' });
    }
  };

  return (
    <div className="mt-8 border-t border-line pt-6">
      <p className="eyebrow mb-1.5">{t.importing.search.eyebrow}</p>
      <h3 className="text-base font-semibold">{t.importing.search.title}</h3>
      <form onSubmit={search} className="mt-4 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t.importing.search.artist}>{(id) => <TextInput id={id} value={artist} onChange={(e) => setArtist(e.target.value)} maxLength={80} />}</Field>
          <Field label={t.importing.search.song}>{(id) => <TextInput id={id} value={song} onChange={(e) => setSong(e.target.value)} maxLength={80} />}</Field>
        </div>
        <div className="space-y-1.5">
          <p className="text-[13px] font-medium text-ink-2">{t.importing.search.presetLabel}</p>
          <Segmented
            label={t.importing.search.presetLabel}
            value={preset}
            onChange={setPreset}
            size="sm"
            className="no-scrollbar flex w-full overflow-x-auto"
            options={PRESETS.map((value) => ({ value, label: t.importing.search.presets[value] }))}
          />
        </div>
        {preset === 'member-focus' ? (
          <Field label={t.importing.search.member} hint={t.importing.search.memberHint}>
            {(id) => <TextInput id={id} value={member} onChange={(e) => setMember(e.target.value)} maxLength={60} />}
          </Field>
        ) : null}
        <Field label={t.importing.search.free}>{(id) => <TextInput id={id} value={free} onChange={(e) => setFree(e.target.value)} maxLength={80} />}</Field>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {configured ? (
            <Button type="submit" variant="secondary" icon={<Search />} disabled={!hasWords || state.status === 'loading'}>
              {state.status === 'loading' ? t.importing.search.searching : t.importing.search.run}
            </Button>
          ) : null}
          {hasWords ? (
            <a
              href={youTubeSearchPageUrl(query)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink"
            >
              <ExternalLink className="size-4" aria-hidden />
              {t.importing.search.openOnYouTube}
            </a>
          ) : (
            <p className="text-[13px] text-ink-3">{t.importing.search.needWords}</p>
          )}
        </div>
        {configured === false ? <p className="text-[13px] leading-5 text-ink-3">{t.importing.search.fallback}</p> : null}
      </form>

      {state.status === 'error' && state.error ? (
        <div className="mt-4">
          <Notice tone="warning">{t.importing.search.errors[state.error]}</Notice>
        </div>
      ) : null}
      {state.status === 'done' ? (
        state.results.length === 0 ? (
          <p className="mt-4 text-[13px] text-ink-3">{t.importing.search.noResults}</p>
        ) : (
          <ul className="mt-4 divide-y divide-line border-y border-line">
            {state.results.map((result) => (
              <li key={result.videoId} className="flex items-center gap-3 py-2.5">
                <img src={result.thumbnail} alt="" referrerPolicy="no-referrer" className="aspect-video w-28 shrink-0 rounded-sm bg-stage object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm leading-5">{result.title}</p>
                  <p className="truncate text-xs text-ink-3">{result.channel}</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => onPick(result, preset)}>
                  {t.importing.search.use}
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}
