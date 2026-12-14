# The master relay on cloudlayer (#1977, #1613 step 3)

`scripts/workers/master-relay.mjs` serves the archived-fallback Worker (`workers/archived-fallback`) the full-size
masters that have left R2, read from the two Hetzner Storage Boxes. Without it, a visible book's masters cannot leave
R2: a reader zooming into one would get a 404. What the relay answers, and why, is in the script's header.

```
Worker (COLD_URL=https://relay-masters.sourcelibrary.org/master, header x-sl-cold-key)
  → Caddy on cloudlayer, TLS, forwards only /master/* and /healthz (infrastructure/caddy/Caddyfile.cloudlayer)
  → master-relay on 127.0.0.1:8787, systemd unit master-relay, sourcelibrary.slice (master-relay.service here)
  → master-read: the folder's moved-masters marker on R2, then sl-masters-1, then sl-masters-2,
    over the read-only sub-account (/root/.storage-box-masters-ro.env, #1637)
```

Installed on 2026-12-08 by job relay-host-1613. The Worker does not use it yet: `COLD_URL`, `COLD_FALLBACK` and the
Worker secret `COLD_KEY` are the next step, on the laptop.

## What it can and cannot do

- Every route except `/healthz` needs the key; a wrong or missing key is 403 before any read. Caddy sends every
  other path to a 404 without touching node. Port 8787 is bound to 127.0.0.1 and closed in ufw.
- It reads, never writes: the Storage Box account is read-only (a write is refused by the box), and its R2 key is
  used only to GET the moved-masters marker.
- A folder with no moved-masters marker opens no Storage Box session (measured 2026-12-08 with `strace` on the
  relay: four no-marker requests spawned 0 ssh processes; one control read spawned 1). So the relay cannot be used
  to pull masters that never left R2.
- At most `MASTER_RELAY_MAX_WAITING` (8) requests in flight; the next gets 503 at once. master-read holds one box
  connection per process, so reads queue behind each other: 8 control reads at once took 2.7 s at most; 12 at once
  gave 8 × 200 and 4 × 503 (2026-12-08). The process peaked at 41 MB; the unit is capped at 1 GB.

## Secrets (mode 600, never in this repo, a log, a comment or a PR)

| file | holds |
|---|---|
| `/root/.master-relay.env` | `MASTER_RELAY_KEY` (`openssl rand -hex 32`); the Worker's `COLD_KEY`, and in secret-lover |
| `/root/.master-relay-r2.env` | only the `R2_*` lines of `.env.production.local`. There is no read-only R2 key on the box, so this is the box's ordinary read/write R2 key. Only these and the relay key are in the process's environment, but it runs as root and can READ root's other files (its filesystem is read-only to it, `ProtectSystem=strict`). **If the R2 key is rotated, copy the new lines here and restart.** |
| `/root/.storage-box-masters-ro.env` | the read-only Storage Box sub-account (#1637); master-read loads it itself |

Caddy's access log (`/var/log/caddy/master-relay.log`) deletes the `X-Sl-Cold-Key` header from each line (checked
2026-12-08: 0 lines carry the key). The relay's own log (`/var/log/sourcelibrary/master-relay.log`, rotated by
`master-relay.logrotate`) holds status, key path and timing only.

## Install (as done on 2026-12-08)

```bash
cd /root/sourcelibrary
umask 077
printf 'MASTER_RELAY_KEY=%s\n' "$(openssl rand -hex 32)" > /root/.master-relay.env
grep -E '^R2_(ACCOUNT_ID|ACCESS_KEY_ID|SECRET_ACCESS_KEY|BUCKET_NAME|PUBLIC_URL)=' .env.production.local > /root/.master-relay-r2.env
cp infrastructure/master-relay/master-relay.service /etc/systemd/system/
cp infrastructure/master-relay/master-relay.logrotate /etc/logrotate.d/master-relay
systemctl daemon-reload && systemctl enable --now master-relay
cp infrastructure/caddy/Caddyfile.cloudlayer /etc/caddy/Caddyfile && systemctl reload caddy
```

