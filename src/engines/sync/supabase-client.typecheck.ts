import type { SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseClientLike } from './supabase-backend';

/**
 * Compile-time check (run by `pnpm typecheck`, never imported at run time) that the
 * narrow `SupabaseClientLike` used by supabase-backend.ts is satisfied by the real
 * supabase-js client, so the cast in `createSupabaseBackend` cannot hide a renamed or
 * re-typed method after a dependency update.
 *
 * The whole client cannot be assigned in one go (supabase-js's generics exceed the
 * compiler's instantiation depth), so every part the backend calls is checked on its own:
 * auth and storage structurally, the query builders by making the exact call chains the
 * backend makes and checking what they settle to.
 */

type Bucket = ReturnType<SupabaseClientLike['storage']['from']>;
/** What awaiting a records query or an rpc call must produce. */
type Settled = PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;

export function supabaseClientParts(client: SupabaseClient, signal: AbortSignal) {
  const auth: SupabaseClientLike['auth'] = client.auth;
  const bucket: Bucket = client.storage.from('media');
  const pull: Settled = client
    .from('records')
    .select('store,id,updated_at,deleted_at,data,seq')
    .gt('seq', 0)
    .eq('user_id', '00000000-0000-4000-8000-000000000000')
    .order('seq', { ascending: true })
    .limit(1)
    .abortSignal(signal);
  const push: Settled = client.rpc('push_records', { rows: [] }).abortSignal(signal);
  return { auth, bucket, pull, push };
}
