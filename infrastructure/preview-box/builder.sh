#!/usr/bin/env bash
# The preview builder (#1988): builds every `preview/**` branch on this box and serves each one, behind Cloudflare
# Access, at https://preview.sourcelibrary.org/_preview/<slug> (README.md here). Installed as
# /usr/local/bin/sl-preview-build; sl-preview-build.timer runs it every minute.
#
# PRIOR ART: infrastructure/web-box/deploy.sh — the same fetch-by-deploy-key, compile-only build under the write
# guard and one-at-a-time process switch, for ONE branch (`release`) on the reader boxes. It does not fit as is:
# previews are many branches at once, each with its own process and port, built from code nobody has reviewed yet
# (so the build runs as its own unprivileged user), and they come and go (the reaper below).
#
#   sl-preview-build            one pass: fetch, reap, build what changed, write the routes and the index
#   sl-preview-build --seed     mark every preview/** head as it is now as "seen": only later pushes build
#                               (setup.sh runs it once, so the branches Vercel previews left behind do not all build)
#   sl-preview-build --status   one line per preview: slug, branch, live commit, port, state
#   sl-preview-build --reap <slug>   stop and remove one preview now
#   sl-preview-build --slug <branch> print the slug of a branch name (preview-url.mjs computes the same)
#
# Why a poller and not a GitHub workflow: both ways to ask for a preview (`npm run preview` and the `preview` PR label,
# .github/workflows/preview-label.yml) already end in a push to `preview/**`, so watching those refs keeps the
# interface as it is. The box needs no inbound path and no GitHub token that can write: it reads the repository with
# the read-only deploy key it already has for releases. A workflow on the self-hosted runners could not keep a server
# running after its job, and it would need a key into this box.
#
# What a preview can reach: the database through a READ-ONLY login (`previewbox`, users.js: find on the reader
# collections, no write at all), Postgres with the anon key; the slice's address filter closes the private network
# except the database members (sl-preview.slice); the proxy strips staff's cookies and Access headers before a
# preview sees a request; the env carries no paid key. The write guard refuses Mongo writes too, but it lives inside
# Node and branch code can step around it: the walls are the role, the filter and the missing keys.
#
# Who owns what (root runs this every minute over code nobody has reviewed): every directory root writes or reads in
# is root's. A build runs as `slpbuild` in a fresh folder root made for it; when it ends every slpbuild process is
# killed and the folder is handed to `slpreview`, the user the previews run as. So a build cannot plant a symlink
# where root will write, cannot read a running preview's environment, and cannot touch a live preview.
set -euo pipefail
export LC_ALL=C

ROOT="${SL_PREVIEW_ROOT:-/srv/sl-preview}"
REPO="${SL_PREVIEW_REPO:-git@github.com:Embassy-of-the-Free-Mind/sourcelibrary-v3.git}"
DOMAIN="${SL_PREVIEW_DOMAIN:-preview.sourcelibrary.org}"
KEEP="${SL_PREVIEW_KEEP:-6}"            # live previews at most; the least recently built goes first
MAX_DAYS="${SL_PREVIEW_MAX_DAYS:-7}"    # a preview not rebuilt for this long is reaped
PORT_MIN="${SL_PREVIEW_PORT_MIN:-3201}"
PORT_MAX="${SL_PREVIEW_PORT_MAX:-3299}"
BUILD_TIMEOUT="${SL_PREVIEW_BUILD_TIMEOUT:-25m}"
# Seams for tests/unit/preview-box-builder.test.ts; the units never set them.
SYSTEMCTL="${SL_PREVIEW_SYSTEMCTL:-systemctl}"
AS_USER="${SL_PREVIEW_AS:-runuser -u slpbuild --}"   # the build user; the previews run as slpreview
KILL_BUILD="${SL_PREVIEW_KILL_BUILD:-pkill -KILL -u slpbuild}"
OWN_BUILD="${SL_PREVIEW_OWN_BUILD:-chown -h slpbuild:slpbuild}"
OWN_RUN="${SL_PREVIEW_OWN_RUN:-chown -R -h slpreview:slpreview}"
BUILD_CMD="${SL_PREVIEW_BUILD_CMD:-}"
HEALTH_CMD="${SL_PREVIEW_HEALTH_CMD:-}"
GUARD="${SL_PREVIEW_GUARD:-/etc/sl-preview/guard.cjs}"
ROUTES="${SL_PREVIEW_ROUTES:-/etc/sl-preview/routes.caddy}"
ENV_FILE="${SL_PREVIEW_ENV:-/etc/sl-preview/env}"

