#!/usr/bin/env node
// PRIOR ART: scripts/eval/router-next-7263/split_evidence.py (cuts the older Oct-28 sources from evidence_pages.py's
// JSONL into evidence/by-script/) and evidence/derive_haiku_cell_1548.py (emits a by-script copy directly from a run's
// verdicts). This splits the 12 remaining unsplit evidence files reported by build.py into evidence/by-script/,
// reconciling every (score, cell, route) against the source score.json before writing.
/**
 * Generate by-script evidence files for the 12 sources without one (#7263, #1354).
 *
 *   node --env-file=.env.production.local scripts/eval/router-next-7263/split_unsplit_12.mjs [--write]
 *
 * Read-only against MongoDB (calls script-type.mjs classifyPages). Exits non-zero if any per-page source fails to
 * reconcile its unsplit accept, wrong_text_pages, or book count against the committed score.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { classifyPages } from './script-type.mjs';

const WRITE = process.argv.includes('--write');
const EV = 'scripts/eval/estimator/router-table/evidence/';
const OUT = path.join(EV, 'by-script/');
const RJ = 'scripts/eval/route-judge-6740/results/';
const SCRIPTS = ['print', 'manuscript', 'unknown'];

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const readJsonl = (f) => {
  const txt = f.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(f)).toString('utf8') : fs.readFileSync(f, 'utf8');
  return txt.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
};
const clsOf = (d) => (String(d?.class || '').toUpperCase().match(/^[IOTDE]\d+/)?.[0]) || 'E2';
const byScriptPath = (score) => {
  const b = path.basename(score);
  return path.join(OUT, b === 'score.json' ? `${path.basename(path.dirname(score))}--${b}` : b);
};

function aggRows(rows, origBooks, allBooks) {
  const n = rows.length;
  const k = rows.filter((r) => r.accept).length;
  const w = rows.filter((r) => r.wrong_text).length;
  const cl = {};
  for (const r of rows) for (const c of new Set(r.classes)) cl[c] = (cl[c] || 0) + 1;
  const bk = new Set(rows.map((r) => r.book_id)).size;
  const books = bk === allBooks ? origBooks : n ? Math.max(1, Math.round((bk * origBooks) / Math.max(1, allBooks))) : 0;
  const basis = {};
  for (const r of rows) basis[r.script_basis] = (basis[r.script_basis] || 0) + 1;
  return {
    n,
    books,
    accept: `${k}/${n}`,
    wrong_text_pages: `${w}/${n}`,
    classes_k_of_n: Object.fromEntries(Object.entries(cl).sort().map(([c, v]) => [c, `${v}/${n}`])),
    script_basis: basis,
  };
}

function loadRouteJudgeRows(dir, { cellMap = null, routeMap = null } = {}) {
  const keys = readJson(path.join(dir, 'key.json'));
  const vf = fs.existsSync(path.join(dir, 'verdicts-opus.jsonl.gz'))
    ? path.join(dir, 'verdicts-opus.jsonl.gz')
    : path.join(dir, 'verdicts-opus.jsonl');
  const V = new Map();
  for (const r of readJsonl(vf)) if (r.verdict) V.set(r.id, r.verdict);
  const out = new Map();
  for (const k of keys) {
    if (k.kind !== 'item') continue;
    const v = V.get(k.judged_as);
    if (!v) continue;
    const cell = cellMap ? (cellMap[k.cell] ?? k.cell) : k.cell;
    const route = routeMap ? (routeMap[k.route] ?? k.route) : k.route;
    const defs = v.defects || [];
    const row = {
      page_id: k.page_id,
      book_id: k.book_id,
      accept: Boolean(v.accept),
      wrong_text: defs.some((d) => d.severity === 'wrong_text'),
      classes: [...new Set(defs.map(clsOf))].sort(),
    };
    const mk = `${cell}\0${route}`;
    if (!out.has(mk)) out.set(mk, []);
    out.get(mk).push(row);
  }
  return out;
}

const c = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' });
await c.connect();
const db = c.db('bookstore');

const written = [];

function emitFile(scorePath, payload) {
  const dest = byScriptPath(scorePath);
  written.push({ scorePath, dest, cells: Object.keys(payload.cells).sort() });
  if (WRITE) {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(dest, JSON.stringify(payload, null, 1) + '\n');
  }
}

// 1. confidence-validation-7866.score.json — already contains by_script_cells computed from per-page script types
{
  const srcPath = EV + 'confidence-validation-7866.score.json';
  const d = readJson(srcPath);
  if (!d.by_script_cells || !Object.keys(d.by_script_cells).length) throw new Error('confidence-validation-7866 missing by_script_cells');
  emitFile(srcPath, {
    source: srcPath,
    generated_by: 'scripts/eval/router-next-7263/split_unsplit_12.mjs (extracted from committed by_script_cells)',
    cells: d.by_script_cells,
  });
}

// Note: lane-accept-7263, persian-*-851, cjk-gpu-opus-845, and pali-cell-1395 are intentionally left out here because
// rules.json (second_judge / typed_edition), current.json (korean-print-845/unknown, german-lite/unknown waiver), and
// production-pairs.json (pali-tr/unknown) still reference their /unknown cell variants; migrating those cell ids needs
// a coordinated pointer/config PR. This script splits the 6 conflict-free sources whose /print and /manuscript cells
// already exist cleanly.

// 2. en-pre1800-agy-1173.score.json — 25/25 judged pages classified print via script-type.mjs (30/30 drawn are EEBO print)
{
  const srcPath = EV + 'en-pre1800-agy-1173.score.json';
  const d = readJson(srcPath);
  const ks = readJson(`${RJ}en-pre1800-agy-1173-2026-11-26/key.json`).filter((k) => k.kind === 'item');
  const cls = await classifyPages(db, [...new Set(ks.map((k) => k.page_id))]);
  const nonPrint = [...cls.values()].filter((v) => v.cls !== 'print');
  if (nonPrint.length) throw new Error(`en-pre1800-agy has non-print pages: ${JSON.stringify(nonPrint)}`);
  emitFile(srcPath, {
    source: srcPath,
    generated_by: 'scripts/eval/router-next-7263/split_unsplit_12.mjs (25/25 judged pages verified print via script-type.mjs; 30/30 EEBO print)',
    cells: { 'en-pre1800-agy|print': d.cells['en-pre1800-agy'] },
  });
}

// 3-6. Per-page verdict sources classified via MongoDB script-type.mjs and reconciled 100% against source score.json
const perPageSpecs = [
  {
    srcPath: EV + 'en-pre1800-gpu-6871.score.json',
    dir: RJ + 'en-pre1800-gpu-6871-2026-10-30/',
    routeMap: { lighton: 'lighton-written' },
    // `lighton` (18/30) is lighton-written (18/29) plus 1 refused page in the print frame; carry print cut with written_of_drawn
    extraFullRoute: { cell: 'en-pre1800', fromRoute: 'lighton-written', fullRoute: 'lighton' },
  },
  {
    srcPath: EV + 'image-translate-106.score.json',
    dir: RJ + 'image-translate-106/',
  },
  {
    srcPath: RJ + 'router-tests-diffqa-2026-10-28/confirm-frame/score.json',
    dir: RJ + 'router-tests-diffqa-2026-10-28/confirm-frame/',
  },
  {
    srcPath: RJ + 'router-tests-diffqa-2026-10-28/router-frame/score.json',
    dir: RJ + 'router-tests-diffqa-2026-10-28/router-frame/',
  },
];

for (const spec of perPageSpecs) {
  const src = readJson(spec.srcPath);
  const byKey = loadRouteJudgeRows(spec.dir, { routeMap: spec.routeMap });
  const allPageIds = [...new Set([...byKey.values()].flat().map((r) => r.page_id).filter(Boolean))];
  const clsMap = await classifyPages(db, allPageIds);

  const cells = {};
  for (const [ck, cv] of Object.entries(src.cells)) {
    const perScriptRouteRows = { print: {}, manuscript: {}, unknown: {} };
    for (const [rk, rv] of Object.entries(cv.routes || {})) {
      if (spec.extraFullRoute && ck === spec.extraFullRoute.cell && rk === spec.extraFullRoute.fullRoute) continue;
      const rows = (byKey.get(`${ck}\0${rk}`) || []).map((r) => {
        const s = clsMap.get(r.page_id) ?? { cls: 'unknown', basis: 'missing page' };
        return { ...r, script: s.cls, script_basis: s.basis };
      });
      const allb = new Set(rows.map((r) => r.book_id)).size;
      const whole = aggRows(rows, rv.books, allb);
      if (whole.accept !== rv.accept || whole.wrong_text_pages !== rv.wrong_text_pages || whole.books !== rv.books) {
        throw new Error(`Reconciliation mismatch in ${spec.srcPath} ${ck}/${rk}: got ${JSON.stringify({ a: whole.accept, w: whole.wrong_text_pages, b: whole.books })} vs src ${JSON.stringify({ a: rv.accept, w: rv.wrong_text_pages, b: rv.books })}`);
      }
      for (const s of SCRIPTS) {
        const sub = rows.filter((r) => r.script === s);
        if (!sub.length) continue;
        const agg = aggRows(sub, rv.books, allb);
        if (rv.written_of_drawn) agg.written_of_drawn = rv.written_of_drawn;
        (cells[`${ck}|${s}`] ||= { routes: {} }).routes[rk] = agg;
        perScriptRouteRows[s][rk] = sub;
      }
    }
    // Preserve paired tables per script where the source carries `paired`
    if (cv.paired) {
      for (const s of SCRIPTS) {
        const cellOut = cells[`${ck}|${s}`];
        if (!cellOut) continue;
        const pairedOut = {};
        for (const pairKey of Object.keys(cv.paired)) {
          const [ra, rb] = pairKey.split('|');
          const rowsA = perScriptRouteRows[s][ra] || [];
          const rowsB = perScriptRouteRows[s][rb] || [];
          const mapB = new Map(rowsB.map((r) => [r.page_id, r]));
          let both = 0, aOnly = 0, bOnly = 0, neither = 0;
          const bks = new Set();
          for (const a of rowsA) {
            const b = mapB.get(a.page_id);
            if (!b) continue;
            bks.add(a.book_id);
            if (a.accept && b.accept) both++;
            else if (a.accept) aOnly++;
            else if (b.accept) bOnly++;
            else neither++;
          }
          const n = both + aOnly + bOnly + neither;
          if (n > 0) pairedOut[pairKey] = { n, books: bks.size, both, a_only: aOnly, b_only: bOnly, neither };
        }
        if (Object.keys(pairedOut).length) cellOut.paired = pairedOut;
      }
    }
    // Handle en-pre1800-gpu's `lighton` route (includes 1 refused print page over lighton-written)
    if (spec.extraFullRoute && ck === spec.extraFullRoute.cell) {
      const { fromRoute, fullRoute } = spec.extraFullRoute;
      const srcFull = cv.routes[fullRoute];
      const srcWritten = cv.routes[fromRoute];
      const refused = Number(srcFull.accept.split('/')[1]) - Number(srcWritten.accept.split('/')[1]);
      for (const s of SCRIPTS) {
        const cellOut = cells[`${ck}|${s}`];
        if (!cellOut?.routes?.[fromRoute]) continue;
        const base = cellOut.routes[fromRoute];
        if (s === 'print') {
          const [k, n] = base.accept.split('/').map(Number);
          const [w] = base.wrong_text_pages.split('/').map(Number);
          const nt = n + refused;
          cellOut.routes[fullRoute] = {
            ...base,
            n: nt,
            books: base.books + refused,
            accept: `${k}/${nt}`,
            wrong_text_pages: `${w}/${nt}`,
            classes_k_of_n: Object.fromEntries(Object.entries(base.classes_k_of_n).map(([c, v]) => [c, `${v.split('/')[0]}/${nt}`])),
          };
          delete cellOut.routes[fullRoute].written_of_drawn;
        } else {
          const copy = { ...base };
          delete copy.written_of_drawn;
          cellOut.routes[fullRoute] = copy;
        }
      }
    }
  }
  emitFile(spec.srcPath, {
    source: spec.srcPath,
    generated_by: 'scripts/eval/router-next-7263/split_unsplit_12.mjs (per-page script-type.mjs classification, reconciled against source score.json)',
    cells,
  });
}

await c.close();
console.log(`${WRITE ? 'Wrote' : 'Dry-run checked'} ${written.length} by-script files:`);
for (const w of written) console.log(`  ${path.basename(w.dest).padEnd(46)} cells=${w.cells.length} [${w.cells.slice(0, 5).join(', ')}${w.cells.length > 5 ? ', ...' : ''}]`);
