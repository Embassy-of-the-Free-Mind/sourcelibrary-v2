#!/usr/bin/env node
// PRIOR ART: scripts/audit/language-review-triage.mjs + detect-book-languages.mjs (the evidence: per-page <language> tags,
// tiers `defect_record`); fix-643-milarepa-edition-language.mjs (the single-book write shape, copied here). Neither
// writes, and triage reads a detector JSONL file; this recomputes the tags itself so the diff can be re-run, and is
// strictly narrower than `defect_record`. scripts/maintenance/classify-language-mismatch-content.mjs reads a /tmp file
// that no longer exists. `languageFieldsPatch` (language-fields-design.md) is not on main yet, so the patch is inline.
/**
 * #879 — fix the CLEAR tier of the `language_review: true` queue.
 *
 * Readers filter by `books.language`, so a book labelled with a language its pages are not in is hidden from the
 * people looking for it. The queue holds ~1,900 live books; the weekly cron re-flags (#3958). This fixes only the
 * rows where the page evidence is unambiguous, and leaves everything else flagged for a person.
 *
 * THE CLEAR TIER (all must hold; recomputed on every run, never read from a temp file):
 *   1. live book (`visible: true && pages_count > 0`) with `language_review: true`
 *   2. `text_role` is `original`, or null with no translation marker (`is_translation` not true, and
 *      `original_language` absent or the same language family as `language`). Translation EDITIONS are never
 *      relabelled: `language` is the edition's language (language-fields.md, the 547-book trap).
 *   3. the title does not look like an English translation title
 *   4. >= MIN_TAGGED pages with a language tag in `pages.ocr.data` (not `pages.ocr.language`, which is the request)
 *   5. ONE language (by family) on >= MIN_SHARE (80%) of tagged pages
 *   6. that language is NOT in the current label set (`language` + `languages[]`, compared by family), and no
 *      current label language is on >= 10% of pages (so nothing real is dropped: this is the `defect_record` class)
 *   7. the winner is not a bare language code and not English (English pages under another label are nearly always a
 *      translation edition with a wrong text_role; that is a text_role decision, left for a person)
 *   8. the winner is not a cross-script tradition pair of the current label (hanmun etc. are correctly catalogued)
 *
 * WRITES, per book, only while `language` still holds the value read (a later hand fix is never overwritten):
 *   language, languages=[language], language_multi=false, language_review=false, `language_review_detail` unset,
 *   updated_at (sync-books-catalog.mjs mirrors `language`), `field_provenance.language` (typed shape, with
 *   previous_value), and one `sweep_log` row carrying the whole before-state. NOT touched: original_language,
 *   text_role, title.
 *
 * WHAT READS THIS: every language filter and facet, the cards, and both model routers (`books.language`). The
 * weekly `audit-language-mismatch.mjs --flag` cron (Sundays 06:30) re-reads it; a corrected book no longer
 * contradicts its pages, so it should not re-flag.
 *
 * Usage (on a box; Mongo from the laptop resets):
 *   node --env-file=.env.production.local scripts/maintenance/fix-879-language-review-clear-tier.mjs            # dry run
 *   node --env-file=.env.production.local scripts/maintenance/fix-879-language-review-clear-tier.mjs --apply
 *   --out=FILE   write the tier as JSON (id, title, from, to, share, tagged, ...)    --limit=N   first N queued books
 *   --ids-file=F restrict --apply to ids listed in F (JSON array or one per line)
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import { parseLanguageField, languageFamily } from '../lib/language-normalize.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';

const ISSUE = 879;
const SWEEP = 'fix-879-language-review-clear-tier';
const SCRIPT = 'fix-879-language-review-clear-tier.mjs';
const MIN_TAGGED = 10; // the detector's own default; the triage floor is 8
const MIN_SHARE = 0.8;
const PRESENT_SHARE = 0.1; // the detector's "real language" threshold
const MIN_BODY_CHARS = 60; // a page needs this much text after metadata blocks to vote (as in detect-book-languages)

const arg = (n, d) => { const h = process.argv.find((a) => a.startsWith(`--${n}=`)); return h ? h.split('=').slice(1).join('=') : d; };
const APPLY = process.argv.includes('--apply');
const LIMIT = Number(arg('limit', '0')) || 0;
const OUT = arg('out', '');
const IDS_FILE = arg('ids-file', '');

/** Cross-script pairs that are correctly catalogued (same list as language-review-triage.mjs). */
const TRADITIONS = [['Korean', 'Chinese'], ['Japanese', 'Chinese'], ['Vietnamese', 'Chinese'], ['Tibetan', 'Sanskrit']];

