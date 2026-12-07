#!/usr/bin/env python3
"""Cut a box's logs into one gzipped object per source and UTC day, for the nightly copy off the box (v3 #1000).

PRIOR ART: infrastructure/mongo-selfhost/backup/ship-logs.sh, which names each rotated mongod log by its first
line so a file keeps its name when logrotate renumbers it. Postgres and Caddy do not rotate daily here (Postgres
weekly by the package's logrotate file, Caddy by size, 100 MiB), so a rotated file can hold a week or a few
hours. A day is the stable unit instead: every line carries its time, and a finished day never changes. Files
without a time on each line (next-<port>.log, deploy.log) are cut by logrotate's dateext, and the date in the
rotated file's name is the day.

Each object is   logs/<host>/<source>/<YYYY-MM-DD>.log.gz
  a day source:      the lines of that UTC day, from the live file and every rotated one, oldest first
  a rotated source:  the file logrotate cut that morning (dateext), as it is; it holds what was written before
Only days before today (UTC) are cut (a rotated file of today's date too: it is finished once cut), and only those whose key is not in --have, so a second run sends nothing
and a missed night is sent the next night (up to --lookback days back). A day with no line makes no object.

Kinds (--source NAME=KIND:SPEC, repeatable):
  pg:<glob>          Postgres stderr log: a line opens with `YYYY-MM-DD HH:MM:SS` (log_line_prefix %m); a line
                     without one (a statement's next line) belongs to the line before it
  caddy:<glob>       Caddy JSON access log: the day of "ts" (epoch seconds); a line that is not JSON goes with the one before
  journal:<u1,u2>    journalctl -u u1 -u u2 for the day, --utc -o short-iso-precise
  rotated:<glob>     files named <anything>-YYYYMMDD or <anything>-YYYYMMDD.gz (logrotate dateext)

  collect.py --host sl-pg-1 --have keys.txt --out-dir DIR --source postgres=pg:'/var/log/postgresql/*.log*' ...
  collect.py ... --tar        a tar stream on stdout instead (the web boxes: main pipes it to the bucket box)
  collect.py ... --print-day postgres 2026-11-24     the day's lines on stdout, for a read-back check
Always writes _summary.json (into DIR, or as the tar's last member): per source, the days cut, those already
in the bucket, and the lines found for yesterday. Prints no log line of its own; logs hold addresses and statements.
"""
import argparse
import datetime as dt
import glob
import gzip
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile

PG_DAY = re.compile(rb'^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2}')
CADDY_TS = re.compile(rb'"ts":\s*([0-9]+(?:\.[0-9]+)?)')
DATEEXT = re.compile(r'-(\d{4})(\d{2})(\d{2})(?:\.gz)?$')


def utc_day(ts):
    return dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime('%Y-%m-%d')


def opener(path):
    with open(path, 'rb') as f:
        magic = f.read(2)
    return gzip.open(path, 'rb') if magic == b'\x1f\x8b' else open(path, 'rb')


def files_oldest_first(pattern):
    # by mtime: logrotate leaves .2.gz older than .1 older than the live file; ties by name, longest suffix first
    fs = [p for p in glob.glob(pattern) if os.path.isfile(p)]
    return sorted(fs, key=lambda p: (os.path.getmtime(p), -len(p)))


def day_of_line(kind, line):
    if kind == 'pg':
        m = PG_DAY.match(line)
        return m.group(1).decode() if m else None
    m = CADDY_TS.search(line[:400])
    if not m:
        return None
    try:
        return utc_day(float(m.group(1)))
    except (ValueError, OverflowError, OSError):
        return None


class Days:
    """Per-day gzip writers into a scratch dir, opened only for wanted days."""

    def __init__(self, tmp, source, wanted):
        self.tmp, self.source, self.wanted = tmp, source, wanted
        self.w, self.lines = {}, {}

    def add(self, day, line):
        self.lines[day] = self.lines.get(day, 0) + 1
        if day not in self.wanted:
            return
        if day not in self.w:
            p = os.path.join(self.tmp, f'{self.source}.{day}.gz')
            self.w[day] = gzip.open(p, 'wb', compresslevel=6)
        self.w[day].write(line if line.endswith(b'\n') else line + b'\n')

    def close(self):
        out = {}
        for day, g in self.w.items():
            g.close()
            out[day] = os.path.join(self.tmp, f'{self.source}.{day}.gz')
        return out


def cut_lines(kind, pattern, tmp, source, wanted):
    d = Days(tmp, source, wanted)
    for p in files_oldest_first(pattern):
        cur = None
        with opener(p) as f:
            for line in f:
                day = day_of_line(kind, line)
                if day is None:
                    day = cur
                if day is None:
                    continue  # nothing dated yet in this file: the tail of a line cut off by the rotation
                cur = day
                d.add(day, line)
    return d.close(), d.lines


def cut_journal(units, tmp, source, days, count_also=()):
    """days: cut these; count_also: read for the summary's count only (yesterday, when it is in the bucket already)."""
    out, lines = {}, {}
    for day in sorted(set(days) | set(count_also)):
        nxt = (dt.date.fromisoformat(day) + dt.timedelta(days=1)).isoformat()
        cmd = [os.environ.get('SL_JOURNALCTL', 'journalctl'), '--no-pager', '-q', '--utc', '-o', 'short-iso-precise',
               '--since', f'{day} 00:00:00', '--until', f'{nxt} 00:00:00']
        for u in units:
            cmd += ['-u', u]
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if r.returncode != 0:
            raise RuntimeError(f'journalctl exited {r.returncode} for {source} {day}')
        n = r.stdout.count(b'\n')
        lines[day] = n
        if n and day in days:
            p = os.path.join(tmp, f'{source}.{day}.gz')
            with gzip.open(p, 'wb', compresslevel=6) as g:
                g.write(r.stdout)
            out[day] = p
    return out, lines


