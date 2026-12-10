-- Two-Eight — optional cloud sync schema.
--
-- One generic table holds every synced record as JSON. The client is the only
-- writer and the only reader of its own rows; row level security is the whole
-- access model (there is no server-side code besides the two functions below).
--
-- Conflict policy (must match src/engines/sync/conflict.ts):
--   record-level last-writer-wins on the client clock (`updated_at`, ms);
--   on an exact tie a tombstone (`deleted_at` set) beats a live row;
--   on any other tie the row already stored here wins, so every device
--   converges on the server's copy.
--
-- The file is written so it can be re-run safely (SQL editor or `supabase db push`).
-- It deliberately does NOT run `alter table storage.objects ...`: on Supabase that
-- table belongs to the storage service and already has row level security enabled.

-- ---------------------------------------------------------------------------
-- records
-- ---------------------------------------------------------------------------

-- Server-side change cursor. A plain sequence (not an identity column) because the
-- value has to be re-assigned on every accepted write. Never give it CACHE > 1:
-- pull-by-cursor relies on values being handed out in real-time order.
create sequence if not exists public.records_seq as bigint;

create table if not exists public.records (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  store             text        not null,
  id                text        not null,
  -- Client clock, milliseconds since epoch. Decides conflicts.
  updated_at        bigint      not null,
  -- Tombstone marker (client clock). Deletions are rows, never missing rows.
  deleted_at        bigint,
  data              jsonb       not null,
  -- Monotonic per accepted write; clients pull `where seq > :cursor order by seq`.
  seq               bigint      not null default nextval('public.records_seq'),
  server_updated_at timestamptz not null default now(),

  constraint records_pkey primary key (user_id, store, id),
  constraint records_store_check check (
    store in (
      'projects', 'sources', 'sections', 'beatGrids', 'bookmarks',
      'keyframes', 'sessions', 'collections', 'settings'
    )
  ),
  constraint records_id_check check (id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  constraint records_time_check check (updated_at >= 0 and (deleted_at is null or deleted_at >= 0)),
  constraint records_data_object_check check (jsonb_typeof(data) = 'object'),
  -- Size guard: metadata only. Videos never go here (see the `media` bucket below).
  constraint records_data_size_check check (pg_column_size(data) < 600000)
);

alter sequence public.records_seq owned by public.records.seq;

create index if not exists records_user_seq_idx on public.records (user_id, seq);

-- Every accepted write (insert or update, through push_records or directly) gets a
-- fresh `seq`, so clients can never choose or keep one.
--
-- The advisory lock serialises writers PER USER until their transaction ends. Without
-- it two devices of one user pushing at the same moment could commit out of `seq`
-- order (the later number first); a third device pulling in between would move its
-- cursor past the still-uncommitted lower number and never see that row. With the
-- lock, one user's rows always become visible in `seq` order.
create or replace function public.records_stamp()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('two_eight.records:' || new.user_id::text, 0)
  );
  new.seq := pg_catalog.nextval('public.records_seq'::pg_catalog.regclass);
  new.server_updated_at := pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists records_stamp on public.records;
create trigger records_stamp
  before insert or update on public.records
  for each row execute function public.records_stamp();

