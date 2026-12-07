/**
 * v3 #1829, step 1: PAGE FACTS. One Sonnet read per book of the leaves pool.mjs fetched: find the title
 * page (and a colophon), copy author, title, place, printer and year as printed, and give the place in
 * the modern form USTC uses and the year as a number.
 *
 *   node facts.mjs build <work-dir>   → <work-dir>/facts-req.jsonl   (run reader.mjs on it → facts-raw.jsonl)
 *   node facts.mjs parse <work-dir>   → <work-dir>/facts.jsonl       ({uid, book_id, facts | null, error})
 *
 * The reader sees images and nothing of our catalogue record: what it copies is the page's evidence only.
 *
 * PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs JUDGE (reads page_place/page_printer/page_year
 * off OCR, not the image, and only for a candidate); scripts/eval/lib/page-descriptor.mjs (layout, not imprint).
 */
import fs from 'node:fs';
const [, , MODE, WORK] = process.argv;
const rj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

export const FACTS_PROMPT = (n, leaves) => `The files ${Array.from({ length: n }, (_, i) => `img${i + 1}.jpg`).join(', ')} in this folder are photographs of leaves of one early printed book (scan leaves ${leaves.join(', ')}, in that order). Open every one with the Read tool.
Find the TITLE PAGE, and a COLOPHON (an imprint at the end) if one is shown. Copy what is printed there. Do not fill a gap from your own knowledge of the book: a field the leaves do not show is null.
Answer with ONE line of JSON and nothing else:
{"kind":"printed_title_page|printed_no_title_page|manuscript|not_shown (only covers, endpapers or blank leaves)","title_image":"imgK.jpg or null","colophon_image":"imgK.jpg or null","author":"the author's name exactly as printed, or null","author_heading":"the same person as a library catalogue heads the name, surname first (for example 'Quintilianus, Marcus Fabius', 'Basilius (Caesariensis)', 'Luther, Martin'), or null when no author is printed","title":"the first 40 words of the title as printed, spelling kept","title_language":"Latin|German|English|French|Italian|Dutch|Greek|other","place":"the place of printing as printed (for example 'VENETIIS'), or null","place_modern":"that place as a modern city name in its own language (Venezia, Köln, Basel, Lyon, Leiden, Frankfurt am Main, Wittenberg, London, Paris, Strasbourg, Antwerpen), or null","printer":"printer or publisher as printed, or null","year_printed":"the year exactly as printed (for example 'M.D.XXI', 'CIƆ IƆ XXXV'), or null","year":<the printed year as a number, converting roman numerals literally, or null>,"year_note":"one short line if the year looks misprinted, differs between title page and colophon, or is only in a dedication; else null"}`;

if (MODE === 'build') {
  const pool = rj(`${WORK}/pool.jsonl`);
  const req = pool.filter((r) => r.images.length).map((r) => ({ uid: r.uid, images: r.images, prompt: FACTS_PROMPT(r.images.length, r.leaves) }));
  fs.writeFileSync(`${WORK}/facts-req.jsonl`, req.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`requests ${req.length}`);
}
if (MODE === 'parse') {
  const pool = new Map(rj(`${WORK}/pool.jsonl`).map((r) => [r.uid, r]));
  const raw = new Map(rj(`${WORK}/facts-raw.jsonl`).filter((r) => r.text && !r.error).map((r) => [r.uid, r]));
  const out = []; let bad = 0;
  for (const [uid, p] of pool) {
    const r = raw.get(uid); let f = null;
    try { f = JSON.parse(r?.text.match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { f = null; }
    if (f && typeof f.year === 'string') f.year = +f.year.match(/1[4-7]\d\d/)?.[0] || null;
    if (!f) bad++;
    const idx = (k) => { const m = String(f?.[k] ?? '').match(/img(\d+)/); return m ? p.leaves[+m[1] - 1] ?? null : null; };
    out.push({ uid, book_id: p.book_id, facts: f, title_leaf: idx('title_image'), colophon_leaf: idx('colophon_image'), usd: r?.api_equiv_usd ?? null });
  }
  fs.writeFileSync(`${WORK}/facts.jsonl`, out.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`facts ${out.length} · unparsed ${bad}`);
}
