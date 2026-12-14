// PRIOR ART: sourcelibrary-atlas src/lib/themes.ts — the same entries, copied for the maps that have moved to
//   /explore/maps (#4922). Looked in src/lib for an existing maps/theme registry: none (map-* files are the entity map).
// One entry per timeline map. A map with a conceptual history is served as that history's sources view,
// /explore/histories/<slug>/sources (#7646); /explore/maps/<slug> redirects there. Its data files are copied build artifacts in
// public/data/maps/ (scripts/maintenance/import-atlas-maps.mjs): <slug>.json, and optionally
// <slug>-l2.json (level 2: summaries, key terms, passages) and lens-<slug>.json (concept lens).

import type { TimeScale } from '../components/explore/maps/timeline'; // type only: next.config.ts imports this file

export type MapTheme = {
  slug: string;
  word: string;            // the italicised word in the title
  title: string;           // "A Map of <word>"
  short: string;           // card blurb
  eyebrow: string;
  lede: string;
  figLabels: [string, string, string, string];
  adjacentLabel?: string;
  method: string;
  limits: string;
  level2?: boolean;
  l2Topic?: string;        // "What it says about <topic>" in the catalogue (default: the mind)
  lens?: boolean;
  history?: string;        // the concept's conceptual history, /explore/histories/<slug> (#7623); the map is its sources view (#7646)
  layers?: boolean;        // <slug>-layers.json: kinds, questions, lines of argument, stories, counter-texts, verdict (#7129)
  views?: boolean;         // tabs: Timeline, Stories (from the layers), Semantic map and Theme river (<slug>-semantic/map.json)
  detailHint?: string;
  checkedLabel?: string;   // the tag on a passage marked checked; default 'checked by a reader'
  scale?: TimeScale;        // the map's own time axis and eras (#2029); default: -2300 to 1960, Bronze Age to Modern
};

const METHOD_COMMON =
  'Seven parallel surveys of the full catalogue (113,276 records), one per tradition, searching each canonical work by original title, transliteration variants, and the titles of its known translations and editions; then a normalisation pass that assigned each held record to a canonical work and gave each work a conventional composition date. “Readable” means at least one held edition is visible and at least 80% translated (or an English edition at least 80% transcribed). Composition dates are conventional scholarly dates of the text as transmitted, not of the edition.';
const LIMITS_COMMON =
  'Hidden bulk-imported records with no transcription are counted as held. Some records carry mislabelled languages or duplicated entries; the surveys flagged these but did not repair them. Absences were tested by title search only, so a work held inside an uncatalogued anthology may be reported as missing.';