/** Titles of English translation editions. Deliberately wide: a false positive only leaves a book flagged. */
export const ENGLISH_TRANSLATION_TITLE = new RegExp([
  '\\btranslat(ed|ion|ions|or)\\b', '\\benglish(ed)?\\b', '\\bdone into\\b', '\\brendered into\\b',
  '\\bturned into\\b', '\\bfaithfully\\b', '\\bwith (an )?introduction\\b', '\\bnewly\\b',
  '\\bfrom the (original )?(latin|greek|german|french|hebrew|arabic|italian|spanish|dutch|sanskrit|chinese|persian)\\b',
].join('|'), 'i');

/** The tag-counting pipeline of detect-book-languages.mjs, kept identical (same exclusions, same body-length rule). */
async function tagCounts(pages, bookId) {
  const META = [['<language>', '</language>'], ['<page-type>', '</page-type>'], ['<script>', '</script>'],
    ['<image-desc', '</image-desc>'], ['<vocab>', '</vocab>'], ['<scan-quality>', '</scan-quality>']];
  return pages.aggregate([
    { $match: { book_id: bookId, page_number: { $gte: 0 }, 'ocr.data': { $type: 'string' } } },
    { $project: {
      head: { $substrCP: ['$ocr.data', 0, 300] },
      // strlen-safe: the $match above admits only string ocr.data
      bodyLen: { $strLenCP: { $trim: { input: { $reduce: {
        input: META, initialValue: '$ocr.data',
        in: { $let: {
          vars: { s: { $indexOfCP: ['$$value', { $arrayElemAt: ['$$this', 0] }] }, e: { $indexOfCP: ['$$value', { $arrayElemAt: ['$$this', 1] }] } },
          in: { $cond: [
            { $and: [{ $gte: ['$$s', 0] }, { $gt: ['$$e', '$$s'] }] },
            { $concat: [{ $substrCP: ['$$value', 0, '$$s'] },
              // strlen-safe: $$value is the string being reduced; $$this[1] a literal
              { $substrCP: ['$$value', { $add: ['$$e', { $strLenCP: { $arrayElemAt: ['$$this', 1] } }] }, { $strLenCP: '$$value' }] }] },
            '$$value'] },
        } },
      } } } } },
    } },
    { $match: { bodyLen: { $gte: MIN_BODY_CHARS } } },
    { $project: { tag: { $regexFind: { input: '$head', regex: '<language>([^<]{0,60})</language>' } } } },
    { $group: { _id: { $arrayElemAt: ['$tag.captures', 0] }, n: { $sum: 1 } } },
  ], { maxTimeMS: 60000 }).toArray();
}

/** Per-family page share. A page tagged "Latin, Greek" counts for both (as the detector does). */
function profile(rows) {
  const byFam = new Map(); // family -> { name, pages }
  let tagged = 0;
  for (const r of rows) {
    if (r._id == null) continue;
    const langs = parseLanguageField(r._id);
    if (!langs.length) continue;
    tagged += r.n;
    const seen = new Set();
    for (const l of langs) {
      const f = languageFamily(l);
      if (seen.has(f)) continue;
      seen.add(f);
      const cur = byFam.get(f) || { name: l, pages: 0, nameVotes: new Map() };
      cur.pages += r.n;
      cur.nameVotes.set(l, (cur.nameVotes.get(l) || 0) + r.n);
      byFam.set(f, cur);
    }
  }
  const shares = [...byFam.entries()].map(([fam, v]) => ({
    fam, pages: v.pages, share: tagged ? v.pages / tagged : 0,
    // The most-voted spelling within the family is the label ("Chinese" over "Classical Chinese").
    name: [...v.nameVotes.entries()].sort((a, b) => b[1] - a[1])[0][0],
  })).sort((a, b) => b.share - a.share);
  return { tagged, shares };
}

