#!/usr/bin/env node
/**
 * deposit-census-dataset.mjs — put a translation-gap census snapshot on Zenodo as a DRAFT (#882).
 *
 * PRIOR ART: scripts/eval/deposit-ft-dataset.mjs — the same Zenodo records-API flow (create draft, then
 * init/upload/commit each file; canary check; files over 2 MB gzipped; named User-Agent). It is not reused with
 * --metadata because it also carries a --publish path, and #882 asks for a deposit that cannot mint a DOI.
 * This script has no publish code at all: publishing is Derek's decision, made in the Zenodo UI.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/eval/deposit-census-dataset.mjs --dir <snapshot dir> [--dry-run]
 *   ... --draft <record id>   # replace the metadata and every file of an existing, unpublished draft
 *   ZENODO_SANDBOX=true ...   # rehearse against sandbox.zenodo.org
 * Prints the draft's URL. Without --draft, re-running creates a second draft; delete stale drafts in the Zenodo UI.
 * --draft refuses a record that is already published (it would open a new version, which is a publish-side decision).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { assertCanary } from '../lib/dataset-canary.mjs';

const GZIP_THRESHOLD = 2 * 1024 * 1024;
const SANDBOX = process.env.ZENODO_SANDBOX === 'true';
const ZENODO_API = SANDBOX ? 'https://sandbox.zenodo.org/api' : 'https://zenodo.org/api';
const ZENODO_URL = SANDBOX ? 'https://sandbox.zenodo.org' : 'https://zenodo.org';
// Zenodo's firewall answers Node's default User-Agent with 403; same string as deposit-ft-dataset.mjs.
const ZENODO_USER_AGENT = 'SourceLibrary/1.0 (https://sourcelibrary.org; derek@sourcelibrary.org)';

const args = process.argv.slice(2);
const getArg = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
if (args.includes('--publish')) {
  console.error('This script never publishes. Review the draft and publish it from the Zenodo UI.');
  process.exit(1);
}
const DIR = getArg('--dir');
const DRY = args.includes('--dry-run');
const DRAFT_ID = getArg('--draft');
if (DRAFT_ID && !/^\d+$/.test(DRAFT_ID)) { console.error(`--draft takes a numeric Zenodo record id, got ${DRAFT_ID}`); process.exit(1); }
if (!DIR) { console.error('Usage: deposit-census-dataset.mjs --dir <snapshot dir> [--dry-run]'); process.exit(1); }
const dir = resolve(DIR);
try { assertCanary(dir); } catch (e) { console.error(e.message); process.exit(1); }
if (!process.env.ZENODO_ACCESS_TOKEN && !DRY) { console.error('ZENODO_ACCESS_TOKEN is not set.'); process.exit(1); }

const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
if (manifest.dataset !== 'sourcelibrary-translation-gap-census') { console.error(`Not a census snapshot: ${manifest.dataset}`); process.exit(1); }
if (manifest.with_ustc_fields) { console.error('This snapshot carries USTC titles/authors (--with-ustc-fields). Deposit it only once USTC has granted reuse; refusing.'); process.exit(1); }

const c = manifest.counts;
const fmt = (n) => n.toLocaleString('en-US');
const description = `
<p>How much of what was printed before 1700 has ever been published in English? This dataset holds the evidence behind
Source Library's translation-gap census: per-work verdicts on ${fmt(c.works)} randomly sampled works (Latin, n=1,000; German,
French, Italian, Spanish and Dutch, n=1,000 each; Chinese from the <i>Siku Quanshu Zongmu</i>, n=1,000${c.by_sample.pace832_latin ? `; and a
supplement drawn for the pace estimate: ${fmt(c.by_sample.pace832_latin)} more Latin works and ${fmt(Object.entries(c.by_sample).filter(([k]) => k.startsWith('pace832_') && k !== 'pace832_latin').reduce((n, [, v]) => n + v, 0))} more vernacular works` : ''}). Each work
was searched by two independent grounded-search instruments (Gemini and Claude), and every positive or disagreement was
checked by Claude Opus against the cited pages. A third, catalogue instrument searched the Library of Congress, Open Library,
HathiTrust and Wikidata.</p>
<p>For each work: sample key, language, stratum and inclusion weight, USTC record numbers, every instrument's verdict with its
evidence and reasoning, the final verdict, the origin of the English translation (composed in the language, via a third
language, or from English), the year of the first English translation and its type. Also included: the catalogue matches
(record ids and links), the work-split audit, an enumeration of ${fmt(c.pace_rows)} recent English translations from publishers'
series, recall re-searches, and every estimator output (shares, intervals, capture–recapture fits). README.md maps each
table of the working paper to its file; DATASHEET.md lists each excluded field and why.</p>
<p>USTC titles, authors, imprints and subject classes are not included (record numbers only). UNESCO Index Translationum
records are not included (aggregate counts only).</p>
<p>Snapshot ${manifest.version}, generated from git ${manifest.git_sha} by <code>scripts/eval/export-census-dataset.mjs</code>.
Data license: CC BY 4.0. Contains no reader or personal data.</p>
`.trim();

const metadata = {
  resource_type: { id: 'dataset' },
  title: `Translation-gap census: per-work verdicts on 7,000 early printed works (Source Library, snapshot ${manifest.version})`,
  publication_date: manifest.version,
  creators: [
    { person_or_org: { type: 'personal', family_name: 'Lomas', given_name: 'J. Derek', identifiers: [] }, affiliations: [{ name: 'Source Library / Embassy of the Free Mind' }] },
    { person_or_org: { type: 'organizational', name: 'Source Library / Embassy of the Free Mind' } },
  ],
  description,
  rights: [{ id: 'cc-by-4.0' }],
  subjects: ['translation studies', 'book history', 'bibliography', 'early modern print', 'Neo-Latin', 'large language models', 'capture–recapture'].map((subject) => ({ subject })),
  version: manifest.version,
  publisher: 'Source Library / Embassy of the Free Mind',
  related_identifiers: [
    { identifier: 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2', scheme: 'url', relation_type: { id: 'issupplementedby' } },
  ],
};
if (metadata.title.includes('7,000') && c.works !== 7000) metadata.title = metadata.title.replace('7,000', fmt(c.works));

const walk = (d) => readdirSync(join(dir, d)).sort().flatMap((f) => { const p = d ? `${d}/${f}` : f; return statSync(join(dir, p)).isDirectory() ? walk(p) : [p]; });
const files = walk('');
const keyOf = (f) => `${f.replaceAll('/', '__')}${statSync(join(dir, f)).size > GZIP_THRESHOLD ? '.gz' : ''}`;
if (DRY) {
  console.log(JSON.stringify({ api: ZENODO_API, metadata: { ...metadata, description: `${description.slice(0, 300)}…` }, files: files.map((f) => ({ path: f, key: keyOf(f) })) }, null, 1));
  process.exit(0);
}

const headers = (extra = {}) => ({ Authorization: `Bearer ${process.env.ZENODO_ACCESS_TOKEN}`, 'User-Agent': ZENODO_USER_AGENT, ...extra });
// Zenodo allows about 133 requests a minute; replacing every file of a draft takes more than that, so a 429 waits and retries.
const zfetch = async (url, opts, tries = 6) => {
  for (let i = 0; ; i++) {
    const r = await fetch(url, opts);
    if (r.status !== 429 || i >= tries) return r;
    const wait = 1000 * (Number(r.headers.get('retry-after')) || 30 * (i + 1));
    console.log(`  rate-limited; waiting ${Math.round(wait / 1000)} s`);
    await new Promise((res) => setTimeout(res, wait));
  }
};
const fail = async (resp, context) => { throw new Error(`Zenodo ${context}: HTTP ${resp.status} — ${(await resp.text()).slice(0, 400)}`); };

let draft;
if (DRAFT_ID) {
  // An existing draft: it must never have been published, so that updating it cannot touch a minted DOI.
  const pub = await zfetch(`${ZENODO_API}/records/${DRAFT_ID}`, { headers: headers() });
  if (pub.ok) { console.error(`Record ${DRAFT_ID} is published; refusing. A new version is a decision for the Zenodo UI.`); process.exit(1); }
  const get = await zfetch(`${ZENODO_API}/records/${DRAFT_ID}/draft`, { headers: headers() });
  if (!get.ok) await fail(get, `read draft ${DRAFT_ID}`);
  const cur = await get.json();
  if (cur.is_published) { console.error(`Record ${DRAFT_ID} is published; refusing.`); process.exit(1); }
  const put = await zfetch(`${ZENODO_API}/records/${DRAFT_ID}/draft`, {
    method: 'PUT', headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ access: cur.access ?? { record: 'public', files: 'public' }, files: { enabled: true }, metadata }),
  });
  if (!put.ok) await fail(put, `update draft ${DRAFT_ID}`);
  draft = await put.json();
  const list = await zfetch(`${ZENODO_API}/records/${DRAFT_ID}/draft/files`, { headers: headers() });
  if (!list.ok) await fail(list, 'list draft files');
  for (const e of (await list.json()).entries || []) {
    const del = await zfetch(`${ZENODO_API}/records/${DRAFT_ID}/draft/files/${encodeURIComponent(e.key)}`, { method: 'DELETE', headers: headers() });
    if (!del.ok) await fail(del, `delete ${e.key}`);
  }
  console.log(`Draft updated: ${draft.id} (metadata replaced, old files removed)`);
} else {
  const draftResp = await zfetch(`${ZENODO_API}/records`, {
    method: 'POST', headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ access: { record: 'public', files: 'public' }, files: { enabled: true }, metadata }),
  });
  if (!draftResp.ok) await fail(draftResp, 'create draft');
  draft = await draftResp.json();
  console.log(`Draft created: ${draft.id}`);
}

// manifest.json checksums are of the UNCOMPRESSED files; `gunzip *.gz` restores them byte for byte.
for (const f of files) {
  const raw = readFileSync(join(dir, f));
  const key = keyOf(f);
  const body = key.endsWith('.gz') && !f.endsWith('.gz') ? new Uint8Array(gzipSync(raw, { level: 9 })) : new Uint8Array(raw);
  const init = await zfetch(`${ZENODO_API}/records/${draft.id}/draft/files`, { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify([{ key }]) });
  if (!init.ok) await fail(init, `file init (${key})`);
  const up = await zfetch(`${ZENODO_API}/records/${draft.id}/draft/files/${encodeURIComponent(key)}/content`, { method: 'PUT', headers: headers({ 'Content-Type': 'application/octet-stream' }), body });
  if (!up.ok) await fail(up, `file upload (${key})`);
  const commit = await zfetch(`${ZENODO_API}/records/${draft.id}/draft/files/${encodeURIComponent(key)}/commit`, { method: 'POST', headers: headers() });
  if (!commit.ok) await fail(commit, `file commit (${key})`);
  console.log(`  uploaded ${key} (${(body.length / 1e6).toFixed(2)} MB)`);
}

console.log(`\nDRAFT ONLY, no DOI minted. Review and publish at:\n  ${ZENODO_URL}/uploads/${draft.id}`);