def cut_rotated(pattern, source, wanted):
    out, lines = {}, {}
    for p in glob.glob(pattern):
        m = DATEEXT.search(p)
        if not m or not os.path.isfile(p):
            continue
        day = f'{m.group(1)}-{m.group(2)}-{m.group(3)}'
        lines[day] = lines.get(day, 0) + 1  # a file, not a count of lines
        if day in wanted and day not in out:
            out[day] = p
    return out, lines


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--host', required=True)
    ap.add_argument('--have', help='file of keys already in the bucket, one per line ("-" = stdin)')
    ap.add_argument('--out-dir')
    ap.add_argument('--tar', action='store_true')
    ap.add_argument('--lookback', type=int, default=14)
    ap.add_argument('--today', help='YYYY-MM-DD (tests); default today in UTC')
    ap.add_argument('--source', action='append', default=[], help='NAME=KIND:SPEC')
    ap.add_argument('--print-day', nargs=2, metavar=('SOURCE', 'DAY'))
    a = ap.parse_args(argv)
    if not re.fullmatch(r'[a-z0-9-]+', a.host):
        ap.error('bad --host')
    today = dt.date.fromisoformat(a.today) if a.today else dt.datetime.now(dt.timezone.utc).date()
    days = [(today - dt.timedelta(days=i)).isoformat() for i in range(a.lookback, 0, -1)]
    yesterday = days[-1]
    have = set()
    if a.have:
        src = sys.stdin if a.have == '-' else open(a.have)
        have = {ln.strip() for ln in src if ln.strip()}
    sources = []
    for s in a.source:
        name, _, rest = s.partition('=')
        kind, _, spec = rest.partition(':')
        if not re.fullmatch(r'[a-z0-9-]+', name) or kind not in ('pg', 'caddy', 'journal', 'rotated') or not spec:
            ap.error(f'bad --source {s}')
        sources.append((name, kind, spec))

    tmp = tempfile.mkdtemp(prefix='sl-logs-', dir=os.environ.get('SL_LOGS_TMP'))
    try:
        if a.print_day:
            want_src, day = a.print_day
            for name, kind, spec in sources:
                if name != want_src:
                    continue
                files, _ = run_source(kind, spec, tmp, name, {day}, [day])
                if day in files:
                    with opener(files[day]) as f:
                        sys.stdout.buffer.write(f.read())
            return 0

        summary = {'host': a.host, 'today': today.isoformat(), 'yesterday': yesterday, 'sources': {}}
        objects = []  # (key, path)
        for name, kind, spec in sources:
            key = lambda d: f'logs/{a.host}/{name}/{d}.log.gz'
            # a rotated file is finished when logrotate cuts it, so this morning's file (today's date) goes too
            span = days + [today.isoformat()] if kind == 'rotated' else days
            wanted = {d for d in span if key(d) not in have}
            files, lines = run_source(kind, spec, tmp, name, wanted, sorted(wanted), (yesterday,))
            for d in sorted(files):
                objects.append((key(d), files[d]))
            summary['sources'][name] = {
                'kind': kind,
                'cut': sorted(files),
                'already': sum(1 for d in span if key(d) in have),
                'yesterday': lines.get(yesterday, 0),
            }

        if a.tar:
            with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as t:
                for key, path in objects:
                    add_gz(t, key, path)
                blob = json.dumps(summary).encode()
                ti = tarfile.TarInfo('_summary.json')
                ti.size = len(blob)
                t.addfile(ti, io.BytesIO(blob))
        else:
            if not a.out_dir:
                ap.error('--out-dir or --tar')
            for key, path in objects:
                dst = os.path.join(a.out_dir, key)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                write_gz(path, dst)
            with open(os.path.join(a.out_dir, '_summary.json'), 'w') as f:
                json.dump(summary, f)
        return 0
    finally:
        for root, _, fs in os.walk(tmp, topdown=False):
            for f in fs:
                os.unlink(os.path.join(root, f))
            os.rmdir(root)


def run_source(kind, spec, tmp, name, wanted, wanted_sorted, count_also=()):
    if kind in ('pg', 'caddy'):
        return cut_lines(kind, spec, tmp, name, wanted)
    if kind == 'journal':
        return cut_journal([u for u in spec.split(',') if u], tmp, name, wanted_sorted, count_also)
    return cut_rotated(spec, name, wanted)


def gz_bytes_path(path):
    """A gzip file as it is; a plain one (logrotate's delaycompress leaves the newest plain) compressed."""
    with open(path, 'rb') as f:
        if f.read(2) == b'\x1f\x8b':
            return path, False
    t = tempfile.NamedTemporaryFile(delete=False, suffix='.gz', dir=os.environ.get('SL_LOGS_TMP'))
    with open(path, 'rb') as src, gzip.open(t, 'wb', compresslevel=6) as g:
        while True:
            b = src.read(1 << 20)
            if not b:
                break
            g.write(b)
    t.close()
    return t.name, True


def write_gz(path, dst):
    p, tmpf = gz_bytes_path(path)
    with open(p, 'rb') as s, open(dst, 'wb') as d:
        while True:
            b = s.read(1 << 20)
            if not b:
                break
            d.write(b)
    if tmpf:
        os.unlink(p)


def add_gz(t, key, path):
    p, tmpf = gz_bytes_path(path)
    t.add(p, arcname=key, recursive=False)
    if tmpf:
        os.unlink(p)


if __name__ == '__main__':
    sys.exit(main())
