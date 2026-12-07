/**
 * The acceptance rule for canonical loci (#3661).
 *
 * These fixtures are real strings from the registered editions, not invented
 * shapes — the parser's failure mode is silently dropping a spelling of a column
 * letter it has not seen, and only real payloads catch that. Each `it` names the
 * book it came from.
 */
import { describe, it, expect } from 'vitest';
import {
  parseRefCandidates,
  parseLocusQuery,
  refSortKey,
  formatRef,
  locusWorkKey,
  extractAnchors,
  anchorsCarrying,
  talmudAnchorsFromLeaves,
  pickAmudWitness,
  type LocusPageInput,
  type TalmudLeafRow,
} from '@/lib/locus';
import { LOCUS_EDITIONS } from '@/lib/locus-editions';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findWorkByName, findWorkByHead, LOCUS_WORKS } from '@/lib/locus-works';

describe('parseRefCandidates', () => {
  it('reads every rendering of a Bekker column letter', () => {
    // All four occur in the Oxford translation volumes; a parser handling one
    // spelling loses most of the book's anchors.
    expect(parseRefCandidates('184^a')).toEqual([{ page: 184, section: 'a', line: null }]);
    expect(parseRefCandidates('185ᵃ')).toEqual([{ page: 185, section: 'a', line: null }]);
    expect(parseRefCandidates('186<sup>a</sup>')).toEqual([{ page: 186, section: 'a', line: null }]);
    expect(parseRefCandidates('339ª')).toEqual([{ page: 339, section: 'a', line: null }]);
  });

  it('returns both endpoints of a span the leaf covers', () => {
    // Burnet's OCT prints the range the page covers.
    expect(parseRefCandidates('407 e - 408 c')).toEqual([
      { page: 407, section: 'e', line: null },
      { page: 408, section: 'c', line: null },
    ]);
    expect(parseRefCandidates('409 e, 410')).toEqual([
      { page: 409, section: 'e', line: null },
      { page: 410, section: null, line: null },
    ]);
  });

  it('finds nothing numeric in roman front matter or a shelfmark', () => {
    expect(parseRefCandidates('vii')).toEqual([]);
    expect(parseRefCandidates(null)).toEqual([]);
  });

  it('does not read a word initial as a section letter', () => {
    // "1900 v. 4" is a shelfmark line; reading "v" as a section would invent a
    // section that no system has.
    expect(parseRefCandidates('1900 v. 4').map((r) => r.section)).toEqual([null, null]);
  });

  it('keeps a markup boundary as a separator', () => {
    expect(parseRefCandidates('<unclear>553 a, b</unclear>')[0]).toEqual({ page: 553, section: 'a', line: null });
  });

  it('drops a column letter the system cannot have, and keeps the page', () => {
    // Bekker prints two columns, a and b; Stephanus divides a page into five
    // sections, a-e. OCR confuses c/e and b/d, so `1094e` is a misread.
    //
    // Adopted from the parallel implementation in #3713. It corrects ZERO rows
    // in the ten registered editions as of 2026-08-07 — measured, not assumed —
    // so this is preventive: it stops an unreadable letter being published as a
    // precision claim. The page is kept because the digits are separate evidence
    // from the letter; #3713 rejects the whole anchor instead.
    expect(parseRefCandidates('1094e', 'bekker')).toEqual([{ page: 1094, section: null, line: null }]);
    expect(parseRefCandidates('1094b', 'bekker')).toEqual([{ page: 1094, section: 'b', line: null }]);
    expect(parseRefCandidates('328e', 'stephanus')).toEqual([{ page: 328, section: 'e', line: null }]);
    // Without a declared system nothing is dropped — the caller has not said
    // which system it is, and guessing from the letter is the inference #3713's
    // own comment warns against.
    expect(parseRefCandidates('1094e')[0].section).toBe('e');
  });
});

describe('parseLocusQuery', () => {
  it('reads a bare Bekker reference with line', () => {
    expect(parseLocusQuery('1094a8')).toMatchObject({ system: null, work: null, ref: { page: 1094, section: 'a', line: 8 } });
  });

  it('reads a named system', () => {
    expect(parseLocusQuery('Bekker 1447a')).toMatchObject({ system: 'bekker', ref: { page: 1447, section: 'a' } });
    expect(parseLocusQuery('Stephanus 328b')).toMatchObject({ system: 'stephanus', ref: { page: 328, section: 'b' } });
  });

  it('separates a work name from the reference', () => {
    expect(parseLocusQuery('Rep. 328b')).toMatchObject({ work: 'Rep', ref: { page: 328, section: 'b' } });
    expect(parseLocusQuery('Nicomachean Ethics 1103b')).toMatchObject({ work: 'Nicomachean Ethics', ref: { page: 1103, section: 'b' } });
  });

  it('never guesses the system from the number', () => {
    // Bekker and Stephanus ranges overlap almost entirely; inferring from
    // magnitude would answer a Plato citation with an Aristotle leaf.
    expect(parseLocusQuery('328b')?.system).toBeNull();
    expect(parseLocusQuery('1094a')?.system).toBeNull();
  });
});

