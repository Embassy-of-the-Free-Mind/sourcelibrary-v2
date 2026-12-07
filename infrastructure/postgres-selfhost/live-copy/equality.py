#!/usr/bin/env python3
"""Do Supabase and sl-pg-1 hold the same rows? One line per published table (v3 #968, CUTOVER.md "Before the day" 2).

PRIOR ART: bench/postgrest-parity.mjs compares query SHAPES through PostgREST, not rows; restore/ checks counted
objects after a dump replay. Neither reads Supabase and ours side by side. Supabase is read through
pub-psql.py (the subscription's own connection), so no password leaves the subscription.

  python3 -I equality.py [--sample 1000] [--big-gb 5] [--only t1,t2] [--out FILE]
Runs as root on sl-pg-1. Reads only: every Supabase session is `BEGIN READ ONLY` with a statement timeout.

Per table, from the two publications (sl_move_pk, sl_move_nopk):
- count: `count(*)` on both sides at the same moment (two sessions started together). A table whose heap on
  Supabase is over --big-gb gets Supabase's planner estimate instead (`reltuples`, after Supabase's own
  autoanalyze), never a full scan there; ours is still counted exactly. A count that differs is read again (up to
  three times, 20 s apart): a difference that closes is lag, one that stays is reported.
- sample (tables with a primary key), both ways: up to --sample keys drawn on ours, and as many drawn on Supabase
  (TABLESAMPLE SYSTEM, which reads only the sampled pages, then random); for each key md5(row::text) on both
  sides, compared key by key (no ORDER BY, so collation cannot matter). The draw on Supabase is what can show a
  row missing on ours in a table that got an estimate (a 1% hole shows as about 10 of 1,000 keys).
  Keys that differ are re-read once after 20 s. Generated columns are in row::text, so they are compared too.
  On Supabase the lookup is EXPLAINed first and refused if it would scan the table.
"""
import argparse, json, os, subprocess, sys, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
SET = ("set local statement_timeout = '{t}s'; set local timezone = 'UTC'; set local datestyle = 'ISO, MDY'; "
       "set local intervalstyle = 'postgres'; set local extra_float_digits = 1; set local bytea_output = 'hex';")


_OURS = None


def ours_cmd():
    """How to read ours without running sl_owner's code as the superuser (#983 item 2). Every count and sample here
    reads tables in `public`; a view or a column default there could run a function. With the box login installed
    (its password on the box), read as it: front/owner-psql.sh, a session whose login is not a superuser. Without
    it, the superuser may read only while no password login can act as sl_owner (front/sql/box-login-closed.sql)."""
    global _OURS
    if _OURS is None:
        etc = os.environ.get("ETC_SL", "/etc/sl-postgres")
        front = os.path.join(HERE, "..", "front")
        if os.path.exists(os.path.join(etc, "sl_pipeline.pw")):
            _OURS = ["bash", os.path.join(front, "owner-psql.sh")]
        else:
            su = os.environ.get("OURS_SUPERUSER_PSQL", "sudo -u postgres psql -d postgres").split()
            p = subprocess.run(su + ["-X", "-At", "-f", os.path.join(front, "sql", "box-login-closed.sql")],
                               capture_output=True, text=True, timeout=60)
            if p.returncode != 0:
                raise SystemExit("ours: a box login is open and its password is not on this box, so the superuser "
                                 "will not read public (%s)" % (p.stderr.strip()[:300] or "exit %d" % p.returncode))
            _OURS = su
    return _OURS + ["-XAtq", "-F", "\t", "-v", "ON_ERROR_STOP=1"]


