import { describe, it, expect, beforeEach } from 'vitest';
import type { ObjectId } from 'mongodb';
import { screenEntries, screenDecision, importPermission, foldedTitleScore, FOLD_MATCH_MIN, SCREEN_MAX_AGE_DAYS, type HarvestEntry } from '@/lib/harvest-screen';
import type { HoldingsResult } from '@/lib/holdings-check';
import { buildEditionKey } from '@/lib/edition-key';
import { getTestDb, cleanDb } from '../setup';

// #1348. Titles, authors and years are the real pairs from the 2026-11-30 BSB core-subject
// harvest and the books they matched; the held records carry the Latin title with the
// English catalogue title as display_title, as our translated books do.

function held(id: string, doc: { title: string; display_title?: string; author: string; year: number }) {
  return { _id: id as unknown as ObjectId, id, visible: true, pages_count: 300, ...doc, edition_key: buildEditionKey(doc).key };
}

const LACINIO: HarvestEntry = { title: 'Pretiosa margarita novella de thesauro ac pretiosissimo philosophorum lapide', author: 'Lacinio, Giano', year: '1557', source_id: 'bsb-lacinio' };
const CAMERARIUS: HarvestEntry = { title: 'Symbolorum & emblematum ex re herbaria desumtorum centuria una', author: 'Camerarius, Joachim', year: '1661', source_id: 'bsb-camerarius-1661' };

describe('screenEntries', () => {
  beforeEach(async () => { await cleanDb(); });

  it('skips an edition we hold under its translated title, and imports one we do not hold', async () => {
    const db = getTestDb();
    await db.collection('books').insertOne(held('lacinio', {
      title: 'Pretiosa margarita novella de thesauro ac pretiosissimo philosophorum lapide',
      display_title: "The New Pearl of Great Price, on the Treasure and Most Precious Philosopher's Stone",
      author: 'Lacinio, Giano', year: 1557,
    }));
    const res = await screenEntries(db, [{ ...LACINIO }, { ...CAMERARIUS }]);
    expect(res.skip.map((e) => e.source_id)).toEqual(['bsb-lacinio']);
    expect(res.skip[0].holdings_screen?.match?.book_id).toBe('lacinio');
    expect(res.import.map((e) => e.source_id)).toEqual(['bsb-camerarius-1661']);
  });

  it('imports another year of a held work (another edition is another book)', async () => {
    const db = getTestDb();
    // Same title as the entry: the in-memory mongod has no Atlas $search, so checkHoldings'
    // near-title tier never runs here and the match must come from the edition-key tier.
    await db.collection('books').insertOne(held('camerarius-1654', {
      title: CAMERARIUS.title as string, author: 'Camerarius, Joachim', year: 1654,
    }));
    const res = await screenEntries(db, [{ ...CAMERARIUS }]);
    expect(res.import).toHaveLength(1);
    expect(res.import[0].holdings_screen?.match?.book_id).toBe('camerarius-1654');
  });

  it('collapses repeat scans of one edition inside the file, but keeps different volumes', async () => {
    const db = getTestDb();
    const res = await screenEntries(db, [
      { title: 'Astrologia Sacra: Hoc est, Orationes Et Qvaestiones Qvinqve', author: 'Tanner, Adam', year: '1615', source_id: 'a' },
      { title: 'Astrologia Sacra: Hoc est, Orationes Et Qvaestiones Qvinqve', author: 'Tanner, Adam', year: '1615', source_id: 'b' },
      { title: 'Opera omnia, vol. 1', author: 'Paracelsus', year: '1589', source_id: 'v1' },
      { title: 'Opera omnia, vol. 2', author: 'Paracelsus', year: '1589', source_id: 'v2' },
    ]);
    expect(res.skip.map((e) => [e.source_id, e.holdings_screen?.reason, e.holdings_screen?.repeat_of])).toEqual([['b', 'batch_repeat', 'a']]);
    expect(res.import.map((e) => e.source_id).sort()).toEqual(['a', 'v1', 'v2']);
  });

  // #1348 wave 2: the harvest named the dedicatee as author and spelled the title with v for u,
  // so neither checkHoldings tier matched the Gallica copy and the screen said import.
  const MUSURGIA: HarvestEntry = {
    title: 'Athanasii Kircheri Fvldensis E Soc. Iesv Presbyteri Mvsvrgia Vniversalis Sive Ars Magna Consoni Et Dissoni : In X. Libros Digesta',
    author: 'Gaspare Antonio Baroni di Cavalcabo', year: '1650', source_id: 'bsb10497370',
  };

  it('sends a held edition to review when the author is wrong and the spelling differs (author-blind folded title)', async () => {
    const db = getTestDb();
    await db.collection('books').insertOne(held('musurgia-gallica', { title: 'Musurgia universalis Tomus I', author: 'Athanasius Kircher', year: 1650 }));
    const res = await screenEntries(db, [{ ...MUSURGIA }]);
    expect(res.review.map((e) => [e.source_id, e.holdings_screen?.reason, e.holdings_screen?.match?.book_id]))
      .toEqual([['bsb10497370', 'folded_title_same_year', 'musurgia-gallica']]);
  });

  it('matches a held book that records its year only as `published`', async () => {
    const db = getTestDb();
    await db.collection('books').insertOne({ _id: 'm2' as unknown as ObjectId, id: 'm2', title: 'Musurgia universalis', author: 'Kircher', published: '1650', pages_count: 750 });
    const res = await screenEntries(db, [{ ...MUSURGIA }]);
    expect(res.review.map((e) => e.holdings_screen?.match?.book_id)).toEqual(['m2']);
  });

  it('still imports the same folded title in another year, and a generic title that only shares its opening words', async () => {
    const db = getTestDb();
    await db.collection('books').insertMany([
      held('musurgia-1662', { title: 'Musurgia universalis', author: 'Kircher, Athanasius', year: 1662 }),
      held('disp-1685', { title: 'Disputatio Inauguralis Iuridica, explicans Quasdam Leges', author: 'Lembke, Jacob', year: 1685 }),
    ]);
    const res = await screenEntries(db, [
      { ...MUSURGIA },
      { title: 'Disputatio Juridica Inauguralis, De Physiognomia', author: 'Schmalkalder', year: '1685', source_id: 'disp' },
    ]);
    expect(res.import.map((e) => e.source_id).sort()).toEqual(['bsb10497370', 'disp']);
  });
});

