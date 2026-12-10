# Optional cloud sync with Supabase

Two-Eight is complete without any cloud. Sync is **off by default** and only becomes
available when the app is built with two public environment variables, the user signs in
with an emailed one-time code, and switches sync on in Settings.

> Status: the schema, row level security and the client were tested against a **local
> PostgreSQL with a Supabase stand-in (shim)** and against in-process fakes of Supabase's
> APIs. Nothing here has been run against a real Supabase project yet. Do the steps below
> on a test project first.

## What leaves the device, and when

| Data | When | Where |
| --- | --- | --- |
| Projects, sources (metadata only), sections, beat grids, bookmarks, key frames (without their images), practice sessions, collections, deletions (tombstones) | Every sync, once sync is on and you are signed in | Table `public.records`, one JSON row per record, readable only by you |
| Shared preferences (theme, language, goals, playback defaults…) | Every sync | Same table, one `settings` row |
| **Videos** | **Only when you choose "upload" for a specific video** | Private bucket `media`, path `<your user id>/<media key>` |

These stay on the device and are never uploaded: the file location on this device, key-frame
images, thumbnails over 40 kB, the performance profile, camera device ids, the voice-command
consent, and the "cloud sync on" switch itself.

Records that were already on a device before an account was linked to it are **held back**
until you confirm the upload (Settings shows how many there are). This keeps one person's
library from landing in another person's account on a shared device.

Conflicts are settled per record: the most recent edit (by the editing device's clock) wins,
and a deletion wins an exact tie. A device whose clock runs behind can lose an edit to an
older one. Cloud videos are played through signed links that expire after one hour.

## 1. Create a project

1. Sign in at <https://supabase.com/dashboard> and create a new project. Pick the region
   closest to you. Keep the database password somewhere safe; the app never needs it.
2. Wait until the project is ready.

## 2. Run the migration

1. Open **SQL Editor → New query**.
2. Paste the whole of `supabase/migrations/0001_two_eight.sql` and run it.
   It creates the `records` table with row level security, the `push_records` and
   `delete_my_account` functions, the private `media` bucket and its storage policies.
   Running it a second time is safe.
   (With the Supabase CLI instead: `supabase link` then `supabase db push`.)
3. Check under **Database → Tables** that `records` shows "RLS enabled", and under
   **Storage** that the bucket `media` exists and is **not** public.

## 3. The media bucket

The migration creates it. If you prefer to create it by hand: **Storage → New bucket**,
name `media`, Public **off**, allowed MIME types `video/*`.

File size: the migration asks for 2 GB per file, but the project-wide upload limit
(**Storage → Settings**) applies on top. On the Free plan that limit is 50 MB per file;
larger videos need a paid plan and a raised limit. Uploads are resumable (TUS, 6 MB chunks),
so an interrupted upload continues where it stopped for up to 24 hours.

## 4. Sign-in by email code

1. **Authentication → Sign In / Providers → Email**: enabled. "Confirm email" may stay on.
2. **Authentication → Emails → Templates → Magic Link**: the app asks the user to type a
   code, so the template must contain the code, e.g.
   `<p>Your Two-Eight code: {{ .Token }}</p>`. (Without `{{ .Token }}` the mail only has a link.)
3. **Authentication → URL Configuration**: set the Site URL to the address the app runs at.
4. The built-in mail sender is rate limited and meant for testing. For real use, configure
   your own SMTP server under **Authentication → Emails → SMTP Settings**.

## 5. Environment variables

From **Project Settings → API**, copy the Project URL and the **anon / publishable** key.

```bash
# .env.local (never commit it)
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon or sb_publishable_… key>
```

On Vercel: **Project → Settings → Environment Variables**, add both, and redeploy (they are
built into the client bundle).

Only the anon key ever goes to the browser; row level security is what protects the data.
**Never** put the `service_role` / `sb_secret_…` key in any `NEXT_PUBLIC_` variable. The app
refuses to enable sync if it detects one there. The app does not use the service-role key at all.

Without both variables, the app does not load the Supabase library and shows no cloud controls.

## 6. Deleting everything

- **From the app** (Settings → delete cloud data and account): removes every video of yours
  from the bucket through the Storage API, then calls `delete_my_account`, which deletes all
  your rows and your auth user, then signs out. Data on the device is kept.
  `delete_my_account` refuses to run while any of your videos are still in the bucket, so an
  account cannot disappear while its files stay behind.
- **One video**: deleting its cloud copy in the app removes the object.
- **By hand**: delete your files under **Storage → media → <your user id>/**, then the user
  under **Authentication → Users** (that also deletes the rows, via a cascading foreign key).
- **Everything**: delete the project under **Project Settings → General**.

## Costs

The Free plan covers a personal library of metadata comfortably, but has small storage and
egress quotas (and the 50 MB per-file limit) and pauses inactive projects. Storing and
streaming many videos needs a paid plan, billed by stored GB and egress. Check current
prices on supabase.com before uploading a large library. Metadata sync alone costs very little.

## Testing the row level security locally

`supabase/tests/run-rls-tests.sh` starts a throwaway PostgreSQL cluster in a temp directory
(unix socket only, nothing listens on TCP), loads `shim.sql` (minimal stand-ins for Supabase's
roles `anon` / `authenticated`, `auth.uid()` and `storage.objects`), applies the migration
twice as a non-superuser, runs `rls.test.sql` and a two-session concurrency check, then stops
the server and deletes the directory.

```bash
bash supabase/tests/run-rls-tests.sh
# PG_BIN=/usr/lib/postgresql/16/bin   when the binaries are not found automatically
# PG_OS_USER=postgres                 OS user for the server when run as root
# MIGRATION_FILE=broken.sql           point the tests at a deliberately broken copy (mutation check)
```

It needs the PostgreSQL server binaries (`initdb`, `pg_ctl`, `psql`). It exits 0 only if every
assertion passed and the expected number of assertions ran. It shows that user A cannot read or
change user B's rows or files, that `anon` can do nothing, that `push_records` applies the
conflict rule (including tombstones and rejected older writes), and that `delete_my_account`
removes only the caller's data. It is a shim, not Supabase: Supabase's real storage service,
PostgREST and auth server are not part of this test.
