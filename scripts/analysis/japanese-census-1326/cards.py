#!/usr/bin/env python3
"""Census sample, tags and blind cards for the Japanese census (#1326).

PRIOR ART: scripts/analysis/siku-census-sample.mjs (the Chinese blind cards: title, pinyin, author, dynasty,
category; no tags) and scripts/analysis/translation-gap-paper-954/denominator-tag.mjs (#1303: two model passes tag
translation-into and ephemeral from USTC records; its kinds are reused here with Japanese ones added). Neither reads
NIJL records or romanises Japanese, so this builds the card and calls the tagger itself.

  cards.py select OUTDIR --alloc L=..,P_win=..   pool.jsonl + order-<h>.txt -> sample.jsonl (first take_h per stratum)
  cards.py tag OUTDIR [--model sonnet --batch 25 --only-pilot --subset N --out tags-<model>.jsonl]
  cards.py cards OUTDIR                           sample + tags -> blind.json (no ids, no strata) + answer-key.json

Tags (one Sonnet call per batch, no tools, from the NIJL record only):
  title_hepburn, author_hepburn, genre_en, script kanbun|japanese|unclear, ephemeral yes|no|unclear + kind,
  translation_into yes|foreign_text|no|unclear (+ from). "foreign_text" = a Chinese (or other) text printed in Japan
  (和刻本), with or without reading marks; "yes" = a Japanese translation or adaptation (和解, 諺解, 抄 that renders).
"""
import argparse, collections, json, os, random, re, subprocess, sys, time

SEED = 1326
EPH_KINDS = ["single-sheet print (一枚摺)", "handbill or advertisement (引札)", "ranking sheet or playbill (番付)",
             "under-8-leaves pamphlet", "almanac or calendar (暦)", "occasional verse or short occasional piece",
             "ordinance, notice or edict (触書)", "other"]


def rj(fn):
    return [json.loads(l) for l in open(fn) if l.strip()]


def split_name(s):
    """'愛煙草詩歌（あいえんそうしいか）（Aiensoushiika）' -> ('愛煙草詩歌', 'あいえんそうしいか', 'Aiensoushiika')"""
    s = s or ""
    parts = re.findall(r"（([^（）]*)）", s)
    head = re.split(r"（", s, 1)[0].strip()
    kana = next((p for p in parts if re.search(r"[぀-ヿ]", p) and not re.search(r"[A-Za-z]", p)), None)
    rom = next((p for p in parts if re.search(r"[A-Za-z]", p)), None)
    return head, kana, rom


def select(out, alloc, pilot_frac):
    """The census sample: in each stratum, the first take_h in-frame works in that stratum's seeded detail order
    (frame.py order-<h>.txt; the fetched prefix is a simple random sample, so these are too). The pilot is the first
    pilot_frac of each stratum's take. take_h is fixed by design (--alloc, set from interim yields); weights are
    computed at estimate time from the final frame estimate. Keys are a hash of the wid, so they are stable as the
    pool grows and say nothing about the stratum."""
    import hashlib
    pool = {c["wid"]: c for c in rj(f"{out}/pool.jsonl")}
    sample, short = [], {}
    for h, take in alloc.items():
        order = [w.strip() for w in open(f"{out}/order-{h}.txt") if w.strip()]
        got = [pool[w] for w in order if w in pool][:take]
        npil = round(take * pilot_frac)
        short[h] = take - len(got)
        for i, c in enumerate(got):
            c = dict(c)
            c["key"] = "J" + hashlib.sha1(f"{SEED}:{c['wid']}".encode()).hexdigest()[:6]
            c["pilot"] = i < npil
            c["rank_in_stratum"] = i
            sample.append(c)
    sample.sort(key=lambda c: c["key"])
    with open(f"{out}/sample.jsonl", "w") as g:
        for c in sample:
            g.write(json.dumps(c, ensure_ascii=False) + "\n")
    print(json.dumps({"alloc": alloc, "n": len(sample), "pilot": sum(c["pilot"] for c in sample),
                      "short_of_take": short}, indent=1))


