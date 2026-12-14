#!/usr/bin/env bash
# One-time (idempotent) setup of the preview builder on a web box (#1988). Run as root on the box:
#   bash setup.sh
#
# PRIOR ART: infrastructure/web-box/setup.sh, which this needs first (Node 22, Caddy, cloudflared, and the box's
# read-only deploy key in /srv/sl-web/.ssh). It installs the reader box's units but starts none of them; this script
# touches none of them either: previews have their own user, folders, slice, Caddy process and tunnel.
#
# What it installs: users `slpbuild` (builds) and `slpreview` (the running previews), /srv/sl-preview, /etc/sl-preview
# (guard, Caddyfile, an empty routes file), the builder, the units.
#
# Running it is Derek's word (#1988): from here the box builds, as root's timer, code from branches nobody has
# reviewed. Every folder root writes or reads in is root's (builder.sh, "Who owns what"). It STARTS the proxy (loopback only) and the builder's timer, and marks the preview branches that
# exist today as seen (`sl-preview-build --seed`), so only new pushes build. It does NOT write /etc/sl-preview/env
# (make-env.mjs, from main) and does NOT start the tunnel (edge.sh, after the Access application exists). Without
# the env file the builder builds and the preview processes do not start; without the tunnel nothing is reachable
# from outside the box.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
for need in node caddy cloudflared git; do command -v "$need" >/dev/null || { echo "no $need: run infrastructure/web-box/setup.sh first" >&2; exit 1; }; done
node -v | grep -q '^v22\.' || { echo "Node 22 expected (web-box setup.sh)" >&2; exit 1; }
[ -r /srv/sl-web/.ssh/id_ed25519 ] && [ -r /srv/sl-web/.ssh/known_hosts ] || { echo "no deploy key in /srv/sl-web/.ssh (web-box README, Releases by deploy key)" >&2; exit 1; }
id caddy >/dev/null 2>&1 || { echo "no caddy user (the Caddy package makes it)" >&2; exit 1; }

id slpbuild >/dev/null 2>&1 || useradd --system --home-dir /srv/sl-preview/build-home --shell /usr/sbin/nologin slpbuild
id slpreview >/dev/null 2>&1 || useradd --system --home-dir /srv/sl-preview/run --shell /usr/sbin/nologin slpreview
# root's: everything root writes or reads in
install -d -o root -g root -m 0755 /srv/sl-preview /srv/sl-preview/state /srv/sl-preview/live /srv/sl-preview/tombstones \
  /srv/sl-preview/builds /srv/sl-preview/log /srv/sl-preview/www /srv/sl-preview/www/status
# the build user's home and npm cache, and the previews' own logs (guard, Mongo counters): root never reads in either
install -d -o slpbuild -g slpbuild -m 0700 /srv/sl-preview/build-home
install -d -o slpreview -g slpreview -m 0700 /srv/sl-preview/run /srv/sl-preview/run/stats
install -d -o root -g root -m 0755 /etc/sl-preview
install -m 0644 "$HERE/../web-box/guard.cjs" /etc/sl-preview/guard.cjs
install -m 0644 "$HERE/Caddyfile" /etc/sl-preview/Caddyfile
[ -f /etc/sl-preview/routes.caddy ] || install -m 0644 /dev/null /etc/sl-preview/routes.caddy
install -m 0755 "$HERE/builder.sh" /usr/local/bin/sl-preview-build
# The slice's address filter (sl-preview.slice) allows the database members through a drop-in written at bring-up
# (README step 3): until then the private network is closed to previews entirely.
for u in sl-preview@.service sl-preview.slice sl-preview-build.service sl-preview-build.timer sl-preview-proxy.service cloudflared-sl-preview.service; do
  install -m 0644 "$HERE/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
caddy validate --config /etc/sl-preview/Caddyfile --adapter caddyfile >/dev/null
systemctl enable --now sl-preview-proxy.service
# The proxy answers on loopback only, and refuses a request with no Access header.
# Caddy needs a moment after `enable --now` before it listens: the first bring-up (2026-12-09) read 000 here and
# stopped, then 403 two seconds later. Poll for up to 10 s instead of reading once.
code=000
for _ in 1 2 3 4 5 6 7 8 9 10; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8450/ || true)
  [ "$code" = 000 ] || break
  sleep 1
done
[ "$code" = 403 ] || { echo "the proxy answered $code without an Access header (want 403); stopping" >&2; exit 1; }
SL_PREVIEW_REPO=git@github.com:Embassy-of-the-Free-Mind/sourcelibrary-v3.git \
GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -i /srv/sl-web/.ssh/id_ed25519 -o UserKnownHostsFile=/srv/sl-web/.ssh/known_hosts" \
  /usr/local/bin/sl-preview-build --seed
systemctl enable --now sl-preview-build.timer
echo "setup done: proxy on 127.0.0.1:8450 (403 without Access), builder every minute."
echo "Next: /etc/sl-preview/env (make-env.mjs, from main), then edge.sh --apply (Access first, then the tunnel)."
