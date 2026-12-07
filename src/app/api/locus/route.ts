/**
 * GET /api/locus?ref=1094a8
 * GET /api/locus?work=Republic&ref=328b
 * GET /api/locus?system=bekker&ref=1447
 * GET /api/locus?ref=Gittin 68a          (Talmud: tractate, folio, side; #745)
 * GET /api/locus?work=Bava Metzia&ref=59
 *
 * Resolve a canonical reference — a Bekker number for Aristotle, a Stephanus
 * number for Plato — to every leaf in the library that carries it (#3661).
 *
 * ## Why this route exists
 *
 * A scan page is a property of one copy and shareable with nobody. Bekker and
 * Stephanus numbers were agreed centuries ago so that a citation survives
 * re-typesetting, and they are how the field actually addresses these texts. An
 * agent verifying attributed Aristotle quotes through MCP had to rebuild the
 * mapping by hand and then guess which leaf held 1094 (#3653 item 2).
 *
 * ## What it will and will not answer
 *
 * Every witness returned is a leaf on which the reference was **printed** (or, in
 * a root edition with a verified constant offset, a leaf bracketed exactly by two
 * printed neighbours — reported as `basis: "frame"`). There is no interpolation:
 * a reference we hold no anchor for returns no witness, and the response says
 * which editions were searched so "not found" can be told from "not covered".
 *
 * A Stephanus number without a work is genuinely ambiguous — it restarts in each
 * of the three 1578 volumes — so the response lists the candidate works rather
 * than picking one.
 *
 * A Talmud daf (`Gittin 68a`, Sefaria's tractate names) always needs its
 * tractate, since the folio restarts in every one; a bare number never searches
 * the Talmud. An amud is one side of a leaf, so only that side's leaf answers.
 * Where one book holds two scans of the same leaf, one is returned as the
 * witness and the other is listed under `duplicate_scans` (rule:
 * `pickAmudWitness`).
 */
import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { withApiAuth } from '@/lib/api-auth';
import { parseLocusQuery, anchorsCarrying, pickAmudWitness, type LocusSystem } from '@/lib/locus';
import { findWorkByName, findWorkByHead } from '@/lib/locus-works';

interface AnchorDoc {
  book_id: string;
  book_slug: string | null;
  system: LocusSystem;
  ref_page: number;
  ref_section: string | null;
  ref_label: string;
  page_number: number;
  basis: 'printed' | 'frame' | 'verso-of-printed-recto';
  work_header: string | null;
  work_header_alt: string | null;
}

const SYSTEMS: LocusSystem[] = ['bekker', 'stephanus', 'talmud'];

