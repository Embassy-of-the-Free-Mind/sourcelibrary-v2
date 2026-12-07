#!/usr/bin/env node
/**
 * Create the "Baths and Healing Waters" collection (#437) and tag its books.
 *
 * Who it is for: people who make bathing places, and anyone curious what
 * bathing meant to people in the past. It goes with the article
 * /articles/sacred-baths and the series "What the Bath Does" (#430, PR #432).
 *
 * PRIOR ART: scripts/create-yoga-collection.mjs and
 * scripts/create-drebbel-collection.mjs — same shape (tag books, upsert the
 * collections doc); copied rather than generalised because the editorial
 * content is collection-specific. Tagging mirrors src/lib/collection-tagging.ts:
 * the $currentDate updated_at bump is load-bearing (the Supabase books grid
 * syncs on updated_at, #4399; guarded by tests since #6711).
 *
 * INCLUSION RULE. A book is tagged when either
 *   (a) bathing, a bath, a spring or medicinal water, a sweat house, a holy
 *       well or ritual immersion is its MAIN subject (spa treatises, bath
 *       regimens, hot-spring guides, mikveh prayers, Tibetan ablution rites); or
 *   (b) it holds a chapter-length bathing section that the bath knowledge base
 *       (conceptual-histories/concepts/bath) or the articles quote: Mercuriale
 *       on the Roman baths, Montagu's Sofia bagnio, Sagard's Huron sweat houses,
 *       Catlin's Mandan vapour bath, Olearius on Russian baths, Pennant on
 *       Holywell, Lane's chapter "The Bath", al-Maqrizi on the baths of Cairo,
 *       Charaka on sweating therapy, the Florentine Codex midwife chapter.
 * A book that only mentions a bath in passing is NOT tagged (Montaigne's
 * Essays, Pliny, Vitruvius, general histories); the articles still cite them.
 *
 * VISIBILITY. This script touches no book's visibility. Fourteen hidden
 * candidates were published separately on Derek's approval (2026-11-16,
 * setPublication, #437) before being added here. Only books with
 * visible: true && pages_count > 0 appear on the page.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/create-bathing-collection.mjs --dry-run
 *   node --env-file=.env.production.local scripts/create-bathing-collection.mjs
 *   ... --series-live   once PR #432 has been released, to link the series in the intro
 */

import { MongoClient } from 'mongodb';

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) {
  console.error('MONGODB_URI not set. Run with --env-file=.env.production.local.');
  process.exit(1);
}

const DRY_RUN = process.argv.includes('--dry-run');
const SERIES_LIVE = process.argv.includes('--series-live');
const SLUG = 'bathing';
const NAME = 'Baths and Healing Waters';

// ─── Books (book `id`s) ────────────────────────────────────────────────