describe('refSortKey / formatRef', () => {
  it('orders page, then section, then line', () => {
    const k = (p: number, s: string | null, l: number | null) => refSortKey({ page: p, section: s, line: l });
    expect(k(1094, null, null)).toBeLessThan(k(1094, 'a', null));
    expect(k(1094, 'a', 8)).toBeLessThan(k(1094, 'b', 1));
    expect(k(1094, 'b', null)).toBeLessThan(k(1095, null, null));
  });

  it('formats the way a citation is written', () => {
    expect(formatRef({ page: 1094, section: 'a', line: 8 })).toBe('1094a.8');
    expect(formatRef({ page: 1447, section: null, line: null })).toBe('1447');
  });
});

describe('locusWorkKey', () => {
  it('strips a book numeral pair that normalizeHeader cannot', () => {
    // Burnet heads the Republic's rectos with a Greek book letter AND its roman
    // equivalent. Left alone, one dialogue became eleven segments.
    expect(locusWorkKey('ΠΟΛΙΤΕΙΑΣ Α I.')).toBe('ΠΟΛΙΤΕΙΑΣ');
    expect(locusWorkKey('ΝΟΜΩΝ ΙΒ XII.')).toBe('ΝΟΜΩΝ');
  });

  it('rejects a division head', () => {
    expect(locusWorkKey('BOOK IV. 8')).toBeNull();
    expect(locusWorkKey('CHAPTER II')).toBeNull();
    expect(locusWorkKey('PRAEFATIO')).toBeNull();
  });

  it('rejects the author name, including an inflected form', () => {
    // The 1578 Stephanus heads its versos PLATONIS against an author field of
    // "Plato"; the Greek volumes head them ΠΛΑΤΩΝΟΣ. Exact comparison accepted
    // both, and PLATONIS then "contained" the entire volume.
    expect(locusWorkKey('PLATONIS', 'Plato')).toBeNull();
    expect(locusWorkKey('ΠΛΑΤΩΝΟΣ', 'Plato')).toBeNull();
    expect(locusWorkKey('ΑΡΙΣΤΟΤΕΛΟΥΣ', 'Aristotle')).toBeNull();
  });

  it('keeps a real work head', () => {
    expect(locusWorkKey('ΠΕΡΙ ΠΟΙΗΤΙΚΗΣ', 'Aristotle')).toBe('ΠΕΡΙ ΠΟΙΗΤΙΚΗΣ');
    expect(locusWorkKey('HISTORIA ANIMALIUM', 'Aristotle')).toBe('HISTORIA ANIMALIUM');
  });
});

/** Build page inputs for a synthetic edition. */
function pages(rows: Array<[number, string | null, string | null]>): LocusPageInput[] {
  return rows.map(([page_number, header, page_num]) => ({ page_number, header, page_num }));
}

