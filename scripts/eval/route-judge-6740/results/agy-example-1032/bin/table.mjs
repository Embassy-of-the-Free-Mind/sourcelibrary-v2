// PRIOR ART: /data/scratch/sl/jobs/speculum-reread-1004/bin (the #1004 judge, reused) and scripts/eval/route-judge-6740/paired-arm.mjs — this file is the #1032 job's copy, kept so the run can be repeated; paired-arm.mjs scores, it does not judge multi-arm packets
// Per-arm totals and a per-page table from judge5.mjs output. Usage: table.mjs <judgeDir> <armOrder,comma> [pageLabels.json]
import fs from 'node:fs';
const [dir, order, labelsFile] = process.argv.slice(2); const arms = order.split(',');
const key = JSON.parse(fs.readFileSync(dir + '/key.json', 'utf8'));
const labels = labelsFile ? JSON.parse(fs.readFileSync(labelsFile, 'utf8')) : {};
const rows = fs.readFileSync(dir + '/verdicts.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.verdict);
const inv = (x) => (x.invented || []).reduce((s, i) => s + (Number(i.count) || 1), 0);
const num = (x) => (x.wrong_numbers || []).reduce((s, i) => s + (Number(i.count) || 1), 0);
const T = Object.fromEntries(arms.map((a) => [a, { inv: 0, num: 0, invPages: 0, numPages: 0, main: 0, comm: 0, loops: 0, n: 0, perPage: [] }]));
const per = [];
for (const r of rows) {
  const k = key[r.page_id]; const byArm = {}; for (const L of Object.keys(k)) if (L.length === 1) byArm[k[L]] = r.verdict[L];
  const cells = {};
  for (const a of arms) { const x = byArm[a]; if (!x) continue; const t = T[a]; t.n++; const i = inv(x), n = num(x); t.inv += i; t.num += n; t.invPages += i > 0; t.numPages += n > 0; t.main += x.main_text === 'present'; t.comm += x.commentary === 'present'; t.loops += !!x.looped; t.perPage.push(i + n);
    cells[a] = `${x.main_text === 'present' ? 'full' : x.main_text === 'partial' ? 'part' : 'none'}/${x.commentary === 'present' ? 'full' : x.commentary === 'partial' ? 'part' : 'none'} · ${i} · ${n}${x.looped ? ' · loop' : ''}`; }
  per.push({ page: labels[r.page_id] ?? r.page_id, cells });
}
per.sort((a, b) => Number(a.page) - Number(b.page));
console.log(`| page | ${arms.join(' | ')} |\n|---|${arms.map(() => '---').join('|')}|`);
for (const p of per) console.log(`| ${p.page} | ${arms.map((a) => p.cells[a] ?? '—').join(' | ')} |`);
console.log(`| **total** | ${arms.map((a) => { const t = T[a]; return `${t.inv} inv (${t.invPages}/${t.n}) · ${t.num} num (${t.numPages}/${t.n}) · main full ${t.main}/${t.n} · comm full ${t.comm}/${t.n} · loops ${t.loops} · ${((t.inv + t.num) / t.n).toFixed(1)}/page`; }).join(' | ')} |`);
fs.writeFileSync(dir + '/totals.json', JSON.stringify(T, null, 1));
