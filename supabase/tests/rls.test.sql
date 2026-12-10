-- Row level security + push_records + delete_my_account tests.
--
-- Run by run-rls-tests.sh as the cluster superuser against a throwaway cluster that
-- has shim.sql and the migration applied. Every check goes through t.ok(), which
-- raises (and thereby stops psql, ON_ERROR_STOP) on the first failed assertion.
--
-- "As user X" always means: set local role authenticated + the JWT `sub` claim,
-- exactly what PostgREST does for a signed-in request.

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off

-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------

create schema t;
create sequence t.n;

create function t.ok(cond boolean, what text) returns void
language plpgsql as $$
begin
  if cond is not true then
    raise exception 'ASSERTION FAILED: %', what;
  end if;
  raise notice 'ok % - %', nextval('t.n'), what;
end
$$;

-- Runs `stmt` as the CURRENT role and asserts it fails with `expected` (SQLSTATE).
create function t.throws(stmt text, expected text, what text) returns void
language plpgsql as $$
declare
  got text;
begin
  begin
    execute stmt;
  exception when others then
    got := sqlstate;
  end;
  perform t.ok(
    got is not distinct from expected,
    what || ' [sqlstate ' || coalesce(got, 'none: statement succeeded') || ', expected ' || expected || ']'
  );
end
$$;

grant usage on schema t to public;
grant execute on all functions in schema t to public;
grant usage on sequence t.n to public;

-- ---------------------------------------------------------------------------
-- fixtures: three users, rows for A and B, one media object each
-- ---------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'a@example.test'),
  ('00000000-0000-4000-8000-00000000000b', 'b@example.test'),
  ('00000000-0000-4000-8000-00000000000c', 'c@example.test');

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
do $$
declare
  n bigint;
begin
  select count(*) into n from public.push_records('[
    {"store":"projects","id":"a-1","updated_at":1000,"deleted_at":null,"data":{"id":"a-1","owner":"A"}},
    {"store":"sections","id":"a-2","updated_at":1000,"deleted_at":null,"data":{"id":"a-2","owner":"A"}}
  ]'::jsonb) as p where p.accepted;
  perform t.ok(n = 2, 'fixture: A pushes two rows through push_records');
end
$$;
-- A direct insert relies on the column default for user_id.
insert into public.records (store, id, updated_at, data)
values ('bookmarks', 'a-3', 1000, '{"id":"a-3","owner":"A"}');
insert into storage.objects (bucket_id, name)
values ('media', '00000000-0000-4000-8000-00000000000a/blob-a');
commit;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
do $$
declare
  n bigint;
begin
  select count(*) into n from public.push_records('[
    {"store":"projects","id":"b-1","updated_at":1000,"deleted_at":null,"data":{"id":"b-1","owner":"B"}},
    {"store":"sections","id":"b-2","updated_at":1000,"deleted_at":null,"data":{"id":"b-2","owner":"B"}}
  ]'::jsonb) as p where p.accepted;
  perform t.ok(n = 2, 'fixture: B pushes two rows through push_records');
end
$$;
insert into storage.objects (bucket_id, name)
values ('media', '00000000-0000-4000-8000-00000000000b/blob-b');
commit;

-- ---------------------------------------------------------------------------
-- 1. catalog: what the migration is supposed to have set up
-- ---------------------------------------------------------------------------

