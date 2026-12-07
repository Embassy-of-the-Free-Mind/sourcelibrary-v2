/**
 * GET /talmud/Gittin/68a — a citable Talmud URL (#745).
 *
 * The path mirrors Sefaria's (`sefaria.org/Gittin.68a`), with the same
 * tractate names, so a reader who has a citation can type it. It 307s to the
 * leaf that shows that amud, through /book/[id]/page-number/[n]. A bare daf
 * (`/talmud/Gittin/68`) lands on side a when we hold it, else b.
 *
 * Same discipline as /api/locus and `.claude/docs/invariants/canonical-loci.md`:
 * a witness is a leaf on which the folio is printed, or the unnumbered back of
 * such a recto (`verso-of-printed-recto`). Nothing is interpolated. Where we
 * hold no such leaf the answer is a plain 404 that says so and points at
 * Sefaria, never a guess at a nearby page.
 *
 * Choice between witnesses, stated: printed before verso; then the edition
 * listed first in src/lib/locus-editions.ts; within one book, duplicate scans
 * are resolved by `pickAmudWitness`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { parseLocusQuery, pickAmudWitness } from '@/lib/locus';
import { findWorkByName } from '@/lib/locus-works';
import { LOCUS_EDITIONS } from '@/lib/locus-editions';
import { publicUrl } from '@/lib/public-origin';

interface AnchorDoc {
  book_id: string;
  book_slug: string | null;
  work_header: string | null;
  ref_page: number;
  ref_section: string | null;
  page_number: number;
  basis: string;
}

const BASIS_RANK: Record<string, number> = { printed: 0, 'verso-of-printed-recto': 1 };

function notHeld(message: string, status = 404) {
  return new NextResponse(`${message}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ tractate: string; amud: string }> },
) {
  const { tractate: rawTractate, amud: rawAmud } = await params;
  const tractateName = decodeURIComponent(rawTractate).replace(/[_-]+/g, ' ').trim();
  const amud = decodeURIComponent(rawAmud).trim();

  const work = findWorkByName(tractateName, 'talmud');
  if (!work) return notHeld(`"${tractateName}" is not a tractate of the Babylonian Talmud as Sefaria names them (Berakhot, Bava Metzia, Gittin ...).`);

  const parsed = parseLocusQuery(amud);
  if (!parsed || parsed.work || parsed.ref.line !== null || (parsed.ref.section && !'ab'.includes(parsed.ref.section))) {
    return notHeld(`"${amud}" is not a folio and side. Write it as 68a, 68b, or 68 for the folio.`, 400);
  }
  const { page: daf, section: side } = parsed.ref;
  const sefaria = `https://www.sefaria.org/${work.label.replace(/ /g, '_')}.${daf}${side ?? 'a'}`;

  const db = await getReadDb();
  const nearby = (await db
    .collection('locus_anchors')
    .find(
      { system: 'talmud', work_header: work.label, ref_page: { $gte: daf - 1, $lte: daf + 1 } },
      { projection: { _id: 0, book_id: 1, book_slug: 1, work_header: 1, ref_page: 1, ref_section: 1, page_number: 1, basis: 1 } },
    )
    .limit(500)
    .toArray()) as unknown as AnchorDoc[];

  const sides = side ? [side] : ['a', 'b'];
  for (const s of sides) {
    const hits = nearby.filter((a) => a.ref_page === daf && a.ref_section === s);
    if (!hits.length) continue;
    const order = new Map(LOCUS_EDITIONS.map((e, i) => [e.book_id, i]));
    const byBook = new Map<string, AnchorDoc[]>();
    for (const h of hits) byBook.set(h.book_id, [...(byBook.get(h.book_id) ?? []), h]);
    const perBook = [...byBook.values()].map((scans) => pickAmudWitness(scans, nearby).chosen);
    perBook.sort(
      (x, y) =>
        (BASIS_RANK[x.basis] ?? 9) - (BASIS_RANK[y.basis] ?? 9) ||
        (order.get(x.book_id) ?? 99) - (order.get(y.book_id) ?? 99),
    );
    const w = perBook[0];
    return NextResponse.redirect(
      publicUrl(`/book/${w.book_slug || w.book_id}/page-number/${w.page_number}`, request),
      307,
    );
  }

  return notHeld(
    `Source Library holds no leaf on which ${work.label} ${daf}${side ?? ''} is printed yet. ` +
      `Talmud loci are published only for leaves read off the page, never guessed from page position.\n` +
      `Read it on Sefaria: ${sefaria}\n` +
      `What we hold: https://sourcelibrary.org/api/locus?ref=${encodeURIComponent(`${work.label} ${daf}${side ?? ''}`)}`,
  );
}