// (a) Bathing or springs is the main subject.
const MAIN_SUBJECT = {
  savonarola1485: '69dbcbb01040d1d5e20ba30b',
  savonarola1493: '69dbcbb21040d1d5e20ba365',
  savonarola1496: '69dbcbb31040d1d5e20ba3bf',
  bacci: '6adedf3cbf12d2ef2054684b',
  mazzella: '6ac50b894ba7223afe00c6f1',
  elisio: '6a42737e28e9db2e39c1614d',
  quintiis: '69b6dd67a8d7b8d17a6713fb',
  brancaleone: '6a4256d82c7e112824a64b63',
  stephanellus: '69a5e483006a4098422174aa',
  donati: '6a4252fe80ec989e1e68064a',
  falloppio: '69af0d30acdbcba89ba1cedf',
  duChoul: '6ac50e784ba7223afe02af1c',
  guinther: '6a4914ecae20621d947e5198',
  widmann: '69b636741c1c21a37382cd62',
  gedichtBaeder: '6ac511680749a01cb81a897e',
  paracelsusPfeffers1535: '6ac4fd154ba7223afef7837c',
  paracelsusPfeffers1571: '6a26bca0d6b178e5aad84dac',
  paracelsusUrsprung1576: '6a26bcf5d6b178e5aad872c8',
  paracelsusWildbaeder: '6a26bcf6d6b178e5aad872e6',
  paracelsusBaderbuechlin: '6a26bc0bd6b178e5aad80ae4',
  salzmann: '6a492539f7e0eb87cd017d7a',
  dryander: '6a491601ae20621d947e6237',
  horstiusEms: '6a4921481bbf4176e1e841e3',
  horstiusSchwalbach: '6a90535ef0dfb61960ec1d48',
  gladbach: '6a4921f51bbf4176e1e85225',
  melchiorHydrologia: '6a90555fce61c4a7de14577c',
  melchiorWiesbaden: '6a425d10dfbbb4d07aa60b17',
  weber: '6a426566dfbbb4d07aa6b356',
  matthaeus: '6a4256a72c7e112824a643b2',
  dyhlin: '6ac4fc09eefc6804b9d564fc',
  schwenckfeld: '6a425986dfbbb4d07aa5a3e1',
  leder: '6a267dc96c1f37c9c4f3b938',
  john: '6a26daee05d7c1d9b108a154',
  sommer: '6a491526a9e39181572e0a93',
  brusch: '6a4de2409d37691b80d602e5',
  strauss: '6a425c10dfbbb4d07aa5d628',
  huellinger: '6a48ea1e0e0d462b7f082412',
  strobelbergerThermologia: '6a491ca0a9e39181572e5254',
  strobelbergerBadmedicus: '6a491408ae20621d947e47bb',
  strobelbergerBadRegiment: '6a4913abae20621d947e3870',
  strobelbergerPolitiae: '6a492bab17814bcc1598d5f5',
  strobelbergerOther: '6a4921681bbf4176e1e84e9b',
  schrey: '6a492103cc006f976d7f5006',
  hoffmannSedlitz: '6a26cc465ac5aecc53cef27a',
  stoecklin: '69b69407080b19f98fcecd46',
  damur: '69b6c3188566c8381465f167',
  kolweck: '6a492bcf17814bcc1598d994',
  schmuz: '6a4272fc62d175ca9e4e4ac4',
  muellerSchinznach: '69b6f4d83c7947b468d494d8',
  zieglerSchinznach: '6a425e47dfbbb4d07aa63ddf',
  zieglerUrdorf: '6a425e46dfbbb4d07aa63dc7',
  zieglerGeirenbad: '6a904c64dbf3fee569b08da6',
  hottingerUrdorf: '6a425e61744db9e3105a42d8',
  grubenmann: '6a49294bf7e0eb87cd01a8fe',
  eckholt: '6a492ccd1bbf4176e1e8c00a',
  rhumel: '6a26beb30e247ebad6de873c',
  reisel: '6a492347a45b99e46af9353a',
  remmelin: '6a491d1cae20621d947eae5a',
  rosa: '6a90521bee2696c623565bcc',
  theodorusWasserschatz: '6a42597edfbbb4d07aa5a0f3',
  theodorusGreyssbach: '6a492adc9c1a84d480c93f24',
  bauhin: '6a4255d1dfbbb4d07aa51d79',
  lehner: '6a425ccfdfbbb4d07aa60135',
  zangmaistre: '6a491c2ba9e39181572e37d4',
  wittich: '6a491608ae20621d947e6275',
  mogen: '6a492412a45b99e46af96ea9',
  keil: '6a492188f7e0eb87cd017756',
  libavius: '69b51d3b261c58d6366492f3',
  jaegerschmidt: '6a26c906aad44c98627eec06',
  henkel1726: '6a26ccc35ac5aecc53cf1976',
  henkel1746: '6a26d202f5273a8d907a1ce3',
  oelssnerA: '6a26d373f5273a8d907a9843',
  oelssnerB: '6a26d352f5273a8d907a944b',
  hierl: '6a26d8a86be3d771538c40e7',
  gerhard: '6a267e496c1f37c9c4f3c218',
  balthasaris: '6a26c891aad44c98627eb66f',
  ramelov: '6a49241aa45b99e46af97215',
  scheunemann: '6a267b836c1f37c9c4f3216b',
  fautsch: '6a491639ae20621d947e7259',
  lairitz: '6a4923f3a45b99e46af960e6',
  wepfer: '69b69c00080b19f98fd051a5',
  salling: '69b6f337b1a3146c052792dc',
  horst: '6a9072c951cf77bade4b4c6a',
  bartholin: '6a42713062d175ca9e4e219f',
  titot: '69b6c3f48566c838146631b2',
  caryophyllus: '6ac502f2eefc6804b9d7a462',
  pacquotte: '69b6ca1e31b7f0d07f50a986',
  pugh: '6a426fca28e9db2e39c0c289',
  listerThermae: '6a42574e2c7e112824a670d3',
  listerSprings: '6a4257cd860bea81c945389f',
  causton: '6a4300204e06bc233ecf5f2c',
  oczko: '6af5f8cf2d7bc14fc2a45495',
  arima: '6af7782ba1c168839ed0c467',
  atami2: '6a1ed94509c2a0509ef9ebb6',
  atami3: '6a1ed94609c2a0509ef9ecb4',
  mikvehPrayers: '6ac4f79ee4016f24bafa9c80',
  khrusGsolKhrobo: '69e789de4a6785cfd60d2f09',
  khrusGsolPhyagrdor: '69e7962780b52390feb18e36',
  // Published 2026-11-16 on Derek's approval through setPublication (#437); all pre-1900, public domain.
  nanayuShiori1: '6af779049e1555f108519463',
  nanayuShiori2: '6af779099e1555f108519501',
  kusatsu: '6af779209e1555f1085195ed',
  atamiOnsenZui: '6af7792b9e1555f108519838',
  tadaOnsenKi: '6af7792e9e1555f108519858',
  atami1: '6a1ed94509c2a0509ef9ec23',
  bathhouseSutra: '6af782ea63d73164b11882de',
  arcolani: '6adee2a1bf12d2ef20548f71',
  schwenckfeldHirschberg: '6adeb2e1a765b2fd7a094890',
  floyer: '6af7a23e7619d28c2362a6c7',
  russell: '6af7a2427619d28c2362aa17',
};