STATE="$ROOT/state"; BUILDS="$ROOT/builds"; LIVE="$ROOT/live"; WWW="$ROOT/www"; TOMB="$ROOT/tombstones"; LOGD="$ROOT/log"
GIT_DIR_="$ROOT/repo.git"
log() { echo "$(date -u +%FT%TZ) $*" >> "$LOGD/builder.log"; echo "$*" >&2; }

# The slug: the branch name after `preview/`, lower-cased, every run of other characters one dash, at most 40
# characters (a longer name keeps 33 and gets the first 6 hex of its sha1, so two long names do not collide).
# preview-url.mjs is the same function in JavaScript; the test checks the two agree.
slug() {
  local raw="${1#preview/}" s h
  s=$(printf '%s' "$raw" | tr 'A-Z' 'a-z' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//')
  [ -n "$s" ] || s=x
  if [ "${#s}" -gt 40 ]; then
    h=$(printf '%s' "$raw" | sha1sum | cut -c1-6)
    s="$(printf '%s' "${s:0:33}" | sed -E 's/-+$//')-$h"
  fi
  printf '%s' "$s"
}

if [ "${1:-}" = "--slug" ]; then slug "${2:?branch}"; echo; exit 0; fi

if [ "${1:-}" = "--status" ]; then
  [ -d "$STATE" ] || { echo "no previews here ($STATE)"; exit 0; }
  for d in "$STATE"/*/; do
    [ -d "$d" ] || continue
    s=$(basename "$d")
    printf '%s\t%s\t%s\tport %s\t%s\n' "$s" "$(cat "$d/branch" 2>/dev/null)" "$(cat "$d/live_sha" 2>/dev/null || echo -)" \
      "$(cat "$d/port" 2>/dev/null || echo -)" "$(cat "$d/status" 2>/dev/null || echo -)"
  done
  exit 0
fi

mkdir -p "$STATE" "$BUILDS" "$LIVE" "$WWW/status" "$TOMB" "$LOGD"
exec 9>"$ROOT/.builder.lock"
if [ "${1:-}" = "--reap" ]; then flock -w 600 9 || { echo "a build has held the lock for 10 minutes" >&2; exit 1; }
else flock -n 9 || exit 0
fi

git_() { git --git-dir="$GIT_DIR_" "$@"; }

# ── fetch ────────────────────────────────────────────────────────────────────
[ -d "$GIT_DIR_" ] || git init --quiet --bare "$GIT_DIR_"
git_ remote get-url origin >/dev/null 2>&1 || git_ remote add origin "$REPO"
[ "$(git_ remote get-url origin)" = "$REPO" ] || git_ remote set-url origin "$REPO"
# Only the preview branches; --prune drops the ones deleted upstream (a closed PR, a label taken off).
if ! git_ fetch --quiet --prune --no-tags origin '+refs/heads/preview/*:refs/heads/preview/*' 2>>"$LOGD/builder.log"; then
  log "fetch failed; nothing changed"
  exit 1
fi

declare -A BRANCH_OF SHA_OF
while read -r ref sha; do
  [ -n "$ref" ] || continue
  b="${ref#refs/heads/}"; s=$(slug "$b")
  if [ -n "${BRANCH_OF[$s]:-}" ]; then
    # Two branches, one slug (preview/Foo and preview/foo): the first in name order keeps it.
    log "slug $s is taken by ${BRANCH_OF[$s]}; $b is not built"
    continue
  fi
  BRANCH_OF[$s]="$b"; SHA_OF[$s]="$sha"
done < <(git_ for-each-ref --sort=refname --format='%(refname) %(objectname)' refs/heads/preview/)

if [ "${1:-}" = "--seed" ]; then
  n=0
  for s in "${!SHA_OF[@]}"; do
    [ -d "$STATE/$s" ] && continue
    echo "${SHA_OF[$s]}" > "$TOMB/$s"; n=$((n + 1))
  done
  log "seed: $n existing preview branches marked as seen; only their next push builds"
  exit 0
fi

# ── reap ─────────────────────────────────────────────────────────────────────
reap() { # reap SLUG REASON: stop the process, remove the builds, remember the commit so it is not rebuilt
  local s="$1" why="$2"
  $SYSTEMCTL disable --now "sl-preview@$s.service" >/dev/null 2>&1 || true
  [ -f "$STATE/$s/live_sha" ] && cp "$STATE/$s/live_sha" "$TOMB/$s"
  [ -n "${SHA_OF[$s]:-}" ] && echo "${SHA_OF[$s]}" > "$TOMB/$s"
  rm -rf "${BUILDS:?}/$s" "${STATE:?}/$s" "$WWW/status/$s.html"
  rm -f "$LIVE/$s" "$LOGD/$s.log" "$LOGD/build-$s.log"
  log "reaped $s ($why)"
}

if [ "${1:-}" = "--reap" ]; then
  s="${2:?slug}"; [ -d "$STATE/$s" ] || { echo "no preview $s" >&2; exit 1; }
  reap "$s" "by hand"
  REAPED_BY_HAND=1
fi

now=$(date +%s)
for d in "$STATE"/*/; do
  [ -d "$d" ] || continue
  s=$(basename "$d")
  if [ -z "${BRANCH_OF[$s]:-}" ] || [ "${BRANCH_OF[$s]}" != "$(cat "$d/branch" 2>/dev/null)" ]; then reap "$s" "branch gone"; continue; fi
  # Age: since the last good build, or since the last attempt for a preview that never built. A head that moved
  # since is pending and is not reaped for age.
  built=$(cat "$d/built_at" 2>/dev/null || cat "$d/started_at" 2>/dev/null || echo "$now")
  last=$(cat "$d/live_sha" 2>/dev/null || cat "$d/failed_sha" 2>/dev/null || true)
  if [ $(( now - built )) -gt $(( MAX_DAYS * 86400 )) ] && [ "$last" = "${SHA_OF[$s]}" ]; then
    reap "$s" "not rebuilt for $MAX_DAYS days"
  fi
done
# A tombstone whose branch is gone has nothing left to stop.
for t in "$TOMB"/*; do [ -f "$t" ] || continue; [ -n "${BRANCH_OF[$(basename "$t")]:-}" ] || rm -f "$t"; done

# ── build ────────────────────────────────────────────────────────────────────
port_for() { # a port of its own for each slug, kept across rebuilds
  local s="$1" p used
  [ -f "$STATE/$s/port" ] && { cat "$STATE/$s/port"; return; }
  used=$(cat "$STATE"/*/port 2>/dev/null | sort -u || true)
  for p in $(seq "$PORT_MIN" "$PORT_MAX"); do
    grep -qx "$p" <<<"$used" || { echo "$p" > "$STATE/$s/port"; echo "$p"; return; }
  done
  return 1
}