describe('extractAnchors — marginal editions', () => {
  it('keeps the canonical run and drops a chapter number that landed in page-num', () => {
    // The Oxford Physics really does this: the running head is "BOOK I. 5" and
    // the OCR captured the chapter number 5 as the page number. 5 cannot
    // continue a run at 186, and that alone is enough to reject it — no range
    // table needed.
    const { anchors, rejected } = extractAnchors(
      pages([
        [18, 'PHYSICA', '184a'],
        [19, 'PHYSICA', '184b'],
        [20, 'PHYSICA', '185a'],
        [21, 'BOOK I. 5', '5'],
        [22, 'PHYSICA', '186a'],
      ]),
      { author: 'Aristotle' },
    );
    expect(anchors.map((a) => a.ref.page)).toEqual([184, 184, 185, 186]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].page_number).toBe(21);
  });

  it('lets the reference reset between works in one volume', () => {
    // Burnet vol. 4 runs Clitopho 406-410, then the Republic from 327. A single
    // global monotone run would throw the Republic away.
    const { anchors } = extractAnchors(
      pages([
        [19, 'ΚΛΕΙΤΟΦΩΝ', '406'],
        [20, 'ΚΛΕΙΤΟΦΩΝ', '407 e - 408 c'],
        [21, 'ΚΛΕΙΤΟΦΩΝ', '409'],
        [28, 'ΠΟΛΙΤΕΙΑΣ Α I.', '327 c'],
        [29, 'ΠΟΛΙΤΕΙΑΣ Α I.', '328 c'],
        [30, 'ΠΛΑΤΩΝΟΣ', '329 b'],
      ]),
      { author: 'Plato' },
    );
    expect(anchors.filter((a) => a.work_header === 'ΚΛΕΙΤΟΦΩΝ')).toHaveLength(4);
    const republic = anchors.filter((a) => a.work_header === 'ΠΟΛΙΤΕΙΑΣ');
    expect(republic.map((a) => a.ref.page)).toEqual([327, 328, 329]);
    // The author-name verso carries the work forward rather than starting one.
    expect(anchors.every((a) => a.work_header !== 'ΠΛΑΤΩΝΟΣ')).toBe(true);
  });

  it('records both candidates for a leaf at a work boundary', () => {
    // Verified against the scans: Stephanus vol. 2 leaf 339 is printed 327, the
    // Republic's title page; leaf 340 is printed 328 and is Republic text under
    // the generic verso head PLATONIS; leaf 341 is the first recto to say
    // DE REPVB. So leaf 340 inherits MINOS and is the Republic — and until both
    // candidates were recorded, `Republic 328b` missed the very edition the
    // Stephanus numbers are named after.
    const { anchors } = extractAnchors(
      pages([
        [336, 'MINOS', '324'],
        [337, 'MINOS', '325'],
        [338, null, '326'],
        [339, null, '327'],
        [340, 'PLATONIS', '328'],
        [341, 'DE REPVB. LIB. I.', '329'],
        [342, 'PLATONIS', '330'],
        [343, 'DE REPVB. LIB. I.', '331'],
      ]),
      { author: 'Plato' },
    );
    const at328 = anchors.find((a) => a.ref.page === 328);
    expect(at328?.work_header).toBe('MINOS');
    expect(at328?.work_header_alt).toBe('DE REPVB');

    // ...and a leaf in the MIDDLE of a work gets no alternative, so the boundary
    // rule cannot quietly widen every work by two leaves.
    const at330 = anchors.find((a) => a.ref.page === 330);
    expect(at330?.work_header).toBe('DE REPVB');
    expect(at330?.work_header_alt).toBeNull();
  });
});

