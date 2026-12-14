import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * What a new DOI deposit says about itself (v3#2181).
 *
 * The first 189 records listed language models as authors (184 of them), named some
 * of them twice (44), and fell back to CC BY 4.0 on a licence they did not know. The
 * books below are copied from production records read on 2026-12-11. Nothing here
 * reaches Zenodo: `fetch` is replaced and the tests assert it was never called.
 */

const findOne = vi.fn();
const pages = vi.fn();
const withheldRows = vi.fn((): unknown[] => []);
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: (name: string) => ({
      findOne: async () => (name === 'authors' ? { _id: 'paracelsus', variants: ['Paracelsus'] } : findOne()),
      find: (filter?: Record<string, unknown>) => ({
        sort: () => ({ toArray: async () => pages() }),
        toArray: async () => (filter && 'translation_withheld.reason' in filter ? withheldRows() : []),
      }),
      updateOne: async () => { throw new Error('a refused mint must not write'); },
    }),
  }),
}));
vi.mock('@/lib/auth-helpers', () => ({ withAuth: (handler: unknown) => handler }));
vi.mock('@/lib/tenant-context', () => ({ resolveTenantId: async () => 'tenant-1' }));
const generateEditionEpub = vi.fn();
vi.mock('@/lib/edition-epub', async (original) => ({
  ...(await original<typeof import('@/lib/edition-epub')>()),
  generateEditionEpub: (...args: unknown[]) => generateEditionEpub(...args),
}));

const mintDoiSpy = vi.fn();
vi.mock('@/lib/zenodo', async (original) => {
  const real = await original<typeof import('@/lib/zenodo')>();
  return { ...real, mintDoi: (...args: Parameters<typeof real.mintDoi>) => { mintDoiSpy(...args); return real.mintDoi(...args); } };
});

import { POST as mintGlobal } from '@/app/api/books/[id]/editions/mint-doi/route';
import { POST as mintTenant } from '@/app/api/[tenant]/books/[id]/editions/mint-doi/route';
import { pageModels } from '@/lib/deposit-facts';
import { authorStatement, namesToLookUp, type AuthorRecords } from '@/lib/deposit-people';
import { editionWords, sourceFacts } from '@/lib/edition-epub';
import { pageSourceLanguages } from '@/lib/edition-front-matter';
import { missingFrontMatter, textFileHeader } from '@/lib/mint-deposit';
import type { Book, Page, TranslationEdition } from '@/lib/types';
import { mintDoi } from '@/lib/zenodo';
import { buildMetadata as build, depositAgents, depositTitle, editionModels, zenodoLicence, type DepositFile } from '@/lib/zenodo-metadata';

const PARACELSUS = {
  id: '69bd9d546120d54bd0375241',
  slug: 'erster-zehender-theil-der-bucher-und-schrifften-des-edlen-huser',
  title: 'Erster [- zehender] Theil der Bücher und Schrifften des edlen, hochgelehrten und bewehrten philosophi und medici Philippi Theophrasti Bombast von Hohenheim ...',
  display_title: 'Books and Writings of Philippus Theophrastus Bombast von Hohenheim, Parts 1–10',
  author: 'Paracelsus',
  published: '1589',
  publisher: 'durch Conrad Waldkirch',
  language: 'German',
  categories: ['paracelsian', 'medicine'],
  image_source: {
    source_url: 'https://www.e-rara.ch/doi/10.3931/e-rara-7694',
    iiif_manifest: 'https://www.e-rara.ch/i3f/v21/2040154/manifest',
    contributing_library: 'Stiftung der Werke von C.G. Jung (Zürich)',
  },
} as unknown as Book;

const EDITION = {
  id: '7e45c8c4-9bb9-4ec7-8fcc-e1390e1b0246',
  book_id: PARACELSUS.id,
  version: '1.1.0',
  status: 'draft',
  published_at: new Date('2026-11-02T10:00:00Z'),
  page_ids: ['p1'],
  page_count: 4153,
  content_hash: 'bbec5825',
  contributors: [
    { name: 'Google Gemini', role: 'translator', type: 'ai', model: 'gemini-3.1-flash-lite-preview' },
    { name: 'Google Gemini', role: 'translator', type: 'ai', model: 'gemini-3.1-flash-lite' },
  ],
  citation: { title: 'English Translation of Erster [- zehender] Theil …', original_title: '', original_author: 'Paracelsus', original_language: 'German', target_language: 'en' },
  license: 'CC-BY-NC-SA-4.0',
  front_matter: { introduction: 'Who he was.', methodology: 'How it was done.' },
} as unknown as TranslationEdition;

const FILES = [{ filename: 'huser-scholarly-v1.1.0.epub' }, { filename: 'x-translation-v1.1.0.txt' }];
const buildMetadata = (b: Book, e: TranslationEdition, { files }: { files: DepositFile[] }) =>
  build(b, e, { files, models: editionModels(e) });
const book = (over: Record<string, unknown>) => ({ ...PARACELSUS, ...over }) as unknown as Book;
const edition = (over: Record<string, unknown>) => ({ ...EDITION, ...over }) as unknown as TranslationEdition;
const names = (agents: { person_or_org: { name: string } }[]) => agents.map(a => a.person_or_org.name);
const authored = (author: string | null, headings?: string[]) => {
  const { creators, contributors } = depositAgents(book({ author }), EDITION, { headings });
  return { creators: names(creators), contributors: names(contributors).filter(n => n !== 'Source Library') };
};