healthy() { # healthy PORT: the process answers a public file (spends no database read)
  local p="$1" code
  if [ -n "$HEALTH_CMD" ]; then $HEALTH_CMD "$p"; return; fi
  for _ in $(seq 1 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: $DOMAIN" "http://localhost:$p/favicon.ico" || true)
    [ "$code" = 200 ] && return 0
    sleep 2
  done
  return 1
}

esc() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

status_page() { # status_page SLUG HEADLINE [LOGFILE]: what the preview's address shows before its first good build
  local s="$1" head="$2" lf="${3:-}"
  {
    printf '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Preview %s</title>' "$s"
    printf '<body style="font:16px/1.5 system-ui;max-width:60rem;margin:2rem auto;padding:0 1rem">'
    printf '<h1>Preview %s</h1><p>%s</p><p>Branch <code>%s</code>, commit <code>%s</code>.' "$s" "$head" \
      "$(printf '%s' "${BRANCH_OF[$s]:-}" | esc)" "${SHA_OF[$s]:0:7}"
    printf ' This page reloads itself every 30 seconds. <a href="/_preview/">All previews</a></p>'
    printf '<script>setTimeout(function(){location.reload()},30000)</script>'
    if [ -n "$lf" ] && [ -f "$lf" ]; then printf '<h2>End of the build log</h2><pre style="white-space:pre-wrap;font-size:13px">'; tail -n 80 "$lf" | esc; printf '</pre>'; fi
  } > "$WWW/status/$s.html.new" && mv -f "$WWW/status/$s.html.new" "$WWW/status/$s.html"
}

build_one() { # build_one SLUG: build the branch head and switch the preview's process onto it
  local s="$1" sha="${SHA_OF[$1]}" dir port prev blog t0
  mkdir -p "$STATE/$s"
  echo "${BRANCH_OF[$s]}" > "$STATE/$s/branch"
  date +%s > "$STATE/$s/started_at"
  echo building > "$STATE/$s/status"
  port=$(port_for "$s") || { log "no free port for $s"; echo "failed: no free port" > "$STATE/$s/status"; return 1; }
  dir="$BUILDS/$s/$sha"; blog="$LOGD/build-$s.log"
  [ -f "$STATE/$s/live_sha" ] || status_page "$s" "Building. The first build takes about five minutes."
  log "build $s (${BRANCH_OF[$s]} at ${sha:0:7}) on port $port"
  t0=$(date +%s)
  # builds/<slug> is root's; only the commit folder inside is the build user's, made fresh here.
  rm -rf "$dir"; mkdir -p "$BUILDS/$s"; mkdir "$dir"
  $OWN_BUILD "$dir" || { log "could not give $dir to the build user"; echo "failed: setup" > "$STATE/$s/status"; return 1; }
  rm -f "$blog"; : > "$blog"   # root's file in root's folder: the build writes to it only through root's redirect
  # The tree only, no .git: the build user never holds the deploy key or the repository.
  if ! git_ archive --format=tar "$sha" | $AS_USER tar -x -C "$dir"; then
    log "could not unpack ${sha:0:7} for $s"; echo "failed: unpack" > "$STATE/$s/status"; return 1
  fi
  local cmd="$BUILD_CMD"
  # npm ci, then the box build: compile only (no prerender, so no production data is read at build time), under the
  # write guard in build mode (loopback sockets only). The same steps as infrastructure/web-box/deploy.sh.
  [ -n "$cmd" ] || cmd="npm ci --no-audit --no-fund --loglevel=error && node scripts/build-lamejs-bundle.js && NODE_OPTIONS='--require $GUARD --max-old-space-size=6144' GUARD_MODE=build GUARD_LOG='$ROOT/build-home/guard-build.jsonl' GUARD_APP_DIR='$dir' ./node_modules/.bin/next build --experimental-build-mode=compile"
  # A clean environment: nothing of root's, no database login (the build needs none). NEXT_PUBLIC_URL is inlined
  # into the bundle, so it is the preview's own address.
  local rc=0
  (cd "$dir" && timeout "$BUILD_TIMEOUT" $AS_USER env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$ROOT/build-home" \
        npm_config_cache="$ROOT/build-home/npm-cache" NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_URL="https://$DOMAIN" \
        SL_PUBLIC_ORIGIN="https://$DOMAIN" sh -c "$cmd") >>"$blog" 2>&1 || rc=$?
  # Nothing of the build outlives it (a daemon an install script left behind would still be the build user); a
  # process that forks while being killed is caught by the next pass.
  for _ in 1 2 3 4 5; do $KILL_BUILD >/dev/null 2>&1 || break; sleep 1; done
  if [ "$rc" != 0 ]; then
    log "BUILD FAILED for $s at ${sha:0:7} after $(( $(date +%s) - t0 ))s"
    echo "failed: build at ${sha:0:7}" > "$STATE/$s/status"
    echo "$sha" > "$STATE/$s/failed_sha"
    if [ -f "$STATE/$s/live_sha" ]; then status_page "$s" "The newest build FAILED; this address still serves the last good one (commit $(cut -c1-7 "$STATE/$s/live_sha"))." "$blog"
    else status_page "$s" "The build FAILED." "$blog"; fi
    rm -rf "$dir"
    return 1
  fi
  # The previews' user owns the build from here (Next writes its cache in .next at run time); the build user does not.
  $OWN_RUN "$dir" || { log "could not give $dir to the previews' user"; echo "failed: setup" > "$STATE/$s/status"; rm -rf "$dir"; return 1; }
  # No runtime environment (the read-only database login) on this box yet: built, not served (README, Bring-up).
  if [ ! -f "$ENV_FILE" ]; then
    log "built $s at ${sha:0:7}; not started: no $ENV_FILE"
    echo "built, server off (no database login on the box yet)" > "$STATE/$s/status"; echo "$sha" > "$STATE/$s/failed_sha"
    status_page "$s" "Built, but previews are not served from this box yet: it has no database login (README, Bring-up)."
    return 0
  fi
  prev=$(cat "$STATE/$s/live_sha" 2>/dev/null || true)
  ln -sfn "$dir" "$LIVE/$s.new" && mv -Tf "$LIVE/$s.new" "$LIVE/$s"
  printf 'PORT=%s\n' "$port" > "$STATE/$s/port.env"
  $SYSTEMCTL enable "sl-preview@$s.service" >/dev/null 2>&1 || true
  $SYSTEMCTL restart "sl-preview@$s.service"
  if ! healthy "$port"; then
    log "$s at ${sha:0:7} built but did not answer on port $port"
    echo "failed: start at ${sha:0:7}" > "$STATE/$s/status"; echo "$sha" > "$STATE/$s/failed_sha"
    if [ -n "$prev" ] && [ -d "$BUILDS/$s/$prev" ]; then
      ln -sfn "$BUILDS/$s/$prev" "$LIVE/$s.new" && mv -Tf "$LIVE/$s.new" "$LIVE/$s"
      $SYSTEMCTL restart "sl-preview@$s.service" || true
      status_page "$s" "The newest build did not start; this address still serves the last good one (commit ${prev:0:7})." "$LOGD/$s.log"
    else
      $SYSTEMCTL stop "sl-preview@$s.service" || true; rm -f "$LIVE/$s"
      status_page "$s" "The build finished but the server did not start." "$LOGD/$s.log"
    fi
    rm -rf "$dir"
    return 1
  fi
  echo "$sha" > "$STATE/$s/live_sha"; date +%s > "$STATE/$s/built_at"; echo live > "$STATE/$s/status"; rm -f "$STATE/$s/failed_sha" "$TOMB/$s"
  rm -f "$WWW/status/$s.html"
  log "live $s at ${sha:0:7} on port $port, built in $(( $(date +%s) - t0 ))s"
  # Keep this build only (and the one a running process may still have open until its restart finished).
  for old in "$BUILDS/$s"/*/; do [ "${old%/}" = "$dir" ] || rm -rf "$old"; done
}

write_routes() { # the proxy's per-preview routes, and the index; reload the proxy when the routes changed
  local s port tmp="$ROUTES.new" n=0
  {
    echo "# Written by sl-preview-build; do not edit. One handle per preview, Host first, then the cookie."
    for pass in host cookie; do
      for d in "$STATE"/*/; do
        [ -d "$d" ] || continue
        s=$(basename "$d"); n=$((n + 1)); port=$(cat "$d/port" 2>/dev/null || true)
        if [ "$pass" = host ]; then echo "@h$n host $s.$DOMAIN"; m="@h$n"
        else echo "@c$n header_regexp Cookie (^|;\\s*)sl_preview=$s(;|\$)"; m="@c$n"; fi
        if [ -L "$LIVE/$s" ] && [ -n "$port" ]; then
          # A preview is unreviewed code: it never sees staff's cookies (the site's session cookie is set for
          # .sourcelibrary.org, so the browser sends it here too), the Access token or any Authorization.
          echo "handle $m {"
          echo "	request_header -Cookie"; echo "	request_header -Authorization"
          echo "	request_header -Cf-Access-Jwt-Assertion"; echo "	request_header -Cf-Access-Authenticated-User-Email"
          # localhost, not 127.0.0.1: next listens on `-H localhost`, which may be ::1. No Set-Cookie back to the
          # browser either: a preview must not set a cookie on .sourcelibrary.org.
          echo "	reverse_proxy localhost:$port {"; echo "		header_down -Set-Cookie"; echo "	}"; echo "}"
        else
          echo "handle $m {"; echo "	root * $WWW"; echo "	rewrite * /status/$s.html"; echo "	file_server"; echo "}"
        fi
      done
    done
  } > "$tmp"
  if ! cmp -s "$tmp" "$ROUTES" 2>/dev/null; then
    mv -f "$tmp" "$ROUTES"
    $SYSTEMCTL reload sl-preview-proxy.service || log "could not reload sl-preview-proxy"
  else rm -f "$tmp"; fi

  {
    printf '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Source Library previews</title>'
    printf '<body style="font:16px/1.5 system-ui;max-width:60rem;margin:2rem auto;padding:0 1rem"><h1>Previews</h1>'
    printf '<p>Each <code>preview/**</code> branch builds here (the <code>preview</code> label on a pull request, or <code>npm run preview</code>). '
    printf 'Pick one; the choice is kept in a cookie for this browser, and the site then shows that preview on every path. '
    printf 'Previews read production through a read-only login and cannot sign you in or save anything. Kept: the %s most recent, %s days at most.</p>' "$KEEP" "$MAX_DAYS"
    printf '<table cellpadding="6"><tr><th align="left">Preview</th><th align="left">Branch</th><th align="left">Commit</th><th align="left">State</th><th align="left">Built</th></tr>'
    for d in "$STATE"/*/; do
      [ -d "$d" ] || continue
      s=$(basename "$d")
      printf '<tr><td><a href="/_preview/%s">%s</a></td><td><code>%s</code></td><td><code>%s</code></td><td>%s</td><td>%s</td></tr>' "$s" "$s" \
        "$(esc < "$d/branch")" "$(cut -c1-7 "$d/live_sha" 2>/dev/null || echo -)" "$(esc < "$d/status")" \
        "$( [ -f "$d/built_at" ] && date -u -d "@$(cat "$d/built_at")" +'%F %H:%M UTC' || echo -)"
    done
    printf '</table></body>'
  } > "$WWW/index.html.new" && mv -f "$WWW/index.html.new" "$WWW/index.html"
}

if [ -n "${REAPED_BY_HAND:-}" ]; then write_routes; exit 0; fi

# What to build: a head that is neither live, nor the last failure, nor a tombstone (reaped or seeded).
pending=()
for s in "${!SHA_OF[@]}"; do
  sha="${SHA_OF[$s]}"
  [ "$(cat "$STATE/$s/live_sha" 2>/dev/null)" = "$sha" ] && continue
  if [ "$(cat "$STATE/$s/failed_sha" 2>/dev/null)" = "$sha" ]; then
    # Built while the box had no database login: build again once it has one.
    grep -q '^built, server off' "$STATE/$s/status" 2>/dev/null && [ -f "$ENV_FILE" ] || continue
  fi
  [ "$(cat "$TOMB/$s" 2>/dev/null)" = "$sha" ] && continue
  pending+=("$s")
done

# Every pending preview gets its address before any build starts, so a link posted on a PR shows "building".
for s in "${pending[@]}"; do
  mkdir -p "$STATE/$s"; echo "${BRANCH_OF[$s]}" > "$STATE/$s/branch"
  [ -f "$STATE/$s/live_sha" ] || { echo queued > "$STATE/$s/status"; status_page "$s" "Queued for a build; the first build takes about five minutes."; }
done
write_routes
for s in "${pending[@]}"; do
  build_one "$s" || true
  write_routes
done

# Keep at most KEEP previews: the least recently built (or tried) go first.
mapfile -t order < <(for d in "$STATE"/*/; do [ -d "$d" ] || continue; printf '%s %s\n' "$(cat "$d/built_at" 2>/dev/null || cat "$d/started_at" 2>/dev/null || echo 9999999999)" "$(basename "$d")"; done | sort -rn | awk '{print $2}')
if [ "${#order[@]}" -gt "$KEEP" ]; then
  for s in "${order[@]:$KEEP}"; do reap "$s" "more than $KEEP previews"; done
  write_routes
fi
# Logs: a preview's server log is capped at 100 MB (root's file in root's folder; the box also runs the restore test),
# and the builder's own log keeps its last 5,000 lines.
find "$LOGD" -maxdepth 1 -name '*.log' ! -name builder.log -size +100M -exec truncate -s 0 {} + 2>/dev/null || true
if [ "$(wc -l < "$LOGD/builder.log" 2>/dev/null || echo 0)" -gt 10000 ]; then
  tail -n 5000 "$LOGD/builder.log" > "$LOGD/builder.log.new" && mv -f "$LOGD/builder.log.new" "$LOGD/builder.log"
fi
