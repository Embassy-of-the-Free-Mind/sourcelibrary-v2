#!/usr/bin/env bash
# Give a web box restored from ANOTHER web box's snapshot its own identity (#699). Run as root on the new box,
# once, after setup.sh and before make-env.mjs / caddy.env:
#
#   bash reidentify.sh <expected-hostname>        # e.g. sl-web-2
#
# PRIOR ART: setup.sh (idempotent install; it never touches identity, so it is right on a fresh box and silently
# wrong on a restored one) and the README's bring-up lines, which write a fresh caddy.env and env. This script does
# the part neither does. Measured on sl-web-2 and sl-web-3 (both from the sl-web-1 snapshot, 2026-11-21): the
# hostname and ssh host keys were already new (cloud-init), but these were sl-web-1's:
#   - /etc/machine-id, identical on all three boxes, so journald wrote the new box's log into sl-web-1's journal
#     folder and the old box's boots showed up as the new box's history;
#   - /etc/sl-web/env and /etc/sl-web/caddy.env, byte for byte: the same box secret (the Worker's BOX_SECRET for
#     ANOTHER box) and the same AUTH_SECRET;
#   - /srv/sl-web/log: sl-web-1's deploy log, guard logs and Mongo counters, which would be read as this box's;
#   - the four sl-web@ processes already enabled and serving a build of 2026-11-07 against Atlas.
# What it does NOT do: write the new env or secret (the README lines do, from main), deploy, or open anything.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
want="${1:?usage: reidentify.sh <expected-hostname>}"
have="$(hostname)"
[ "$have" = "$want" ] || { echo "hostname is '$have', expected '$want': set it first (hostnamectl set-hostname $want, and /etc/hosts)" >&2; exit 1; }

# 1. Stop serving the inherited build and env until the box has its own.
systemctl disable --now sl-web@3101 sl-web@3102 sl-web@3103 sl-web@3104 sl-web-deploy.timer 2>/dev/null || true

# 2. A new machine-id, and drop the journal folders that belong to other machine-ids.
old_id="$(cat /etc/machine-id)"
rm -f /etc/machine-id /var/lib/dbus/machine-id
systemd-machine-id-setup >/dev/null
new_id="$(cat /etc/machine-id)"
[ "$new_id" != "$old_id" ] || { echo "machine-id did not change" >&2; exit 1; }
[ -e /var/lib/dbus/machine-id ] || ln -s /etc/machine-id /var/lib/dbus/machine-id
for d in /var/log/journal/*/; do
  [ "$(basename "$d")" = "$new_id" ] || rm -rf "$d"
done
systemctl restart systemd-journald

# 3. The inherited secrets: emptied, so nothing can serve with them. make-env.mjs and the README's caddy.env line
#    write this box's own.
: > /etc/sl-web/env
: > /etc/sl-web/caddy.env
chgrp slweb /etc/sl-web/env; chgrp caddy /etc/sl-web/caddy.env; chmod 0640 /etc/sl-web/env /etc/sl-web/caddy.env

# 4. The old box's logs and counters.
find /srv/sl-web/log -mindepth 1 -delete
install -d -o slweb -g slweb /srv/sl-web/log /srv/sl-web/log/stats
: > /var/log/caddy/sl-web.log 2>/dev/null || true

echo "reidentified $want: machine-id ${old_id:0:8}… → ${new_id:0:8}…; env, caddy.env and logs emptied; sl-web@ stopped."
echo "Next (README): make-env.mjs | install …/env, a fresh caddy.env, then sl-web-deploy and enable the units."