do $$
begin
  perform t.ok(
    (select c.relrowsecurity and c.relforcerowsecurity from pg_class c where c.oid = 'public.records'::regclass),
    'records: row level security is enabled AND forced');
  perform t.ok(
    (select count(*) = 4 from pg_policies where schemaname = 'public' and tablename = 'records'),
    'records: exactly 4 policies (re-running the migration does not duplicate them)');
  perform t.ok(
    (select bool_and(roles = '{authenticated}') from pg_policies where schemaname = 'public' and tablename = 'records'),
    'records: every policy targets role authenticated only');
  perform t.ok(
    (select count(*) = 2 and bool_and(with_check ~ 'user_id = .*auth\.uid\(\)')
       from pg_policies
      where schemaname = 'public' and tablename = 'records' and cmd in ('INSERT', 'UPDATE')),
    'records: the insert and update policies both carry WITH CHECK (user_id = auth.uid())');
  perform t.ok(
    (select count(*) = 4 from pg_policies
      where schemaname = 'storage' and tablename = 'objects' and policyname like 'two_eight_media_%'
        and roles = '{authenticated}'),
    'storage.objects: exactly 4 media policies, authenticated only');
  perform t.ok(
    not has_table_privilege('anon', 'public.records', 'select')
    and not has_table_privilege('anon', 'public.records', 'insert')
    and not has_table_privilege('anon', 'public.records', 'update')
    and not has_table_privilege('anon', 'public.records', 'delete'),
    'records: anon holds no table privilege (default grants were revoked)');
  perform t.ok(
    not has_table_privilege('authenticated', 'public.records', 'truncate')
    and not has_table_privilege('authenticated', 'public.records', 'references')
    and not has_table_privilege('authenticated', 'public.records', 'trigger'),
    'records: authenticated has DML only (no truncate / references / trigger)');
  perform t.ok(
    not has_function_privilege('anon', 'public.push_records(jsonb, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.delete_my_account()', 'execute')
    and has_function_privilege('authenticated', 'public.push_records(jsonb, uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.delete_my_account()', 'execute'),
    'functions: executable by authenticated, not by anon');
  perform t.ok(
    (select not p.prosecdef from pg_proc p where p.oid = 'public.push_records(jsonb, uuid)'::regprocedure),
    'push_records is SECURITY INVOKER (RLS applies inside it)');
  perform t.ok(
    (select count(*) = 1 from pg_proc p where p.proname = 'push_records' and p.pronamespace = 'public'::regnamespace),
    'push_records has exactly one overload (an RPC call by name is unambiguous)');
  perform t.ok(
    (select p.prosecdef and p.proconfig @> array['search_path=""']
       from pg_proc p where p.oid = 'public.delete_my_account()'::regprocedure),
    'delete_my_account is SECURITY DEFINER with a pinned, empty search_path');
  perform t.ok(
    (select b.public is false and b.file_size_limit > 0 and b.allowed_mime_types = array['video/*']
       from storage.buckets b where b.id = 'media'),
    'bucket media: private, size-limited, video/* only');
end
$$;

-- ---------------------------------------------------------------------------
-- 2. user A cannot read or change user B's records
-- ---------------------------------------------------------------------------

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
do $$
declare
  n bigint;
begin
  perform t.ok(
    (select count(*) = 3 from public.records),
    'A: an unfiltered select returns exactly A''s 3 rows');
  perform t.ok(
    (select count(*) = 0 from public.records where user_id = '00000000-0000-4000-8000-00000000000b'),
    'A: selecting B''s rows by user_id returns nothing');
  perform t.ok(
    (select count(*) = 0 from public.records where id in ('b-1', 'b-2')),
    'A: selecting B''s rows by id returns nothing');
  perform t.ok(
    (select count(*) = 0 from public.records where seq > 0 and user_id <> auth.uid()),
    'A: pull-by-cursor from 0 never contains another user''s row');

  update public.records set data = '{"hacked":true}', updated_at = 999999
    where user_id = '00000000-0000-4000-8000-00000000000b';
  get diagnostics n = row_count;
  perform t.ok(n = 0, 'A: update aimed at B''s rows changes 0 rows');

  update public.records set data = '{"hacked":true}' where id = 'b-1';
  get diagnostics n = row_count;
  perform t.ok(n = 0, 'A: update by B''s row id changes 0 rows');

  delete from public.records where user_id = '00000000-0000-4000-8000-00000000000b';
  get diagnostics n = row_count;
  perform t.ok(n = 0, 'A: delete aimed at B''s rows removes 0 rows');

  perform t.throws(
    $q$insert into public.records (user_id, store, id, updated_at, data)
       values ('00000000-0000-4000-8000-00000000000b', 'projects', 'forged', 1, '{"id":"forged"}')$q$,
    '42501', 'A: insert with B''s user_id is rejected by RLS');
  perform t.throws(
    $q$update public.records set user_id = '00000000-0000-4000-8000-00000000000b' where id = 'a-1'$q$,
    '42501', 'A: cannot hand an own row over to B (update with check)');

  -- Same (store, id) as B's row: A gets an own row, B's is not overwritten.
  perform t.ok(
    (select p.accepted from public.push_records(
       '[{"store":"projects","id":"b-1","updated_at":5000,"deleted_at":null,"data":{"id":"b-1","owner":"A"}}]'::jsonb) p),
    'A: pushing an id that B also uses creates A''s own row');
  perform t.ok(
    (select user_id = auth.uid() from public.records where id = 'a-3'),
    'A: direct insert without user_id is stamped with A''s id by the column default');

  -- expected_user, called with named arguments exactly like PostgREST does.
  perform t.ok(
    (select p.accepted from public.push_records(
       rows => '[{"store":"bookmarks","id":"a-exp","updated_at":1000,"deleted_at":null,"data":{"id":"a-exp","owner":"A"}}]'::jsonb,
       expected_user => '00000000-0000-4000-8000-00000000000a'::uuid) p),
    'A: push_records with expected_user = A (named arguments, as PostgREST calls it) is accepted');
  perform t.throws(
    $q$select * from public.push_records(
         rows => '[{"store":"projects","id":"b-1","updated_at":9000,"deleted_at":null,"data":{"id":"b-1","owner":"A"}}]'::jsonb,
         expected_user => '00000000-0000-4000-8000-00000000000b'::uuid)$q$,
    '28000', 'A: push_records refuses when expected_user is not the session''s user (account switched mid-sync)');
