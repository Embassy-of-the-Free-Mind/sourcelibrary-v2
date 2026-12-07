# PRIOR ART: scripts/eval/kraken-ft-5730/align_lines.py (Kraken baselines + the SAME edition's keyed page -> line ALTO,
# global edlib, keep at CER <= 0.30): needs the page's own keyed text and a known page mapping. OpenITI/acdc_train
# share/wit-lines.py (ACDC's line filter over passim seriatim output: maxGap, match rate, min length) needs Spark. This
# applies wit-lines' rule to a per-line infix alignment inside the edition window the census located (#1771).
"""Step 3 (#1771): line labels from an edition, ACDC-style.

  venv/bin/python align.py --pages pages.jsonl --alto-dir alto/ --zip pri.zip --out lines.jsonl.gz

pages.jsonl: one matched page per line {id, book_id, pn, uri, ws, we, n} (census window in FOLDED letters of the text).
alto-dir/<page id>.xml: Kraken ALTO (segment -bl, ocr with all_arabic_scripts.mlmodel, --base-dir R).

Per Kraken line with >= MIN_LINE folded letters:
  window  = the census window widened by the page's letter count on each side (folded letters of the OpenITI text);
  align   = edlib infix (HW) of the line's folded read inside the window;
  match   = letters of the edition span copied exactly in the read / letters of the edition span   (ACDC §4.2)
  max_gap = the longest run of inserted or deleted letters in the alignment                         (ACDC §4.2)
  keep (ACDC rule, primary) = match > 0.5 and max_gap < 4 and len(edition span) >= MIN_LINE and the alignment
          neither starts nor ends with a gap.
  in_order = the kept line lies on the longest chain of kept lines whose edition start rises with the line's
          position on the page (top to bottom, then right to left).
  anchored (SECONDARY rule, prereg Amendment 1) = in_order and adjacent in the edition to the previous or next chain line
          (chain_flags), with an edition span of at least SEC_MIN letters -> `secondary`. The same flags are computed for
          the wrong-window control (ctrl_in_order, ctrl_anchored, ctrl_secondary).
A control row is written for every line: the same read aligned in a window of the same size from the matched window of
a DIFFERENT book's page (cyclic), so the rule's pass rate on wrong text is measured on the same lines.
Output rows carry the line's id, polygon bbox, the edition reference (uri, raw start, raw end), match, max_gap, keep flags.
The edition text itself is written only to the scratch file (--text-out), never to the repo (OpenITI is CC BY-NC-SA).
"""
import argparse, gzip, json, os, sys, zipfile
from bisect import bisect_left

import edlib
from lxml import etree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from arfold import fold, fold_map, openiti_body  # noqa: E402
import unicodedata  # noqa: E402

MIN_LINE = 5
ADJ_LO, ADJ_MIN, SEC_MIN = 10, 30, 15


def cigar_ops(cigar):
    n = ""
    for ch in cigar:
        if ch.isdigit():
            n += ch
        else:
            yield int(n), ch
            n = ""


def score(read, window):
    """Infix-align read (query) in window (target). Returns (t_start, t_end_excl, match, max_gap, edge_gap, ed)."""
    r = edlib.align(read, window, mode="HW", task="path")
    if r["editDistance"] < 0 or not r["locations"]:
        return None
    ts, te = r["locations"][0]
    ops = list(cigar_ops(r["cigar"]))
    # count exact copies by walking the path
    match, maxgap, gap = 0, 0, 0
    for n, op in ops:
        if op in "=X":       # aligned letters (copied or substituted)
            if op == "=":
                match += n
            gap = 0
        else:                # I: letters in the read only; D: letters in the edition only
            gap += n
            maxgap = max(maxgap, gap)
    span = te + 1 - ts
    edge = ops[0][1] in "ID" or ops[-1][1] in "ID"
    return ts, te + 1, match / span if span else 0.0, maxgap, edge, r["editDistance"]


def lis_mask(seq):
    """Mask of one longest strictly increasing subsequence of seq."""
    tails, tails_i, prev = [], [], [-1] * len(seq)
    for i, v in enumerate(seq):
        k = bisect_left(tails, v)
        if k == len(tails):
            tails.append(v); tails_i.append(i)
        else:
            tails[k] = v; tails_i[k] = i
        prev[i] = tails_i[k - 1] if k else -1
    out = [False] * len(seq)
    i = tails_i[-1] if tails_i else -1
    while i >= 0:
        out[i] = True; i = prev[i]
    return out


def chain_flags(kept, fs, fe, ln, in_order, anchored):
    """in_order: the line is on the longest chain of kept lines whose edition start rises in reading order (top to
    bottom, then right to left). anchored (Amendment 1): in_order AND the line touches the previous or next line of
    that chain in the edition: next start - previous end within [-ADJ_LO, max(ADJ_MIN, letters of the later line)]."""
    kept.sort(key=lambda r: (r["bbox"][1] + r["bbox"][3] / 2, -(r["bbox"][0] + r["bbox"][2])))
    mask = lis_mask([r[fs] for r in kept])
    for r, m in zip(kept, mask):
        r[in_order] = m
        r[anchored] = False
    ch = [r for r, m in zip(kept, mask) if m]
    for a_, b_ in zip(ch, ch[1:]):
        gap = b_[fs] - a_[fe]
        if -ADJ_LO <= gap <= max(ADJ_MIN, b_[ln]):
            a_[anchored] = b_[anchored] = True