def run(side, sql, timeout_s=110):
    """One read-only transaction on `side` ('sb' = Supabase, 'ours'); returns rows as lists of str."""
    body = "begin read only;\n" + SET.format(t=timeout_s) + "\n" + sql.rstrip().rstrip(";") + ";\ncommit;\n"
    if side == "sb":
        cmd = ["python3", "-I", os.path.join(HERE, "pub-psql.py"), "-XAtq", "-F", "\t", "-v", "ON_ERROR_STOP=1"]
    else:
        cmd = ours_cmd()
    p = subprocess.run(cmd, input=body, capture_output=True, text=True, timeout=timeout_s + 30)
    err = "\n".join(l for l in p.stderr.splitlines() if l.strip() and not any(
        w in l for w in ("collation version", "DETAIL:", "HINT:")))
    if p.returncode != 0:
        raise RuntimeError("%s: %s" % (side, err or "psql exited %d" % p.returncode))
    return [l.split("\t") for l in p.stdout.splitlines() if l != ""]


def both(sql_sb, sql_ours, timeout_s=110):
    """The same question on both sides, started together; returns (sb_rows, ours_rows, seconds apart)."""
    out = {}

    def go(side, sql):
        t = time.time()
        try:
            out[side] = (run(side, sql, timeout_s), t, time.time())
        except Exception as e:  # noqa: BLE001 - reported per table
            out[side] = (e, t, time.time())
    th = [threading.Thread(target=go, args=a) for a in (("sb", sql_sb), ("ours", sql_ours))]
    [t.start() for t in th]; [t.join() for t in th]
    for s in ("sb", "ours"):
        if isinstance(out[s][0], Exception):
            raise out[s][0]
    return out["sb"][0], out["ours"][0], abs(out["sb"][2] - out["ours"][2])


def q(s):
    return "'" + s.replace("'", "''") + "'"


def ident(s):
    return '"' + s.replace('"', '""') + '"'


def draw(side, T, pk, n_est, n_exact, want, may_scan):
    """Up to `want` keys from `side`: TABLESAMPLE SYSTEM reads only the sampled pages; a full random draw only where
    a scan is allowed (ours always, Supabase only for a table it was already counted on)."""
    pct = min(100.0, 100.0 * 20 * want / max(n_est, 1))
    ks = run(side, "select coalesce(jsonb_agg(k)::text, '[]') from (select %s from %s tablesample system (%s) "
                   "order by random() limit %d) k" % (pk, T, repr(pct), want))[0][0]
    keys = json.loads(ks)
    short = len(keys) < min(want, n_exact if n_exact is not None else want)
    if short and pct < 100 and may_scan:
        ks = run(side, "select coalesce(jsonb_agg(k)::text, '[]') from (select %s from %s order by random() limit %d) k"
                       % (pk, T, want))[0][0]
        keys = json.loads(ks)
    return ks, keys