describe('extractAnchors — fused boundary heads (#8503)', () => {
  // Bekker vol. I (69afe65fda5fa12b664a75a2) leaves 474–484, headers as read.
  // De divinatione (462b–464b) heads one leaf alone; on the other two its head
  // is fused with a neighbour's, so as whole strings it occurred once and
  // `463a` was filed under De insomniis.
  const parvaNaturalia = (): Array<[number, string | null, string | null]> => [
    [470, 'ΠΕΡΙ ΥΠΝΟΥ ΚΑΙ ΕΓΡΗΓΟΡΣΕΩΣ.', '454'],
    [471, 'ΠΕΡΙ ΥΠΝΟΥ ΚΑΙ ΕΓΡΗΓΟΡΣΕΩΣ.', '455'],
    [474, 'ΠΕΡΙ ΥΠΝΟΥ. ΠΕΡΙ ΕΝΥΠΝΙΩΝ.', '458'],
    [475, 'ΠΕΡΙ ΕΝΥΠΝΙΩΝ.', '459'],
    [476, 'ΠΕΡΙ ΕΝΥΠΝΙΩΝ.', '460'],
    [477, 'ΠΕΡΙ ΕΝΥΠΝΙΩΝ.', '461'],
    [478, 'ΠΕΡΙ ΕΝΥΠΝΙΩΝ. ΠΕΡΙ ΤΗΣ ΚΑΘ’ ΥΠΝΟΝ ΜΑΝΤΙΚΗΣ.', '462'],
    [479, 'ΠΕΡΙ ΤΗΣ ΚΑΘ’ ΥΠΝΟΝ ΜΑΝΤΙΚΗΣ.', '463'],
    [480, 'ΠΕΡΙ ΤΗΣ ΚΑΘ’ ΥΠΝΟΝ ΜΑΝΤΙΚΗΣ. ΠΕΡΙ ΜΑΚΡΟΒΙΟΤΗΤΟΣ.', '464'],
    [481, 'ΠΕΡΙ ΜΑΚΡΟΒΙΟΤΗΤΟΣ ΚΑΙ ΒΡΑΧΥΒΙΟΤΗΤΟΣ.', '465'],
    [482, 'ΠΕΡΙ ΜΑΚΡΟΒΙΟΤΗΤΟΣ ΚΑΙ ΒΡΑΧΥΒΙΟΤΗΤΟΣ.', '466'],
  ];
  const at = (rows: ReturnType<typeof parvaNaturalia>, page: number) =>
    extractAnchors(pages(rows), { author: 'Aristoteles' }).anchors.find((a) => a.ref.page === page);

  it('files a two-page work under its own head', () => {
    const rows = parvaNaturalia();
    expect(at(rows, 463)?.work_header).toBe('ΠΕΡΙ ΤΗΣ ΚΑΘ’ ΥΠΝΟΝ ΜΑΝΤΙΚΗΣ');
    expect(at(rows, 463)?.work_header_alt).toBeNull();
  });

  it('files a boundary leaf under the work it opens with and records the next', () => {
    const rows = parvaNaturalia();
    expect(at(rows, 462)?.work_header).toBe('ΠΕΡΙ ΕΝΥΠΝΙΩΝ');
    expect(at(rows, 462)?.work_header_alt).toBe('ΠΕΡΙ ΤΗΣ ΚΑΘ’ ΥΠΝΟΝ ΜΑΝΤΙΚΗΣ');
    expect(at(rows, 464)?.work_header).toBe('ΠΕΡΙ ΤΗΣ ΚΑΘ’ ΥΠΝΟΝ ΜΑΝΤΙΚΗΣ');
  });

  it('resolves a short title in a fused head to the full head it abbreviates', () => {
    const rows = parvaNaturalia();
    expect(at(rows, 458)?.work_header).toBe('ΠΕΡΙ ΥΠΝΟΥ ΚΑΙ ΕΓΡΗΓΟΡΣΕΩΣ');
    expect(at(rows, 458)?.work_header_alt).toBe('ΠΕΡΙ ΕΝΥΠΝΙΩΝ');
    expect(at(rows, 464)?.work_header_alt).toBe('ΠΕΡΙ ΜΑΚΡΟΒΙΟΤΗΤΟΣ ΚΑΙ ΒΡΑΧΥΒΙΟΤΗΤΟΣ');
  });

  it('keeps a book-numeral pair as one head', () => {
    // Bekker vol. II leaves 82–83: `ΠΡΟΒΛΗΜΑΤΩΝ Α. Β.` is one work, two books.
    const { anchors } = extractAnchors(
      pages([
        [81, 'ΠΡΟΒΛΗΜΑΤΩΝ Α.', '865'],
        [82, 'ΠΡΟΒΛΗΜΑΤΩΝ Α. Β.', '866'],
        [83, 'ΠΡΟΒΛΗΜΑΤΩΝ Β.', '867'],
      ]),
      { author: 'Aristoteles' },
    );
    expect(anchors.map((a) => a.work_header)).toEqual(['ΠΡΟΒΛΗΜΑΤΩΝ', 'ΠΡΟΒΛΗΜΑΤΩΝ', 'ΠΡΟΒΛΗΜΑΤΩΝ']);
    expect(anchors.every((a) => a.work_header_alt === null)).toBe(true);
  });

  it('does not split a head whose parts never stand alone', () => {
    // Stephanus vol. 2 leaves 115/215 head marginal topics, not works; Burnet's
    // Republic prints the section after the head. Neither is a boundary.
    const { anchors } = extractAnchors(
      pages([
        [113, 'MENO.', '101'],
        [114, 'MENO.', '102'],
        [115, 'DIALECTICA. METAPHYSICA.', '103'],
        [116, 'METAPHYSICA.', '104'],
        [117, 'POLITEIAS E V. 450 c', '105'],
        [118, 'MENO.', '106'],
      ]),
      { author: 'Plato' },
    );
    expect(anchors.map((a) => a.work_header)).toEqual(['MENO', 'MENO', 'MENO', 'MENO', 'MENO', 'MENO']);
  });
});