/** Decide whether a book is in the clear tier. Returns { ok, why } or { ok: true, ... }. */
export function classify(book, prof) {
  const label = [...new Set([...parseLanguageField(book.language), ...(Array.isArray(book.languages) ? book.languages.flatMap(parseLanguageField) : [])])];
  if (!label.length) return { ok: false, why: 'no catalogue language' };
  const labelFams = new Set(label.map(languageFamily));
  const role = book.text_role ?? null;
  if (role !== null && role !== 'original') return { ok: false, why: `text_role ${role}` };
  if (book.is_translation === true) return { ok: false, why: 'is_translation' };
  if (role === null && book.original_language) {
    const orig = parseLanguageField(book.original_language).map(languageFamily);
    if (orig.length && !orig.some((f) => labelFams.has(f))) return { ok: false, why: 'null text_role with a different original_language' };
  }
  if (ENGLISH_TRANSLATION_TITLE.test(book.title || '')) return { ok: false, why: 'title looks like a translation edition' };
  if (prof.tagged < MIN_TAGGED) return { ok: false, why: 'too few tagged pages' };
  const top = prof.shares[0];
  if (!top || top.share < MIN_SHARE) return { ok: false, why: 'no language on 80% of pages' };
  if (labelFams.has(top.fam)) return { ok: false, why: 'winner already in the label set' };
  // The OCR tag has no vocabulary (language-fields.md): a bare ISO code ("hy", "my", "nci") is not a label to publish.
  if (top.name.length <= 3) return { ok: false, why: 'winner is a bare language code' };
  // An English page set under a non-English label is almost always a translation EDITION whose text_role is wrong
  // (Rabelais/Urquhart, Rydberg's Teutonic Mythology, Burnet's Empedocles). That is a text_role fix, not a language fix.
  if (top.fam === languageFamily('English')) return { ok: false, why: 'winner is English: likely a mis-roled translation edition' };
  const labelOnPages = prof.shares.filter((s) => labelFams.has(s.fam) && s.share >= PRESENT_SHARE);
  if (labelOnPages.length) return { ok: false, why: 'a current label language is on >=10% of pages' };
  if (TRADITIONS.some(([c, m]) => label.some((l) => languageFamily(l) === languageFamily(c)) && top.fam === languageFamily(m))) {
    return { ok: false, why: 'cross-script tradition pair' };
  }
  return { ok: true, to: top.name, share: top.share, tagged: prof.tagged, label, others: prof.shares.slice(1, 3).map((s) => `${s.name} ${(s.share * 100).toFixed(0)}%`) };
}