// (b) A chapter-length bathing section, quoted by the knowledge base or the articles.
const SUBSTANTIAL_SECTION = {
  mercuriale1573: '6a09dd1624d4d312f5c30b35',
  mercuriale1672: '6a09dd1e24d4d312f5c30cae',
  paracelsusHuser7to10: '6a100969f717292950969869',
  merian: '69b6a366080b19f98fd1a8a1',
  poggio: '69aeade197d553c75e9d9421',
  olaus: '699065763dc2ed39a49f155d',
  olearius: '6af784e922f1cd27a32c1c85',
  montagu: '6af7813efab7e42f9a3085dc',
  sagard: '6adf00f6bf12d2ef205600f9',
  catlin: '6af7a23c7619d28c2362a519',
  pennant: '69ee4efd6dd925d126f42665',
  lane: '69907936b621b177c1af59d3',
  maqrizi: '6a477ce51874da9b1a9a5552',
  florentine2: '69dfebaa090ad7d5c33b1211',
  mandaeanLiturgies: '69b6335f77eb44185357387b',
  charaka: '69e80670fdad300064d9ef9d',
  fourTantras: '69e80690fdad300064d9f8f3',
  westernHydraulics: '69c6611f01a26ccff09f4e17',
  kagawa: '6af7790d9e1555f10851956a',
  // Published 2026-11-16 with the group above (#437).
  montaigneJournal: '6adecd6fbf12d2ef2053737e', // Plombières and Baden among the baths he tried
  acerbi: '6af7864b6e9ded3610fe3836', // the Finnish bath, with its plate
  urquhart: '6af7a2407619d28c2362a835', // chapters on the Moorish and the Turkish bath
};

const B = { ...MAIN_SUBJECT, ...SUBSTANTIAL_SECTION };
const BOOKS_TO_TAG = Object.values(B);

// ─── Editorial copy ────────────────────────────────────────────────────

const SUBTITLE = 'Hot springs, spa treatises, sweat houses and holy wells: how people bathed, and what they believed the water did.';

const DESCRIPTION = 'Treatises on hot springs and medicinal waters, the rules of the cure at Pfäfers, Ems, Karlsbad, Arima and Atami, and travellers\' accounts of the bagnio, the sweat house, the vapour bath and the holy well.';

// {{key|anchor}} becomes [anchor](/book/<slug of B[key]>) at run time, so a
// renamed slug cannot leave a dead link; every target must be visible.
const SERIES_SENTENCE = SERIES_LIVE
  ? 'The essay on [sacred baths](/articles/sacred-baths) and the series [*What the Bath Does*](/articles/what-the-bath-does) read many of them together.'
  : 'The essay on [sacred baths](/articles/sacred-baths) reads several of them together.';

