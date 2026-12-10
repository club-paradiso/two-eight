#!/usr/bin/env bash
# Proves the row level security of supabase/migrations/0001_two_eight.sql against a
# real PostgreSQL — a throwaway local cluster, never a Supabase project.
#
#   bash supabase/tests/run-rls-tests.sh
#
# What it does: initdb in a temp dir -> start on a private unix socket (no TCP) ->
# shim.sql (stand-in for Supabase's roles / auth / storage) -> the migration, twice,
# as a non-superuser `postgres` role -> rls.test.sql -> a two-session concurrency
# check -> stop the server and delete the temp dir (always, also on failure).
#
# Exit code 0 only when every assertion passed AND the expected number ran.
#
# Environment:
#   PG_BIN     directory with initdb / pg_ctl / psql (auto-detected)
#   PG_OS_USER OS user that runs the server when this script runs as root (default: postgres)
#   KEEP_LOG=1 print the server log on success too
#   MIGRATION_FILE  alternative migration file (mutation checks only)

set -u -o pipefail

EXPECTED_ASSERTIONS=102

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# MIGRATION_FILE lets you point the same tests at a deliberately broken copy of the
# migration to see them fail (mutation check). Leave it unset for the real run.
MIGRATION="${MIGRATION_FILE:-$HERE/../migrations/0001_two_eight.sql}"
SHIM="$HERE/shim.sql"
TESTS="$HERE/rls.test.sql"

A=00000000-0000-4000-8000-00000000000a
B=00000000-0000-4000-8000-00000000000b
C=00000000-0000-4000-8000-00000000000c

say() { printf '%s\n' "$*"; }
die() { say "FAIL: $*"; exit 1; }

# --- locate PostgreSQL -------------------------------------------------------

find_pg_bin() {
  if [ -n "${PG_BIN:-}" ]; then say "$PG_BIN"; return; fi
  if command -v pg_config >/dev/null 2>&1 && [ -x "$(pg_config --bindir)/initdb" ]; then
    pg_config --bindir; return
  fi
  local candidate
  for candidate in $(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -t/ -k5 -n -r) \
                   /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin /usr/local/pgsql/bin; do
    if [ -x "$candidate/initdb" ]; then say "$candidate"; return; fi
  done
  if command -v initdb >/dev/null 2>&1; then dirname "$(command -v initdb)"; return; fi
}

PG_BIN_DIR="$(find_pg_bin)"
[ -n "$PG_BIN_DIR" ] && [ -x "$PG_BIN_DIR/initdb" ] || die "PostgreSQL server binaries not found (set PG_BIN)."
PSQL="$PG_BIN_DIR/psql"
[ -x "$PSQL" ] || PSQL="$(command -v psql)" || die "psql not found."
for f in "$MIGRATION" "$SHIM" "$TESTS"; do [ -f "$f" ] || die "missing file: $f"; done

# --- temp cluster ------------------------------------------------------------

WORK="$(mktemp -d "${TMPDIR:-/tmp}/two-eight-pg.XXXXXX")" || die "mktemp failed"
DATA="$WORK/data"
LOG="$WORK/server.log"
OUT="$WORK/out"
mkdir -p "$OUT"
PORT=54329
SUPER=supabase_admin
STARTED=0

# PostgreSQL refuses to run as root: drop to an unprivileged user for the server.
as_pg() { "$@"; }
if [ "$(id -u)" = "0" ]; then
  PG_OS_USER="${PG_OS_USER:-postgres}"
  id "$PG_OS_USER" >/dev/null 2>&1 || die "running as root and OS user '$PG_OS_USER' does not exist (set PG_OS_USER)."
  chown "$PG_OS_USER" "$WORK" || die "cannot chown $WORK"
  chmod 755 "$WORK"
  if command -v runuser >/dev/null 2>&1; then
    as_pg() { runuser -u "$PG_OS_USER" -- "$@"; }
  elif command -v setpriv >/dev/null 2>&1; then
    as_pg() { setpriv --reuid "$PG_OS_USER" --regid "$(id -g "$PG_OS_USER")" --clear-groups -- "$@"; }
  else
    as_pg() { su "$PG_OS_USER" -s /bin/sh -c "$(printf '%q ' "$@")"; }
  fi
  # A TMPDIR inside a root-only directory is unreachable for that user: use /tmp instead.
  if ! as_pg test -w "$WORK" 2>/dev/null; then
    rm -rf "$WORK"
    WORK="$(mktemp -d /tmp/two-eight-pg.XXXXXX)" || die "mktemp failed"
    DATA="$WORK/data"; LOG="$WORK/server.log"; OUT="$WORK/out"
    mkdir -p "$OUT"
    chown "$PG_OS_USER" "$WORK" && chmod 755 "$WORK" || { rm -rf "$WORK"; die "cannot prepare $WORK"; }
    as_pg test -w "$WORK" || { rm -rf "$WORK"; die "OS user '$PG_OS_USER' cannot write to $WORK"; }
  fi
