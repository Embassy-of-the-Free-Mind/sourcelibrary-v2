/**
 * v3 #1829, step 3: JUDGE the new candidates against the page IMAGE (title page and colophon, as the
 * facts read located them) with the same sealed Sonnet reader. Candidates in a seeded shuffle, our
 * catalogue record beside them with the instruction to weigh the page above it.
 *
 *   node judge.mjs build <work-dir>         → judge-req.jsonl   (reader.mjs → judge-raw.jsonl)
 *   node judge.mjs decoys <work-dir>        → decoy-req.jsonl   (reader.mjs → decoy-raw.jsonl): for each
 *        book the judge accepted, the same call with the accepted record swapped for another edition of
 *        the same work (search.mjs `decoy`). A judge that accepts the decoy is not reading the imprint.
 *   node judge.mjs parse <work-dir>         → judged.jsonl (main + decoy verdicts per book)
 *
 * Decoy uids are opaque too (a different hash). Each call is a fresh claude -p with no memory of the
 * others, so running the decoys after the main calls tells the reader nothing.
 *
 * PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs JUDGE (the gate's judge: OCR text, not the image;
 * its definitions of an edition and of place/printer agreement are kept word for word where they apply).
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
const [, , MODE, WORK] = process.argv;
const rj = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
const shuffle = (a, seed) => a.map((x) => [h(`${seed}:${x.sn}`), x]).sort((p, q) => (p[0] < q[0] ? -1 : 1)).map(([, x]) => x);

const JUDGE = (n) => `You decide whether a scanned book is a SPECIFIC printed edition recorded in the USTC catalogue.
The files ${Array.from({ length: n }, (_, i) => `img${i + 1}.jpg`).join(', ')} in this folder are photographs of the book's title page (and its colophon, when it has one). Open every one with the Read tool before you answer.
An edition = one printing: same text, same printer/publisher, same place, same year (allow ±1 for dating conventions; USTC writes a corrected year in brackets, "1535 [=1635]", and that counts as its year).
A reprint by another printer, another year, or another city is a DIFFERENT edition even if the title is identical.
Weigh what is printed on the leaves above our catalogue record: our record can carry another edition's year or title.
If the leaves show no imprint, answer same_edition only when exactly ONE candidate is the same work by the same author within the year; when two or more same-work candidates remain and nothing separates them, answer unsure.
If none of the candidates is this book (another work, or another edition of it), say so: other_edition or different_work, sn null.
For the candidate you chose (or the closest one), copy the place, printer and year off the LEAVES as printed (null when not printed), and say whether place and printer agree with the candidate's imprint ("agrees" for the same place in any language or Latin form, or the same printer or a publisher its imprint names; "differs"; "not_on_page").
Answer with ONE line of JSON and nothing else:
{"verdict":"same_edition|other_edition|different_work|unsure","sn":<candidate sn or null>,"page_place":<string or null>,"page_printer":<string or null>,"page_year":<string or null>,"place":"agrees|differs|not_on_page","printer":"agrees|differs|not_on_page","reason":"<= 30 words citing the imprint evidence"}`;
const show = (c) => `sn ${c.sn} | ${c.author_1 ?? ''} | ${c.title} | imprint: ${c.imprint ?? ''} | place: ${c.place ?? ''} | printer: ${c.printer_1 ?? ''} | year: ${c.year} | ${c.format ?? ''} | ${c.pagination ?? ''}`;

function rowFor(p, cands, uid) {
  const imgs = p.images.filter((f, i) => [p.title_leaf, p.colophon_leaf].includes(p.leaves[i]));
  const images = imgs.length ? imgs : p.images;
  const prompt = `${JUDGE(images.length)}\n\nOUR CATALOGUE RECORD\ntitle: ${p.title}\nauthor: ${p.author ?? ''}\nyear: ${p.year ?? ''}\nplace: ${p.place ?? ''}\npublisher: ${p.publisher ?? ''}\nleaves scanned: ${p.pages_count}\n\nUSTC CANDIDATES\n${shuffle(cands, uid).map(show).join('\n')}`;
  return { uid, images, prompt };
}
function load() {
  const pool = new Map(rj(`${WORK}/pool.jsonl`).map((r) => [r.uid, r]));
  const F = new Map(rj(`${WORK}/facts.jsonl`).map((r) => [r.uid, r]));
  const S = rj(`${WORK}/search.jsonl`);
  return S.map((s) => ({ ...pool.get(s.uid), ...s, title_leaf: F.get(s.uid)?.title_leaf ?? null, colophon_leaf: F.get(s.uid)?.colophon_leaf ?? null, facts: F.get(s.uid)?.facts ?? null }));
}
const parse = (t) => { try { return JSON.parse(String(t ?? '').match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { return null; } };
const decoyUid = (uid) => h(`decoy:${uid}`).slice(0, 12);

if (MODE === 'build') {
  const req = load().filter((r) => r.candidates.length).map((r) => rowFor(r, r.candidates.map(({ need, enough, decoy, in_old, ...c }) => c), r.uid));
  fs.writeFileSync(`${WORK}/judge-req.jsonl`, req.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`judge requests ${req.length}`);
}
if (MODE === 'decoys') {
  const raw = new Map(rj(`${WORK}/judge-raw.jsonl`).filter((r) => r.text).map((r) => [r.uid, parse(r.text)]));
  const req = []; let none = 0;
  for (const r of load()) {
    const v = raw.get(r.uid); if (v?.verdict !== 'same_edition') continue;
    const X = r.candidates.find((c) => c.sn === v.sn); if (!X) continue;
    if (!X.decoy || r.candidates.some((c) => c.sn === X.decoy.sn)) { none++; continue; }
    const cands = r.candidates.filter((c) => c.sn !== X.sn).map(({ need, enough, decoy, in_old, ...c }) => c).concat([X.decoy]);
    req.push({ ...rowFor(r, cands, decoyUid(r.uid)), of: r.uid, decoy_sn: X.decoy.sn, accepted_sn: X.sn });
  }
  fs.writeFileSync(`${WORK}/decoy-req.jsonl`, req.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`decoy requests ${req.length} · accepted with no decoy available ${none}`);
}
if (MODE === 'parse') {
  const raw = new Map(rj(`${WORK}/judge-raw.jsonl`).filter((r) => r.text).map((r) => [r.uid, r]));
  const draw = new Map(rj(`${WORK}/decoy-raw.jsonl`).filter((r) => r.text).map((r) => [r.uid, r]));
  const dreq = new Map(rj(`${WORK}/decoy-req.jsonl`).map((r) => [r.of, r]));
  const out = load().map((r) => {
    const j = raw.get(r.uid), d = dreq.get(r.uid), dr = d ? draw.get(d.uid) : null;
    return { uid: r.uid, book_id: r.book_id, judge: j ? parse(j.text) : null, judge_usd: j?.api_equiv_usd ?? null,
      decoy: d ? { decoy_sn: d.decoy_sn, accepted_sn: d.accepted_sn, verdict: dr ? parse(dr.text) : null, usd: dr?.api_equiv_usd ?? null } : null };
  });
  fs.writeFileSync(`${WORK}/judged.jsonl`, out.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`judged ${out.filter((r) => r.judge).length} · decoys ${out.filter((r) => r.decoy?.verdict).length}`);
}