async function main() {
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set (node --env-file=.env.production.local ...).'); process.exit(1); }
  const mc = new MongoClient(process.env.MONGODB_URI);
  await mc.connect();
  const db = mc.db('bookstore');
  const B = db.collection('books');
  const P = db.collection('pages');

  const queue = await B.find({ language_review: true, visible: true, pages_count: { $gt: 0 } }, {
    projection: { id: 1, title: 1, language: 1, languages: 1, language_multi: 1, original_language: 1, text_role: 1, is_translation: 1 },
  }).limit(LIMIT).maxTimeMS(60000).toArray();
  console.error(`queue: ${queue.length} live books with language_review: true`);

  const tier = [];
  const why = {};
  for (let i = 0; i < queue.length; i += 6) {
    await Promise.all(queue.slice(i, i + 6).map(async (book) => {
      let v;
      try { v = classify(book, profile(await tagCounts(P, book.id))); } catch (e) { v = { ok: false, why: `error: ${String(e?.message || e)}` }; }
      if (v.ok) tier.push({ id: book.id, title: book.title, from: book.language, from_languages: book.languages ?? null, to: v.to, share: Number(v.share.toFixed(3)), tagged: v.tagged, others: v.others, text_role: book.text_role ?? null, original_language: book.original_language ?? null });
      else why[v.why] = (why[v.why] || 0) + 1;
    }));
    if ((i / 6) % 40 === 0) console.error(`  ${Math.min(i + 6, queue.length)}/${queue.length}  clear so far ${tier.length}`);
  }
  tier.sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to) || a.title.localeCompare(b.title));

  console.log(`\nCLEAR TIER: ${tier.length} of ${queue.length}`);
  console.log('not in tier, by reason:', JSON.stringify(why));
  const pairs = {};
  for (const t of tier) { const k = `${t.from} -> ${t.to}`; pairs[k] = (pairs[k] || 0) + 1; }
  console.log('by from -> to:', JSON.stringify(Object.entries(pairs).sort((a, b) => b[1] - a[1]), null, 0));
  for (const t of tier) console.log(`${t.id}\t${t.title.slice(0, 60)}\t${t.from} -> ${t.to}\t${(t.share * 100).toFixed(0)}%\tn=${t.tagged}`);
  if (OUT) { fs.writeFileSync(OUT, JSON.stringify(tier, null, 1)); console.error(`wrote ${OUT}`); }

  if (!APPLY) { console.log('\nDry run. Pass --apply to write.'); await mc.close(); return; }

  const only = IDS_FILE ? new Set(fs.readFileSync(IDS_FILE, 'utf8').trim().startsWith('[') ? JSON.parse(fs.readFileSync(IDS_FILE, 'utf8')) : fs.readFileSync(IDS_FILE, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)) : null;
  let modified = 0, skipped = 0;
  for (const t of tier) {
    if (only && !only.has(t.id)) continue;
    const before = await B.findOne({ id: t.id }, { projection: { language: 1, languages: 1, language_multi: 1, language_review: 1, language_review_detail: 1, 'field_provenance.language': 1 } });
    // Only while `language` still holds the value the evidence was read against.
    if (!before || before.language !== t.from || before.language_review !== true) { skipped++; console.log(`SKIP ${t.id}: changed since the read`); continue; }
    const now = new Date();
    const r = await B.updateOne({ id: t.id, language: t.from, language_review: true }, {
      $set: {
        language: t.to, languages: [t.to], language_multi: false, language_review: false, updated_at: now,
        'field_provenance.language': {
          source: 'ocr_page_language_tags', value: t.to, previous_value: t.from, confidence: 'high',
          chosen_from: 'ocr_page_language_declaration',
          claims: [
            { source: 'ocr_page_language_declaration', value: t.to, detail: `${(t.share * 100).toFixed(0)}% of ${t.tagged} tagged pages` },
            { source: 'catalogue', value: t.from },
          ],
          issue: ISSUE, script: SCRIPT, date: now.toISOString(),
          note: 'language_review clear tier: one language on >=80% of tagged pages, the catalogued language on <10%, text_role original, not a translation title.',
        },
      },
      $unset: { language_review_detail: '' },
    });
    if (r.modifiedCount === 1) {
      modified++;
      await recordSweepAction(db, { sweep: SWEEP, book_id: t.id, action: 'language-relabelled-from-page-evidence', detail: { issue: ISSUE, to: t.to, share: t.share, tagged: t.tagged, before } });
    } else { skipped++; console.log(`SKIP ${t.id}: modifiedCount ${r.modifiedCount}`); }
  }
  console.log(`\nAPPLIED: modified ${modified}, skipped ${skipped}`);
  await mc.close();
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