const fetchMock = vi.fn(async () => { throw new Error('a test reached for the network'); });
beforeEach(() => { vi.stubGlobal('fetch', fetchMock); vi.stubEnv('ZENODO_ACCESS_TOKEN', 'not-a-token'); });
afterEach(() => { expect(fetchMock).not.toHaveBeenCalled(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('who made it', () => {
  it('names the author alone as creator, and Source Library plainly as a contributor', () => {
    const m = buildMetadata(PARACELSUS, EDITION, { files: FILES });
    expect(m.creators).toEqual([{ person_or_org: { name: 'Paracelsus', type: 'personal', family_name: 'Paracelsus' } }]);
    expect(m.contributors).toEqual([{ person_or_org: { name: 'Source Library', type: 'organizational' }, role: { id: 'other' } }]);
    expect(m.publisher).toBe('Source Library');
  });

  it('keeps models out of both lists, and names each once in the description', () => {
    const m = buildMetadata(PARACELSUS, EDITION, { files: FILES });
    expect(JSON.stringify([m.creators, m.contributors])).not.toMatch(/gemini|\(AI\)|\(Translator\)/i);
    expect(m.description).toContain('with language models (for the English text: gemini-3.1-flash-lite-preview, gemini-3.1-flash-lite).');
  });

  it('never names anybody twice, in either list or across them', () => {
    const helped = edition({ contributors: [
      ...EDITION.contributors,
      { name: 'Source Library', role: 'editor', type: 'ai' },
      { name: 'Embassy of the Free Mind', role: 'editor', type: 'org' },
      { name: 'Embassy of the Free Mind', role: 'reviewer', type: 'org' },
    ] });
    const { creators, contributors } = depositAgents(book({ author: 'Fludd, Robert; Robert Fludd' }), helped);
    expect(names(creators)).toEqual(['Fludd, Robert']);
    expect(names(contributors)).toEqual(['Source Library', 'Embassy of the Free Mind']);
  });

  it('reads the catalogue’s author strings as people', () => {
    expect(authored('Heinrich Kramer & Jacob Sprenger').creators).toEqual(['Heinrich Kramer', 'Jacob Sprenger']);
    expect(authored('Hermes Trismegistus; Ficino, Marsilio (translator)')).toEqual({ creators: ['Hermes Trismegistus'], contributors: ['Ficino, Marsilio'] });
    expect(authored('[Zwack, Franz Xaver von]').creators).toEqual(['Zwack, Franz Xaver von']);
    expect(authored('Pico della Mirandola, Giovanni (1463-1494)').creators).toEqual(['Pico della Mirandola, Giovanni']);
    expect(authored('Giovanni Boccaccio (German trans.)')).toEqual({ creators: ['Giovanni Boccaccio'], contributors: [] });
    expect(authored('Morienus Romanus, pseudo-Avicenna, pseudo-Rhazes, Geber, et al.').creators)
      .toEqual(['Morienus Romanus', 'pseudo-Avicenna', 'pseudo-Rhazes', 'Geber']);
  });

  it('gives the editor the place only when no author is named, and says Anonymous when nobody is', () => {
    expect(authored('Petermann (ed.)').creators).toEqual(['Petermann']);
    expect(authored('Unknown').creators).toEqual(['Anonymous']);
    expect(authored(null).creators).toEqual(['Anonymous']);
    expect(authored('Various').creators).toEqual(['Various authors']);
  });

  it('turns a name round only where a record shows the surname', () => {
    expect(authored('Andreas Libavius', ['Libauius, Andreas', 'Libavius, Andreas']).creators).toEqual(['Libavius, Andreas']);
    expect(authored('Hildegard of Bingen', ['Hildegard, Saint, 1098-1179']).creators).toEqual(['Hildegard of Bingen']);
  });
});

describe('author names as catalogues write them', () => {
  const by = (author: string, records?: AuthorRecords) => authorStatement(author, records).byline;
  const filed = (author: string, records?: AuthorRecords) => authorStatement(author, records).creators.map(a => a.person_or_org);

  it.each([
    ['Paracelsus, 1493-1541', { name: 'Paracelsus', type: 'personal', family_name: 'Paracelsus' }],
    ['Thomas Aquinas, c. 1225-1274', { name: 'Thomas Aquinas', type: 'personal', family_name: 'Thomas Aquinas' }],
    ['Porta, Giambattista della, 1535?-1615', { name: 'Porta, Giambattista della', type: 'personal', family_name: 'Porta', given_name: 'Giambattista della' }],
    ['Croll, Oswald, ca. 1560-1609', { name: 'Croll, Oswald', type: 'personal', family_name: 'Croll', given_name: 'Oswald' }],
    ['Barrett, Francis, active 1780-1814', { name: 'Barrett, Francis', type: 'personal', family_name: 'Barrett', given_name: 'Francis' }],
    ['Brouaut, Jean, -1603', { name: 'Brouaut, Jean', type: 'personal', family_name: 'Brouaut', given_name: 'Jean' }],
    ['Lambsprinck, active 16th century', { name: 'Lambsprinck', type: 'personal', family_name: 'Lambsprinck' }],
  ])('keeps the dates of %s out of the name', (author, agent) => {
    expect(filed(author)).toEqual([agent]);
    expect(by(author)).not.toMatch(/\d/);
  });

  it('reads a bare comma as two people only where our records know both', () => {
    const known = { 'Karl Marx': 'karl-marx', 'Friedrich Engels': 'friedrich-engels' };
    expect(namesToLookUp('Karl Marx, Friedrich Engels')).toEqual(['Karl Marx', 'Friedrich Engels']);
    expect(by('Karl Marx, Friedrich Engels', { known })).toBe(' by Karl Marx and Friedrich Engels');
    expect(filed('Karl Marx, Friedrich Engels', { known })).toHaveLength(2);

    const agrippa = 'Agrippa von Nettesheim, Heinrich Cornelius';
    expect(filed(agrippa)).toHaveLength(1);
    expect(by(agrippa)).toBe(' by Heinrich Cornelius Agrippa von Nettesheim');
    // One half known, or both halves the same person: still one name.
    expect(filed(agrippa, { known: { 'Agrippa von Nettesheim': 'agrippa' } })).toHaveLength(1);
    expect(filed(agrippa, { known: { 'Agrippa von Nettesheim': 'agrippa', 'Heinrich Cornelius': 'agrippa' } })).toHaveLength(1);
    expect(namesToLookUp('Weigel, Valentin')).toEqual([]);
  });

  it.each([
    ['Weigel, Valentin', ' by Valentin Weigel'],
    ['[Besold, Christoph]', ' by Christoph Besold'],
    ['Geber; Hermes; Morienus', ' by Geber, Hermes and Morienus'],
    ['Morienus Romanus, pseudo-Avicenna, Geber, et al.', ' by Morienus Romanus, pseudo-Avicenna, Geber and others'],
    ['Herman the Recluse (attr.)', ', attributed to Herman the Recluse'],
    ['Moses de León (attributed)', ', attributed to Moses de León'],
    ['Attributed to Francesco Zavattari (formerly to Bonifacio Bembo)', ', attributed to Francesco Zavattari'],
    ['Roger Bacon?', ', attributed to Roger Bacon'],
    ['Pseudo-Agrippa (Heinrich Cornelius Agrippa, attributed)', ' by Pseudo-Agrippa'],
    ['Pico della Mirandola, Giovanni (1463?-1494)', ' by Giovanni Pico della Mirandola'],
    ['Petermann (ed.)', ', edited by Petermann'],
    ['Hermes Trismegistus; Ficino, Marsilio (translator)', ' by Hermes Trismegistus (translator: Marsilio Ficino)'],
    ['Zhang, Jiebin, 1563-1640; 張介賓, 1563-1640', ' by Jiebin Zhang'],
    ['Moṭoṭ, Shemuʼel ibn, sec. XIV', ' by Shemuʼel ibn Moṭoṭ'],
    ['Karl &lt;VI., Heiliges Römisches Reich, Kaiser&gt;', ' by Karl VI'],
    ['Parsons, James; Huth, Georg Leonhart   [Übers.]; Folkes, Martin  [Adressat]', ' by James Parsons (translator: Georg Leonhart Huth)'],
    ['Innocent III, Pope', ' by Innocent III, Pope'],
    ['Various (Sendivogius, Philalethes, etc.)', ' by various authors'],
    ['Unknown', ''], ['Anonymous', ''], ['[s.n.]', ''], ['', ''],
  ])('%j reads "<title>%s"', (author, byline) => {
    expect(by(author)).toBe(byline);
  });

  it('does not turn a byname round where our record writes it straight', () => {
    expect(by('Hermes, Trismegistus', { headings: ['Hermes, Trismegistus', 'Hermes Trismegistus'] })).toBe(' by Hermes Trismegistus');
    expect(by('Weigel, Valentin', { headings: ['Weigel, Valentin', 'Valentin Weigel'] })).toBe(' by Valentin Weigel');
  });

  it('is what the description prints', () => {
    const says = (author: string) => buildMetadata(book({ author, title: 'Azoth' }), EDITION, { files: FILES }).description;
    expect(says('Weigel, Valentin')).toContain('of <em>Azoth</em> by Valentin Weigel. This record');
    expect(says('Unknown')).toContain('of <em>Azoth</em>. This record');
  });
});

describe('who else worked on it', () => {
  const contributors = (...rows: Record<string, unknown>[]) =>
    names(depositAgents(PARACELSUS, edition({ contributors: rows })).contributors);
  it('names us once, however we were stored', () => {
    expect(contributors({ name: 'Source Library (Translator)', role: 'translator', type: 'org' }, { name: 'Source Library', role: 'editor', type: 'human' }))
      .toEqual(['Source Library']);
  });
  it('keeps a model out by its name or its model field, whatever its type', () => {
    expect(contributors(
      { name: 'Google Gemini', role: 'translator', type: 'org' },
      { name: 'Claude Opus 5.5', role: 'translator', type: 'human' },
      { name: 'Translation engine', role: 'translator', type: 'org', model: 'gemini-3-flash-preview' },
      { name: 'manual', role: 'translator', type: 'human' },
    )).toEqual(['Source Library']);
  });
  it('keeps the people and partners, a Claude among them', () => {
    expect(contributors(
      { name: 'Ancient Wisdom Trust', role: 'editor', type: 'human' },
      { name: 'Embassy of the Free Mind', role: 'editor', type: 'org' },
      { name: 'Claude Lecouteux', role: 'reviewer', type: 'human' },
    )).toEqual(['Source Library', 'Ancient Wisdom Trust', 'Embassy of the Free Mind', 'Claude Lecouteux']);
  });
});

describe('the models named are those of the pages deposited', () => {
  const page = (translation: string | null, ocr: string, data = 'text') =>
    ({ translation: { data, model: translation }, ocr: { data: 'x', model: ocr } }) as unknown as Page;
  const read = [page('gemini-3.1-flash-lite', 'ocr-1'), page('gemini-3.8-flash-low', 'ocr-1'), page('gemini-3.1-flash-lite', 'ocr-2'),
    page('human', 'ocr-2'), page('manual', 'ocr-2'), page('etcsl-corpus', 'ocr-2'), page(null, 'ocr-2'), page('never-deposited', 'ocr-3', '')];
  it('each once, without hand work, and the transcribing model where the book is in English', () => {
    expect(pageModels({ language: 'German' }, read)).toEqual(['gemini-3.1-flash-lite', 'gemini-3.8-flash-low']);
    expect(pageModels({ language: 'English' }, read)).toEqual(['gemini-3.1-flash-lite', 'ocr-1', 'gemini-3.8-flash-low', 'ocr-2']);
  });
  it('not the list the edition was made with', () => {
    const { description } = build(PARACELSUS, EDITION, { files: FILES, models: ['gemini-3.8-flash-low'] });
    expect(description).toContain('(for the English text: gemini-3.8-flash-low)');
    expect(description).not.toContain('gemini-3.1');
  });
});

describe('title and description', () => {
  it('carries the title our citation prints, marked as our translation, with the title page’s own beside it', () => {
    const m = buildMetadata(PARACELSUS, EDITION, { files: FILES });
    expect(m.title).toBe('Books and Writings of Philippus Theophrastus Bombast von Hohenheim, Parts 1–10 [English translation by Source Library]');
    expect(m.additional_titles).toEqual([{ title: PARACELSUS.title, type: { id: 'alternative-title' }, lang: { id: 'deu' } }]);
    expect(m.description).toContain('English translation by Source Library of <em>Erster [- zehender] Theil');
  });

  // Zenodo's "Cite as" and reference managers print creators and title only (v3#2273): with
  // the author as the only creator, the title is the one place a citation can say whose English it is.
  it('says in the title that the English is ours, where a citation tool prints it; our own edition title stays bare', () => {
    const copernicus = book({ title: 'De revolutionibus orbium coelestium', display_title: 'On the Revolutions of the Heavenly Spheres', author: 'Nicolaus Copernicus', language: 'Latin' });
    const m = buildMetadata(copernicus, EDITION, { files: FILES });
    expect(m.title).toBe('On the Revolutions of the Heavenly Spheres [English translation by Source Library]');
    expect(m.creators.map(c => c.person_or_org.name)).toEqual(['Nicolaus Copernicus']);
    expect(m.additional_titles?.[0].title).toBe('De revolutionibus orbium coelestium');
    // The edition row and the text file keep the bare title: our citation says "trans. Source Library" in its own place.
    expect(depositTitle(copernicus)).toBe('On the Revolutions of the Heavenly Spheres');
    expect(textFileHeader(copernicus, EDITION).split('\n')[0]).toBe('On the Revolutions of the Heavenly Spheres');
  });

  it('marks a book printed in English as our transcription, with no additional title repeating its own', () => {
    const english = book({ title: 'Aula Lucis, or The House of Light', display_title: undefined, author: 'Thomas Vaughan', language: 'English' });
    const m = buildMetadata(english, EDITION, { files: FILES });
    expect(m.title).toBe('Aula Lucis, or The House of Light [Transcription by Source Library]');
    expect(m.additional_titles).toBeUndefined();
  });

  it('is three paragraphs: what it is, the printing and copy, how it was made', () => {
    const { description } = buildMetadata(PARACELSUS, EDITION, { files: FILES });
    const paragraphs = description.split('\n');
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[1]).toContain('Translated from the edition Conrad Waldkirch, 1589, in German.');
    expect(paragraphs[1]).toContain('Copy scanned: ');
    expect(description).not.toContain('4153');
    expect(paragraphs[2]).toContain(`href="https://sourcelibrary.org/book/${PARACELSUS.slug}"`);
    expect(description).not.toMatch(/hash|bbec5825|github/i);
  });

  it('names the printing only as far as the record does', () => {
    const from = (over: Record<string, unknown>) =>
      buildMetadata(book({ publisher: undefined, ...over }), EDITION, { files: FILES }).description.match(/Translated from (.*?), in /)?.[1];
    expect(from({ published: '1325' })).toBe('a source dated 1325');
    expect(from({ published: '1634', format: 'Manuscript' })).toBe('the manuscript of 1634');
    expect(from({ published: '1629', place_published: 'Frankfurt', publisher: '[s.n.]' })).toBe('the edition Frankfurt, 1629');
    expect(from({ published: '1883', place_published: 'London', publisher: 'London, Low' })).toBe('the edition London, Low, 1883');
    expect(from({ published: '1593', place_published: 'Basel', publisher: 'Marne, Claude de| Aubry, Jean' })).toBe('the edition Basel: Marne, Claude de and Aubry, Jean, 1593');
  });

  it('keeps a correction to an earlier version as a note, without our issue links', () => {
    const corrected = edition({ changelog: 'Page numbers cited from 1.0.0 should be read as page N-3. See https://github.com/x/y/issues/7949.' });
    const m = buildMetadata(PARACELSUS, corrected, { files: FILES });
    expect(m.additional_descriptions).toEqual([{
      description: '<p>Changes in version 1.1.0: Page numbers cited from 1.0.0 should be read as page N-3.</p>',
      type: { id: 'notes' },
    }]);
    expect(m.description).not.toContain('N-3');
    expect(buildMetadata(PARACELSUS, EDITION, { files: FILES })).not.toHaveProperty('additional_descriptions');
  });

  it('names exactly the files attached', () => {
    const says = (files: { filename: string }[], e = EDITION) => buildMetadata(PARACELSUS, e, { files }).description;
    expect(says(FILES)).toContain('This record holds an EPUB of the English text, with an introduction and a note on method; and the English text as plain text, page by page.');
    expect(says([{ filename: 'a.txt' }])).toContain('This record holds the English text as plain text, page by page.');
    expect(says([{ filename: 'a.txt' }])).not.toMatch(/EPUB|PDF|introduction/);
    expect(says([{ filename: 'a.pdf' }])).not.toMatch(/EPUB|plain text/);
    expect(says([{ filename: 'a.epub' }], edition({ front_matter: undefined }))).not.toMatch(/introduction|note on method/);
    expect(says(FILES)).not.toMatch(/facsimile|glossary|index/i);
  });

  it('refuses no files, and a file it has no words for', () => {
    expect(() => buildMetadata(PARACELSUS, EDITION, { files: [] })).toThrow(/at least one file/);
    expect(() => buildMetadata(PARACELSUS, EDITION, { files: [{ filename: 'a.mobi' }] })).toThrow(/\.mobi/);
  });

  it('does not claim to have translated a book printed in English', () => {
    const m = buildMetadata(book({ language: 'English' }), EDITION, { files: FILES });
    expect(m.description).not.toMatch(/translat/i);
    expect(m.languages).toEqual([{ id: 'eng' }]);
  });

  it('escapes catalogue text', () => {
    expect(buildMetadata(book({ publisher: 'Keil & <Sons>' }), EDITION, { files: FILES }).description).toContain('Keil &amp; &lt;Sons&gt;');
  });
});

describe('licence', () => {
  it('is the edition’s own', () => {
    expect(buildMetadata(PARACELSUS, EDITION, { files: FILES }).rights).toEqual([{ id: 'cc-by-nc-sa-4.0' }]);
    expect(zenodoLicence('CC-BY-SA-4.0')).toBe('cc-by-sa-4.0');
  });
  it.each(['CC-BY', 'cc-by-4.0', '', undefined, 'constructor'])('refuses %j', (license) => {
    expect(() => buildMetadata(PARACELSUS, edition({ license }), { files: FILES })).toThrow(/Unknown edition licence/);
  });
});

describe('a mint that cannot be right stops before Zenodo', () => {
  it('mintDoi refuses an unknown licence and an empty EPUB', async () => {
    const epubBuffer = Buffer.from('epub');
    await expect(mintDoi(PARACELSUS, edition({ license: 'CC-BY' }), 'text', { epubBuffer, models: [] })).rejects.toThrow(/Unknown edition licence/);
    await expect(mintDoi(PARACELSUS, EDITION, 'text', { epubBuffer: Buffer.alloc(0), models: [] })).rejects.toThrow(/EPUB/);
  });

  const routes = [
    ['the global route', mintGlobal, { id: PARACELSUS.id }],
    ['the tenant route', mintTenant, { id: PARACELSUS.id, tenant: 'bph' }],
  ] as const;
  it.each(routes)('%s reports why the EPUB failed and deposits nothing', async (_name, handler, params) => {
    findOne.mockReturnValue({ ...PARACELSUS, editions: [EDITION] });
    pages.mockReturnValue([{ id: 'p1', page_number: 1, translation: { data: 'Of the mercury of the philosophers.' } }]);
    generateEditionEpub.mockRejectedValue(new Error('cover image timed out'));
    const call = handler as unknown as (r: NextRequest, s: unknown, c: unknown) => Promise<Response>;
    const res = await call(
      new NextRequest('http://localhost/mint', { method: 'POST', body: JSON.stringify({ edition_id: EDITION.id }) }),
      {}, { params: Promise.resolve(params) },
    );
    expect(generateEditionEpub).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('The EPUB could not be built, so nothing was deposited: cover image timed out');
  });
});

describe('a book with a page withheld for cause is not deposited (plan item 11)', () => {
  it.each([
    ['the global route', mintGlobal, { id: PARACELSUS.id }],
    ['the tenant route', mintTenant, { id: PARACELSUS.id, tenant: 'bph' }],
  ] as const)('%s refuses, naming the pages and the reasons', async (_name, handler, params) => {
    findOne.mockReturnValue({ ...PARACELSUS, editions: [EDITION] });
    pages.mockReturnValue([{ id: 'p1', page_number: 1, translation: { data: 'Of the mercury of the philosophers.' } }]);
    withheldRows.mockReturnValue([
      { page_number: 14, translation_withheld: { reason: 'invented_by_eye', withheld_at: new Date('2026-11-01') } },
      // A leftover marker: translated again after it was withheld, from the OCR it holds now. Not a cause.
      // (An undated OCR keeps the marker a cause: v3#2264 C.)
      { page_number: 3, translation_withheld: { reason: 'stale_after_reocr', withheld_at: new Date('2026-10-01') },
        ocr: { updated_at: new Date('2026-09-30') },
        translation: { data: 'The second book.', updated_at: new Date('2026-10-20') } },
    ]);
    const zenodo = vi.fn();
    vi.stubGlobal('fetch', zenodo);
    const call = handler as unknown as (r: NextRequest, s: unknown, c: unknown) => Promise<Response>;
    const res = await call(
      new NextRequest('http://localhost/mint', { method: 'POST', body: JSON.stringify({ edition_id: EDITION.id }) }),
      {}, { params: Promise.resolve(params) },
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('English withheld for cause on page(s) 14 (invented_by_eye); repair and restore them before minting.');
    expect(body.withheld).toEqual([{ page_number: 14, reason: 'invented_by_eye' }]);
    expect(zenodo).not.toHaveBeenCalled();
    expect(generateEditionEpub).not.toHaveBeenCalled();
    withheldRows.mockReturnValue([]);
  });
});

describe('what both routes send to Zenodo', () => {
  it.each([
    ['the global route', mintGlobal, { id: PARACELSUS.id }],
    ['the tenant route', mintTenant, { id: PARACELSUS.id, tenant: 'bph' }],
  ] as const)('%s: the pages’ own models, and the main site’s address', async (_name, handler, params) => {
    findOne.mockReturnValue({ ...PARACELSUS, author_id: 'paracelsus', editions: [EDITION] });
    pages.mockReturnValue([{ id: 'p1', page_number: 1, translation: { data: 'Of the mercury of the philosophers.', model: 'gemini-3.8-flash-low' } }]);
    generateEditionEpub.mockResolvedValue(Buffer.from('epub'));
    const sent: { metadata: ReturnType<typeof build> }[] = [];
    const zenodo = vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response('stop here', { status: 400 });
    });
    vi.stubGlobal('fetch', zenodo);
    const call = handler as unknown as (r: NextRequest, s: unknown, c: unknown) => Promise<Response>;
    const res = await call(
      new NextRequest('http://bph.sourcelibrary.org/mint', { method: 'POST', body: JSON.stringify({ edition_id: EDITION.id }) }),
      {}, { params: Promise.resolve(params) },
    );
    expect(res.status).toBe(500);
    expect(zenodo).toHaveBeenCalledTimes(1);
    expect(generateEditionEpub.mock.calls[0][3]).toMatchObject({ models: ['gemini-3.8-flash-low'] });
    const { description, related_identifiers } = sent[0].metadata;
    expect(description).toContain('(for the English text: gemini-3.8-flash-low)');
    const address = `https://sourcelibrary.org/book/${PARACELSUS.slug}`;
    expect(description).toContain(`href="${address}"`);
    expect(related_identifiers.at(-1)).toMatchObject({ identifier: address });
  });
});

describe('the EPUB’s title page', () => {
  it('says a book printed in English was transcribed', () => {
    const facts = sourceFacts({ published: '1897', language: 'English', original_language: 'Latin' });
    expect(facts).toContain('<strong>Year of the edition transcribed:</strong> 1897');
    expect(facts).toContain('<strong>Printed in:</strong> English');
    expect(JSON.stringify([facts, editionWords({ language: 'English' })])).not.toMatch(/translat/i);
    expect(editionWords({ language: 'German' }).title).toBe('English translation');
  });

  it('dates the printing, and tells its language from the work’s', () => {
    const facts = sourceFacts({ published: '1481', language: 'Latin', original_language: 'Greek' });
    expect(facts).not.toContain('First published');
    expect(facts).toContain('<strong>Year of the edition translated:</strong> 1481');
    expect(facts).toContain('<strong>Translated from:</strong> Latin');
    expect(facts).toContain('<strong>Language the work was written in:</strong> Greek');
  });
});

describe('the language translated from is the one the pages declare, on the title page and in the record (v3#2273 B1)', () => {
  // Leibniz vol. 7: catalogued German; its translated pages declare Latin 265, French 162, German 131, English 42.
  const tagged = (n: number, lang: string) => ({ id: `p${n}`, page_number: n, ocr: { data: `<lang>${lang}</lang>\nText` }, translation: { data: 'English', model: 'gemini-3-flash-preview' } });
  const leibnizPages = [tagged(1, 'la'), tagged(2, 'la'), tagged(3, 'fr'), tagged(4, 'de'), tagged(5, 'en')] as unknown as Page[];
  const LEIBNIZ = { ...PARACELSUS, title: 'Die philosophischen Schriften Vol. 7', published: '1890', language: 'German' } as Book;

  it('pageSourceLanguages names what the pages declare, most pages first, only where the catalogue does not hold', () => {
    expect(pageSourceLanguages(LEIBNIZ, leibnizPages)).toEqual(['Latin', 'French', 'German']);
    expect(pageSourceLanguages(LEIBNIZ, [tagged(1, 'de'), tagged(2, 'German')] as unknown as Page[])).toBeNull();
    expect(pageSourceLanguages({ language: 'English' }, leibnizPages)).toBeNull();
  });

  // Section A's finding on v3#2273: run over the 189 deposited books, one stray page was enough to name a language.
  const run = (lang: string, from: number, count: number) => Array.from({ length: count }, (_, i) => tagged(from + i, lang));

  it('one stray page does not name a language: De revolutionibus stays "Latin"', () => {
    // 606a74d7: latin 366, la 27, lat 12, english 16, "latin, greek" 1, "latin, english" 1.
    const pages = [...run('latin', 1, 366), ...run('la', 400, 27), ...run('lat', 430, 12), ...run('english', 450, 16), tagged(470, 'latin, greek'), tagged(471, 'latin, english')] as unknown as Page[];
    expect(pageSourceLanguages({ language: 'Latin' }, pages)).toBeNull();
  });

  it('modern English is never a language the English was translated from, however many pages declare it', () => {
    const pages = [...run('la', 1, 60), ...run('en', 100, 40)] as unknown as Page[];
    expect(pageSourceLanguages({ language: 'Latin' }, pages)).toBeNull();
    expect(pageSourceLanguages({ language: 'German' }, pages)).toEqual(['Latin']);
    // Middle English is a source like any other.
    expect(pageSourceLanguages({ language: 'Latin' }, [...run('la', 1, 60), ...run('Middle English', 100, 40)] as unknown as Page[])).toEqual(['Latin', 'Middle English']);
  });

  it('a language under the share is not named, and one at it is', () => {
    const under = [...run('la', 1, 96), ...run('grc', 200, 4)] as unknown as Page[];
    const at = [...run('la', 1, 95), ...run('grc', 200, 5)] as unknown as Page[];
    expect(pageSourceLanguages({ language: 'Latin' }, under)).toBeNull();
    expect(pageSourceLanguages({ language: 'Latin' }, at)).toEqual(['Latin', 'Greek']);
  });

  it('a label the vocabulary does not know is not printed, and a known one prints under its one name', () => {
    const pages = [...run('la', 1, 50), ...run('Germanic', 100, 20), ...run('Judeo', 200, 10), ...run('fra', 300, 10), ...run('French', 400, 10)] as unknown as Page[];
    expect(pageSourceLanguages({ language: 'Latin' }, pages)).toEqual(['Latin', 'French']);
  });

  it('a catalogue with no language, or one the vocabulary does not know, takes the pages\' languages and does not throw', () => {
    const pages = [...run('la', 1, 60), ...run('de', 100, 40), tagged(200, 'en')] as unknown as Page[];
    for (const language of ['', 'Unknown', 'Germanic'] as const) {
      expect(pageSourceLanguages({ language }, pages)).toEqual(['Latin', 'German']);
    }
  });

  it('pages that declare nothing count in the total: 4 tagged pages of 100 name nothing', () => {
    const untagged = (n: number) => ({ ...tagged(n, 'x'), ocr: { data: 'Text with no language tag' } });
    const pages = [...Array.from({ length: 96 }, (_, i) => untagged(i + 1)), ...run('grc', 200, 4)] as unknown as Page[];
    expect(pageSourceLanguages({ language: 'Latin' }, pages)).toBeNull();
  });

  it('a historical stage of the catalogue\'s language is not another language', () => {
    const pages = [...run('German', 1, 60), ...run('Early New High German', 100, 40)] as unknown as Page[];
    expect(pageSourceLanguages({ language: 'German' }, pages)).toBeNull();
  });

  it('the EPUB title page does not say "Translated from: German" of a book mostly in Latin and French', () => {
    const facts = sourceFacts(LEIBNIZ, pageSourceLanguages(LEIBNIZ, leibnizPages));
    expect(facts).not.toContain('<strong>Translated from:</strong> German<');
    expect(facts).toContain('<strong>Translated from:</strong> Latin, French and German (as the transcribed pages declare; the catalogue gives German)');
    expect(sourceFacts(LEIBNIZ)).toContain('<strong>Translated from:</strong> German<');
  });

  it('the Zenodo description and languages name them; without page languages nothing changes', () => {
    const m = build(LEIBNIZ, EDITION, { files: FILES, models: [], sourceLanguages: ['Latin', 'French', 'German', 'English'] });
    expect(m.description).toContain(', in Latin, French, German and English');
    expect(m.description).not.toContain(', in German');
    expect(m.languages.map(l => l.id)).toEqual(['eng', 'deu', 'lat', 'fra']);
    expect(build(LEIBNIZ, EDITION, { files: FILES, models: [] }).description).toContain(', in German');
  });

  it.each([
    ['the global route', mintGlobal, { id: PARACELSUS.id }],
    ['the tenant route', mintTenant, { id: PARACELSUS.id, tenant: 'bph' }],
  ] as const)('%s sends the pages’ languages to Zenodo', async (_name, handler, params) => {
    findOne.mockReturnValue({ ...LEIBNIZ, editions: [EDITION] });
    pages.mockReturnValue(leibnizPages);
    generateEditionEpub.mockResolvedValue(Buffer.from('epub'));
    const sent: { metadata: ReturnType<typeof build> }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response('stop here', { status: 400 });
    }));
    const call = handler as unknown as (r: NextRequest, s: unknown, c: unknown) => Promise<Response>;
    await call(new NextRequest('http://localhost/mint', { method: 'POST', body: JSON.stringify({ edition_id: EDITION.id }) }), {}, { params: Promise.resolve(params) });
    expect(sent[0].metadata.description).toContain(', in Latin, French and German');
  });
});