TAG_PROMPT = """You catalogue early-modern Japanese printed books. For each work below (records from the NIJL Kokusho Database, 国書データベース), give the fields asked. Use only the record and your knowledge of Japanese bibliography; do not guess wildly — use "unclear" when the record does not let you decide.

Fields per work:
- "title_hepburn": the title in modified Hepburn with macrons and word spacing as in Western library catalogues (e.g. "Tsurezuregusa", "Kōshoku ichidai otoko"), from the kana reading given;
- "author_hepburn": the author's name in Hepburn with macrons, family name first (null if no author);
- "genre_en": a short English gloss of the NIJL genre words;
- "script": "kanbun" if the text is written in Classical Chinese (kanbun, including kanbun with reading marks, 漢詩 collections, Chinese texts printed in Japan); "japanese" if it is in Japanese (wabun, kana, kana-majiri, sōrōbun, haikai, waka); "unclear" if the record does not show it;
- "ephemeral": "yes" if the work is an ephemeral or occasional print — a single-sheet print (一枚摺), handbill or advertisement (引札), ranking sheet or playbill (番付), a pamphlet under 8 leaves, an almanac or calendar (暦), occasional verse or another short occasional piece, an ordinance, notice or edict (触書); otherwise "no"; "unclear" if you cannot tell;
- "ephemeral_kind": one of %s, or null;
- "translation_into": "yes" if the work is itself a Japanese translation or adaptation of a work first written in another language (Chinese, Sanskrit, Dutch, Portuguese …), e.g. a 和解 or 諺解; "foreign_text" if it is a text composed outside Japan printed in Japan (和刻本, e.g. a Chinese classic or a Chinese Buddhist sutra with reading marks); "no" if it was composed in Japan (including kanbun by a Japanese author and Japanese commentaries on Chinese works); "unclear";
- "translated_from": the source language or work if translation_into is "yes" or "foreign_text", else null.

Reply with ONE JSON array, one object per work in the order given, each with "id" and the fields above, and nothing else.

WORKS:
%s"""


def tag_input(c):
    return {"id": c["key"], "title": c["title_nijl"], "other_titles": c.get("besho") or [], "authors": c.get("authors") or [],
            "genre": c.get("genre"), "date_in_catalogue": c.get("year_raw"), "volumes": c.get("satsu"),
            "nijl_class": {"J": "和書 (Japanese book)", "C": "漢籍 (Chinese book)", "A": "other"}.get(c.get("shubetsu"), c.get("shubetsu")),
            "note": c.get("note") or None}


def call_claude(prompt, model):
    p = subprocess.run(["claude", "-p", prompt, "--model", model, "--strict-mcp-config", "--setting-sources", "local",
                        "--disable-slash-commands", "--no-session-persistence", "--tools", "", "--output-format", "json"],
                       capture_output=True, text=True, timeout=900)
    env = json.loads(p.stdout)
    return env.get("result") or "", env.get("usage") or {}, env.get("total_cost_usd")


def parse_array(t):
    a, b = t.find("["), t.rfind("]")
    return json.loads(t[a:b + 1])


def tag(out, model, batch, only_pilot, subset, outfn):
    sample = rj(f"{out}/sample.jsonl")
    if only_pilot:
        sample = [c for c in sample if c["pilot"]]
    if subset:
        rng = random.Random(SEED + 1)
        sample = rng.sample(sample, subset)
    outfn = outfn or f"{out}/tags-{model}.jsonl"
    done = {r["id"] for r in rj(outfn)} if os.path.exists(outfn) else set()
    todo = [c for c in sample if c["key"] not in done]
    print(f"{len(sample)} works, {len(done)} tagged, {len(todo)} to tag, model {model}", flush=True)
    for i in range(0, len(todo), batch):
        chunk = todo[i:i + batch]
        prompt = TAG_PROMPT % (json.dumps(EPH_KINDS, ensure_ascii=False),
                               "\n".join(json.dumps(tag_input(c), ensure_ascii=False) for c in chunk))
        for attempt in range(3):
            try:
                text, usage, cost = call_claude(prompt, model)
                arr = parse_array(text)
                got = {r.get("id"): r for r in arr}
                if not all(c["key"] in got for c in chunk):
                    raise ValueError(f"{len(got)} of {len(chunk)} ids back")
                break
            except Exception as e:  # noqa: BLE001
                print(f"batch {i}: {e} (attempt {attempt + 1})", flush=True)
                if re.search(r"limit|quota|hit your", str(e), re.I):
                    sys.exit("usage limit; stopping")
                time.sleep(20)
        else:
            continue
        with open(outfn, "a") as g:
            for c in chunk:
                r = got[c["key"]]
                r.update({"id": c["key"], "model": model, "usage_batch": usage, "batch_cost_usd_list": cost, "batch_n": len(chunk)})
                g.write(json.dumps(r, ensure_ascii=False) + "\n")
        print(f"{time.strftime('%H:%M:%S')} tagged {min(i + batch, len(todo))}/{len(todo)}", flush=True)


