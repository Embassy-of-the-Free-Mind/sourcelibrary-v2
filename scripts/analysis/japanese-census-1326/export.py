#!/usr/bin/env python3
"""Write the committed files of the Japanese census (#1326) from the scratch dir.

PRIOR ART: scripts/analysis/eval-data/siku-census-784/ (the Chinese census commits its blind cards, both reads and the
final verdicts as plain files, written by hand from its run); this writes the same set for the NIJL frame, plus the
detail-sample rows behind the frame-size estimate, which the Siku frame (fixed size) did not need.

  export.py SCRATCH  ->  scripts/analysis/eval-data/japanese-census-1326/
    strata.json, frame-estimate.json, estimate.json         the design and the numbers
    frame-details.jsonl.gz   every fetched detail record: wid, stratum, IN by rule (a)/(b), held printed-copy dates
    census.jsonl             one row per census work: card, tags, the two reads, the Opus read, the final verdict
    verdicts-{A,B,opus}.jsonl.gz   the full model replies, as the adjudicator wrote them
Catalogue fields only (NIJL 国書データベース, reused with credit under its terms §6); no book text.
"""
import gzip, glob, json, os, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
DST = os.path.join(REPO, "scripts/analysis/eval-data/japanese-census-1326")
sys.path.insert(0, HERE)
import importlib.util  # noqa: E402


def load(name):
    s = importlib.util.spec_from_file_location(name, os.path.join(HERE, f"{name}.py"))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


frame, est = load("frame"), load("estimate")


def rj(fn):
    return [json.loads(l) for l in open(fn) if l.strip()] if os.path.exists(fn) else []


def main(S):
    os.makedirs(DST, exist_ok=True)
    for f in ["strata.json", "frame-estimate.json"]:
        shutil.copy(f"{S}/frame/{f}", f"{DST}/{f}")
    shutil.copy(f"{S}/estimate.json", f"{DST}/estimate.json")
    if os.path.exists(f"{S}/estimate-pilot.json"):
        shutil.copy(f"{S}/estimate-pilot.json", f"{DST}/estimate-pilot.json")
    rows = {frame.wid(r): r for r in frame.load(os.path.join(REPO, "scripts/analysis/eval-data/catalog-frames-1310/nijl-kokusho-works.jsonl.gz"))}
    with gzip.open(f"{DST}/frame-details.jsonl.gz", "wt") as g:
        for f in sorted(glob.glob(f"{S}/nijl/detail/*.json"), key=lambda p: int(os.path.basename(p)[:-5])):
            w = os.path.basename(f)[:-5]
            if w not in rows:
                continue
            d = json.load(open(f))
            h = frame.stratum(rows[w])
            copies = [{"kansha": b.get("kansha"), "year": b.get("year"), "syear": b.get("syear"), "eyear": b.get("eyear")}
                      for b in d.get("bibliolist") or [] if b.get("kansha") == "刊"]
            g.write(json.dumps({"wid": w, "stratum": h, "in_a": frame.in_a(d), "in_b": h == "L",
                                "year_raw": d.get("year") or rows[w].get("year_raw"), "printed_copies": copies}, ensure_ascii=False) + "\n")
    cards = {w["key"]: w for w in json.load(open(f"{S}/frame/blind.json"))["works"]}
    key = json.load(open(f"{S}/frame/answer-key.json"))
    tags = {r["id"]: r for r in rj(f"{S}/frame/tags-sonnet.jsonl")}
    V = {x: {r["key"]: r for r in rj(f"{S}/verdicts-{x}.jsonl") if r.get("translation_verdict") != "FAIL"} for x in ("A", "B", "opus")}
    keep = ("translation_verdict", "relationship", "origin", "prior", "first_english_year", "first_english", "evidence_url",
            "first_english_source", "composition_era", "composition_year_est")
    with open(f"{DST}/census.jsonl", "w") as g:
        for c in rj(f"{S}/frame/sample.jsonl"):
            k = c["key"]
            f = est.final(V["A"].get(k), V["B"].get(k), V["opus"].get(k))
            t = tags.get(k, {})
            g.write(json.dumps({"key": k, "wid": c["wid"], "url": key[k]["url"], "stratum": c["stratum"], "pilot": c["pilot"],
                                "rule_a": c["rule_a"], "rule_b": c["rule_b"], "year_raw": c.get("year_raw"), "card": cards.get(k),
                                "tags": {x: t.get(x) for x in ("script", "ephemeral", "ephemeral_kind", "translation_into", "translated_from")},
                                **{f"read_{x}": ({y: V[x][k].get(y) for y in keep} if k in V[x] else None) for x in ("A", "B", "opus")},
                                "final": f}, ensure_ascii=False) + "\n")
    for x in ("A", "B", "opus"):
        with open(f"{S}/verdicts-{x}.jsonl", "rb") as src, gzip.open(f"{DST}/verdicts-{x}.jsonl.gz", "wb") as dst:
            shutil.copyfileobj(src, dst)
    if os.path.exists(f"{S}/tag-agreement-opus50.json"):
        shutil.copy(f"{S}/tag-agreement-opus50.json", f"{DST}/tag-agreement-opus50.json")
    tables(json.load(open(f"{DST}/estimate.json")))
    print("wrote", sorted(os.listdir(DST)))


def tables(E):
    """tables.md: the estimate as the lines the paper's ledger quotes (one row per domain, then the comparison)."""
    pc = lambda x: f"{100 * x:.2f}%"
    rng = lambda b: f"[{100 * b[0]:.2f}–{100 * b[1]:.2f}]"
    num = lambda x: f"{x:,}"
    L = ["# Japanese census (#1326): the estimate", "",
         f"Frame: {num(E['frame_union_est'])} works [{num(E['frame_union_95'][0])}–{num(E['frame_union_95'][1])}] "
         f"(rule (a) only: {num(E['frame_strict_a_est'])} [{num(E['frame_strict_a_95'][0])}–{num(E['frame_strict_a_95'][1])}]); "
         f"sample {E['n_works']} works. The frame interval combines per-stratum Wilson intervals; shares are weighted and their intervals are the stratified bootstrap (2,000).", "",
         "| domain | n | works in frame | any English | complete or substantial | N, any | N, complete or substantial |",
         "|---|---|---|---|---|---|---|"]
    for name, d in E["domains"].items():
        if not d["n"]:
            continue
        cells = []
        for i in ("any", "complete", "N_any", "N_complete"):
            x = d[i]
            cells.append(f"{x['k']}: {pc(x['share'])} {rng(x['boot95'])}, {num(x['N_works'])}")
        L.append(f"| {name} | {d['n']} | {num(d['N_frame_est'])} | " + " | ".join(cells) + " |")
    a, c = E["agreement"], E["capture_any"]
    L += ["", f"Agreement of the two reads: binary {a['disagree_binary']} of {a['decidable']} "
          f"({pc(a['disagree_binary_share'])}); flags {a['flag_disagree']} of {a['pairs']}.",
          f"Capture (any extent): A {c['found_by_A']}, B {c['found_by_B']}, both {c['found_by_both']} of {c['confirmed']} "
          f"confirmed; Chapman {c['chapman_total']}.",
          f"Origin of the {E['counts']['any']} confirmed: " + ", ".join(f"{k} {v}" for k, v in E["origin_of_any"].items()) + "."]
    open(f"{DST}/tables.md", "w").write("\n".join(L) + "\n")


if __name__ == "__main__":
    main(sys.argv[1])