export const MAP_THEMES: MapTheme[] = [
  {
    slug: 'consciousness', word: 'Consciousness', title: 'A Map of Consciousness',
    short: 'What people across traditions thought the mind is: soul, self, perception, dreams and trance, from the Egyptian ba and the Māṇḍūkya Upaniṣad to Avicenna, Descartes, the Abhidharma and William James.',
    eyebrow: 'Surveyed 9 September 2026 · holdings re-checked 16 October 2026',
    lede: 'What did people think the mind is? Each mark is one work on the soul or the mind (its powers, perception, memory, sleep, dreams, trance), placed by tradition and by when it was written. Filled marks you can read in English now; rings the library holds but you cannot read yet; dashed rings it does not hold. Click a filled mark to see what the work says about the mind, its key terms, and passages to start reading.',
    figLabels: ['works you can read in English now', 'works the library holds but you cannot read yet', 'works the library does not hold, each with a place to find it', 'editions listed below, {readable} of them readable'],
    method: METHOD_COMMON + ' The work panel: for each readable work, a script took candidate pages from its best readable edition, chosen by words about the mind, by the edition’s own indexed terms and by the work’s subject. Claude chose two or three passages and wrote the summary; Gemini re-read each passage and removed any that were not the work’s own words about the mind; every quote was matched word for word against its page. Readable and held marks were re-checked against the catalogue on 16 October 2026.',
    limits: LIMITS_COMMON + ' The summaries are written by a language model from the pages it was shown and can be wrong. The passages come from the library’s translations (or from the English original) and link to their page, so you can check them. Editions that are held but not yet public are named without a link.',
    level2: true, lens: true, history: '/explore/histories/consciousness',
    detailHint: 'Click a filled mark, or a title in the catalogue below, to see what the work says about the mind and where to start reading.',
  },
  {
    slug: 'harmony', word: 'Harmony', title: 'A Map of Harmony',
    short: 'What people across traditions took harmony and resonance to be: ratio and consonance, unlike things joined in one whole, balance, concord, and strings that answer each other, from the Ṛgveda and Yanzi’s soup to Kepler, Zhu Zaiyu and Helmholtz.',
    eyebrow: 'Canon written and holdings checked 22 October 2026',
    lede: 'What did people think harmony is? Each mark is one work about harmony, concord or resonance (things answering their like), placed by tradition and by when it was written. Filled marks you can read in English now; rings the library holds but you cannot read yet; dashed rings it does not hold. Click a mark to see what the work holds, where to start reading and, for most works, a reader’s notes on it.',
    figLabels: ['works you can read in English now', 'works the library holds but you cannot read yet', 'works the library does not hold, each with a place to find it', 'editions listed below, {readable} of them readable'],
    method: 'A canon of 199 works was written by hand for this map, starting from the 105 author pages of a reader’s notes on harmony and adding the works of each tradition those notes had not reached. A script matched each work against the whole catalogue (154,301 records on 22 October 2026) by title, and one model pass (Claude) checked every matched record and dropped those that hold a different work. “Readable” means at least one held edition is public and at least 80% translated (or an English edition at least 80% transcribed). The work panel: where the reader studied the work, the panel gives those notes, condensed, with the passages the reader checked against the page. Otherwise a script took candidate pages from the best readable edition, Claude Sonnet chose two or three passages and wrote the summary, and Claude Opus re-read each passage and removed any that were not the work’s own words on harmony. Every passage was matched word for word against its page on 22 October 2026.',
    limits: 'The canon is a selection, and its weight falls where the library is strongest: Europe and China. Absences were tested by title only, so a text held inside an uncatalogued anthology may be reported as missing, and complete-works editions count as holding each work they contain. Summaries written by a model can be wrong. The passages come from the library’s translations (or from the English original) and link to their page, so you can check them. Editions that are held but not yet public are named without a link.',
    level2: true, l2Topic: 'harmony', history: '/explore/histories/harmony', layers: true, views: true,
    detailHint: 'Click a mark, or a title in the catalogue below, to see what the work holds about harmony and where to start reading.',
  },
  {
    slug: 'magic', word: 'Magic', title: 'A Map of Magic',
    short: 'What people across traditions took magic to be: hidden virtues and sympathy, the stars drawn into images, spirits called and bound, words and names, divination, the witch and her trial, number and machine, and the power of mind, from the Atharvaveda and the Greek magical papyri to Agrippa, Bodin, Frazer and New Thought.',
    eyebrow: 'Canon written and holdings checked 26 October 2026',
    lede: 'What did people think magic is? Each mark is one work about magic, its practice, its theory or the arguments against it, placed by tradition and by when it was written. Filled marks you can read in English now; rings the library holds but you cannot read yet; dashed rings it does not hold. Click a mark to see what the work holds, where to start reading and, for many works, a reader’s notes on it.',
    figLabels: ['works you can read in English now', 'works the library holds but you cannot read yet', 'works the library does not hold, each with a place to find it', 'editions listed below, {readable} of them readable'],
    method: 'A canon of 327 works was written by hand for this map, starting from the 113 author pages of a reader’s notes on magic and the works those notes list as missing, and adding the works of each tradition the notes had not reached. A script matched each work against the whole catalogue (391,590 records on 26 October 2026) by title, and one model pass (Claude) checked every matched record and dropped those that hold a different work. “Readable” means at least one held edition is public and at least 80% translated (or an English edition at least 80% transcribed). The work panel: where the reader studied the work, Claude Opus condensed the reader’s page into the notes shown, using only the statements the reader had checked against the page, and each line links to that page; the reader’s checked passages come first. Otherwise a script took candidate pages from the best readable edition, Claude Sonnet chose two or three passages and wrote the summary, and Gemini re-read each passage and removed any that were not the work’s own words on magic. Every passage was matched word for word against its page on 26 October 2026. The kinds were assigned by Claude from each work’s description and notes, and the stances on each question are Claude’s reading of the reader’s checked statements. The lines of argument, stories, tests and counter-texts were written by hand from the reader’s notes and the pages they cite.',
    limits: 'The canon is a selection, and its weight falls where the library and the reader’s notes are strongest: Latin and vernacular Europe from 1450 to 1750. Grimoires, demonology, natural magic and New Thought are kinds of book given their own rows, not traditions. “Magic” is the map’s word, not always the sources’: see the verdict above. Absences were tested by title only, so a text held inside an uncatalogued anthology may be reported as missing, and complete-works editions count as holding each work they contain. Notes condensed and summaries written by a model can be wrong; every line of a reader’s notes links to the page it rests on, and the passages come from the library’s translations (or from the English original) and link to their page, so you can check them. Editions that are held but not yet public are named without a link.',
    level2: true, l2Topic: 'magic', history: '/explore/histories/magic', layers: true,
    detailHint: 'Click a mark, or a title in the catalogue below, to see what the work holds about magic and where to start reading.',
  },
  {
    slug: 'invention', word: 'Invention', title: 'A Map of Invention',
    short: 'How writers from antiquity to 1800 explained where new things come from: gods and first finders, the sages’ making, wit, chance, method, institutions and the press, from Hesiod and the Xici zhuan to Polydore Vergil, Bacon, Song Yingxing and Condorcet.',
    eyebrow: 'Canon written and holdings checked 9 December 2026',
    lede: 'Where did people think new things come from, and when did novelty become a good? Each mark is one work that says who found an art or how finding happens, placed by tradition and by when it was written. Filled marks you can read in English now; rings the library holds but you cannot read yet; dashed rings it does not hold. Click a mark to see what the work says and where to start reading.',
    figLabels: ['works you can read in English now', 'works the library holds but you cannot read yet', 'works the library does not hold, each with a place to find it', 'editions listed below, {readable} of them readable'],
    method: 'A canon of 166 works was written for this map from the conceptual history of invention on this site: every work its claims cite, and the works of each tradition it names as the places where people explained how new things are found. A script matched each work against the whole catalogue (601,847 records on 9 December 2026) by title, and one model pass (Claude Sonnet) checked every matched record and dropped those that hold a different work. “Readable” means at least one held edition is public and at least 80% translated (or an English edition at least 80% transcribed). The work panel: where the history quotes the work, its quotes come first; a model checked each against its page when the history was written, and each was found again word for word on today’s page. Otherwise a script took candidate pages from the best readable edition, Claude Sonnet chose two or three passages and wrote the summary, and Claude Opus re-read each passage and removed any that were not the work’s own words about finding new things. The eras are the history’s own periods. Every passage was matched word for word against the text its page shows on 9 December 2026; works written in English are quoted as printed, old spelling and long s included.',
    limits: 'The canon is a selection, and its weight falls where the library is strongest: Latin and vernacular Europe, Greek and Roman antiquity, and China. Arabic, Persian, Indian and Hebrew writing on devices and discovery is thin here (11 works), and 18 works are not held at all. “Invention” is the map’s word: the Latin inventio meant finding, and ingenium is wit, not genius. Where the library’s translation of a page renders a key word in a way the history shows to be wrong, that page gives no passage until it is corrected (ten pages). Absences were tested by title only, so a text held inside an uncatalogued anthology may be reported as missing, and complete-works editions count as holding each work they contain. Summaries written by a model can be wrong. The passages come from the library’s translations (or from the English original) and link to their page, so you can check them. Editions that are held but not yet public are named without a link.',
    checkedLabel: 'quoted in the history',
    level2: true, l2Topic: 'invention', history: '/explore/histories/invention',
    // the history's own periods (its essay on the arc) as the eras, on an axis from Hesiod to Malthus
    scale: {
      breaks: [[-800, 0], [-300, 0.1], [400, 0.24], [1300, 0.35], [1500, 0.46], [1620, 0.62], [1700, 0.77], [1810, 1]],
      eras: [[-800, 400, 'Antiquity'], [400, 1500, 'Inheritance, 400–1500'], [1500, 1620, 'Catalogues, 1500–1620'], [1620, 1700, 'Method, 1620–1700'], [1700, 1810, 'Progress, 1700–1800']],
      ticks: [-500, 0, 500, 1000, 1500, 1600, 1700, 1800],
    },
    detailHint: 'Click a mark, or a title in the catalogue below, to see what the work says about finding new things and where to start reading.',
  },
];

export const mapThemeBySlug = (slug: string) => MAP_THEMES.find((t) => t.slug === slug);
/** A map whose concept has a conceptual history is that history's sources view (#7646); /explore/maps/<slug> redirects
 *  there (next.config.ts). The history's concept slug is the map's slug. */
export const sourcesHref = (t: MapTheme) => (t.history ? `${t.history}/sources` : null);
export const mapThemeForConcept = (concept: string) => MAP_THEMES.find((t) => t.history === `/explore/histories/${concept}`);