export const GET = withApiAuth(async (request: NextRequest) => {
  const { searchParams } = new URL(request.url);
  const refParam = (searchParams.get('ref') || searchParams.get('locus') || '').trim();
  const workParam = (searchParams.get('work') || '').trim();
  const systemParam = (searchParams.get('system') || '').trim().toLowerCase();

  if (!refParam) {
    return NextResponse.json(
      { error: 'ref is required, e.g. ?ref=1094a8 or ?work=Republic&ref=328b' },
      { status: 400 },
    );
  }

  const parsed = parseLocusQuery(workParam ? `${workParam} ${refParam}` : refParam);
  if (!parsed) {
    return NextResponse.json(
      { error: `could not read "${refParam}" as a canonical reference. Expected forms: 1094a8, 1094a, Rep. 328b, Bekker 1447a, Gittin 68a.` },
      { status: 400 },
    );
  }

  let system: LocusSystem | null =
    (SYSTEMS as string[]).includes(systemParam) ? (systemParam as LocusSystem) : parsed.system;

  const workName = workParam || parsed.work;
  const work = workName ? findWorkByName(workName, system) : null;
  if (workName && !work) {
    return NextResponse.json(
      {
        error: `unknown work "${workName}"`,
        hint: 'Omit work to search by reference alone, or use a name as printed in the edition. Bekker numbers are unique across Aristotle and need no work.',
      },
      { status: 404 },
    );
  }
  if (work) system = work.system;

  // A daf restarts in every tractate, so a Talmud reference without one names
  // nothing; and an amud is a or b.
  if (system === 'talmud' && !work) {
    return NextResponse.json(
      { error: 'a Talmud reference needs its tractate, e.g. "Gittin 68a" or work=Bava Metzia&ref=59b' },
      { status: 400 },
    );
  }
  if (system === 'talmud' && parsed.ref.section && !'ab'.includes(parsed.ref.section)) {
    return NextResponse.json(
      { error: `"${parsed.ref.section}" is not a side of a folio: a Talmud amud is a or b` },
      { status: 400 },
    );
  }
  // With no system named, search the systems a bare number can belong to. A
  // bare number is never a Talmud reference.
  const systemFilter = system ?? { $ne: 'talmud' };

  const db = await getReadDb();

  // Which editions could answer at all. Reported on every response so an empty
  // result can be read correctly: "we hold no anchor there" is a different fact
  // from "the reference does not exist", and only this list distinguishes them.
  const editions = await db
    .collection('locus_books')
    .find({ system: systemFilter }, {
      projection: {
        _id: 0, book_id: 1, book_slug: 1, title: 1, author: 1, year: 1, language: 1,
        system: 1, label: 1, mechanism: 1, ref_min: 1, ref_max: 1, segments: 1,
        anchors_printed: 1, anchors_frame: 1, anchors_verso: 1,
      },
    })
    .toArray();

  // A leaf is anchored by the reference printed at its HEAD, the first it
  // carries, and it runs on to the next leaf's head. Burnet's Republic p. 296 is
  // headed `519 e` and prints 520 a–c; p. 297 opens at `520 d`. Matching on the
  // canonical page alone sent `Rep. 520c` to p. 297 and `Rep. 328b` to p. 29
  // (`328 c`) instead of p. 28 (`327 c`) — the leaf after the one that prints
  // it (#8466 item 5). So fetch the neighbouring pages too and let
  // `anchorsCarrying` pick the leaf each reference falls on. Each witness still
  // carries its own printed `reference`, so the caller sees what was on the leaf.
  const query: Record<string, unknown> = {
    ref_page: { $gte: parsed.ref.page - 1, $lte: parsed.ref.page + 3 },
  };
  query.system = systemFilter;
  if (system === 'talmud' && work) query.work_header = work.label;

  const nearby = (await db
    .collection('locus_anchors')
    .find(query, { projection: { _id: 0 } })
    .sort({ system: 1, ref_sort: 1 })
    .limit(1000)
    .toArray()) as unknown as AnchorDoc[];
  const mechanismOf = new Map(editions.map((e) => [e.book_id as string, e.mechanism as string]));
  const carrying = new Set(anchorsCarrying(nearby, parsed.ref, (id) => mechanismOf.get(id)));
  let anchors = nearby.filter((a) => carrying.has(a));

  // Duplicate scans of one leaf in one book (Talmud): one witness, the rest
  // listed. Other editions stay separate witnesses.
  const duplicatesOf = new Map<AnchorDoc, AnchorDoc[]>();
  if (system === 'talmud') {
    const groups = new Map<string, AnchorDoc[]>();
    for (const a of anchors) {
      const g = `${a.book_id}\u0000${a.work_header}\u0000${a.ref_page}${a.ref_section ?? ''}`;
      groups.set(g, [...(groups.get(g) ?? []), a]);
    }
    anchors = [];
    for (const scans of groups.values()) {
      const { chosen, duplicates } = pickAmudWitness(scans, nearby);
      anchors.push(chosen);
      if (duplicates.length) duplicatesOf.set(chosen, duplicates);
    }
    anchors.sort((a, b) => a.book_id.localeCompare(b.book_id) || a.page_number - b.page_number);
  }

  const bookById = new Map(editions.map((e) => [e.book_id as string, e]));

  const allAtRef = anchors
    .map((a) => {
      const ed = bookById.get(a.book_id);
      const w = findWorkByHead(a.work_header, a.system);
      const alt = findWorkByHead(a.work_header_alt, a.system);
      return {
        work_alt: alt ? { slug: alt.slug, label: alt.label } : null,
        book_id: a.book_id,
        title: (ed?.title as string) ?? null,
        author: (ed?.author as string) ?? null,
        year: (ed?.year as number) ?? null,
        language: (ed?.language as string) ?? null,
        edition: (ed?.label as string) ?? null,
        system: a.system,
        reference: a.ref_label,
        /** The scan page — what `/page-number/N` and get_quote both key on. */
        page: a.page_number,
        basis: a.basis,
        work: w ? { slug: w.slug, label: w.label } : null,
        /** The running head printed on that leaf. The evidence for `work`. */
        running_head: a.work_header,
        url: `https://sourcelibrary.org/book/${a.book_slug || a.book_id}/page-number/${a.page_number}`,
        quote_api: `https://sourcelibrary.org/api/books/${a.book_id}/quote?page=${a.page_number}`,
        duplicate_scans: duplicatesOf.get(a)?.map((d) => ({
          page: d.page_number,
          basis: d.basis,
          url: `https://sourcelibrary.org/book/${d.book_slug || d.book_id}/page-number/${d.page_number}`,
        })),
      };
    });

  // The work filter, applied after each leaf's head is resolved: this is where a
  // Stephanus number is disambiguated between the three 1578 volumes.
  const witnesses = (work ? allAtRef.filter((w) => w.work?.slug === work.slug || w.work_alt?.slug === work.slug) : allAtRef)
    .map(({ work_alt, ...w }) => ({
      ...w,
      // Say so when the match came from the boundary candidate rather than the
      // head printed on the leaf. The caller can then check the leaf itself.
      attribution: work && w.work?.slug !== work.slug
        ? `boundary: this leaf is filed under ${w.work?.label ?? 'the previous work'}; ${work_alt?.label ?? 'the requested work'} begins on it or within two leaves`
        : 'running head',
    }));

  // A leaf whose head names a DIFFERENT work is worth reporting rather than
  // discarding, because at a work boundary the attribution is the weak link: a
  // work's opening leaves often carry the previous work's running head (the recto
  // names the work, the verso names only the author), so the first leaf or two of
  // a dialogue can sit under its predecessor. Saying "we hold this number, filed
  // under X" lets the caller judge; a bare empty result hides a leaf we have.
  const filteredOut = work
    ? allAtRef
        .filter((w) => w.work?.slug !== work.slug && w.work_alt?.slug !== work.slug)
        .map((w) => ({
          book_id: w.book_id,
          edition: w.edition,
          page: w.page,
          reference: w.reference,
          filed_under: w.work?.label ?? null,
          running_head: w.running_head,
          url: w.url,
        }))
    : [];

  const distinctWorks = [...new Map(witnesses.map((w) => [w.work?.slug ?? w.running_head, w])).keys()];
  const ambiguous = !work && system === 'stephanus' && distinctWorks.length > 1;
  const isTalmud = system === 'talmud';
  const systemsHit = [...new Set(witnesses.map((w) => w.system))];

  return NextResponse.json({
    query: {
      reference: parsed.ref,
      reference_label: `${isTalmud && work ? `${work.label} ` : ''}${parsed.ref.page}${parsed.ref.section ?? ''}${parsed.ref.line ? `.${parsed.ref.line}` : ''}`,
      system: system ?? 'either',
      work: work ? { slug: work.slug, label: work.label } : null,
    },
    witnesses,
    witness_count: witnesses.length,
    ambiguous_work: ambiguous || undefined,
    other_works_at_this_reference: filteredOut.length ? filteredOut : undefined,
    note: buildNote({
      system, work: !!work, count: witnesses.length, ambiguous,
      line: parsed.ref.line, sectionAsked: parsed.ref.section,
      sectionsFound: [...new Set(witnesses.map((w) => w.reference))],
      otherWorks: filteredOut.length,
      systemsHit,
      talmud: isTalmud,
      verso: witnesses.some((w) => w.basis === 'verso-of-printed-recto'),
      duplicates: duplicatesOf.size > 0,
    }),
    // Only the editions that could answer at this reference, so an empty result
    // is readable: if this list is empty the number is outside everything we
    // hold, and if it is not, we hold the range and not the leaf.
    editions_searched: editions
      // A Talmud edition's daf range spans tractates, so for the Talmud the
      // range says little; list the editions holding the asked tractate.
      .filter((e) => isTalmud
        ? (e.segments as Array<{ work_header: string }> | undefined)?.some((s) => s.work_header === work?.label)
        : (e.ref_min as number) <= parsed.ref.page && parsed.ref.page <= (e.ref_max as number))
      .map((e) => ({
        book_id: e.book_id, edition: e.label, system: e.system, language: e.language,
        mechanism: e.mechanism, covers: [e.ref_min, e.ref_max],
        anchors: (e.anchors_printed as number) + (e.anchors_frame as number) + ((e.anchors_verso as number) || 0),
      })),
    editions_registered: editions.length,
  });
}, { route: 'locus' });

