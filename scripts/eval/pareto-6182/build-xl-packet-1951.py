#!/usr/bin/env python3
# PRIOR ART: scripts/eval/pareto-6182/build-xl-packet.py (the 365-page packet; its --g4l mode puts one new arm beside stored
# anchors, same item line, same PLANT/DUP controls) and j2subset.py (the seeded-quarter second judge). Neither takes
# four new arms from a jsonl beside two stored anchors with one judge on every item, so this is that packet; the item
# line (`line`), the planter call and the control kinds are build-xl-packet.py's, unchanged.
"""
build-xl-packet-1951.py — $0. Blind reference-judge packet for #1951: Q35, G31, G26, QMX (OpenRouter, $JOB_SCRATCH/arms/<ARM>.jsonl)
beside the stored anchors G38 and L31 of #6182, on the 365 xl pages. Six candidates an item (QMX only on its four
languages; an arm with no OK text for a page is left out of that item and counted as failed). Controls: 8 PLANT
(L31's English beside a copy with one planted reversal) and 4 DUP (L31, an identical copy, G38), labels shuffled.
J1 reads every item (64 parts); J2 reads every control plus a seeded quarter (random.Random(1951)) of the ARMS items.
Writes $JOB_SCRATCH/xljudge/in-J1-NN.jsonl, in-J2s-NN.jsonl, PROMPT.md and scripts/eval/results/pareto-6182/qwen4-gemma4-1951/key.json.
"""
import json, os, random, subprocess, glob, hashlib, shutil
W = "/root/pareto-6182"; S = os.environ["JOB_SCRATCH"]; JW = f"{S}/xljudge"; OUT = "scripts/eval/results/pareto-6182/qwen4-gemma4-1951"
SEED = 1951; rng = random.Random(SEED)
os.makedirs(JW, exist_ok=True); os.makedirs(OUT, exist_ok=True)
read = lambda p: [json.loads(l) for l in open(p) if l.strip()]
recs = {r["id"]: r for r in read(f"{W}/xl/records.jsonl") if r.get("reference_text")}
units = {u["uid"]: u for u in read(f"{W}/units.jsonl") if u["set"] == "xl"}
arm = {a: {r["uid"]: r["text"] for r in read(f"{W}/arms/{a}.jsonl") if r["uid"] in units and (r.get("text") or "").strip()} for a in ("L31", "G38")}
NEW = ["Q35", "G31", "G26", "QMX"]
for a in NEW: arm[a] = {r["uid"]: r["text"] for r in read(f"{S}/arms/{a}.jsonl") if r.get("ok") and r["uid"] in units}
QMX_LANGS = {"Latin", "Greek", "Chinese", "Hebrew"}

def line(r, labels):
    m = r["reference_meta"]
    o = {"id": None, "track": r["track"], "lang": r["lang"], "reference_title": m.get("title"), "reference_translator": m.get("translator"),
         "reference_year": m.get("year"), "reference_style": m.get("style")}
    if m.get("located"): o["reference_located"] = m["located"]
    if m.get("coverage_note"): o["reference_note"] = m["coverage_note"]
    if r.get("source_prev_tail"): o["source_prev_tail"] = r["source_prev_tail"]
    o["source"] = r["ocr_text"]
    if r.get("source_next_head"): o["source_next_head"] = r["source_next_head"]
    o["reference"] = r["reference_text"]; o["n"] = len(labels); o["translations"] = labels
    return o

def item(uid, cands):
    names = list(cands); rng.shuffle(names); lab = {f"T{i + 1}": n for i, n in enumerate(names)}
    return line(recs[uid], {t: cands[n] for t, n in lab.items()}), lab

items, failed = [], {}
for uid in units:
    mine = ["L31", "G38"] + [a for a in NEW if a != "QMX" or recs[uid]["lang"] in QMX_LANGS]
    have = {a: arm[a][uid] for a in mine if uid in arm[a]}
    for a in mine:
        if a not in have: failed.setdefault(a, []).append(uid)
    it, lab = item(uid, have)
    items.append((it, {"kind": "ARMS", "page_id": uid, "lang": recs[uid]["lang"], "track": recs[uid]["track"], "prod": units[uid]["prod_model"], "labels": lab}))
ids = sorted(units); ctrl = rng.sample(ids, 20)
plant_js = "import { makePlanters } from './scripts/eval/tengyur-characterize/plants.mjs'; import { rng } from './scripts/eval/tengyur-characterize/common.mjs'; const p = makePlanters(rng(" + str(SEED) + ")); const t = JSON.parse(process.argv[1]); console.log(JSON.stringify(t.map((x) => x ? p.plantReversal(x) : null)));"
planted = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", plant_js, json.dumps([arm["L31"].get(u) for u in ctrl[:16]])]))
n_plant = 0
for uid, pl in zip(ctrl[:16], planted):
    t = arm["L31"].get(uid)
    if not t or not pl or pl["old"] == pl["new"] or n_plant == 8: continue
    new = t.replace(pl["old"], pl["new"], 1)
    if new == t: continue
    it, lab = item(uid, {"P": t, "P_PLANT": new}); items.append((it, {"kind": "PLANT", "page_id": uid, "labels": lab, "plant": pl})); n_plant += 1
for uid in [u for u in ctrl[16:] if u in arm["L31"] and u in arm["G38"]][:4]:
    it, lab = item(uid, {"P": arm["L31"][uid], "P_DUP": arm["L31"][uid], "G38": arm["G38"][uid]}); items.append((it, {"kind": "DUP", "page_id": uid, "labels": lab}))
rng.shuffle(items)
key = {}
for i, (it, k) in enumerate(items): it["id"] = f"L{i + 1:03d}"; key[it["id"]] = k
arms_ids = sorted(i for i, v in key.items() if v["kind"] == "ARMS")
j2 = set(random.Random(SEED).sample(arms_ids, round(len(arms_ids) / 4))) | {i for i, v in key.items() if v["kind"] != "ARMS"}
j2ids = sorted(j2)
json.dump({"items": key, "failed_pages_by_arm": failed, "J2_items": j2ids, "J2_rule": "all PLANT+DUP, plus random.Random(1951).sample(sorted ARMS ids, round(n/4))",
           "J2_ids_sha256_16": hashlib.sha256(",".join(j2ids).encode()).hexdigest()[:16]}, open(f"{OUT}/key.json", "w"), indent=1, ensure_ascii=False)
for f in glob.glob(f"{JW}/in-*.jsonl"): os.remove(f)
PARTS = 64
for p in range(PARTS):
    with open(f"{JW}/in-J1-{p + 1:02d}.jsonl", "w") as f:
        for it, _ in items[p::PARTS]: f.write(json.dumps(it, ensure_ascii=False) + "\n")
sel = [it for it, _ in items if it["id"] in j2]; random.Random(SEED).shuffle(sel)
for n in range(0, len(sel), 5):
    with open(f"{JW}/in-J2s-{n // 5 + 1:02d}.jsonl", "w") as f:
        for it in sel[n:n + 5]: f.write(json.dumps(it, ensure_ascii=False) + "\n")
print(len(items), "items", {k: sum(1 for _, x in items if x["kind"] == k) for k in ("ARMS", "PLANT", "DUP")}, "J2 items", len(j2ids), "sha", hashlib.sha256(",".join(j2ids).encode()).hexdigest()[:16],
      "failed", {a: len(v) for a, v in failed.items()}, "sizes", sorted(os.path.getsize(f) for f in glob.glob(f"{JW}/in-J1-*.jsonl"))[::40])