end
$$;
commit;

do $$
begin
  perform t.ok(
    (select count(*) = 2 and bool_and(data ->> 'owner' = 'B') and bool_and(updated_at = 1000)
       from public.records where user_id = '00000000-0000-4000-8000-00000000000b'),
    'superuser check: B''s rows are all still there and unchanged');
  perform t.ok(
    (select count(*) = 0 from public.records where id = 'forged'),
    'superuser check: the forged row was never written');
end
$$;

-- ---------------------------------------------------------------------------
-- 3. anon and claim-less sessions
-- ---------------------------------------------------------------------------

begin;
set local role anon;
do $$
begin
  perform t.throws($q$select count(*) from public.records$q$, '42501', 'anon: select is denied');
  perform t.throws(
    $q$insert into public.records (user_id, store, id, updated_at, data)
       values ('00000000-0000-4000-8000-00000000000a', 'projects', 'anon-1', 1, '{"id":"anon-1"}')$q$,
    '42501', 'anon: insert is denied');
  perform t.throws($q$update public.records set updated_at = 1$q$, '42501', 'anon: update is denied');
  perform t.throws($q$delete from public.records$q$, '42501', 'anon: delete is denied');
  perform t.throws(
    $q$select * from public.push_records('[{"store":"projects","id":"anon-2","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb)$q$,
    '42501', 'anon: push_records is not executable');
  perform t.throws($q$select public.delete_my_account()$q$, '42501', 'anon: delete_my_account is not executable');
  perform t.throws($q$select nextval('public.records_seq')$q$, '42501', 'anon: cannot touch the cursor sequence');
end
$$;
rollback;

-- Defence in depth: even if somebody later grants table access to anon by mistake,
-- RLS alone still shows nothing and accepts nothing (no policy names anon).
begin;
grant select, insert, update, delete on public.records to anon;
grant execute on function public.push_records(jsonb, uuid) to anon;
grant usage on sequence public.records_seq to anon;
set local role anon;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
do $$
declare
  n bigint;
begin
  perform t.ok((select count(*) = 0 from public.records), 'anon + leaked grant: RLS still returns 0 rows');
  perform t.throws(
    $q$insert into public.records (user_id, store, id, updated_at, data)
       values ('00000000-0000-4000-8000-00000000000a', 'projects', 'anon-3', 1, '{"id":"anon-3"}')$q$,
    '42501', 'anon + leaked grant: RLS still rejects inserts');
  update public.records set updated_at = 1;
  get diagnostics n = row_count;
  perform t.ok(n = 0, 'anon + leaked grant: update changes 0 rows');
  delete from public.records;
  get diagnostics n = row_count;
  perform t.ok(n = 0, 'anon + leaked grant: delete removes 0 rows');
  perform t.throws(
    $q$select * from public.push_records('[{"store":"projects","id":"anon-4","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb)$q$,
    '42501', 'anon + leaked grant: push_records still cannot write (RLS inside SECURITY INVOKER)');
end
$$;
rollback;

begin;
set local role authenticated;
-- no sub claim at all: auth.uid() is null
do $$
begin
  perform t.ok(auth.uid() is null, 'no claim: auth.uid() is null');
  perform t.ok((select count(*) = 0 from public.records), 'authenticated without a sub claim sees 0 rows');
  perform t.throws(
    $q$select * from public.push_records('[{"store":"projects","id":"x","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb)$q$,
    '28000', 'authenticated without a sub claim: push_records refuses');
  perform t.throws($q$select public.delete_my_account()$q$, '28000',
    'authenticated without a sub claim: delete_my_account refuses');
end
$$;
rollback;

-- ---------------------------------------------------------------------------
-- 4. constraints and batch limits
-- ---------------------------------------------------------------------------

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
do $$
begin
  perform t.throws(
    $q$insert into public.records (store, id, updated_at, data) values ('users', 'x', 1, '{}')$q$,
    '23514', 'store check: direct insert into an unknown store is rejected');
  perform t.throws(
    $q$select * from public.push_records('[{"store":"analyses","id":"x","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb)$q$,
    '23514', 'store check: push_records into an unknown store is rejected');
  perform t.ok(
    (select p.accepted from public.push_records(
       '[{"store":"settings","id":"app","updated_at":1,"deleted_at":null,"data":{"theme":"dark"}}]'::jsonb) p),
    'store check: the settings store is allowed');
  perform t.throws(
    $q$select * from public.push_records('[{"store":"projects","id":"../etc passwd","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb)$q$,
    '23514', 'id check: ids outside [A-Za-z0-9_.:-] are rejected');
  perform t.throws(
    $q$select * from public.push_records('[{"store":"projects","id":"arr","updated_at":1,"deleted_at":null,"data":[1,2]}]'::jsonb)$q$,
    '23514', 'data check: data must be a JSON object');
  perform t.throws(
    $q$select * from public.push_records('[{"store":"projects","id":"neg","updated_at":-5,"deleted_at":null,"data":{}}]'::jsonb)$q$,
    '23514', 'time check: negative updated_at is rejected');
  perform t.throws(
    $q$select * from public.push_records(jsonb_build_array(jsonb_build_object(
         'store', 'projects', 'id', 'huge', 'updated_at', 1, 'deleted_at', null,
         'data', jsonb_build_object('blob', (select string_agg(md5(i::text), '') from generate_series(1, 40000) i)))))$q$,
    '23514', 'size guard: a 1.28 MB payload is rejected');
  -- 17 499 md5 strings = 559 968 characters: exactly the largest `{"blob": ...}` row the
  -- client sends (estimateJsonbBytes = 32 + length <= MAX_REMOTE_ROW_BYTES = 560 000).
  perform t.ok(
    (select p.accepted from public.push_records(jsonb_build_array(jsonb_build_object(
       'store', 'projects', 'id', 'big-ok', 'updated_at', 1, 'deleted_at', null,
       'data', jsonb_build_object('blob', (select string_agg(md5(i::text), '') from generate_series(1, 17499) i))))) p),
    'size guard: the largest row the client sends (560 kB) is accepted');
  perform t.throws(
    $q$select * from public.push_records((
         select jsonb_agg(jsonb_build_object('store', 'bookmarks', 'id', 'bulk-' || i, 'updated_at', 1, 'deleted_at', null, 'data', '{}'::jsonb))
         from generate_series(1, 501) i))$q$,
    '22023', 'batch limit: 501 rows in one call are rejected');
  perform t.ok(
    (select count(*) = 500 and bool_and(p.accepted) from public.push_records((
       select jsonb_agg(jsonb_build_object('store', 'bookmarks', 'id', 'bulk-' || i, 'updated_at', 1, 'deleted_at', null, 'data', '{}'::jsonb))
       from generate_series(1, 500) i)) p),
    'batch limit: exactly 500 rows are accepted');
  perform t.throws(
    $q$select * from public.push_records('{"store":"projects"}'::jsonb)$q$,
    '22023', 'push_records: a non-array argument is rejected');
end
$$;
rollback;

-- ---------------------------------------------------------------------------
-- 5. last-writer-wins inside push_records, seq, pull by cursor
-- ---------------------------------------------------------------------------

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
do $$
declare
  r record;
  c0 bigint;
  s1 bigint;
  s2 bigint;
  s3 bigint;
  s4 bigint;
  c1 bigint;
  ids text[];
begin
  select coalesce(max(seq), 0) into c0 from public.records;

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":100,"deleted_at":null,"data":{"id":"lww","v":1}}]'::jsonb);
  perform t.ok(r.accepted and r.store = 'projects' and r.id = 'lww' and r.seq > c0,
    'LWW: a new row is accepted and gets a seq above every existing one');
  s1 := r.seq;

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":200,"deleted_at":null,"data":{"id":"lww","v":2}}]'::jsonb);
  perform t.ok(r.accepted and r.seq > s1, 'LWW: a newer updated_at wins and seq increases');
  s2 := r.seq;
  perform t.ok(
    (select data ->> 'v' = '2' and updated_at = 200 and seq = s2 from public.records where store = 'projects' and id = 'lww'),
    'LWW: the stored row now carries the newer data, timestamp and seq');

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":150,"deleted_at":null,"data":{"id":"lww","v":3}}]'::jsonb);
  perform t.ok(r.accepted is false and r.seq = s2,
    'LWW: an older updated_at is rejected and the stored seq is reported back');
  perform t.ok(
    (select data ->> 'v' = '2' and updated_at = 200 and seq = s2 from public.records where store = 'projects' and id = 'lww'),
    'LWW: a rejected push leaves data, timestamp and seq untouched');

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":200,"deleted_at":null,"data":{"id":"lww","v":4}}]'::jsonb);
  perform t.ok(r.accepted is false
    and (select data ->> 'v' = '2' from public.records where store = 'projects' and id = 'lww'),
    'LWW: exact tie, live vs live -> the stored row wins');

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":200,"deleted_at":200,"data":{"id":"lww","deletedAt":200}}]'::jsonb);
  perform t.ok(r.accepted and r.seq > s2
    and (select deleted_at = 200 from public.records where store = 'projects' and id = 'lww'),
    'LWW: exact tie, incoming tombstone vs stored live row -> the tombstone wins');
  s3 := r.seq;

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":200,"deleted_at":null,"data":{"id":"lww","v":5}}]'::jsonb);
  perform t.ok(r.accepted is false
    and (select deleted_at = 200 and seq = s3 from public.records where store = 'projects' and id = 'lww'),
    'LWW: exact tie, incoming live row vs stored tombstone -> the tombstone stays');

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":200,"deleted_at":200,"data":{"id":"lww","deletedAt":200,"again":true}}]'::jsonb);
  perform t.ok(r.accepted is false and r.seq = s3,
    'LWW: exact tie, tombstone vs tombstone -> the stored row wins');

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":199,"deleted_at":null,"data":{"id":"lww","v":6}}]'::jsonb);
  perform t.ok(r.accepted is false
    and (select deleted_at = 200 from public.records where store = 'projects' and id = 'lww'),
    'LWW: an edit older than the tombstone does not resurrect the row');

  select * into r from public.push_records(
    '[{"store":"projects","id":"lww","updated_at":300,"deleted_at":null,"data":{"id":"lww","v":7}}]'::jsonb);
  perform t.ok(r.accepted and r.seq > s3
    and (select deleted_at is null and data ->> 'v' = '7' from public.records where store = 'projects' and id = 'lww'),
    'LWW: a strictly newer live row replaces a tombstone');
  s4 := r.seq;

  -- pull by cursor
  c1 := s4;
  select array_agg(p.id order by p.seq) into ids from public.push_records('[
    {"store":"sections","id":"pull-1","updated_at":10,"deleted_at":null,"data":{"id":"pull-1"}},
    {"store":"projects","id":"lww","updated_at":250,"deleted_at":null,"data":{"id":"lww","v":8}},
    {"store":"sections","id":"pull-2","updated_at":10,"deleted_at":null,"data":{"id":"pull-2"}},
    {"store":"sections","id":"pull-2","updated_at":10,"deleted_at":null,"data":{"id":"pull-2","dup":true}}
  ]'::jsonb) p where p.accepted;
  perform t.ok(ids = array['pull-1', 'pull-2'],
    'push_records: mixed batch reports per-row results (stale row and in-batch duplicate rejected)');
  perform t.ok(
    (select array_agg(id order by seq) = array['pull-1', 'pull-2'] from public.records where seq > c1),
    'pull: seq > cursor returns exactly the rows accepted after the cursor, in seq order');
  perform t.ok(
    (select count(*) = 0 from public.records where seq > (select max(seq) from public.records)),
    'pull: nothing is returned at the head of the log');
  perform t.ok(
    (select count(*) = 1 from public.records where seq > c0 and store = 'projects' and id = 'lww'),
    'pull: a row rewritten several times appears once, under its latest seq');

  -- seq cannot be chosen by the client
  update public.records set seq = 1, server_updated_at = '2000-01-01' where store = 'sections' and id = 'pull-1';
  perform t.ok(
    (select seq > (select max(seq) from public.records where not (store = 'sections' and id = 'pull-1'))
            and server_updated_at > '2020-01-01'
       from public.records where store = 'sections' and id = 'pull-1'),
    'seq: a direct update cannot set seq or server_updated_at; the trigger re-stamps both');
  perform t.throws(
    $q$insert into public.records (store, id, updated_at, data, seq) values ('sections', 'pull-1', 1, '{}', 1)$q$,
    '23505', 'primary key: a second row for the same (user, store, id) is impossible');
end
$$;
commit;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
do $$
begin
  perform t.ok(
    (select count(*) = 2 and bool_and(data ->> 'owner' = 'B') from public.records where seq > 0),
    'pull as B from cursor 0: only B''s 2 rows, none of the rows A wrote meanwhile');
end
$$;
commit;

-- ---------------------------------------------------------------------------
-- 6. storage.objects policies (bucket media, path <user id>/<blobKey>)
-- ---------------------------------------------------------------------------

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
do $$
declare
  n bigint;
begin
  perform t.ok(
    (select count(*) = 1 and bool_and(name = '00000000-0000-4000-8000-00000000000a/blob-a') from storage.objects),
    'storage: A lists only the object under A''s own folder');
  perform t.ok(
    (select count(*) = 0 from storage.objects where name like '00000000-0000-4000-8000-00000000000b/%'),
    'storage: A cannot read objects under B''s folder');
  perform t.throws(
    $q$insert into storage.objects (bucket_id, name) values ('media', '00000000-0000-4000-8000-00000000000b/planted')$q$,
    '42501', 'storage: A cannot insert under B''s folder');
  perform t.throws(
    $q$insert into storage.objects (bucket_id, name) values ('media', 'loose-file')$q$,
    '42501', 'storage: A cannot insert at the bucket root (no user folder)');
  perform t.throws(
    $q$insert into storage.objects (bucket_id, name) values ('media', 'x/00000000-0000-4000-8000-00000000000a/blob')$q$,
    '42501', 'storage: the user id must be the FIRST path segment');
  perform t.throws(
    $q$insert into storage.objects (bucket_id, name) values ('other', '00000000-0000-4000-8000-00000000000a/blob')$q$,
    '42501', 'storage: A cannot insert into another bucket, even under an own-id folder');
  perform t.throws(
    $q$update storage.objects set name = '00000000-0000-4000-8000-00000000000b/moved'
        where name = '00000000-0000-4000-8000-00000000000a/blob-a'$q$,
    '42501', 'storage: A cannot move an own object into B''s folder');

  update storage.objects set metadata = '{"hacked":true}' where name like '00000000-0000-4000-8000-00000000000b/%';
  get diagnostics n = row_count;
  perform t.ok(n = 0, 'storage: A''s update aimed at B''s object changes 0 rows');
  delete from storage.objects where name like '00000000-0000-4000-8000-00000000000b/%';
  get diagnostics n = row_count;
  perform t.ok(n = 0, 'storage: A''s delete aimed at B''s object removes 0 rows');

  insert into storage.objects (bucket_id, name) values ('media', '00000000-0000-4000-8000-00000000000a/blob-a2');
  update storage.objects set metadata = '{"size":1}' where name = '00000000-0000-4000-8000-00000000000a/blob-a2';
  get diagnostics n = row_count;
  perform t.ok(n = 1, 'storage: A can insert and update under A''s own folder');
  delete from storage.objects where name = '00000000-0000-4000-8000-00000000000a/blob-a2';
  get diagnostics n = row_count;
  perform t.ok(n = 1, 'storage: A can delete under A''s own folder');
end
$$;
commit;

begin;
set local role anon;
do $$
begin
  perform t.ok((select count(*) = 0 from storage.objects), 'storage: anon sees no object');
  perform t.throws(
    $q$insert into storage.objects (bucket_id, name) values ('media', '00000000-0000-4000-8000-00000000000a/anon')$q$,
    '42501', 'storage: anon cannot insert');
end
$$;
rollback;

do $$
begin
  perform t.ok(
    (select count(*) = 1 and bool_and(metadata is null) from storage.objects
      where name = '00000000-0000-4000-8000-00000000000b/blob-b'),
    'superuser check: B''s object is still there and unchanged');
end
$$;

-- ---------------------------------------------------------------------------
-- 7. delete_my_account removes the caller and nothing else
-- ---------------------------------------------------------------------------

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
do $$
begin
  perform t.throws($q$select public.delete_my_account()$q$, 'P0001',
    'delete_my_account: refuses while the caller still has media objects');
end
$$;
commit;

do $$
begin
  perform t.ok(
    (select count(*) = 1 from auth.users where id = '00000000-0000-4000-8000-00000000000a')
    and (select count(*) > 0 from public.records where user_id = '00000000-0000-4000-8000-00000000000a'),
    'superuser check: the refused call deleted nothing');
end
$$;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
-- What the client does first, through the Storage API:
delete from storage.objects where name like '00000000-0000-4000-8000-00000000000a/%';
do $$
begin
  perform public.delete_my_account();
  perform t.ok((select count(*) = 0 from public.records), 'delete_my_account: the caller sees no rows afterwards');
end
$$;
commit;

do $$
begin
  perform t.ok(
    (select count(*) = 0 from auth.users where id = '00000000-0000-4000-8000-00000000000a'),
    'delete_my_account: the caller''s auth.users row is gone');
  perform t.ok(
    (select count(*) = 0 from public.records where user_id = '00000000-0000-4000-8000-00000000000a'),
    'delete_my_account: every record of the caller is gone');
  perform t.ok(
    (select count(*) = 2 from auth.users
      where id in ('00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000c')),
    'delete_my_account: other users still exist');
  perform t.ok(
    (select count(*) = 2 and bool_and(data ->> 'owner' = 'B') from public.records
      where user_id = '00000000-0000-4000-8000-00000000000b'),
    'delete_my_account: B''s records are untouched');
  perform t.ok(
    (select count(*) = 1 from storage.objects where name = '00000000-0000-4000-8000-00000000000b/blob-b'),
    'delete_my_account: B''s media object is untouched');
end
$$;

-- Deleting a user straight from auth.users (dashboard) cascades to their records.
insert into auth.users (id, email) values ('00000000-0000-4000-8000-00000000000d', 'd@example.test');
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000d';
insert into public.records (store, id, updated_at, data) values ('projects', 'd-1', 1, '{"id":"d-1"}');
commit;
delete from auth.users where id = '00000000-0000-4000-8000-00000000000d';
do $$
begin
  perform t.ok(
    (select count(*) = 0 from public.records where user_id = '00000000-0000-4000-8000-00000000000d'),
    'foreign key: removing a user from auth.users cascades to their records');
end
$$;
