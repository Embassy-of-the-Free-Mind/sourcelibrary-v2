#!/usr/bin/env node
// English-translation check, stage 2 (Open Library), for #2110: English editions by the work's author (and, for an
// anonymous work, by title words). Fetch only; judged with the WorldCat candidates. Open Library is free and keyless;
// paced at one request a second.
// PRIOR ART: the #2094 run used Open Library as its second source (scratch scripts, not committed); none in repo.
// Usage: node openlibrary.mjs <works.jsonl> <out.jsonl>
import fs from 'node:fs';
const [inF, outF, shard] = process.argv.slice(2);   // shard "i/n", as in en-check.mjs
const [si, sn] = (shard || '0/1').split('/').map(Number);
const works = fs.readFileSync(inF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((_, i) => i % sn === si);
const done = new Set(fs.existsSync(outF) ? fs.readFileSync(outF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : []);
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
const clean = (s) => String(s || '').replace(/["():;,.?!\[\]\/]/g, ' ').replace(/\s+/g, ' ').trim();
async function ol(params) {
  const u = new URLSearchParams({ ...params, language: 'eng', limit: '50', fields: 'key,title,subtitle,author_name,first_publish_year,language,ia,ebook_access' });
  for (let i = 1; i <= 3; i++) {
    const r = await fetch(`https://openlibrary.org/search.json?${u}`, { headers: { 'User-Agent': 'SourceLibrary research (+https://sourcelibrary.org; #2110)' }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (r && r.ok) { const j = await r.json(); return { total: j.numFound, docs: (j.docs || []).map((d) => ({ title: d.title + (d.subtitle ? ': ' + d.subtitle : ''), author: (d.author_name || []).join('; '), year: d.first_publish_year, access: d.ebook_access })) }; }
    await sleep(5000 * i);
  }
  return { error: true, docs: [] };
}
for (const w of works) {
  if (done.has(w.key)) continue;
  const name = clean(w.creator);
  const res = [];
  if (name) res.push({ q: `author=${name}`, ...(await ol({ author: name })) });
  else { const t = clean(w.title).split(' ').filter((x) => x.length > 5).slice(0, 3).join(' '); if (t) res.push({ q: `title=${t}`, ...(await ol({ title: t })) }); }
  fs.appendFileSync(outF, JSON.stringify({ key: w.key, res }) + '\n');
  await sleep(1000);
}
console.log('done');