describe('the mint routes refuse an edition with no front matter, and build a deposit without minting (v3#2273 B3)', () => {
  const routes = [
    ['the global route', mintGlobal, { id: PARACELSUS.id }],
    ['the tenant route', mintTenant, { id: PARACELSUS.id, tenant: 'bph' }],
  ] as const;
  type Handler = (r: NextRequest, s: unknown, c: unknown) => Promise<Response>;
  const post = (handler: unknown, params: object, body: object) => (handler as Handler)(
    new NextRequest('http://localhost/mint', { method: 'POST', body: JSON.stringify({ edition_id: EDITION.id, ...body }) }),
    {}, { params: Promise.resolve(params) },
  );
  const PAGES = [{ id: 'p1', page_number: 1, translation: { data: 'Of the mercury of the philosophers.', model: 'gemini-3.8-flash-low' } }];

  it('missingFrontMatter names what is not stored, blank counting as missing', () => {
    expect(missingFrontMatter(EDITION)).toEqual([]);
    expect(missingFrontMatter(edition({ front_matter: undefined }))).toEqual(['introduction', 'note on method']);
    expect(missingFrontMatter(edition({ front_matter: { introduction: '  ', methodology: 'How.' } }))).toEqual(['introduction']);
  });

  it.each(routes)('%s refuses with 409, naming what is missing, before building anything', async (_name, handler, params) => {
    findOne.mockReturnValue({ ...PARACELSUS, editions: [edition({ front_matter: { introduction: 'Who he was.' } })] });
    pages.mockReturnValue(PAGES);
    for (const body of [{}, { dry_run: true }]) {
      const res = await post(handler, params, body);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ missing: ['note on method'], error: expect.stringContaining('no stored note on method') });
    }
    expect(generateEditionEpub).not.toHaveBeenCalled();
    expect(mintDoiSpy).not.toHaveBeenCalled();
  });

  it.each(routes)('%s: a dry run builds the EPUB, the text and the record, and reaches no Zenodo function', async (_name, handler, params) => {
    vi.stubEnv('ZENODO_ACCESS_TOKEN', '');
    findOne.mockReturnValue({ ...PARACELSUS, editions: [EDITION] });
    pages.mockReturnValue(PAGES);
    generateEditionEpub.mockResolvedValue(Buffer.from('epub bytes'));
    const res = await post(handler, params, { dry_run: true });
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(mintDoiSpy).not.toHaveBeenCalled();
    expect(out).toMatchObject({ dry_run: true, zenodo_called: false });
    expect(out.metadata.description).toContain('(for the English text: gemini-3.8-flash-low)');
    expect(out.metadata.version).toBe('1.1.0');
    const [epub, txt] = out.files;
    expect(epub).toMatchObject({ filename: `${PARACELSUS.slug}-scholarly-v1.1.0.epub`, bytes: 10, base64: Buffer.from('epub bytes').toString('base64') });
    expect(epub.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(txt.filename).toBe(`${PARACELSUS.id}-translation-v1.1.0.txt`);
    expect(txt.text.startsWith(textFileHeader(PARACELSUS, EDITION))).toBe(true);
    expect(txt.text).toContain('--- Page 1 ---\n\nOf the mercury of the philosophers.');

    // One file alone, as it would be uploaded.
    const one = await post(handler, params, { dry_run: true, file: epub.filename });
    expect(one.headers.get('content-type')).toBe('application/epub+zip');
    expect(Buffer.from(await one.arrayBuffer()).toString()).toBe('epub bytes');
    expect(mintDoiSpy).not.toHaveBeenCalled();
  });

  it.each(routes)('%s: without dry_run the same text file goes to Zenodo', async (_name, handler, params) => {
    findOne.mockReturnValue({ ...PARACELSUS, editions: [EDITION] });
    pages.mockReturnValue(PAGES);
    generateEditionEpub.mockResolvedValue(Buffer.from('epub'));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('stop here', { status: 400 })));
    await post(handler, params, {});
    expect(mintDoiSpy).toHaveBeenCalledTimes(1);
    expect(String(mintDoiSpy.mock.calls[0][2]).startsWith(textFileHeader(PARACELSUS, EDITION))).toBe(true);
  });

  it('the text file header says what the file is, and carries no DOI', () => {
    expect(textFileHeader(PARACELSUS, EDITION, { authors: { headings: ['paracelsus'] } }).split('\n')).toEqual([
      'Books and Writings of Philippus Theophrastus Bombast von Hohenheim, Parts 1–10',
      'By Paracelsus',
      'English translation by Source Library',
      'Edition version 1.1.0, 2026',
      'Translated from the edition Conrad Waldkirch, 1589',
      'Licence: CC BY-NC-SA 4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/)',
      `Read beside the page scans: https://sourcelibrary.org/book/${PARACELSUS.slug}`,
      '',
      '='.repeat(72),
    ]);
    const english = textFileHeader(book({ language: 'English' }), edition({ published_at: undefined }), { now: new Date('2027-01-02') });
    expect(english).toContain('Transcription by Source Library\nEdition version 1.1.0, 2027\nTranscribed from');
    expect(english).not.toMatch(/translat|doi/i);
  });
});
