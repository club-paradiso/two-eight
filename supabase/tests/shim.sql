-- Minimal stand-in for the parts of a Supabase project that
-- supabase/migrations/0001_two_eight.sql touches. Test use only.
--
-- It is NOT Supabase. It reproduces, as closely as a bare PostgreSQL allows:
--   * the API roles (anon, authenticated, service_role) and a non-superuser
--     `postgres` role that owns `public` and runs migrations, like the SQL editor does;
--   * Supabase's permissive default privileges on `public` (ALL to every API role),
--     so the migration's explicit revokes are what is being tested;
--   * auth.users + auth.uid() reading the JWT claims that PostgREST sets;
--   * storage.buckets / storage.objects (RLS already on, no policies) + storage.foldername().
--
-- Run as the cluster superuser.

-- --- roles -----------------------------------------------------------------

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role authenticator login noinherit;
grant anon, authenticated, service_role to authenticator;

create role supabase_auth_admin nologin noinherit createrole;
create role supabase_storage_admin nologin noinherit createrole;

-- On Supabase `postgres` is not a superuser but may bypass RLS.
create role postgres login createdb createrole bypassrls;
alter schema public owner to postgres;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on functions to anon, authenticated, service_role;

-- --- auth ------------------------------------------------------------------

create schema auth authorization supabase_auth_admin;

create table auth.users (
  id    uuid primary key,
  email text
);
alter table auth.users owner to supabase_auth_admin;

-- Same resolution order as Supabase's auth.uid().
create function auth.uid()
returns uuid
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
alter function auth.uid() owner to supabase_auth_admin;

grant usage on schema auth to anon, authenticated, service_role, postgres;
grant execute on function auth.uid() to public;
grant all on auth.users to postgres, service_role;

-- --- storage ---------------------------------------------------------------

create schema storage authorization supabase_storage_admin;

create table storage.buckets (
  id                 text primary key,
  name               text not null unique,
  owner              uuid,
  public             boolean default false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  created_at         timestamptz default now(),
  updated_at         timestamptz default now()
);

create table storage.objects (
  id         uuid primary key default gen_random_uuid(),
  bucket_id  text references storage.buckets (id),
  name       text,
  owner      uuid,
  owner_id   text,
  metadata   jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (bucket_id, name)
);

alter table storage.buckets owner to supabase_storage_admin;
alter table storage.objects owner to supabase_storage_admin;

-- Supabase ships both tables with RLS enabled and no policies.
alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;

-- Same body as Supabase's helper: every path segment except the file name.
create function storage.foldername(name text)
returns text[]
language plpgsql
immutable
as $$
declare
  _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1 : array_length(_parts, 1) - 1];
end
$$;
alter function storage.foldername(text) owner to supabase_storage_admin;

grant usage on schema storage to anon, authenticated, service_role, postgres;
grant execute on function storage.foldername(text) to public;
grant all on storage.buckets, storage.objects to anon, authenticated, service_role, postgres;

-- On Supabase the `postgres` role may create policies on storage.objects without
-- owning it (supautils `policy_grants`). Plain PostgreSQL has no such switch, so the
-- shim gives `postgres` membership in the owning role instead.
grant supabase_storage_admin to postgres;