def alto_lines(path):
    t = etree.parse(path)
    ns = {"a": t.getroot().nsmap[None]}
    out = []
    for l in t.findall(".//a:TextLine", ns):
        txt = " ".join(s.get("CONTENT") or "" for s in l.findall(".//a:String", ns))
        x, y, w, h = (int(float(l.get(k) or 0)) for k in ("HPOS", "VPOS", "WIDTH", "HEIGHT"))
        out.append({"line_id": l.get("ID"), "bbox": [x, y, w, h], "read": txt, "baseline": l.get("BASELINE")})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pages", required=True)
    ap.add_argument("--alto-dir", required=True)
    ap.add_argument("--zip", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--text-out", required=True, help="scratch only: edition text of each line (licence: CC BY-NC-SA)")
    a = ap.parse_args()
    pages = [json.loads(l) for l in open(a.pages)]
    z = zipfile.ZipFile(a.zip)
    names = {n.split("/")[-1]: n for n in z.namelist()}
    cache = {}

    def text(uri):
        if uri not in cache:
            if len(cache) > 40:
                cache.pop(next(iter(cache)))
            raw = unicodedata.normalize("NFC", openiti_body(z.read(names[uri]).decode("utf-8", "replace")))
            fo, off = fold_map(raw)
            cache[uri] = (raw, fo, off)
        return cache[uri]

    # windows, for the wrong-window control: each page borrows the window of the next page from another book
    wins = []
    for p in pages:
        raw, fo, off = text(p["uri"])
        lo = max(0, p["ws"] - p["n"]); hi = min(len(fo), p["we"] + p["n"])
        wins.append((p["uri"], lo, hi))
    ctrl_of = {}
    for i, p in enumerate(pages):
        for k in range(1, len(pages)):
            j = (i + k) % len(pages)
            if pages[j]["book_id"] != p["book_id"]:
                ctrl_of[i] = j; break

    nout = 0
    with gzip.open(a.out, "wt") as fo_out, gzip.open(a.text_out, "wt") as ft_out:
        for i, p in enumerate(pages):
            ap_ = os.path.join(a.alto_dir, p["id"] + ".xml")
            if not os.path.exists(ap_):
                continue
            uri, lo, hi = wins[i]
            raw, fo, off = text(uri)
            window = fo[lo:hi]
            cj = ctrl_of.get(i)
            cwin = None
            if cj is not None:
                curi, clo, chi = wins[cj]
                cfo = text(curi)[1]
                # same size as this page's window, cut from the other page's window
                cwin = cfo[clo: clo + (hi - lo)]
            lines = alto_lines(ap_)
            rows = []
            for ln in lines:
                rf = fold(ln["read"])
                row = {"page_id": p["id"], "book_id": p["book_id"], "pn": p["pn"], **ln, "read_letters": len(rf), "uri": uri}
                if len(rf) < MIN_LINE:
                    row["skip"] = "short-read"; rows.append(row); continue
                s = score(rf, window)
                if s:
                    ts, te, m, g, edge, ed = s
                    a0, a1 = lo + ts, lo + te
                    r0 = int(off[a0]); r1 = int(off[a1 - 1]) + 1
                    while r1 < len(raw) and unicodedata.combining(raw[r1]):
                        r1 += 1
                    row.update({"ed_start": r0, "ed_end": r1, "fs": a0, "fe": a1, "span_letters": te - ts, "match": round(m, 4),
                                "max_gap": g, "edge_gap": edge, "ed": ed})
                    row["keep"] = bool(m > 0.5 and g < 4 and (te - ts) >= MIN_LINE and not edge)
                    ft_out.write(json.dumps({"page_id": p["id"], "line_id": ln["line_id"], "label": raw[r0:r1]}, ensure_ascii=False) + "\n")
                if cwin:
                    c = score(rf, cwin)
                    if c:
                        cts, cte, cm, cg, cedge, _ = c
                        row["ctrl_keep"] = bool(cm > 0.5 and cg < 4 and (cte - cts) >= MIN_LINE and not cedge)
                        row["ctrl_match"] = round(cm, 4)
                        row["ctrl_fs"], row["ctrl_fe"], row["ctrl_letters"] = cts, cte, cte - cts
                rows.append(row)
            chain_flags([r for r in rows if r.get("keep")], "fs", "fe", "span_letters", "in_order", "anchored")
            for r in rows:
                if r.get("keep"):
                    r["secondary"] = bool(r["anchored"] and r["span_letters"] >= SEC_MIN)
            chain_flags([r for r in rows if r.get("ctrl_keep")], "ctrl_fs", "ctrl_fe", "ctrl_letters", "ctrl_in_order", "ctrl_anchored")
            for r in rows:
                if r.get("ctrl_keep"):
                    r["ctrl_secondary"] = bool(r["ctrl_anchored"] and r["ctrl_letters"] >= SEC_MIN)
            for r in rows:
                fo_out.write(json.dumps(r, ensure_ascii=False) + "\n"); nout += 1
    print("lines written", nout)


if __name__ == "__main__":
    main()
