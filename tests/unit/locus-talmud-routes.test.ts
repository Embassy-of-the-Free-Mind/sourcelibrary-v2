/**
 * /api/locus and /talmud/[tractate]/[amud] on Talmud anchors (#745), against a
 * fake store holding the rows the extractor writes. Real leaves: the 1578 Bavli
 * (6ac5110f…) p219 = Megillah 18a printed, p220 = 18b, the unnumbered verso;
 * the Basel Gittin rescans (p86 = p96, p87 = p97, back to front).
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Doc = Record<string, unknown>;

function matches(doc: Doc, q: Doc): boolean {
  return Object.entries(q).every(([k, cond]) => {
    const v = doc[k];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      const c = cond as Record<string, unknown>;
      if ('$ne' in c && v === c.$ne) return false;
      if ('$gte' in c && !((v as number) >= (c.$gte as number))) return false;
      if ('$lte' in c && !((v as number) <= (c.$lte as number))) return false;
      return true;
    }
    return v === cond;
  });
}

function cursor(rows: Doc[]) {
  const c = { sort: () => c, limit: () => c, toArray: async () => rows };
  return c;
}

const BAVLI = '6ac5110f4ba7223afe053212';
const anchor = (book_id: string, work_header: string, page_number: number, ref_page: number, ref_section: string, basis = 'printed') => ({
  book_id, book_slug: book_id === BAVLI ? 'talmud-bavli' : null, system: 'talmud', work_header, work_header_alt: null,
  page_number, ref_page, ref_section, ref_label: `${work_header} ${ref_page}${ref_section}`, basis,
});

const anchors: Doc[] = [
  anchor(BAVLI, 'Megillah', 219, 18, 'a'),
  anchor(BAVLI, 'Megillah', 220, 18, 'b', 'verso-of-printed-recto'),
  anchor(BAVLI, 'Megillah', 221, 19, 'a'),
  anchor('gittin', 'Gittin', 96, 68, 'a'),
  anchor('gittin', 'Gittin', 95, 68, 'b', 'verso-of-printed-recto'),
  anchor('gittin', 'Gittin', 97, 67, 'b', 'verso-of-printed-recto'),
  anchor('gittin', 'Gittin', 86, 68, 'a'),
  anchor('gittin', 'Gittin', 87, 67, 'b', 'verso-of-printed-recto'),
  // A Bekker leaf at 18a: a bare "18a" must find this and never the Talmud.
  { book_id: 'bekker1', book_slug: null, system: 'bekker', work_header: 'ΚΑΤΗΓΟΡΙΑΙ', work_header_alt: null, page_number: 34, ref_page: 18, ref_section: null, ref_label: '18', basis: 'printed' },
];
const books: Doc[] = [
  { book_id: BAVLI, system: 'talmud', mechanism: 'pagination', label: 'Talmud Bavli (1578)', ref_min: 8, ref_max: 19, anchors_printed: 2, anchors_frame: 0, anchors_verso: 1, segments: [{ work_header: 'Megillah' }] },
  { book_id: 'gittin', system: 'talmud', mechanism: 'pagination', label: 'Basel Gittin', ref_min: 67, ref_max: 68, anchors_printed: 2, anchors_frame: 0, anchors_verso: 3, segments: [{ work_header: 'Gittin' }] },
  { book_id: 'bekker1', system: 'bekker', mechanism: 'pagination', label: 'Bekker I', ref_min: 1, ref_max: 789, anchors_printed: 1, anchors_frame: 0, segments: [] },
];
const fakeDb = {
  collection: (name: string) => ({
    find: (q: Doc) => cursor((name === 'locus_anchors' ? anchors : books).filter((d) => matches(d, q))),
  }),
};

vi.mock('@/lib/api-auth', () => ({ withApiAuth: (h: (r: NextRequest) => Promise<Response>) => h }));
vi.mock('@/lib/mongodb', () => ({ getReadDb: async () => fakeDb, getDb: async () => fakeDb }));

const { GET: locus } = await import('@/app/api/locus/route');
const { GET: talmud } = await import('@/app/talmud/[tractate]/[amud]/route');

const api = async (qs: string) => {
  const res = await (locus as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest(`https://sourcelibrary.org/api/locus?${qs}`));
  return { status: res.status, body: await res.json() };
};
const go = async (tractate: string, amud: string) =>
  talmud(new NextRequest(`https://sourcelibrary.org/talmud/${tractate}/${amud}`), { params: Promise.resolve({ tractate, amud }) });

describe('/api/locus, Talmud', () => {
  it('answers Megillah 18b with the verso, marked as such', async () => {
    const { body } = await api('ref=Megillah%2018b');
    expect(body.witnesses.map((w: Doc) => [w.page, w.basis, w.reference])).toEqual([[220, 'verso-of-printed-recto', 'Megillah 18b']]);
    expect(body.query.reference_label).toBe('Megillah 18b');
    expect(body.note).toMatch(/verso-of-printed-recto/);
  });

  it('a bare daf returns both sides', async () => {
    const { body } = await api('work=Megillah&ref=18');
    expect(body.witnesses.map((w: Doc) => w.page).sort()).toEqual([219, 220]);
  });

  it('returns one of two duplicate scans and lists the other', async () => {
    const { body } = await api('ref=Gittin%2068a');
    expect(body.witness_count).toBe(1);
    expect(body.witnesses[0].page).toBe(96);
    expect(body.witnesses[0].duplicate_scans.map((d: Doc) => d.page)).toEqual([86]);
  });

  it('does not answer a side it does not hold from the other side\'s leaf', async () => {
    const { body } = await api('ref=Megillah%2019b');
    expect(body.witness_count).toBe(0);
  });

  it('never searches the Talmud for a bare number, and refuses a daf without a tractate', async () => {
    const { body } = await api('ref=18a');
    expect(body.witnesses.every((w: Doc) => w.system !== 'talmud')).toBe(true);
    expect((await api('system=talmud&ref=18a')).status).toBe(400);
    expect((await api('ref=Gittin%2068c')).status).toBe(400);
  });
});

describe('/talmud/[tractate]/[amud]', () => {
  it('redirects to the leaf', async () => {
    const res = await go('Megillah', '18b');
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toMatch(/\/book\/talmud-bavli\/page-number\/220$/);
  });

  it('takes Sefaria-style names and a bare daf (side a first)', async () => {
    expect((await go('Gittin', '68a')).headers.get('location')).toMatch(/\/book\/gittin\/page-number\/96$/);
    expect((await go('megillah', '18')).headers.get('location')).toMatch(/page-number\/219$/);
  });

  it('says so, with a Sefaria link, when no leaf is held', async () => {
    const res = await go('Megillah', '20a');
    expect(res.status).toBe(404);
    expect(await res.text()).toMatch(/sefaria\.org\/Megillah\.20a/);
    expect((await go('Gitin_Rabbah', '2a')).status).toBe(404);
    expect((await go('Gittin', '68c')).status).toBe(400);
  });
});