DNS: `relay-masters.sourcelibrary.org` A `203.0.113.4`, Cloudflare **DNS only** (grey cloud), like `keywords`.
Caddy gets the Let's Encrypt certificate itself once the record exists; `caddy reload --force --config
/etc/caddy/Caddyfile --adapter caddyfile` makes it try at once instead of at its next backoff.

The relay runs the checkout's copy of the script (`/data/scratch/sl/sourcelibrary`, pulled hourly): a change to
`master-relay.mjs` or `master-read.mjs` takes effect on `systemctl restart master-relay`, not on the pull.

## Checks

From any box (before DNS: add `--resolve relay-masters.sourcelibrary.org:443:203.0.113.4 -k`):

```bash
U=https://relay-masters.sourcelibrary.org; K=<the key>
curl -s -o /dev/null -w '%{http_code}\n' $U/healthz                                    # 200
curl -s -H "x-sl-cold-key: $K" $U/master/archived/_e2-control/ctl-1637.jpg | md5sum    # 9a30150c910e4d149296e157535fc236
curl -s -o /dev/null -w '%{http_code}\n' $U/master/archived/_e2-control/ctl-1637.jpg   # 403
curl -s -o /dev/null -w '%{http_code}\n' -H "x-sl-cold-key: $K" $U/master/gallery/x.jpg            # 400
curl -s -o /dev/null -w '%{http_code}\n' -H "x-sl-cold-key: $K" $U/master/archived/zz-none/1.jpg    # 404, no box session
curl -s -o /dev/null -w '%{http_code}\n' -H "x-sl-cold-key: $K" -H 'Range: bytes=0-99' $U/master/archived/_e2-control/ctl-1637.jpg  # 206
curl -s -o /dev/null -w '%{http_code}\n' $U/                                           # 404
```

All of these passed from gex45 and main on 2026-12-08 (through `--resolve`, with a test key retired afterwards).

## Alarm

`scripts/uptime-monitor.mjs` (main, every 5 min) probes `$U/healthz` as `master_relay`. A non-200 pages
"Master relay DOWN" (high) on the ntfy topic, once an hour while it lasts, and "Master relay Recovered" (low) after.
`armOnFirstOk`: until its first OK answer its failures are neither recorded nor paged, so it adds nothing to
`uptime_checks`, `application_errors` or the health digest while the DNS record does not exist.

**Next hardening, before `COLD_URL` is set:** a read-only R2 token scoped to the `moved-masters/` reads, in place of
the box's R2 key, and a non-root `User=` with its own copy of the Storage Box key. Until then a fault in the
request path before the key check (`/healthz`, URL parsing) would run with root's read access and an R2 key that
can write.

## Undo

- Stop serving: `systemctl disable --now master-relay`. Caddy then answers 502 on `/master/*` and the Worker treats
  that as "store error" (502), not as "no image". Before `COLD_URL` is set, nothing else changes.
- Remove the name: delete the `relay-masters.sourcelibrary.org` block from `infrastructure/caddy/Caddyfile.cloudlayer`
  (the file before this change is `git show 10dd6017b^:infrastructure/caddy/Caddyfile.cloudlayer`), copy it to
  `/etc/caddy/Caddyfile`, `systemctl reload caddy`; delete the DNS record; `systemctl disable --now
  relay-dns-watch-1977.timer` if the watcher is still on.
- Remove the files: `rm /etc/systemd/system/master-relay.service /etc/logrotate.d/master-relay
  /root/.master-relay.env /root/.master-relay-r2.env /var/log/sourcelibrary/master-relay.log*
  /var/log/caddy/master-relay.log* && systemctl daemon-reload`; remove the `master_relay` entry from
  `scripts/uptime-monitor.mjs`; delete the key from secret-lover and the Worker's `COLD_KEY`.
- Rotate the key: write a new `/root/.master-relay.env`, `systemctl restart master-relay`, then set the same value as
  the Worker's `COLD_KEY` (between the two steps the Worker's fallback answers 502).
- Once the Worker reads through the relay and masters have left R2, stopping it breaks zoom on those books: restore
  them to R2 first (#1613 step 4's restore) or keep it running.