def sample(r, T, t, side, n_est, n_exact, want, big):
    """md5(row::text) for the same keys on both sides, compared key by key; differing keys re-read once."""
    ks, keys = draw(side, T, r["pk"], n_est, n_exact, want, side == "ours" or r["sb_bytes"] <= big)
    out = {"from": side, "sampled": len(keys), "diff": 0, "diff_keys": []}
    if not keys:
        return out
    tag = "$k%d$" % os.getpid()
    assert tag not in ks
    pkc = r["pk"]
    look = ("select json_build_array(%s)::text, md5(t::text) from %s t where (%s) in "
            "(select %s from json_populate_recordset(null::%s, %s%s%s))" % (pkc, T, pkc, pkc, T, tag, ks, tag))
    plan = "\n".join(x[0] for x in run("sb", "explain " + look))
    if "Seq Scan on %s" % t in plan and r["sb_bytes"] > 100 * 1024 ** 2:
        raise RuntimeError("Supabase plan would scan %s; refused" % t)
    sb, ours, _ = both(look, look)
    sbh, oh = dict(map(tuple, sb)), dict(map(tuple, ours))
    diff = sorted(k for k in set(sbh) | set(oh) if sbh.get(k) != oh.get(k))
    if diff:  # a row changed on Supabase and not yet applied is lag, not a difference
        time.sleep(20)
        sb, ours, _ = both(look, look)
        sbh, oh = dict(map(tuple, sb)), dict(map(tuple, ours))
        diff = sorted(k for k in set(sbh) | set(oh) if sbh.get(k) != oh.get(k))
    out.update(sb=len(sbh), ours=len(oh), diff=len(diff), diff_keys=diff[:10])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", type=int, default=1000)
    ap.add_argument("--big-gb", type=float, default=5.0)
    ap.add_argument("--only", default="")
    ap.add_argument("--out", default="/var/lib/sl-postgres/live-copy/equality-%s.json" % time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()))
    a = ap.parse_args()

    pubs = run("sb", "select pubname, tablename from pg_publication_tables where schemaname = 'public' "
                     "and pubname in ('sl_move_pk', 'sl_move_nopk') order by tablename")
    tables = [(t, p) for p, t in pubs]
    if a.only:
        keep = set(a.only.split(","))
        tables = [x for x in tables if x[0] in keep]
    meta_sql = ("select c.relname, pg_table_size(c.oid), greatest(c.reltuples, 0)::bigint, "
                "coalesce((select string_agg(quote_ident(att.attname), ',' order by k.ord) from pg_index i "
                "cross join lateral unnest(i.indkey) with ordinality k(attnum, ord) "
                "join pg_attribute att on att.attrelid = c.oid and att.attnum = k.attnum "
                "where i.indrelid = c.oid and i.indisprimary), '') "
                "from pg_class c join pg_namespace n on n.oid = c.relnamespace "
                "where n.nspname = 'public' and c.relkind = 'r'")
    sbm = {r[0]: r for r in run("sb", meta_sql)}
    om = {r[0]: r for r in run("ours", meta_sql)}
    big = a.big_gb * 1024 ** 3
    results = []
    for t, pub in tables:
        r = {"table": t, "pub": pub, "sb_bytes": int(sbm[t][1]), "pk": sbm[t][3]}
        if om.get(t, [None] * 4)[3] != r["pk"]:
            r["error"] = "primary key differs: supabase %r, ours %r" % (r["pk"], om.get(t, [None] * 4)[3])
            results.append(r); print(json.dumps(r), flush=True); continue
        T = "public." + ident(t)
        try:
            # ---- counts
            r["estimate"] = r["sb_bytes"] > big
            for attempt in range(3):
                if r["estimate"]:
                    sbq = "select reltuples::bigint from pg_class where oid = %s::regclass" % q(T)
                else:
                    sbq = "select count(*) from %s" % T
                sb, ours, apart = both(sbq, "select count(*) from %s" % T, 900 if r["estimate"] else 110)
                r.update(sb_count=int(sb[0][0]), ours_count=int(ours[0][0]), apart_s=round(apart, 1), count_reads=attempt + 1)
                if r["estimate"] or r["sb_count"] == r["ours_count"]:
                    break
                time.sleep(20)
            if r["estimate"]:
                r["ours_reltuples"] = int(om[t][2])
            # ---- sample, both ways: keys drawn on ours (are our rows Supabase's?) and on Supabase (is any of its
            # rows missing on ours? the only check of that for a table that got an estimate)
            if r["pk"]:
                fw = sample(r, T, t, "ours", int(om[t][2]), int(r["ours_count"]), a.sample, big)
                rv = sample(r, T, t, "sb", int(sbm[t][2]), None if r["estimate"] else int(r["sb_count"]), a.sample, big)
                for pre, x in (("sample_", fw), ("sample_rev_", rv)):
                    r.update({pre + k: v for k, v in x.items()})
                r["sample_equal"] = fw["diff"] == 0 and rv["diff"] == 0
        except Exception as e:  # noqa: BLE001
            r["error"] = str(e)[:500]
        results.append(r)
        print(json.dumps(r), flush=True)
    with open(a.out, "w") as f:
        json.dump({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "tables": results}, f, indent=1)
    print("wrote " + a.out, file=sys.stderr)


if __name__ == "__main__":
    main()