describe('extractAnchors — frame editions', () => {
  const frameRows =(): Array<[number, string | null, string | null]> => {
    const rows: Array<[number, string | null, string | null]> = [];
    for (let scan = 10; scan <= 40; scan++) rows.push([scan, 'ΗΘΙΚΩΝ ΝΙΚΟΜΑΧΕΙΩΝ', String(scan + 784)]);
    return rows;
  };

  it('measures the offset and fills a leaf its neighbours bracket', () => {
    const rows = frameRows();
    rows[5][2] = null; // one leaf's number unreadable
    const { anchors, report } = extractAnchors(pages(rows), { author: 'Aristotle', frame: true });
    expect(report.frame_offset).toBe(784);
    expect(report.frame).toBe(1);
    const filled = anchors.find((a) => a.basis === 'frame');
    expect(filled?.page_number).toBe(15);
    expect(filled?.ref.page).toBe(799);
  });

  it('does not fill across a gap wider than one leaf', () => {
    const rows = frameRows();
    rows[5][2] = null;
    rows[6][2] = null;
    const { report } = extractAnchors(pages(rows), { author: 'Aristotle', frame: true });
    // Neither leaf has printed neighbours on both sides, so neither is filled.
    // Interpolating across the pair is exactly what #3661's guard forbids.
    expect(report.frame).toBe(0);
  });

  it('drops a printed number that sits off the verified frame', () => {
    // Stephanus vols. 1 and 3 append separately-paginated annotations under
    // their own running head, so those numbers form a valid run of their own and
    // survive the monotone rule. They are printed numbers and they are NOT
    // Stephanus references: publishing them would answer "Stephanus 100" with a
    // page of a 16th-century commentary. 54 anchors are dropped this way in
    // vol. 1 and 130 in vol. 3.
    const rows = frameRows();
    for (let scan = 41; scan <= 50; scan++) rows.push([scan, 'HENRICI STEPHANI', String(scan - 40)]);
    const { anchors, report } = extractAnchors(pages(rows), { author: 'Plato', frame: true });
    expect(report.off_frame).toBeGreaterThan(0);
    expect(anchors.every((a) => a.ref.page - a.page_number === 784)).toBe(true);
    expect(anchors.every((a) => a.work_header !== 'HENRICI STEPHANI')).toBe(true);
  });

  it('rejects a second numbering inside the same work by the run rule alone', () => {
    // When the stray numbers sit under a head that names no work (front matter,
    // an annotation label), they stay inside the enclosing work's segment and the
    // monotone rule rejects them before the frame check ever sees them. Two
    // independent guards, and this one fires first.
    const rows = frameRows();
    rows.push([41, 'ANNOT IN PLAT', '7']);
    rows.push([42, 'ANNOT IN PLAT', '8']);
    const { anchors, rejected } = extractAnchors(pages(rows), { author: 'Aristotle', frame: true });
    expect(rejected.some((r) => r.page_number === 41)).toBe(true);
    expect(anchors.every((a) => a.ref.page - a.page_number === 784)).toBe(true);
  });

  it('publishes nothing when a declared frame has no constant offset', () => {
    const rows: Array<[number, string | null, string | null]> = [];
    for (let scan = 10; scan <= 30; scan++) rows.push([scan, 'ΝΟΜΩΝ', String(scan * 3)]);
    const { anchors, report } = extractAnchors(pages(rows), { author: 'Plato', frame: true });
    expect(report.frame_offset).toBeNull();
    expect(anchors).toHaveLength(0);
    expect(report.rejected).toBeGreaterThan(0);
  });
});