const INTRO = [
  '**For most of history, bathing meant a journey to a spring, a heated house shared with neighbours, a washing before birth or prayer, or a cure taken by a doctor\'s rules for weeks at a time. People wrote down where to go, how to bathe, and what the water did to them.**',

  `Physicians wrote books on the springs. {{savonarola1485|Michele Savonarola}} surveyed the natural baths of all Italy; {{bacci|Andrea Bacci}} followed the waters from their minerals to the Roman thermae and the springs held sacred; {{paracelsusPfeffers1535|Paracelsus}} wrote on the bath at Pfäfers; and town doctors printed the rules of the cure at Ems, Teplitz, Wiesbaden and Karlsbad. Most are short Latin and German books. Beside them are {{oczko|Wojciech Oczko's *Cieplice*}} in Polish and the guides printed for visitors to {{arima|Arima}} and {{atami2|Atami}}. ${SERIES_SENTENCE}`,

  'Travellers watched other people bathe and wrote it down: {{montagu|Lady Mary Wortley Montagu}} in the women\'s bagnio at Sofia, {{sagard|Gabriel Sagard}} in the sweat houses of the Huron, {{catlin|George Catlin}} at a Mandan vapour bath, {{pennant|Thomas Pennant}} among the crutches left at Saint Winefride\'s Well. In the {{florentine2|*Florentine Codex*}} a midwife treats a pregnant woman in the temazcal.',
];

// Highlighted books, three tiers. Notes say only what the title page, the
// knowledge-base reads (bath sourcebook, 2026-11-12 to 11-15) or the articles show.
const HIGHLIGHTS = [
  // ── Tier 1: start here ──
  [1, 'savonarola1485', 'Michele Savonarola\'s survey of all the natural baths and hot springs of Italy, taken one by one: where each spring is, what it holds, and what it treats.'],
  [1, 'bacci', 'Andrea Bacci\'s *De thermis*, seven books on waters and baths. Book VI turns to the waters and baths held sacred; Book VII to the Roman thermae.'],
  [1, 'paracelsusPfeffers1535', 'Paracelsus on the bath at Pfäfers, the warm spring in its mountain gorge: its virtues, its powers and how to use it.'],
  [1, 'oczko', 'Wojciech Oczko\'s *Cieplice*, a physician\'s book on warm springs in Polish, dedicated from the springs themselves in July 1578.'],
  [1, 'arima', 'A small guide for visitors to the Arima hot spring, with pictures of the bath quarter and the stories told about the spring.'],
  [1, 'atami2', 'Shirai Tsūki\'s illustrated Atami guide: the rules of the hot-spring cure, a painting of the bath room, and the shrine of the spring.'],
  // ── Tier 2: the bath described ──
  [2, 'mercuriale1672', 'Girolamo Mercuriale\'s *Art of Gymnastics*. Book I reconstructs the ancient baths, with a woodcut of the bath and its tools labelled in Latin.'],
  [2, 'montagu', 'Lady Mary Wortley Montagu\'s letter of 1 April 1717 describes the women\'s bagnio at Sofia from inside.'],
  [2, 'sagard', 'Gabriel Sagard\'s account of the Huron country, with its chapter on the sweat houses.'],
  [2, 'catlin', 'George Catlin\'s letters from the Mandan village describe river bathing, swimming and the vapour bath.'],
  [2, 'florentine2', 'Book 6 of the *Florentine Codex*, in Nahuatl and Spanish: the midwife is asked to help, answers, and treats the pregnant woman in the temazcalli.'],
  [2, 'pennant', 'Thomas Pennant at Saint Winefride\'s Well in Holywell: an engraved plate of the well, and the votive crutches and pilgrims in the water.'],
  [2, 'falloppio', 'Gabriele Falloppio\'s lectures on medicinal waters, on why hot springs are hot and what they cure.'],
  [2, 'pugh', 'Robert Pugh compares the hot baths of Bath and Aachen in a Latin letter.'],
  [2, 'stephanellus', 'Marianus Stephanellus\'s lectures on baths, a physician\'s course on bathing as treatment.'],
  [2, 'bauhin', 'Johann Bauhin\'s *New Bath Book*, a long German account of a miraculous spring, its history and its effects.'],
  // ── Tier 3: also in the collection ──
  [3, 'olearius', 'Adam Olearius on the Russians\' bathing, in his account of the embassy to Muscovy and Persia.'],
  [3, 'poggio', 'Poggio Bracciolini\'s letter describing the baths near Zurich, among his collected works.'],
  [3, 'lane', 'Edward William Lane\'s chapter "The Bath" on the public baths of Cairo, with the bride\'s bath.'],
  [3, 'maqrizi', 'Al-Maqrizi\'s topography of Cairo, with its section on the city\'s baths.'],
  [3, 'charaka', 'The *Charaka Samhita*, with chapters on oil massage and bathing and on sveda, the sweating therapy.'],
  [3, 'mikvehPrayers', 'Prayers said by women before or during immersion in the mikveh, in a Hebrew manuscript of the Vatican Library.'],
  [3, 'kagawa', 'Kagawa Shūan\'s sequel to his materia medica opens with hot springs and waterfall water.'],
  [3, 'eckholt', 'Jacob Eckholt\'s short description of the sour spring at Überkingen, with its bath hours and the rest afterwards.'],
  [3, 'schwenckfeld', 'Caspar Schwenckfeld on the warm baths of Teplitz in Bohemia.'],
  [3, 'merian', 'Matthäus Merian\'s engraved views of the Swiss Confederation, including the spa towns of Baden and Pfäfers.'],
];