def cards(out):
    sample = rj(f"{out}/sample.jsonl")
    tags = {r["id"]: r for r in rj(f"{out}/tags-sonnet.jsonl")}
    blind, key = [], {}
    for c in sample:
        t = tags.get(c["key"], {})
        title, kana, rom = split_name(c["title_nijl"])
        auth = c.get("authors") or []
        a0 = auth[0] if auth else None
        a_ja = re.split(r"（", a0, 1)[0].replace("／", "") if a0 else None
        other = [split_name(re.sub(r"^\[\s*\d+\s*\]\s*", "", b))[0] for b in (c.get("besho") or [])]
        n_ed = max(c.get("n_printed_editions_dated") or 0, 1)
        blind.append({"key": c["key"], "title_ja": title + (f"（{kana}）" if kana else ""), "title_hepburn": t.get("title_hepburn") or rom,
                      "other_titles": [o for o in other if o][:4], "author_ja": a_ja, "author_hepburn": t.get("author_hepburn"),
                      "authors_all": auth, "genre_ja": c.get("genre"), "genre_en": t.get("genre_en"),
                      "print_year": c.get("first_printed_year"), "n_editions": n_ed, "pilot": c["pilot"]})
        key[c["key"]] = {"wid": c["wid"], "url": f"https://kokusho.nijl.ac.jp/biblio/{c['wid']}", "stratum": c["stratum"],
                         "weight": c.get("weight"), "rule_a": c["rule_a"], "rule_b": c["rule_b"], "year_raw": c.get("year_raw"),
                         "nijl_romanisation": rom, "kana": kana, "shubetsu": c.get("shubetsu"), "satsu": c.get("satsu"),
                         "tags": {k: t.get(k) for k in ("script", "ephemeral", "ephemeral_kind", "translation_into", "translated_from")}}
    json.dump({"issue": 1326, "seed": SEED, "note": "Blind cards: no NIJL id, stratum or weight. Source: 国書データベース (NIJL).",
               "works": blind}, open(f"{out}/blind.json", "w"), ensure_ascii=False, indent=1)
    json.dump(key, open(f"{out}/answer-key.json", "w"), ensure_ascii=False, indent=1)
    print(f"{len(blind)} cards; {sum(1 for b in blind if b['pilot'])} pilot; {sum(1 for b in blind if not b['author_ja'])} anonymous")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["select", "tag", "cards"])
    ap.add_argument("out")
    ap.add_argument("--alloc", default="L=420,P_win=125,P_und=220,P_out=235")
    ap.add_argument("--pilot-frac", type=float, default=0.1)
    ap.add_argument("--model", default="sonnet")
    ap.add_argument("--batch", type=int, default=25)
    ap.add_argument("--only-pilot", action="store_true")
    ap.add_argument("--subset", type=int, default=0)
    ap.add_argument("--outfile")
    a = ap.parse_args()
    if a.mode == "select":
        select(a.out, {k: int(v) for k, v in (x.split("=") for x in a.alloc.split(","))}, a.pilot_frac)
    elif a.mode == "tag":
        tag(a.out, a.model, a.batch, a.only_pilot, a.subset, a.outfile)
    else:
        cards(a.out)
