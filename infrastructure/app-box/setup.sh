#!/usr/bin/env bash
# One-time (idempotent) setup of the app box (#1987): sign-in, signed-in readers, admin, keyed and write API, MCP.
#
# PRIOR ART: infrastructure/web-box/setup.sh, which this follows step for step. It installs the reader boxes' own
# deploy script (one deploy procedure for every box; deploy.env points it here) and their write guard, which the
# app box uses for the BUILD only (no data socket while compiling). Differences: user slapp, /srv/sl-app,
# /etc/sl-app, two Next processes (3301, 3302), no public port at all (firewall.sh), its own tunnel unit.
#
# Run as root on the box, from a checkout of this repository:  bash infrastructure/app-box/setup.sh
# Then: the env (make-env.mjs, from main), the tunnel token, the deploy key (README, "Bring-up"), and
#       systemctl enable --now sl-app-deploy.timer
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WEB="$HERE/../web-box"
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg git ufw debian-keyring debian-archive-keyring apt-transport-https jq

# --- Node 22 (NodeSource), as the reader boxes ------------------------------
if ! node -v 2>/dev/null | grep -q '^v22\.'; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -q
  apt-get install -y -q nodejs
fi

# --- Caddy (official apt repo) ----------------------------------------------
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

# --- user and folders ---------------------------------------------------------
id slapp >/dev/null 2>&1 || useradd --system --create-home --home-dir /srv/sl-app --shell /usr/sbin/nologin slapp
install -d -o slapp -g slapp -m 0755 /srv/sl-app /srv/sl-app/releases /srv/sl-app/static /srv/sl-app/log /srv/sl-app/npm-cache
install -d -o root -g slapp -m 0750 /etc/sl-app
install -m 0644 "$WEB/guard.cjs" /etc/sl-app/guard.cjs
install -m 0755 "$WEB/deploy.sh" /usr/local/bin/sl-app-deploy
install -m 0644 "$HERE/deploy.env" /etc/sl-app/deploy.env

# --- systemd ------------------------------------------------------------------
for u in sl-app@.service sl-app.slice sl-app-deploy.service sl-app-deploy.timer cloudflared-sl-app.service; do
  install -m 0644 "$HERE/$u" "/etc/systemd/system/$u"
done
install -m 0644 "$HERE/logrotate-sl-app" /etc/logrotate.d/sl-app
systemctl daemon-reload
systemctl enable sl-app@3301 sl-app@3302

# --- Caddy --------------------------------------------------------------------
install -m 0644 "$HERE/Caddyfile" /etc/caddy/Caddyfile
[ -f /etc/sl-app/caddy.env ] || install -m 0640 -o root -g caddy /dev/null /etc/sl-app/caddy.env
install -d /etc/systemd/system/caddy.service.d
# Without --environ: the packaged unit prints the whole environment, the secret included, at every start (#917).
cat > /etc/systemd/system/caddy.service.d/sl-app.conf <<'EOF'
[Service]
EnvironmentFile=/etc/sl-app/caddy.env
# An empty SL_APP_SECRET would make the Caddyfile's `not header X-SL-Origin-Secret` match on the header's mere
# presence, letting any value in: Caddy refuses to start until the secret is set.
ExecStartPre=/bin/sh -c 'test -n "$SL_APP_SECRET" || { echo "SL_APP_SECRET is empty in /etc/sl-app/caddy.env; refusing to start"; exit 1; }'
ExecStart=
ExecStart=/usr/bin/caddy run --config /etc/caddy/Caddyfile
EOF
systemctl daemon-reload

# --- Cloudflare Tunnel ----------------------------------------------------------
if ! command -v cloudflared >/dev/null; then
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-public-v2.gpg -o /usr/share/keyrings/cloudflare-public-v2.gpg
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-public-v2.gpg] https://pkg.cloudflare.com/cloudflared any main" > /etc/apt/sources.list.d/cloudflared.list
  apt-get update -q
  apt-get install -y -q cloudflared
fi
install -d -o root -g root -m 0700 /etc/cloudflared

# --- firewall -----------------------------------------------------------------
bash "$HERE/firewall.sh"

echo "setup done. Next (README, \"Bring-up\"): /etc/sl-app/env and caddy.env (make-env.mjs), the deploy key,"
echo "the tunnel token, then: systemctl enable --now sl-app-deploy.timer caddy cloudflared-sl-app"