-- Privileges: nothing for anon / public; the minimum for signed-in users.
-- (Supabase's default privileges may have granted more; state it explicitly.)
revoke all on table public.records from public, anon, authenticated;
grant select, insert, update, delete on table public.records to authenticated;
revoke all on sequence public.records_seq from public, anon, authenticated;
grant usage on sequence public.records_seq to authenticated;
revoke all on function public.records_stamp() from public, anon, authenticated;

alter table public.records enable row level security;
alter table public.records force row level security;

drop policy if exists records_select_own on public.records;
create policy records_select_own on public.records
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists records_insert_own on public.records;
create policy records_insert_own on public.records
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists records_update_own on public.records;
create policy records_update_own on public.records
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists records_delete_own on public.records;
create policy records_delete_own on public.records
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- push_records: batched upsert with the last-writer-wins rule applied here
-- ---------------------------------------------------------------------------
--
-- rows: [{ "store": text, "id": text, "updated_at": bigint, "deleted_at": bigint|null, "data": object }, ...]
-- expected_user: the account the client believes it is syncing. When given and the JWT
--   belongs to somebody else (a sign-in that landed mid-sync), the call is refused, so
--   one account's rows can never be written into another account.
-- Returns one line per input row, in input order:
--   accepted = true  -> stored; `seq` is the row's new cursor value
--   accepted = false -> the stored row is newer (or equal); `seq` is the STORED row's
--                       cursor value so the client can tell whether it already pulled it
--
-- security invoker: runs with the caller's privileges, so row level security applies.

-- An earlier draft had a one-argument version; two overloads would make the RPC ambiguous.
drop function if exists public.push_records(jsonb);

create or replace function public.push_records(rows jsonb, expected_user uuid default null)
returns table (store text, id text, accepted boolean, seq bigint)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_seq bigint;
begin
  if v_uid is null then
    raise exception 'push_records: not authenticated' using errcode = '28000';
  end if;
  if expected_user is not null and expected_user <> v_uid then
    raise exception 'push_records: the session belongs to a different user' using errcode = '28000';
  end if;
  if rows is null or pg_catalog.jsonb_typeof(rows) <> 'array' then
    raise exception 'push_records: rows must be a JSON array' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(rows) > 500 then
    raise exception 'push_records: at most 500 rows per call' using errcode = '22023';
  end if;

  -- Same lock as the trigger, taken up front so the whole batch is one unit.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('two_eight.records:' || v_uid::text, 0)
  );

  for v_row in
    select x.store, x.id, x.updated_at, x.deleted_at, x.data
    from pg_catalog.jsonb_to_recordset(rows)
      as x (store text, id text, updated_at bigint, deleted_at bigint, data jsonb)
  loop
    v_seq := null;

    insert into public.records as r (user_id, store, id, updated_at, deleted_at, data)
    values (v_uid, v_row.store, v_row.id, v_row.updated_at, v_row.deleted_at, v_row.data)
    on conflict on constraint records_pkey do update
      set updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at,
          data       = excluded.data
      where excluded.updated_at > r.updated_at
         or (excluded.updated_at = r.updated_at
             and excluded.deleted_at is not null
             and r.deleted_at is null)
    returning r.seq into v_seq;

    if v_seq is not null then
      store := v_row.store;
      id := v_row.id;
      accepted := true;
      seq := v_seq;
    else
      select r.seq into v_seq
      from public.records as r
      where r.user_id = v_uid and r.store = v_row.store and r.id = v_row.id;
      store := v_row.store;
      id := v_row.id;
      accepted := false;
      seq := v_seq;
    end if;
    return next;
  end loop;
end;
$$;

revoke all on function public.push_records(jsonb, uuid) from public, anon;
grant execute on function public.push_records(jsonb, uuid) to authenticated;

-- Pull needs no function: `select store, id, updated_at, deleted_at, data, seq
-- from public.records where seq > :cursor order by seq limit :n` (RLS scopes it).

-- ---------------------------------------------------------------------------
-- Media bucket (private). Object path convention: <user id>/<blobKey>
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', false, 2147483648, array['video/*'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists two_eight_media_select_own on storage.objects;
create policy two_eight_media_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists two_eight_media_insert_own on storage.objects;
create policy two_eight_media_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists two_eight_media_update_own on storage.objects;
create policy two_eight_media_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists two_eight_media_delete_own on storage.objects;
create policy two_eight_media_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- delete_my_account
-- ---------------------------------------------------------------------------
--
-- security definer: it has to delete from auth.users, which callers cannot touch.
-- The only input is the caller's own id from the JWT, and search_path is pinned.
--
-- Media files must be removed through the Storage API FIRST (the client does this):
-- deleting rows of storage.objects with SQL would leave the files themselves behind.
-- To make sure an account can never be deleted while its videos stay in the bucket,
-- the function refuses to run as long as any object remains under the caller's folder.

create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'delete_my_account: not authenticated' using errcode = '28000';
  end if;

  if exists (
    select 1
    from storage.objects as o
    where o.bucket_id = 'media'
      and (storage.foldername(o.name))[1] = v_uid::text
  ) then
    raise exception 'delete_my_account: media objects remain'
      using errcode = 'P0001',
            hint = 'Remove every object under the caller''s folder through the Storage API, then call again.';
  end if;

  delete from public.records as r where r.user_id = v_uid;
  delete from auth.users as u where u.id = v_uid;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