describe('foldedTitleScore', () => {
  it('folds u/v, i/j, accents and &amp;; scores the share of the shorter title carried', () => {
    expect(foldedTitleScore('Hieroglyphica Sev De Sacris Aegyptiorvm Aliarvmqve Gentivm Literis', 'Hieroglyphica, seu, De sacris Aegyptiorum aliarumque gentium literis')).toBe(1);
    expect(foldedTitleScore('Ars Memoriae, Sive Clara & perspicua Methodus', 'Ars Memoriae, Sive Clara &amp; perspicua Methodus')).toBe(1);
    expect(foldedTitleScore('Disputatio Juridica Inauguralis, De Physiognomia', 'Disputatio Iuridica Inauguralis, De Eo Quod Iustum Est')).toBeLessThan(FOLD_MATCH_MIN);
  });
});

describe('screenDecision', () => {
  const result = (reason: string, year: number | null): HoldingsResult => ({
    verdict: 'related_title', summary: '', limits: [],
    query: { fingerprints: [], edition_key: null, edition_key_quality: null },
    candidates: [{ book_id: 'h', url: 'https://sourcelibrary.org/book/h', reason, title: 'Sacred Astrology: That Is, Five Orations and Questions', year } as never],
  });
  const ASTROLOGIA: HarvestEntry = { title: 'Astrologia Sacra: Hoc est, Orationes Et Qvaestiones Qvinqve', author: 'Angermaier, Elisabeth', year: '1615' };

  it('sends a near title in the same year to review, and in another year to import', () => {
    expect(screenDecision(ASTROLOGIA, result('near_title', 1615)).decision).toBe('review');
    expect(screenDecision(ASTROLOGIA, result('near_title', 1616)).decision).toBe('import');
    expect(screenDecision(ASTROLOGIA, result('near_title', null)).decision).toBe('import');
  });

  it('never discards on metadata alone: probable matches are review, not skip', () => {
    for (const r of ['title_author_near_same_year', 'same_edition_volume_unknown', 'same_edition_year_unknown', 'same_work_same_year']) {
      expect(screenDecision(ASTROLOGIA, result(r, 1615)).decision).toBe('review');
    }
    expect(screenDecision(ASTROLOGIA, result('same_edition', 1615)).decision).toBe('skip');
    expect(screenDecision(ASTROLOGIA, result('other_edition', 1600)).decision).toBe('import');
  });
});

describe('importPermission (what the importer accepts)', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  const stamp = (decision: 'import' | 'review' | 'skip', daysAgo = 0) => ({
    holdings_screen: { decision, reason: 'no_match', verdict: null, match: null, rules_version: 1,
      screened_at: new Date(now.getTime() - daysAgo * 86_400_000).toISOString() },
  });

  it('refuses an unscreened entry unless the caller says why', () => {
    expect(importPermission({ title: 'x' }, { now }).ok).toBe(false);
    expect(importPermission({ title: 'x' }, { now, unscreenedReason: 'page_urls source, no title' }).ok).toBe(true);
  });

  it('imports `import`, imports `review` only when accepted, never `skip`', () => {
    expect(importPermission(stamp('import'), { now }).ok).toBe(true);
    expect(importPermission(stamp('review'), { now }).ok).toBe(false);
    expect(importPermission(stamp('review'), { now, acceptReview: true }).ok).toBe(true);
    expect(importPermission(stamp('skip'), { now, acceptReview: true }).ok).toBe(false);
  });

  it('refuses a stale screen', () => {
    expect(importPermission(stamp('import', SCREEN_MAX_AGE_DAYS - 1), { now }).ok).toBe(true);
    expect(importPermission(stamp('import', SCREEN_MAX_AGE_DAYS + 1), { now }).ok).toBe(false);
  });
});