fi

cleanup() {
  local code=$?
  trap - EXIT INT TERM
  [ -n "$(jobs -p)" ] && kill $(jobs -p) 2>/dev/null
  if [ "$STARTED" = "1" ]; then
    as_pg "$PG_BIN_DIR/pg_ctl" -D "$DATA" -m immediate -w stop >/dev/null 2>&1
  fi
  if [ "$code" != "0" ] || [ "${KEEP_LOG:-0}" = "1" ]; then
    if [ -f "$LOG" ]; then say "--- server log (tail) ---"; tail -n 25 "$LOG"; fi
  fi
  rm -rf "$WORK"
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

say "PostgreSQL: $("$PG_BIN_DIR/postgres" --version 2>/dev/null || say unknown)"
say "Temp cluster: $WORK"

as_pg "$PG_BIN_DIR/initdb" -D "$DATA" -U "$SUPER" -A trust -E UTF8 --no-locale >"$OUT/initdb.log" 2>&1 \
  || { cat "$OUT/initdb.log"; die "initdb failed"; }

as_pg "$PG_BIN_DIR/pg_ctl" -D "$DATA" -l "$LOG" -w -t 60 \
  -o "-c listen_addresses='' -c unix_socket_directories='$WORK' -p $PORT -c fsync=off -c max_connections=20" \
  start >"$OUT/start.log" 2>&1 || { cat "$OUT/start.log"; die "could not start PostgreSQL"; }
STARTED=1

# psql as a given database role; trust auth on the private socket.
run_psql() {
  local role="$1"; shift
  PGOPTIONS="-c client_min_messages=notice" "$PSQL" -X -q -v ON_ERROR_STOP=1 \
    -h "$WORK" -p "$PORT" -U "$role" -d postgres "$@"
}

# --- schema ------------------------------------------------------------------

run_psql "$SUPER" -f "$SHIM" >"$OUT/shim.log" 2>&1 || { cat "$OUT/shim.log"; die "shim.sql failed"; }
run_psql postgres -f "$MIGRATION" >"$OUT/migration-1.log" 2>&1 \
  || { cat "$OUT/migration-1.log"; die "migration failed (run as non-superuser role postgres)"; }
say "ok - migration applies as non-superuser role postgres"
run_psql postgres -f "$MIGRATION" >"$OUT/migration-2.log" 2>&1 \
  || { cat "$OUT/migration-2.log"; die "migration is not re-runnable"; }
say "ok - migration can be applied a second time"

# --- assertions in SQL ---------------------------------------------------------

if ! run_psql "$SUPER" -f "$TESTS" >"$OUT/tests.log" 2>&1; then
  sed -n 's/^psql:[^ ]* NOTICE:  \(ok .*\)$/\1/p' "$OUT/tests.log"
  say "--- first failure ---"
  grep -v 'NOTICE:  ok ' "$OUT/tests.log" | head -n 20
  die "an assertion in rls.test.sql failed"
fi
sed -n 's/^psql:[^ ]* NOTICE:  \(ok .*\)$/\1/p' "$OUT/tests.log"
# Anything psql printed besides our "ok" notices is unexpected.
if grep -v 'NOTICE:  ok ' "$OUT/tests.log" | grep -q .; then
  grep -v 'NOTICE:  ok ' "$OUT/tests.log" | head -n 20
  die "rls.test.sql produced unexpected output"
fi

# --- concurrency: one user's writers are serialised, so seq order = commit order ---
#
# Session 1 pushes as C and keeps its transaction open. Meanwhile a second push by C
# must WAIT (it would otherwise be able to commit a higher seq first), a reader must
# not see the uncommitted row, and another user must not be held up at all.

push_sql() { # user id, row id
  printf "set local role authenticated; set local request.jwt.claim.sub = '%s'; " "$1"
  printf "select seq from public.push_records('[{\"store\":\"bookmarks\",\"id\":\"%s\",\"updated_at\":1,\"deleted_at\":null,\"data\":{}}]'::jsonb);" "$2"
}

run_psql "$SUPER" -At >"$OUT/session1.log" 2>&1 <<SQL &
begin;
$(push_sql "$C" conc-1)
select pg_sleep(4);
commit;
SQL
SESSION1=$!

holding=0
for _ in $(seq 1 100); do
  if [ "$(run_psql "$SUPER" -Atc "select count(*) from pg_locks where locktype = 'advisory' and granted" 2>/dev/null)" = "1" ]; then
    holding=1; break
  fi
  sleep 0.05
done
[ "$holding" = "1" ] || die "session 1 never took the per-user advisory lock"

run_psql "$SUPER" >"$OUT/concurrent.log" 2>&1 <<SQL
begin;
set local lock_timeout = '400ms';
set local role authenticated;
set local request.jwt.claim.sub = '$C';
do \$\$
begin
  perform t.ok((select count(*) = 0 from public.records where id = 'conc-1'),
    'concurrency: a reader does not see the other session''s uncommitted row');
  perform t.throws(
    \$q\$select * from public.push_records('[{"store":"bookmarks","id":"conc-2","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb)\$q\$,
    '55P03', 'concurrency: a second push by the SAME user waits for the first one to finish');
end
\$\$;
rollback;

begin;
set local lock_timeout = '400ms';
set local role authenticated;
set local request.jwt.claim.sub = '$B';
do \$\$
begin
  perform t.ok(
    (select p.accepted from public.push_records(
       '[{"store":"bookmarks","id":"conc-other","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb) p),
    'concurrency: a push by ANOTHER user is not blocked');
end
\$\$;
commit;
SQL
CONCURRENT=$?
sed -n 's/^.*NOTICE:  \(ok .*\)$/\1/p' "$OUT/concurrent.log"
if [ "$CONCURRENT" != "0" ]; then cat "$OUT/concurrent.log"; die "concurrency assertions failed"; fi

wait "$SESSION1" || { cat "$OUT/session1.log"; die "session 1 failed"; }

run_psql "$SUPER" >"$OUT/concurrent2.log" 2>&1 <<SQL
begin;
set local role authenticated;
set local request.jwt.claim.sub = '$C';
do \$\$
declare
  r record;
begin
  select * into r from public.push_records(
    '[{"store":"bookmarks","id":"conc-2","updated_at":1,"deleted_at":null,"data":{}}]'::jsonb);
  perform t.ok(
    r.accepted and r.seq > (select seq from public.records where id = 'conc-1'),
    'concurrency: once the first push committed, the second one gets a higher seq');
  perform t.ok(
    (select array_agg(id order by seq) = array['conc-1', 'conc-2'] from public.records),
    'concurrency: C pulls its rows in commit order');
end
\$\$;
commit;
SQL
CONCURRENT2=$?
sed -n 's/^.*NOTICE:  \(ok .*\)$/\1/p' "$OUT/concurrent2.log"
if [ "$CONCURRENT2" != "0" ]; then cat "$OUT/concurrent2.log"; die "concurrency assertions failed"; fi

# --- summary -----------------------------------------------------------------

COUNT="$(run_psql "$SUPER" -Atc "select case when is_called then last_value else 0 end from t.n")" \
  || die "could not read the assertion counter"

say ""
if [ "$COUNT" != "$EXPECTED_ASSERTIONS" ]; then
  die "$COUNT assertions ran, expected $EXPECTED_ASSERTIONS (a test was skipped, or EXPECTED_ASSERTIONS is stale)"
fi
say "PASS: $COUNT/$EXPECTED_ASSERTIONS assertions passed against a local PostgreSQL (shim, not a live Supabase project)."
exit 0
