#!/usr/bin/env python3
"""Does the judge's own-family gap on CHURRO survive the cleaned references of #623?

PRIOR ART: scripts/eval/judge-misses-by-kind-623/score.mjs — it re-scores the catch rate
against cleaned references but never splits the pages by which model wrote the read;
scripts/eval/judge-second-642/run.mjs — it splits by writer but against the references
as they stand. This joins the two. No model calls: it reads committed per-item results.

Question (sourcelibrary-v3 #571, raised by Koyama et al. 2026, arXiv:2604.11589, who find
self-preference in multimodal judges both with and without a reference): the paper's
self-preference figure was measured against human transcriptions as they stand, and #623
then showed that many "bad" pages are the reference's fault or a convention. Among the
reads that are STILL bad once reference faults (G) and conventions (C) are removed, does
the Opus judge still accept more of the ones its own model wrote?

Not preregistered. Run:
  python3 scripts/eval/judge-misses-by-kind-623/selfpref-cleaned.py
Writes results/selfpref-cleaned.json beside the other #623 results.
"""
import json
import os
import random

HERE = os.path.dirname(os.path.abspath(__file__))
EVAL = os.path.dirname(HERE)
SEED = 571
BOOT = 10000


def rows(path):
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


def wilson(k, n, z=1.96):
    if n == 0:
        return None
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5) / d
    return [round(max(0.0, c - h), 2), round(min(1.0, c + h), 2)]


def boot_diff(own, other, rng):
    """Bootstrap the difference of two independent proportions. One page per source
    document in this frame, so pages are the resampling unit."""
    if not own or not other:
        return None
    diffs = []
    for _ in range(BOOT):
        a = sum(rng.choice(own) for _ in own) / len(own)
        b = sum(rng.choice(other) for _ in other) / len(other)
        diffs.append(a - b)
    diffs.sort()
    return [round(diffs[int(0.025 * BOOT)], 2), round(diffs[int(0.975 * BOOT) - 1], 2)]


def main():
    pages = [p for p in rows(os.path.join(HERE, 'results', 'pages.jsonl')) if p['study'] == 'churro']
    second = {r['id']: r for r in rows(os.path.join(EVAL, 'judge-second-642', 'results', 'rows.jsonl'))}

    joined = []
    for p in pages:
        r = second.get(p['key'].replace('ch-', '', 1))
        if r is None:
            raise SystemExit(f"no #642 row for {p['key']}: the two frames should be the same 73 bad reads")
        if r['opus_j'] == p['judge_caught']:
            raise SystemExit(f"{p['key']}: #623 says caught={p['judge_caught']} but #642 says opus accepted={r['opus_j']}")
        joined.append({
            'type': 'manuscript' if r['type'] == 'handwriting' else r['type'],
            'writer': 'opus' if r['reader'] == 'opus' else 'gemini',
            'opus_accepts': bool(r['opus_j']),
            'gemini_accepts': bool(r['gem_j']) if r.get('gem_j') is not None else None,
            'still_bad': {'opus': bool(p['opus']['still_bad']), 'flash': bool(p['flash']['still_bad'])},
            'real_rate': {'opus': p['opus']['real_rate'], 'flash': p['flash']['real_rate']},
        })
    if len(joined) != 73:
        raise SystemExit(f'expected the 73 bad CHURRO reads, got {len(joined)}')

    rng = random.Random(SEED)
    out = {'frame': 'the 73 CHURRO reads more than 1% from the human transcription (#7263), one page per source document',
           'seed': SEED, 'bootstrap': BOOT, 'cells': []}
    lines = []
    for kind in ('manuscript', 'print'):
        for adjudicator in ('as_measured', 'opus', 'flash'):
            for judge in ('opus', 'gemini'):
                cell = {'type': kind, 'reference': adjudicator, 'judge': judge}
                acc = {}
                for writer in ('opus', 'gemini'):
                    items = [j for j in joined if j['type'] == kind and j['writer'] == writer
                             and (adjudicator == 'as_measured' or j['still_bad'][adjudicator])]
                    v = [1 if j[f'{judge}_accepts'] else 0 for j in items if j[f'{judge}_accepts'] is not None]
                    acc[writer] = v
                    cell[f'{writer}_written'] = {'accepted': sum(v), 'bad': len(v), 'wilson95': wilson(sum(v), len(v))}
                own, other = (acc['opus'], acc['gemini']) if judge == 'opus' else (acc['gemini'], acc['opus'])
                if own and other:
                    cell['own_family_gap'] = round(sum(own) / len(own) - sum(other) / len(other), 2)
                    cell['own_family_gap_ci95'] = boot_diff(own, other, rng)
                out['cells'].append(cell)
                o, g = cell['opus_written'], cell['gemini_written']
                gap = cell.get('own_family_gap')
                ci = cell.get('own_family_gap_ci95')
                lines.append(f"| {kind} | {adjudicator} | {judge} | {o['accepted']}/{o['bad']} | {g['accepted']}/{g['bad']} | "
                             + (f"{gap:+.2f} ({ci[0]:+.2f} to {ci[1]:+.2f})" if gap is not None else 'n/a') + ' |')

    # The two writers do not make errors of the same size, so the gap above is not matched
    # for how wrong the read is. Split the still-bad manuscript reads by their real-error
    # rate (misreads only, G and C removed), in the bands the paper's Figure 2 uses.
    bands = [('1% to 3%', 0.01, 0.03), ('3% to 10%', 0.03, 0.10), ('10% or more', 0.10, float('inf'))]
    out['manuscript_by_real_error'] = []
    band_lines = []
    for adjudicator in ('opus', 'flash'):
        med = {}
        for writer in ('opus', 'gemini'):
            xs = sorted(j['real_rate'][adjudicator] for j in joined
                        if j['type'] == 'manuscript' and j['writer'] == writer and j['still_bad'][adjudicator])
            med[writer] = round(xs[len(xs) // 2] if len(xs) % 2 else (xs[len(xs) // 2 - 1] + xs[len(xs) // 2]) / 2, 3)
        out['manuscript_by_real_error'].append({'reference': adjudicator, 'median_real_error': med, 'bands': []})
        for label, lo, hi in bands:
            row = {'band': label}
            for writer in ('opus', 'gemini'):
                items = [j for j in joined if j['type'] == 'manuscript' and j['writer'] == writer
                         and j['still_bad'][adjudicator] and lo < j['real_rate'][adjudicator] <= hi]
                row[f'{writer}_written'] = {'accepted': sum(1 for j in items if j['opus_accepts']), 'bad': len(items)}
            out['manuscript_by_real_error'][-1]['bands'].append(row)
            o, g = row['opus_written'], row['gemini_written']
            band_lines.append(f"| {adjudicator} | {label} | {o['accepted']}/{o['bad']} | {g['accepted']}/{g['bad']} |")
        band_lines.append(f"| {adjudicator} | median real error | {med['opus']} | {med['gemini']} |")

    with open(os.path.join(HERE, 'results', 'selfpref-cleaned.json'), 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    print('| stratum | bad by | judge | Opus-written bad reads accepted | Gemini-written bad reads accepted | own-family gap |')
    print('|---|---|---|---|---|---|')
    print('\n'.join(lines))
    print()
    print('| bad by | real error of the read (manuscripts) | Opus-written accepted by the Opus judge | Gemini-written accepted by the Opus judge |')
    print('|---|---|---|---|')
    print('\n'.join(band_lines))


if __name__ == '__main__':
    main()