const HERO_IMAGE = 'https://images.sourcelibrary.org/gallery/6a09dd1e24d4d312f5c30cae/6a09dd1e24d4d312f5c30cf5-0.jpg';
const FEATURED_IMAGES = [
  {
    book_id: B.mercuriale1672,
    page_number: 71,
    image_url: 'https://images.sourcelibrary.org/archived/6a09dd1e24d4d312f5c30cae/71.jpg',
    extracted_url: HERO_IMAGE,
    thumbnail_url: 'https://images.sourcelibrary.org/gallery/6a09dd1e24d4d312f5c30cae/6a09dd1e24d4d312f5c30cf5-0-thumb.jpg',
    description: 'The ancient bath, from Mercuriale\'s De arte gymnastica: the basin, the strigils and the bathing vessels labelled in Latin.',
  },
  {
    book_id: B.pennant,
    page_number: 47,
    image_url: 'https://images.sourcelibrary.org/archived/69ee4efd6dd925d126f42665/47.jpg',
    extracted_url: 'https://images.sourcelibrary.org/gallery/69ee4efd6dd925d126f42665/69ee4efd6dd925d126f42694-0.jpg',
    thumbnail_url: 'https://images.sourcelibrary.org/gallery/69ee4efd6dd925d126f42665/69ee4efd6dd925d126f42694-0.jpg',
    description: 'St Winefred\'s Well, moss and seal, from Pennant\'s Tour in Wales.',
  },
];

// ─── Run ────────────────────────────────────────────────────────────────

