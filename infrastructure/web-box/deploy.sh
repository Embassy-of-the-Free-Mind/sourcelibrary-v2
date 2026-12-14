#!/usr/bin/env bash
# Build and roll out one commit on the reader-origin box (#8384). Installed as
# /usr/local/bin/sl-web-deploy; the sl-web-deploy timer runs it every 5 minutes.
#
#   sl-web-deploy                 # the commit origin/release points at; no-op if already live
#   sl-web-deploy <sha> [--force] # a named commit (stage-0 testing only)
#   sl-web-deploy --rollback [sha] # back to a release this box has already built, and HOLD (#903)
#   sl-web-deploy --resume         # end the hold; the timer follows `release` again within 5 min
#   sl-web-deploy --status         # live release, hold, and the built releases a rollback can use
#
# Why release and not main: production is the `release` branch (#7008). A box page must
# load its own CSS and JS (trap 1), and readers move between box and Vercel pages, so the
# box builds exactly what Vercel builds, from the same commit, at about the same time.
#
# The build compiles only (no prerender) with the write guard in BUILD mode
# (GUARD_MODE=build): no socket to Atlas or Supabase at all, so a box build puts no load on
# production. Book pages are generated on demand anyway (generateStaticParams returns []);
# pages that do prerender on Vercel render on demand here, and the box serves none of them
# (the Caddyfile answers /book/* and /_box/* only). About 40 s, against 4–5 min in full.
#
# Assets: every release's .next/static is copied into one cumulative folder that Caddy
# serves at /_box/_next/static/*, so a tab holding the previous release's HTML still finds
# its chunks (the box's own skew protection). Folders older than 7 days are pruned.
set -euo pipefail
# The repository is private: the boxes read it over ssh with a read-only deploy key (#886), so sl-web-deploy.service
# sets SL_WEB_REPO to the ssh address; the https default here works only for a public mirror.
REPO="${SL_WEB_REPO:-https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3.git}"
# SL_WEB_ROOT is for the tests (tests/unit/web-box-rollback.test.ts); a box never sets it.
ROOT="${SL_WEB_ROOT:-/srv/sl-web}"
PORTS="${SL_WEB_PORTS:-3101 3102 3103 3104}"
# The app box (infrastructure/app-box, #1987) runs this same script with its own user, units, env file and build
# guard. A reader box sets none of these, so the defaults below are the reader box's.
WEB_USER="${SL_WEB_USER:-slweb}"
UNIT="${SL_WEB_UNIT:-sl-web}"
ENV_FILE="${SL_WEB_ENV_FILE:-/etc/sl-web/env}"
# The reader box's env file preloads the guard in NODE_OPTIONS already. The app box's does not (it writes), so its
# build names the guard here and the build still opens no data socket (GUARD_MODE=build below).
BUILD_GUARD="${SL_WEB_BUILD_GUARD:-}"
LOG="$ROOT/log/deploy.log"
# While this file exists the timer's run does nothing: a rolled-back box must not be put
# straight back on the release it was rolled back from (#903).
HOLD="$ROOT/HOLD"
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }
as_web() { runuser -u "$WEB_USER" -- "$@"; }
live_sha() { [ -L "$ROOT/current" ] && basename "$(readlink -f "$ROOT/current")" || echo none; }
# Built releases, newest build first.
built() { ls -1t "$ROOT"/releases/*/.built 2>/dev/null | while read -r f; do basename "$(dirname "$f")"; done; }

if [ "${1:-}" = "--status" ]; then
  echo "live: $(live_sha)"
  echo "hold: $([ -f "$HOLD" ] && cat "$HOLD" || echo none)"
  echo "built: $(built | tr '\n' ' ')"
  exit 0
fi

exec 9>"$ROOT/.deploy.lock"
if [ "${1:-}" = "--rollback" ] || [ "${1:-}" = "--resume" ]; then
  # A person is waiting: wait out a deploy in progress (a build is under a minute) instead of leaving.
  flock -w 300 9 || { echo "a deploy has held the lock for 5 minutes; nothing changed" >&2; exit 1; }
else
  flock -n 9 || { echo "another deploy is running" >&2; exit 0; }
fi

# Point `current` at a built release and restart the processes onto it: one at a time, each
# must answer before the next goes down, so Caddy always has three upstreams.
switch_to() {
  local rel="$ROOT/releases/$1" p ok code
  # Every step is checked by hand: `set -e` does not apply inside a function called as `f || …`,
  # and a failed copy must stop here, before any process is restarted.
  # Cumulative static folder for /_box/_next/static (see header).
  install -d -o "$WEB_USER" -g "$WEB_USER" "$ROOT/static/_next/static" || { log "could not make the static folder; nothing switched"; return 1; }
  as_web cp -a --update=none "$rel/.next/static/." "$ROOT/static/_next/static/" || { log "could not copy the static files of $1; nothing switched"; return 1; }
  { ln -sfn "$rel" "$ROOT/current.new" && mv -Tf "$ROOT/current.new" "$ROOT/current"; } || { log "could not point current at $1"; return 1; }
  for p in $PORTS; do
    systemctl restart "$UNIT@$p"
    ok=0
    for _ in $(seq 1 60); do
      # A public file: proves the process serves without spending an Atlas read.
      code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H 'Host: sourcelibrary.org' "http://localhost:$p/favicon.ico" || true)
      [ "$code" = 200 ] && { ok=1; break; }
      sleep 2
    done
    [ "$ok" = 1 ] || { log "port $p did not come up on $1 (last $code); stopping the roll"; return 1; }
  done
  log "live $1 on ports $PORTS"
}

# Rollback touches neither GitHub nor npm: it must work on the day those are the problem.
# It only switches to a release already built here (the three newest are kept, below).
if [ "${1:-}" = "--rollback" ]; then
  LIVE="$(live_sha)"
  TO="${2:-$(built | grep -v -x "$LIVE" | head -1 || true)}"
  [ -n "$TO" ] || { echo "no built release other than the live one ($LIVE); nothing to roll back to" >&2; exit 1; }
  [ -f "$ROOT/releases/$TO/.built" ] || { echo "$TO is not built on this box (built: $(built | tr '\n' ' ')); nothing changed" >&2; exit 1; }
  # The hold is written first, so no later timer run can undo a half-finished roll.
  echo "$TO since $(date -u +%FT%TZ) (rolled back from $LIVE)" > "$HOLD"
  if [ "$LIVE" = "$TO" ]; then log "rollback: already on $TO; held"; exit 0; fi
  log "rollback $LIVE -> $TO; held until --resume"
  switch_to "$TO" || exit 1
  exit 0
fi
if [ "${1:-}" = "--resume" ]; then
  # Only the hold goes. The timer's next run (the unit's environment, with the deploy key)
  # builds and rolls whatever `release` points at; a shell has no deploy key to do it here.
  if [ -f "$HOLD" ]; then log "resume: hold removed ($(cat "$HOLD")); the timer follows release again"; rm -f "$HOLD"; else echo "no hold" >&2; fi
  exit 0
fi
# The timer's run (no argument) leaves a held box alone. A named commit still deploys.
if [ -z "${1:-}" ] && [ -f "$HOLD" ]; then echo "held: $(cat "$HOLD")" >&2; exit 0; fi

[ -d "$ROOT/src/.git" ] || as_web git clone --quiet --filter=blob:none --no-checkout "$REPO" "$ROOT/src"
# A clone made from another address (the https default, or a copy delivered by hand) follows $REPO from now on.
[ "$(as_web git -C "$ROOT/src" remote get-url origin)" = "$REPO" ] || as_web git -C "$ROOT/src" remote set-url origin "$REPO"
as_web git -C "$ROOT/src" fetch --quiet origin release main
# A named commit (stage-0 testing) may sit on a feature branch.
[ -n "${1:-}" ] && as_web git -C "$ROOT/src" fetch --quiet origin "+refs/heads/*:refs/remotes/origin/*"
SHA="${1:-$(as_web git -C "$ROOT/src" rev-parse origin/release)}"
SHA="$(as_web git -C "$ROOT/src" rev-parse "$SHA^{commit}")"
FORCE="${2:-}"
LIVE="$(live_sha)"
if [ "$LIVE" = "$SHA" ] && [ "$FORCE" != "--force" ]; then exit 0; fi
log "deploy $SHA (live: $LIVE)"

REL="$ROOT/releases/$SHA"
if [ ! -f "$REL/.built" ]; then
  rm -rf "$REL"
  as_web git -C "$ROOT/src" worktree prune
  as_web git -C "$ROOT/src" worktree add --quiet --detach "$REL" "$SHA"
  cd "$REL"
  # npm ci in this release's own folder only (never a shared tree).
  as_web env npm_config_cache="$ROOT/npm-cache" npm ci --no-audit --no-fund --loglevel=error >>"$LOG" 2>&1
  # The build sees the runtime allowlist plus GUARD_MODE=build (no data sockets).
  # A systemd EnvironmentFile (unquoted values may hold spaces), so not `source`d.
  # PATH and HOME stay the deploy's own (runuser lives in /usr/sbin).
  while IFS= read -r kv; do
    case "$kv" in ''|PATH=*|HOME=*) ;; *) export "$kv" ;; esac
  done < "$ENV_FILE"
  [ -n "$BUILD_GUARD" ] && export NODE_OPTIONS="--require $BUILD_GUARD ${NODE_OPTIONS:-}"
  export GUARD_MODE=build GUARD_LOG="$ROOT/log/guard-build.jsonl" GUARD_APP_DIR="$REL"
  t0=$(date +%s)
  # Compile only, no prerender (`--experimental-build-mode=compile`): every route then
  # renders on demand. A full `next build` prerenders ~1,050 pages against production data;
  # with data sockets refused, 23+ of them throw and the build fails (measured 2026-11-07).
  # The prebuild step is `npm run build`'s: it generates src/lib/vendor/lamejs-bundle.js.
  runuser -u "$WEB_USER" --preserve-environment -- sh -c \
    'node scripts/build-lamejs-bundle.js && ./node_modules/.bin/next build --experimental-build-mode=compile' >>"$LOG" 2>&1 \
    || { log "BUILD FAILED for $SHA; live release unchanged"; exit 1; }
  log "built $SHA in $(( $(date +%s) - t0 ))s"
  touch "$REL/.built"
fi

switch_to "$SHA" || exit 1
find "$ROOT/static/_next/static" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} + || true

# Keep the three newest releases.
ls -1dt "$ROOT"/releases/*/ 2>/dev/null | tail -n +4 | while read -r old; do
  [ "$(readlink -f "$ROOT/current")/" = "$old" ] && continue
  as_web git -C "$ROOT/src" worktree remove --force "$old" || rm -rf "$old"
done