function buildNote(o: {
  system: LocusSystem | null;
  work: boolean;
  count: number;
  ambiguous: boolean;
  line: number | null;
  sectionAsked: string | null;
  sectionsFound: string[];
  otherWorks: number;
  systemsHit: LocusSystem[];
  talmud: boolean;
  verso: boolean;
  duplicates: boolean;
}): string {
  const parts: string[] = [];
  if (o.systemsHit.length > 1) {
    // The same number is a Bekker page of Aristotle AND a Stephanus page of
    // Plato. Both sets of leaves are real; taking one for the other would
    // misattribute a quotation to a different author entirely.
    parts.push(
      'This number exists in BOTH systems, so the witnesses below span Aristotle (bekker) and Plato (stephanus). Read the system field on each, and pass system= or work= to narrow.',
    );
  }
  if (!o.count) {
    parts.push(
      'No witness holds an anchor at this reference. That means this library has no leaf on which the number is printed, not that the reference is invalid. editions_searched lists what was consulted and the reference range each covers.',
    );
  }
  if (o.otherWorks) {
    parts.push(
      `${o.otherWorks} leaf/leaves carry this number under a different work; see other_works_at_this_reference. At a work boundary the running head can lag by a leaf, so if the reference is near the start of the work you asked for, one of those is probably it.`,
    );
  }
  if (o.sectionAsked && !o.talmud && o.sectionsFound.some((r) => !r.endsWith(o.sectionAsked as string))) {
    parts.push(
      `You asked for ${o.sectionAsked} and the anchors on these leaves read ${o.sectionsFound.join(', ')}. A leaf is anchored by the reference printed at its head, the first it carries, and runs on to the next leaf's head, so a leaf anchored at an earlier section is the one your reference falls on. Read the section off it.`,
    );
  }
  if (o.ambiguous) {
    parts.push(
      'Stephanus numbers restart in each of the three 1578 volumes, so this number occurs in more than one dialogue. Pass work= to disambiguate; the running_head on each witness is the evidence for the work shown.',
    );
  }
  if (o.line) {
    parts.push(
      'Line numbers are not resolved: anchors are page- and column-level, so the witness is the right leaf and the line must be found by reading it. Use get_quote on the page.',
    );
  }
  if (o.count && o.talmud) {
    parts.push(
      'A Talmud amud is one side of a leaf: each witness is the leaf showing that side. basis "printed" means the folio is printed on it; basis "verso-of-printed-recto" means the leaf is the unnumbered back of a recto on which the folio is printed (side b). Nothing is interpolated from page position.',
    );
    if (o.duplicates) {
      parts.push(
        'One book holds two scans of the same leaf; one is the witness, the others are under duplicate_scans. Rule: printed before verso-of-printed-recto, then the scan more of whose neighbouring pages carry the adjacent amud, then the lower page.',
      );
    }
  } else if (o.count) {
    parts.push(
      'Every witness is a leaf on which this reference was printed, except where basis is "frame": those sit between two printed neighbours under a verified constant offset. Nothing is interpolated.',
    );
  }
  return parts.join(' ');
}