const client = new MongoClient(MONGODB_URI);
await client.connect();
try {
  const db = client.db('bookstore');
  const books = db.collection('books');

  const found = await books.find(
    { id: { $in: BOOKS_TO_TAG } },
    { projection: { _id: 0, id: 1, slug: 1, title: 1, language: 1, visible: 1, pages_count: 1, collections: 1 } },
  ).toArray();
  const byId = new Map(found.map((b) => [b.id, b]));
  const missing = Object.entries(B).filter(([, id]) => !byId.has(id));
  if (missing.length) {
    console.error('Book ids not found:', missing);
    process.exit(1);
  }
  const notLive = found.filter((b) => !(b.visible === true && b.pages_count > 0));
  if (notLive.length) {
    // The rule is "no book is unhidden here"; a hidden book in the list is a list error.
    console.error('Books in the list that are not live (visible && pages_count > 0):', notLive.map((b) => `${b.id} ${b.title}`));
    process.exit(1);
  }

  // Resolve {{key|anchor}} into links to visible books.
  const expand = (s) => s.replace(/\{\{(\w+)\|([^}]+)\}\}/g, (_, key, anchor) => {
    const b = byId.get(B[key]);
    if (!b?.slug) throw new Error(`No slug for link key ${key}`);
    return `[${anchor}](/book/${b.slug})`;
  });
  const EXPANDED_DESCRIPTION = INTRO.map(expand).join('\n\n');
  if (/—/.test(EXPANDED_DESCRIPTION + SUBTITLE + DESCRIPTION)) throw new Error('Em dash in the copy (site style).');

  const HIGHLIGHTED_BOOKS = HIGHLIGHTS.map(([tier, key, note], i) => {
    const b = byId.get(B[key]);
    if (!b) throw new Error(`Highlight ${key} not in the tag list`);
    return { book_id: b.id, title: b.title, tier, rank: i + 1, note };
  });

  const langCounts = {};
  for (const b of found) {
    const lang = b.language || 'Unknown';
    langCounts[lang] = (langCounts[lang] || 0) + 1;
  }
  const languages = Object.entries(langCounts).map(([lang, count]) => ({ lang, count })).sort((a, b) => b.count - a.count);

  console.log(`books to tag: ${found.length} (main subject ${Object.keys(MAIN_SUBJECT).length}, substantial section ${Object.keys(SUBSTANTIAL_SECTION).length}); already tagged: ${found.filter((b) => (b.collections || []).includes(SLUG)).length}`);
  console.log(`highlighted: ${HIGHLIGHTED_BOOKS.length}; languages: ${languages.map((l) => `${l.lang}(${l.count})`).join(', ')}`);
  console.log(`series linked: ${SERIES_LIVE}`);
  console.log('\n--- expanded_description ---\n' + EXPANDED_DESCRIPTION + '\n---');

  if (DRY_RUN) {
    console.log('\ndry run, nothing written');
    process.exit(0);
  }

  // Mirrors src/lib/collection-tagging.ts: $addToSet + updated_at bump together (#4399).
  const tag = await books.updateMany(
    { id: { $in: BOOKS_TO_TAG } },
    { $addToSet: { collections: SLUG }, $currentDate: { updated_at: true } },
  );

  const bookCount = await books.countDocuments({ collections: SLUG, visible: true, pages_count: { $gt: 0 } });
  const now = new Date();
  const up = await db.collection('collections').updateOne(
    { slug: SLUG },
    {
      $set: {
        name: NAME,
        subtitle: SUBTITLE,
        description: DESCRIPTION,
        expanded_description: EXPANDED_DESCRIPTION,
        // Shown under both wings: the human condition (beside food, wine, sleep) and medicine.
        parent: ['the-human-condition', 'medicine'],
        type: 'category',
        kind: 'tradition',
        color: 'blue',
        book_count: bookCount,
        total_book_count: bookCount,
        languages,
        // All 131 on the grid, not only those readable in English (Derek, 2026-11-17).
        show_all_books: true,
        highlighted_books: HIGHLIGHTED_BOOKS,
        // The intro carries its own inline links, which take priority over
        // mentioned_books; a mention matching inside an anchor would double-link.
        mentioned_books: [],
        featured_images: FEATURED_IMAGES,
        featured_images_curated: true,
        hero_image: HERO_IMAGE,
        hero_image_attribution: 'The ancient bath, from Mercuriale, De arte gymnastica (Amsterdam, 1672)',
        curation_todo: [
          'Re-run with --series-live once PR #432 (What the Bath Does) is released, to link the article in the intro',
          'Atami onsen zukō book 1 (6a1ed94509c2a0509ef9ec23) has OCR but no English yet',
          'About 150 hidden balneology treatises and dissertations without OCR await a decision (#437)',
        ],
        updated_at: now,
      },
      $setOnInsert: { slug: SLUG, order: 99, visible: true, hidden: false, is_parent: false, created_at: now },
    },
    { upsert: true },
  );

  console.log(`\ntagged: matched ${tag.matchedCount}, modified ${tag.modifiedCount}`);
  console.log(`collection: matched ${up.matchedCount}, modified ${up.modifiedCount}, upserted ${up.upsertedCount}`);
  console.log(`live books carrying '${SLUG}': ${bookCount}`);
  console.log(`https://sourcelibrary.org/collections/${SLUG}`);
} finally {
  await client.close();
}