describe('locus work names', () => {
  it('resolves an English name, an abbreviation and a printed head', () => {
    expect(findWorkByName('Republic')?.slug).toBe('republic');
    expect(findWorkByName('rep')?.slug).toBe('republic');
    expect(findWorkByName('Nicomachean Ethics')?.slug).toBe('nicomachean-ethics');
    expect(findWorkByHead('ΠΟΛΙΤΕΙΑΣ', 'stephanus')?.slug).toBe('republic');
    expect(findWorkByHead('DE REPVBL', 'stephanus')?.slug).toBe('republic');
  });

  it('does not confuse the Republic with the Statesman', () => {
    // ΠΟΛΙΤΕΙΑ and ΠΟΛΙΤΙΚΟΣ share a stem; a first-match rule gets this wrong.
    expect(findWorkByHead('ΠΟΛΙΤΙΚΟΣ', 'stephanus')?.slug).toBe('statesman');
    expect(findWorkByHead('ΠΟΛΙΤΙΚΩΝ', 'bekker')?.slug).toBe('politics');
  });

  it('prefers the longer name when one is a prefix of another', () => {
    expect(findWorkByName('hippias major')?.slug).toBe('hippias-major');
  });

  it('carries no page ranges, so a wrong row cannot move a citation', () => {
    // The addressing key is the printed number; this table only supplies names.
    // If a range ever appears here, resolution can start disagreeing with the
    // leaves — see the header of src/lib/locus-works.ts.
    for (const w of LOCUS_WORKS) {
      expect(Object.keys(w).sort()).toEqual(['aliases', 'heads', 'label', 'slug', 'system']);
    }
  });

  it('has no duplicate slugs', () => {
    const slugs = LOCUS_WORKS.map((w) => w.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('anchorsCarrying (#8466 item 5)', () => {
  // Real anchors, Burnet's Republic (OCT 1902, 699376d2…). Each leaf's
  // <page-num> is the section running at its head; p. 296 prints 520 a–d in its
  // margin and p. 297 opens at 520d.
  const B = 'burnet';
  const burnet = [
    [28, 327, 'c'], [29, 328, 'c'], [30, 329, 'b'],
    [295, 519, 'b'], [296, 519, 'e'], [297, 520, 'd'], [297, 521, 'c'], [298, 521, 'c'], [298, 522, null],
    [73, 358, 'd'], [73, 359, 'c'], [74, 359, 'c'], [74, 360, 'b'], [76, 361, null], [77, 361, 'd'],
  ].map(([page_number, ref_page, ref_section]) => ({
    book_id: B, work_header: 'ΠΟΛΙΤΕΙΑ', page_number: page_number as number, ref_page: ref_page as number, ref_section: ref_section as string | null,
  }));
  const marginal = () => 'marginal';
  const leaves = (page: number, section: string | null) =>
    anchorsCarrying(burnet, { page, section }, marginal).map((a) => a.page_number).sort((x, y) => x - y);

  it('sends a section to the leaf it is printed on, not the next one', () => {
    // The member's report: Rep. 520c came back as p. 297, whose head reads 520d.
    expect(leaves(520, 'c')).toEqual([296]);
    // And the case the route's own comment cited, which was off the same way.
    expect(leaves(328, 'b')).toEqual([28]);
  });

  it('returns the leaf before a head that names the section, where it began', () => {
    expect(leaves(520, 'd')).toEqual([296, 297]);
  });

  it('keeps only the later leaf when a range ends where the next leaf begins', () => {
    // p. 297 is `520 d - 521 c` and p. 298 opens at `521 c`: 521d is on p. 298.
    expect(leaves(521, 'd')).toEqual([298]);
  });

  it('a bare page returns the leaf it opens on and every leaf opening inside it', () => {
    expect(leaves(520, null)).toEqual([296, 297]);
  });

  it('does not reach across a leaf whose number was never read', () => {
    // p. 75 carries no anchor (its <page-num> reads "4"); 360c is on it. p. 74
    // ends at 360b, so answering p. 74 would be the off-by-one again.
    expect(leaves(360, 'c')).toEqual([]);
  });

  it('leaves a pagination edition exactly as a page match', () => {
    const stephanus = [
      { book_id: 'st', work_header: 'DE REPVBL', page_number: 531, ref_page: 519, ref_section: null },
      { book_id: 'st', work_header: 'DE REPVBL', page_number: 532, ref_page: 520, ref_section: null },
      { book_id: 'st', work_header: 'DE REPVBL', page_number: 533, ref_page: 521, ref_section: null },
    ];
    const pagination = () => 'pagination';
    for (const section of [null, 'a', 'c', 'e']) {
      expect(anchorsCarrying(stephanus, { page: 520, section }, pagination).map((a) => a.page_number)).toEqual([532]);
    }
  });

  it('does not compare anchors across works sharing a volume', () => {
    // Burnet vol. 4 runs Clitopho 406–410 before the Republic reaches 406.
    const mixed = [
      { book_id: B, work_header: 'ΚΛΕΙΤΟΦΩΝ', page_number: 20, ref_page: 407, ref_section: 'a' },
      { book_id: B, work_header: 'ΠΟΛΙΤΕΙΑ', page_number: 140, ref_page: 406, ref_section: 'e' },
      { book_id: B, work_header: 'ΠΟΛΙΤΕΙΑ', page_number: 141, ref_page: 407, ref_section: 'c' },
    ];
    const got = anchorsCarrying(mixed, { page: 407, section: 'b' }, marginal).map((a) => `${a.work_header}:${a.page_number}`);
    expect(got.sort()).toEqual(['ΚΛΕΙΤΟΦΩΝ:20', 'ΠΟΛΙΤΕΙΑ:140']);
  });
});

// ── Talmud (#745) ──────────────────────────────────────────────────
//
// Real rows: the 1578 Bavli (6ac5110f…) p219 prints מגילה יח, p220 prints no
// folio, p221 prints מגילה יט — read by eye. The BSB Basel Gittin (6adf6ab9…)
// runs back to front: p96 prints סח, p95 is its verso.
describe('talmudAnchorsFromLeaves', () => {
  const known = (n: string) => findWorkByName(n, 'talmud')?.label ?? null;
  const B = '6ac5110f4ba7223afe053212';
  const row = (page_number: number, daf: number, side: string | null, basis: string, extra: Partial<TalmudLeafRow> = {}): TalmudLeafRow =>
    ({ book_id: B, page_number, tractate: 'Megillah', daf: String(daf), side, basis, ...extra });
  const run = (rows: TalmudLeafRow[], scan_direction: 'forward' | 'reverse' = 'forward', book_id = B) =>
    talmudAnchorsFromLeaves(rows, { book_id, scan_direction, knownTractate: known });

  it('publishes a printed recto and its verso, counting the verso apart', () => {
    const r = run([row(219, 18, 'a', 'printed'), row(220, 18, 'b', 'verso-of-printed-recto'), row(221, 19, 'a', 'printed')]);
    expect(r.anchors.map((a) => [a.page_number, a.ref.page, a.ref.section, a.basis])).toEqual([
      [219, 18, 'a', 'printed'], [220, 18, 'b', 'verso-of-printed-recto'], [221, 19, 'a', 'printed'],
    ]);
    expect(r.report).toMatchObject({ printed: 2, verso: 1, rejected: 0 });
    expect(r.anchors.every((a) => a.work_header === 'Megillah')).toBe(true);
  });

  it('never interpolates: a leaf missing from the list stays unaddressed, however tightly it is bracketed', () => {
    // 18a on p219 and 19a on p221 bracket p220 exactly. Without a row of its
    // own (read off the leaf), p220 must not appear. This is the rule in
    // canonical-loci.md: a published locus is read off the leaf.
    const r = run([row(219, 18, 'a', 'printed'), row(221, 19, 'a', 'printed')]);
    expect(r.anchors.map((a) => a.page_number)).toEqual([219, 221]);
  });

  it('rejects every basis that is not a reading of the leaf', () => {
    for (const basis of ['frame', 'interpolated', 'running-head-daf-no-side', 'none', '']) {
      const r = run([row(219, 18, 'a', 'printed'), row(220, 18, 'b', basis)]);
      expect(r.anchors.map((a) => a.page_number)).toEqual([219]);
      expect(r.rejected).toHaveLength(1);
    }
  });

  it('accepts a verso only as the back of a listed printed recto of the same daf', () => {
    // No recto in the list.
    expect(run([row(220, 18, 'b', 'verso-of-printed-recto')]).anchors).toEqual([]);
    // The recto is a different daf.
    expect(run([row(219, 17, 'a', 'printed'), row(220, 18, 'b', 'verso-of-printed-recto')]).anchors.map((a) => a.page_number)).toEqual([219]);
    // The recto is itself a verso, not printed.
    expect(run([row(219, 18, 'a', 'verso-of-printed-recto'), row(220, 18, 'b', 'verso-of-printed-recto')]).anchors).toEqual([]);
    // A verso is side b.
    expect(run([row(219, 18, 'a', 'printed'), row(220, 18, 'a', 'verso-of-printed-recto')]).anchors.map((a) => a.page_number)).toEqual([219]);
    // The printed leaf is AFTER the verso in a forward scan: that is the next folio's recto, not this one's.
    expect(run([row(221, 18, 'a', 'printed'), row(220, 18, 'b', 'verso-of-printed-recto')]).anchors.map((a) => a.page_number)).toEqual([221]);
  });

  it('finds the recto by scan direction: a back-to-front scan puts the verso one page lower', () => {
    const G = '6adf6ab9bf12d2ef2059ca12';
    const rows: TalmudLeafRow[] = [
      { book_id: G, page_number: 96, tractate: 'Gittin', daf: '68', side: 'a', basis: 'printed' },
      { book_id: G, page_number: 95, tractate: 'Gittin', daf: '68', side: 'b', basis: 'verso-of-printed-recto' },
    ];
    expect(run(rows, 'reverse', G).anchors.map((a) => `${a.page_number}:${a.ref.page}${a.ref.section}`)).toEqual(['95:68b', '96:68a']);
    expect(run(rows, 'forward', G).anchors.map((a) => a.page_number)).toEqual([96]);
  });

  it('rejects an unknown tractate, an impossible daf or side, and a page listed as two loci', () => {
    expect(run([row(219, 18, 'a', 'printed', { tractate: 'Megilah Rabbah' })]).anchors).toEqual([]);
    expect(run([row(219, 1, 'a', 'printed')]).anchors).toEqual([]);
    expect(run([row(219, 18, 'c', 'printed')]).anchors).toEqual([]);
    expect(run([row(219, 18, null, 'printed')]).anchors).toEqual([]);
    const r = run([row(219, 18, 'a', 'printed'), row(219, 19, 'a', 'printed')]);
    expect(r.anchors).toEqual([]);
    expect(r.rejected).toHaveLength(2);
  });

  it('ignores rows for other books', () => {
    expect(run([row(219, 18, 'a', 'printed', { book_id: 'other' })]).report.rows).toBe(0);
  });

  it('publishes every registered Talmud edition from the committed leaf list with nothing rejected', () => {
    for (const ed of LOCUS_EDITIONS.filter((e) => e.system === 'talmud')) {
      expect(ed.frame).toBe(false);
      expect(ed.source?.kind).toBe('leaf-list');
      const file = JSON.parse(readFileSync(join(process.cwd(), ed.source!.path), 'utf8'));
      const r = talmudAnchorsFromLeaves(file.rows, { book_id: ed.book_id, scan_direction: ed.source!.scan_direction, knownTractate: known });
      expect(r.rejected).toEqual([]);
      expect(r.anchors.length).toBeGreaterThanOrEqual(ed.expect!.min_anchors!);
    }
  });
});

describe('Talmud references', () => {
  it('parses the form the field and Sefaria use', () => {
    expect(parseLocusQuery('Gittin 68a')).toEqual({ system: null, work: 'Gittin', ref: { page: 68, section: 'a', line: null } });
    expect(parseLocusQuery('Bava Metzia 59b')?.work).toBe('Bava Metzia');
    expect(parseLocusQuery('Gittin.68a')?.work).toBe('Gittin');
    expect(parseLocusQuery('Bavli Gittin 68a')).toMatchObject({ system: 'talmud', work: 'Gittin' });
  });

  it('resolves Sefaria names, common spellings and the Hebrew name to one tractate', () => {
    expect(findWorkByName('Bava Metzia')?.label).toBe('Bava Metzia');
    expect(findWorkByName('Baba Metzia')?.label).toBe('Bava Metzia');
    expect(findWorkByName('Bava_Metzia')?.label).toBe('Bava Metzia');
    expect(findWorkByName('Berachot')?.label).toBe('Berakhot');
    expect(findWorkByName('Shabbos')?.label).toBe('Shabbat');
    expect(findWorkByName('גיטין')?.label).toBe('Gittin');
    expect(findWorkByHead('Bava Metzia', 'talmud')?.slug).toBe('bava-metzia');
    expect(findWorkByHead('Bava Kamma', 'talmud')?.slug).toBe('bava-kamma');
  });

  it('an amud is a side of a leaf: 68b is not on the 68a leaf', () => {
    const t = (page_number: number, ref_page: number, ref_section: string) =>
      ({ book_id: 'g', system: 'talmud', work_header: 'Gittin', page_number, ref_page, ref_section });
    const anchors = [t(96, 68, 'a'), t(98, 67, 'a'), t(97, 67, 'b')];
    const pag = () => 'pagination';
    const at = (page: number, section: string | null) => anchorsCarrying(anchors, { page, section }, pag).map((a) => a.page_number).sort();
    expect(at(68, 'a')).toEqual([96]);
    expect(at(68, 'b')).toEqual([]); // a Bekker page would carry it; a Talmud leaf does not
    expect(at(69, 'a')).toEqual([]);
    expect(at(67, null)).toEqual([97, 98]);
    expect(at(67, 'b')).toEqual([97]);
  });
});

describe('pickAmudWitness (duplicate scans, #745)', () => {
  // BSB's Basel Gittin scanned leaves twice: p86 = p96, p87 = p97. The scan
  // runs back to front, so p95 is 68b and p97 is 67b.
  const g = (page_number: number, ref_page: number, ref_section: string, basis = 'printed') =>
    ({ book_id: 'g', work_header: 'Gittin', page_number, ref_page, ref_section, basis });

  it('prefers the scan whose neighbours carry the adjacent amud over a lower-numbered rescan', () => {
    const neighbours = [g(95, 68, 'b', 'verso-of-printed-recto'), g(97, 67, 'b', 'verso-of-printed-recto'), g(85, 73, 'b'), g(87, 67, 'b')];
    const { chosen, duplicates } = pickAmudWitness([g(86, 68, 'a'), g(96, 68, 'a')], neighbours);
    expect(chosen.page_number).toBe(96);
    expect(duplicates.map((d) => d.page_number)).toEqual([86]);
  });

  it('prefers printed over verso-of-printed-recto, then the lower page', () => {
    expect(pickAmudWitness([g(40, 10, 'a', 'verso-of-printed-recto'), g(50, 10, 'a')], []).chosen.page_number).toBe(50);
    expect(pickAmudWitness([g(50, 10, 'a'), g(40, 10, 'a')], []).chosen.page_number).toBe(40);
  });
});
