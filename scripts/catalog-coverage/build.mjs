#!/usr/bin/env node
/**
 * Build the catalog_coverage collection — a materialized join of:
 *   USTC editions (Supabase) × IIIF scans (import_candidates) × translations (translation_catalogs) × Source Library (books)
 *
 * For every USTC edition (1450–1700), determines:
 *   - Whether a digital scan exists (IIIF)
 *   - Whether a published translation exists
 *   - Whether it's in Source Library (and OCR/translation progress)
 *
 * Usage:
 *   set -a; source .env.production.local; set +a
 *   node scripts/catalog-coverage/build.mjs
 *   node scripts/catalog-coverage/build.mjs --language=Latin --year-min=1450 --year-max=1550
 *   node scripts/catalog-coverage/build.mjs --dry-run
 */

import { MongoClient } from 'mongodb';
import { newPgClient } from '../lib/pg-client.mjs';

// No default address: this script once had Supabase's built in and could only fail after the
// 2026-11-28 switch; now it must be told which database to use (#943).
const SUPABASE_URL = process.env.SUPABASE_URL;
if (!SUPABASE_URL) throw new Error('SUPABASE_URL is not set: run with node --env-file=<env file>');
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY;
const SUPABASE_HEADERS = { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` };

// --- CLI args ---
const args = Object.fromEntries(
  process.argv.slice(2).filter(a => a.startsWith('--'))
    .map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; })
);
const DRY_RUN = 'dry-run' in args;
const LANG_FILTER = args.language || null;
const YEAR_MIN = parseInt(args['year-min']) || 1450;
const YEAR_MAX = parseInt(args['year-max']) || 1700;

// --- Latin → English author aliases (from census-v2) ---
const LATIN_TO_ENGLISH = {
  'ovidius naso': ['ovid'], 'ovidius': ['ovid'],
  'vergilius maro': ['virgil', 'vergil'], 'vergilius': ['virgil'],
  'horatius flaccus': ['horace'], 'horatius': ['horace'],
  'terentius afer': ['terence'], 'terentius': ['terence'],
  'sallustius crispus': ['sallust'], 'sallustius': ['sallust'],
  'plinius secundus': ['pliny'], 'plinius caecilius secundus': ['pliny'], 'plinius': ['pliny'],
  'livius': ['livy'], 'titus livius': ['livy'],
  'suetonius tranquillus': ['suetonius'], 'martialis': ['martial'],
  'juvenalis': ['juvenal'], 'lucanus': ['lucan'], 'statius': ['statius'],
  'curtius rufus': ['curtius'], 'quintilianus': ['quintilian'],
  'lucretius carus': ['lucretius'], 'lucretius': ['lucretius'],
  'persius flaccus': ['persius'], 'persius': ['persius'],
  'petronius arbiter': ['petronius'], 'petronius': ['petronius'],
  'claudianus': ['claudian'], 'caesar': ['caesar'], 'julius caesar': ['caesar'],
  'aristoteles': ['aristotle'], 'plato': ['plato'], 'plutarchus': ['plutarch'],
  'aesopus': ['aesop'], 'homerus': ['homer'], 'euclides': ['euclid'],
  'hippocrates': ['hippocrates'], 'galenus': ['galen'], 'ptolemaeus': ['ptolemy'],
  'josephus flavius': ['josephus'], 'josephus': ['josephus'],
  'augustinus': ['augustine', 'augustin'], 'thomas aquinas': ['aquinas', 'thomas'],
  'thomas de aquino': ['aquinas'], 'boethius': ['boethius'],
  'hieronymus': ['jerome'], 'gregorius magnus': ['gregory'], 'gregorius i': ['gregory'],
  'ambrosius': ['ambrose'], 'chrysostomus': ['chrysostom'],
  'johannes chrysostomus': ['chrysostom'],
  'basilius magnus': ['basil'], 'basilius': ['basil'],
  'origenes': ['origen'], 'tertullianus': ['tertullian'],
  'cyprianus': ['cyprian'], 'beda': ['bede'], 'beda venerabilis': ['bede'],
  'bernardus claraevallensis': ['bernard'], 'bernardus': ['bernard'],
  'anselmus cantuariensis': ['anselm'], 'anselmus': ['anselm'],
  'petrus lombardus': ['lombard', 'peter lombard'],
  'duns scotus': ['scotus', 'duns'],
  'isidorus hispalensis': ['isidore'], 'isidorus': ['isidore'],
  'lactantius': ['lactantius'], 'dionysius areopagita': ['dionysius', 'pseudo-dionysius'],
  'petrarca': ['petrarch'], 'ficinus': ['ficino'], 'marsilius ficinus': ['ficino'],
  'pico della mirandola': ['pico'], 'machiavelli': ['machiavelli'],
  'lutherus': ['luther'], 'calvinus': ['calvin'],
  'justinianus i': ['justinian'], 'justinianus': ['justinian'],
  'erasmus roterodamus': ['erasmus'], 'erasmus': ['erasmus'],
  'morus': ['more', 'thomas more'], 'thomas morus': ['more'],
  'grotius': ['grotius'], 'hugo grotius': ['grotius'],
  'spinoza': ['spinoza'], 'benedictus de spinoza': ['spinoza'],
  'descartes': ['descartes'], 'renatus descartes': ['descartes'],
  'leibnitius': ['leibniz'], 'copernicus': ['copernicus'],
  'vesalius': ['vesalius'], 'kircher': ['kircher'],
  'agrippa': ['agrippa'], 'agrippa von nettesheim': ['agrippa'],
  'hermes trismegistus': ['hermes'], 'iamblichus': ['iamblichus'],
  'proclus': ['proclus'], 'plotinus': ['plotinus'], 'porphyrius': ['porphyry'],
};

// --- Helpers ---

function extractSurname(author) {
  if (!author || author === 'Unknown') return null;
  const cleaned = author.replace(/&amp;/g, '&').replace(/<[^>]*>/g, '').trim();
  const commaIdx = cleaned.indexOf(',');
  if (commaIdx > 0) return cleaned.substring(0, commaIdx).trim().toLowerCase();
  const parts = cleaned.split(/\s+/);
  return parts[parts.length - 1].toLowerCase();
}

function normalizeTitle(title) {
  if (!title) return '';
  return title.toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function workClusterId(surname, title) {
  const normTitle = normalizeTitle(title).split(' ').slice(0, 6).join(' ');
  return `${surname || 'unknown'}::${normTitle || 'untitled'}`;
}

function titleWordOverlap(a, b) {
  if (!a || !b) return 0;
  const wordsA = new Set(normalizeTitle(a).split(' ').filter(w => w.length > 2));
  const wordsB = new Set(normalizeTitle(b).split(' ').filter(w => w.length > 2));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let overlap = 0;
  for (const w of wordsA) if (wordsB.has(w)) overlap++;
  return overlap / Math.min(wordsA.size, wordsB.size);
}

// --- Phase 1: Load MongoDB lookups ---

// Build bidirectional alias map from entity_aliases collection
// Maps each surname variant → set of all other known surname variants for the same person
async function loadAuthorAliasMap(db) {
  const aliases = await db.collection('entity_aliases').find(
    { type: 'person' },
    { projection: { alias_lower: 1, canonical_name: 1 } }
  ).toArray();

  // Group aliases by canonical name
  const byCanonical = new Map();
  for (const a of aliases) {
    const canonical = (a.canonical_name || '').toLowerCase().trim();
    if (!canonical) continue;
    if (!byCanonical.has(canonical)) byCanonical.set(canonical, new Set());
    byCanonical.get(canonical).add(a.alias_lower);
    // Also add the canonical name's surname
    const canonSurname = extractSurname(canonical);
    if (canonSurname) byCanonical.get(canonical).add(canonSurname);
  }

  // Build surname → all related surnames
  const surnameAliases = new Map();
  for (const [canonical, aliasSet] of byCanonical) {
    // Extract surname from each alias
    const surnames = new Set();
    for (const alias of aliasSet) {
      const s = extractSurname(alias);
      if (s && s.length >= 3) surnames.add(s);
    }
    // Also add first-word variants
    const expanded = new Set(surnames);
    for (const s of surnames) {
      const fw = s.split(/\s+/)[0];
      if (fw !== s && fw.length >= 3) expanded.add(fw);
    }
    // Map each surname to all others
    for (const s of expanded) {
      if (!surnameAliases.has(s)) surnameAliases.set(s, new Set());
      for (const other of expanded) surnameAliases.get(s).add(other);
    }
  }

  // Also add LATIN_TO_ENGLISH entries
  for (const [latin, englishForms] of Object.entries(LATIN_TO_ENGLISH)) {
    const allForms = [latin, ...englishForms].map(f => f.toLowerCase().trim());
    for (const f of allForms) {
      if (!surnameAliases.has(f)) surnameAliases.set(f, new Set());
      for (const other of allForms) surnameAliases.get(f).add(other);
    }
  }

  console.log(`  ${aliases.length} entity aliases → ${surnameAliases.size} surname mappings`);
  return surnameAliases;
}

async function loadScanLookup(db) {
  console.log('Loading IIIF scan candidates (paginated)...');
  const byAuthorDecade = new Map();
  const byUstcId = new Map();
  let total = 0, withUstc = 0;

  const col = db.collection('import_candidates');
  const PAGE_SIZE = 10000;
  let lastId = null;

  while (true) {
    const filter = { status: { $in: ['discovered', 'imported'] } };
    if (lastId) filter._id = { $gt: lastId };

    const batch = await col.find(filter, {
      projection: { author: 1, title: 1, date_earliest: 1, source: 1, manifest_url: 1, viewer_url: 1, ustc_id: 1, status: 1 },
    }).sort({ _id: 1 }).limit(PAGE_SIZE).toArray();

    if (batch.length === 0) break;

    for (const c of batch) {
      total++;
      if (c.ustc_id) { byUstcId.set(c.ustc_id, c); withUstc++; }

      const surname = extractSurname(c.author);
      if (!surname || surname.length < 2) continue;
      const decade = c.date_earliest ? Math.floor(c.date_earliest / 10) * 10 : null;
      if (!decade) continue;

      const quality = c.scan_quality || (c.source === 'ia_microfilm' ? 'low' : ['bsb', 'erara'].includes(c.source) ? 'high' : 'medium');
      const slim = { _id: c._id, title: c.title, source: c.source, manifest_url: c.manifest_url, viewer_url: c.viewer_url, status: c.status, scan_quality: quality };
      const key = `${surname}:${decade}`;
      if (!byAuthorDecade.has(key)) byAuthorDecade.set(key, []);
      byAuthorDecade.get(key).push(slim);
      // Also index Latin/Italian-stripped variant so ficinus→ficin matches ficino→ficin
      const stripped = surname.replace(/(us|is|ius|inus|o)$/, '');
      if (stripped !== surname && stripped.length >= 3) {
        const strippedKey = `${stripped}:${decade}`;
        if (!byAuthorDecade.has(strippedKey)) byAuthorDecade.set(strippedKey, []);
        byAuthorDecade.get(strippedKey).push(slim);
      }
      // Also index first word of multi-word surnames (e.g. "agrippa von nettesheim" → "agrippa")
      const firstWord = surname.split(/\s+/)[0];
      if (firstWord !== surname && firstWord.length >= 3) {
        const fwKey = `${firstWord}:${decade}`;
        if (!byAuthorDecade.has(fwKey)) byAuthorDecade.set(fwKey, []);
        byAuthorDecade.get(fwKey).push(slim);
      }
    }

    lastId = batch[batch.length - 1]._id;
    process.stdout.write(`  ${total.toLocaleString()} loaded...\r`);
  }

  console.log(`  ${total.toLocaleString()} candidates loaded, ${byAuthorDecade.size.toLocaleString()} author-decade blocks, ${withUstc.toLocaleString()} with ustc_id`);
  return { byAuthorDecade, byUstcId };
}

async function loadTranslationLookup(db) {
  console.log('Loading translation catalogs...');
  const catalogs = await db.collection('translation_catalogs').find({}, {
    projection: { author_surname: 1, canonical_work_normalized: 1, source: 1 }
  }).toArray();

  // Build alias lookup: USTC surname → set of catalog surnames to check
  const aliasMap = new Map();
  for (const [latin, englishForms] of Object.entries(LATIN_TO_ENGLISH)) {
    for (const key of [latin, latin.split(' ')[0]]) {
      const k = key.toLowerCase().trim();
      if (!aliasMap.has(k)) aliasMap.set(k, new Set());
      for (const eng of englishForms) aliasMap.get(k).add(eng.toLowerCase().trim());
    }
  }

  const bySurname = new Map();
  for (const c of catalogs) {
    const surname = (c.author_surname || '').toLowerCase().trim();
    if (!surname || surname.length < 2) continue;
    if (!bySurname.has(surname)) bySurname.set(surname, []);
    bySurname.get(surname).push({
      work: (c.canonical_work_normalized || '').toLowerCase().trim(),
      source: c.source,
    });
  }

  console.log(`  ${catalogs.length.toLocaleString()} records, ${bySurname.size.toLocaleString()} author surnames`);
  return { bySurname, aliasMap };
}

async function loadSourceLibraryLookup(db) {
  console.log('Loading Source Library books...');
  const books = await db.collection('books').find(
    { hidden: { $ne: true } },
    { projection: { id: 1, ustc_id: 1, title: 1, author: 1, published: 1, pages_count: 1, pages_ocr: 1, pages_translated: 1, catalog_refs: 1 } }
  ).toArray();

  const byUstcId = new Map();
  const byCatalogRef = new Map();

  for (const b of books) {
    if (b.ustc_id) byUstcId.set(String(b.ustc_id), b);
    if (b.catalog_refs) {
      for (const ref of b.catalog_refs) {
        if (ref.source === 'ustc') byCatalogRef.set(String(ref.ustc_id || ref.record_id), b);
      }
    }
  }

  // Also index by author surname + decade for fuzzy matching
  const byAuthorDecade = new Map();
  for (const b of books) {
    const surname = extractSurname(b.author);
    if (!surname || surname.length < 2) continue;
    const year = parseInt(b.published);
    if (!year || year < 1400 || year > 1800) continue;
    const decade = Math.floor(year / 10) * 10;
    const key = `${surname}:${decade}`;
    if (!byAuthorDecade.has(key)) byAuthorDecade.set(key, []);
    byAuthorDecade.get(key).push(b);
  }

  console.log(`  ${books.length.toLocaleString()} books, ${byUstcId.size.toLocaleString()} with ustc_id, ${byAuthorDecade.size.toLocaleString()} author-decade blocks`);
  return { byUstcId, byCatalogRef, byAuthorDecade, total: books.length };
}

// --- Phase 2: Match functions ---

function findScan(ustcEdition, scanLookup, authorAliases) {
  const ustcId = ustcEdition.id;

  // Direct USTC ID match
  if (scanLookup.byUstcId.has(ustcId)) {
    const c = scanLookup.byUstcId.get(ustcId);
    return {
      has_iiif_scan: true,
      scan_sources: [c.source],
      scan_quality: c.scan_quality || 'medium',
      iiif_manifest_url: c.manifest_url,
      viewer_url: c.viewer_url,
      import_candidate_id: c._id,
      imported_to_sl: c.status === 'imported',
      match_method: 'ustc_id',
    };
  }

  // Blocking match: author surname + decade (check adjacent decades too)
  const surname = extractSurname(ustcEdition.author_1);
  if (!surname || !ustcEdition.year) return null;

  const decade = Math.floor(ustcEdition.year / 10) * 10;
  // Try exact surname and Latin/Italian-stripped variants, across 3 decades
  const surnameVariants = new Set([surname]);
  const stripped = surname.replace(/(us|is|ius|inus|o)$/, '');
  if (stripped !== surname && stripped.length >= 3) surnameVariants.add(stripped);
  // First word of multi-word surnames (e.g. "agrippa von nettesheim" → "agrippa")
  const firstWord = surname.split(/\s+/)[0];
  if (firstWord !== surname && firstWord.length >= 3) surnameVariants.add(firstWord);
  // Entity aliases (e.g. "marsilius ficinus" → "ficino", "marsilio ficino")
  if (authorAliases) {
    for (const s of [...surnameVariants]) {
      const aliases = authorAliases.get(s);
      if (aliases) for (const a of aliases) surnameVariants.add(a);
    }
  }

  let candidates = [];
  for (const s of surnameVariants) {
    for (const d of [decade, decade - 10, decade + 10]) {
      const found = scanLookup.byAuthorDecade.get(`${s}:${d}`);
      if (found) candidates.push(...found);
    }
  }

  // Score candidates and prefer higher quality when scores are close
  const QUALITY_RANK = { high: 3, medium: 2, low: 1 };
  let bestMatch = null;
  let bestScore = 0;
  let bestQuality = 0;
  for (const c of candidates) {
    const score = titleWordOverlap(ustcEdition.title, c.title);
    const qRank = QUALITY_RANK[c.scan_quality] || 1;
    // Prefer higher score; break ties by quality
    if (score > bestScore || (score === bestScore && qRank > bestQuality)) {
      bestScore = score;
      bestMatch = c;
      bestQuality = qRank;
    }
  }

  if (bestMatch && bestScore >= 0.4) {
    return {
      has_iiif_scan: true,
      scan_sources: [bestMatch.source],
      scan_quality: bestMatch.scan_quality || 'medium',
      iiif_manifest_url: bestMatch.manifest_url,
      viewer_url: bestMatch.viewer_url,
      import_candidate_id: bestMatch._id,
      imported_to_sl: bestMatch.status === 'imported',
      match_method: 'title_similarity',
      match_score: bestScore,
    };
  }

  return null;
}

function findTranslation(ustcEdition, translationLookup) {
  const surname = extractSurname(ustcEdition.author_1);
  if (!surname) return null;

  // Direct surname match
  let entries = translationLookup.bySurname.get(surname);

  // Alias match
  if (!entries) {
    const aliases = translationLookup.aliasMap.get(surname);
    if (aliases) {
      entries = [];
      for (const alias of aliases) {
        const found = translationLookup.bySurname.get(alias);
        if (found) entries.push(...found);
      }
      if (entries.length === 0) entries = null;
    }
  }

  if (!entries || entries.length === 0) return null;

  const sources = [...new Set(entries.map(e => e.source))];
  const works = [...new Set(entries.map(e => e.work).filter(w => w))];
  return {
    has_english_translation: true,
    translation_sources: sources,
    translated_works_count: works.length,
  };
}

function findSourceLibrary(ustcEdition, slLookup) {
  const ustcId = String(ustcEdition.id);
  let book = slLookup.byUstcId.get(ustcId) || slLookup.byCatalogRef.get(ustcId);

  // Fuzzy match by author surname + decade + title similarity
  if (!book) {
    const surname = extractSurname(ustcEdition.author_1);
    if (surname && ustcEdition.year) {
      const decade = Math.floor(ustcEdition.year / 10) * 10;
      const candidates = slLookup.byAuthorDecade.get(`${surname}:${decade}`) || [];
      let bestScore = 0;
      for (const c of candidates) {
        const score = titleWordOverlap(ustcEdition.title, c.title);
        if (score > bestScore) { bestScore = score; book = c; }
      }
      if (bestScore < 0.4) book = null;
    }
  }

  if (!book) return null;

  const pagesCount = book.pages_count || 0;
  const pagesOcr = book.pages_ocr || 0;
  const pagesTranslated = book.pages_translated || 0;

  return {
    source_library_id: book.id,
    ocr_status: pagesOcr === 0 ? 'none' : pagesOcr >= pagesCount ? 'complete' : 'partial',
    translation_status: pagesTranslated === 0 ? 'none' : pagesTranslated >= pagesCount ? 'complete' : 'partial',
    sl_translation_percent: pagesCount > 0 ? Math.round((pagesTranslated / pagesCount) * 100) : 0,
    sl_ocr_percent: pagesCount > 0 ? Math.round((pagesOcr / pagesCount) * 100) : 0,
  };
}

// --- Phase 3: Pull USTC and build coverage ---

async function fetchUstcBatch(language, yearStart, yearEnd, offset, limit = 1000) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/ustc_editions`);
  url.searchParams.set('select', 'id,sn,title,author_1,year,language_1,place,format,classification_1');
  if (language) url.searchParams.set('language_1', `eq.${language}`);
  url.searchParams.set('year', `gte.${yearStart}`);
  url.searchParams.set('and', `(year.lte.${yearEnd})`);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('offset', String(offset));
  url.searchParams.set('order', 'id');

  const res = await fetch(url.toString(), { headers: SUPABASE_HEADERS, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  return res.json();
}

// Fetch all editions for a year range, retrying with smaller windows on timeout
async function fetchYearRange(language, yearStart, yearEnd) {
  const results = [];
  let offset = 0;

  while (true) {
    try {
      const data = await fetchUstcBatch(language, yearStart, yearEnd, offset);
      if (data.length === 0) break;
      results.push(...data);
      offset += 1000;
      if (data.length < 1000) break;
    } catch (err) {
      // If 5-year window times out, split into individual years
      if (yearEnd - yearStart > 0 && err.message?.includes('timeout')) {
        for (let y = yearStart; y <= yearEnd; y++) {
          const yearResults = await fetchYearRange(language, y, y);
          results.push(...yearResults);
        }
        return results;
      }
      // Single year timeout or other error — log and skip
      console.error(`  Error fetching ${language} ${yearStart}-${yearEnd} offset ${offset}: ${err.message}`);
      break;
    }
  }

  return results;
}

async function buildCoverage(db, pgClient, scanLookup, translationLookup, slLookup, authorAliases) {
  const languages = LANG_FILTER ? [LANG_FILTER] : ['Latin', 'German', 'French', 'Italian', 'Dutch', 'Spanish', 'Portuguese', 'English', 'Greek'];

  let totalProcessed = 0;
  let totalWithScan = 0;
  let totalWithTranslation = 0;
  let totalInSL = 0;

  const stats = {};

  for (const language of languages) {
    let langEditions = 0;
    let langScans = 0;
    let langScansHigh = 0;
    let langScansMedium = 0;
    let langScansLow = 0;
    let langTranslations = 0;
    let langSL = 0;

    console.log(`\n--- ${language} (${YEAR_MIN}–${YEAR_MAX}) ---`);

    for (let y = YEAR_MIN; y <= YEAR_MAX; y += 5) {
      const yEnd = Math.min(y + 4, YEAR_MAX);
      const batch = await fetchYearRange(language, y, yEnd);

      if (batch.length === 0) continue;

      // Match each edition
      const docs = [];
      for (const edition of batch) {
        const surname = extractSurname(edition.author_1);
        const scan = findScan(edition, scanLookup, authorAliases);
        // English editions are already in a modern language — skip translation matching
        const lang = edition.language_1 || language;
        const translation = lang === 'English' ? null : findTranslation(edition, translationLookup);
        const sl = findSourceLibrary(edition, slLookup);

        const doc = {
          ustc_id: edition.sn,
          title: edition.title || '',
          author: edition.author_1 || '',
          author_surname: surname || '',
          year: edition.year,
          language: edition.language_1 || language,
          place: edition.place || '',
          format: edition.format || '',
          classification: edition.classification_1 || '',
          work_cluster_id: workClusterId(surname, edition.title),

          // Scan
          has_iiif_scan: !!scan,
          scan_sources: scan?.scan_sources || [],
          scan_quality: scan?.scan_quality || null,
          iiif_manifest_url: scan?.iiif_manifest_url || null,
          viewer_url: scan?.viewer_url || null,
          scan_match_method: scan?.match_method || null,
          scan_match_score: scan?.match_score || null,

          // Translation
          has_english_translation: !!translation,
          translation_sources: translation?.translation_sources || [],

          // Source Library
          source_library_id: sl?.source_library_id || null,
          in_source_library: !!sl,
          ocr_status: sl?.ocr_status || null,
          translation_status: sl?.translation_status || null,
          sl_translation_percent: sl?.sl_translation_percent ?? null,
          sl_ocr_percent: sl?.sl_ocr_percent ?? null,

          built_at: new Date(),
        };

        docs.push(doc);
        if (scan) {
          langScans++;
          if (scan.scan_quality === 'high') langScansHigh++;
          else if (scan.scan_quality === 'low') langScansLow++;
          else langScansMedium++;
        }
        if (translation) langTranslations++;
        if (sl) langSL++;
      }

      langEditions += docs.length;

      // Batch UPDATE to Supabase Postgres
      if (!DRY_RUN && docs.length > 0) {
        // Use unnest arrays for efficient batch update (no param count limit)
        const sns = [], scans = [], trans = [], inSls = [], scanSrcs = [], sqs = [], slIds = [], wcIds = [], slPcts = [];
        for (const d of docs) {
          sns.push(typeof d.ustc_id === 'number' ? d.ustc_id : parseInt(d.ustc_id) || 0);
          scans.push(d.has_iiif_scan);
          trans.push(d.has_english_translation);
          inSls.push(d.in_source_library);
          scanSrcs.push(d.scan_sources?.length ? `{${d.scan_sources.join(',')}}` : null);
          sqs.push(d.scan_quality);
          slIds.push(d.source_library_id);
          wcIds.push(d.work_cluster_id);
          slPcts.push(d.sl_translation_percent);
        }

        const sql = `
          UPDATE ustc_editions SET
            has_iiif_scan = v.has_scan,
            has_english_translation = v.has_trans,
            in_source_library = v.in_sl,
            scan_quality = v.sq,
            source_library_id = v.sl_id,
            work_cluster_id = v.wc_id,
            sl_translation_percent = v.sl_pct,
            coverage_built_at = NOW()
          FROM unnest($1::integer[], $2::boolean[], $3::boolean[], $4::boolean[], $5::text[], $6::text[], $7::text[], $8::smallint[])
            AS v(sn, has_scan, has_trans, in_sl, sq, sl_id, wc_id, sl_pct)
          WHERE ustc_editions.sn = v.sn
        `;

        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await pgClient.query(sql, [sns, scans, trans, inSls, sqs, slIds, wcIds, slPcts]);
            break;
          } catch (err) {
            const msg = String(err.message || err);
            if (attempt < 2 && (msg.includes('timeout') || msg.includes('ECONNRESET'))) {
              console.error(`\n  PG write error, retry ${attempt + 1}/3: ${msg.slice(0, 100)}`);
              await new Promise(r => setTimeout(r, 3000 * (attempt + 1)));
            } else {
              throw err;
            }
          }
        }
      }

      if ((y - YEAR_MIN) % 25 === 0 || y + 5 > YEAR_MAX) {
        process.stdout.write(`  ${y}-${yEnd}: ${langEditions.toLocaleString()} editions (${langScans} scans, ${langTranslations} translations, ${langSL} SL)\r`);
      }
    }

    console.log(`\n  ${language}: ${langEditions.toLocaleString()} editions | ${langScans.toLocaleString()} scans (${(langEditions > 0 ? langScans / langEditions * 100 : 0).toFixed(1)}%) | ${langTranslations.toLocaleString()} with translations (${(langEditions > 0 ? langTranslations / langEditions * 100 : 0).toFixed(1)}%)`);

    stats[language] = { editions: langEditions, scans: langScans, scansHigh: langScansHigh, scansMedium: langScansMedium, scansLow: langScansLow, translations: langTranslations, inSL: langSL };
    totalProcessed += langEditions;
    totalWithScan += langScans;
    totalWithTranslation += langTranslations;
    totalInSL += langSL;
  }

  // Compute work-level stats from Supabase
  let worksStats = null;
  if (!DRY_RUN) {
    console.log('\nComputing work-level stats...');
    const worksResult = await pgClient.query(`
      SELECT
        count(DISTINCT work_cluster_id) AS total_works,
        count(DISTINCT work_cluster_id) FILTER (WHERE has_iiif_scan) AS works_with_scan,
        count(DISTINCT work_cluster_id) FILTER (WHERE has_english_translation) AS works_with_translation,
        count(DISTINCT work_cluster_id) FILTER (WHERE in_source_library) AS works_in_sl,
        count(DISTINCT work_cluster_id) FILTER (WHERE has_iiif_scan AND NOT has_english_translation) AS works_scanned_not_translated,
        count(DISTINCT work_cluster_id) FILTER (WHERE NOT has_iiif_scan AND NOT has_english_translation) AS works_neither
      FROM ustc_editions
      WHERE work_cluster_id IS NOT NULL
    `);
    worksStats = worksResult.rows[0] || {};
    // Convert bigint strings to numbers
    for (const k of Object.keys(worksStats)) worksStats[k] = Number(worksStats[k]);
    console.log(`  ${worksStats.total_works?.toLocaleString()} distinct works, ${worksStats.works_with_scan?.toLocaleString()} scanned, ${worksStats.works_with_translation?.toLocaleString()} translated`);
  }

  // Store build metadata in MongoDB (still needed for progress page until fully migrated)
  if (!DRY_RUN) {
    try {
      await db.collection('catalog_coverage_meta').updateOne(
        { _id: 'latest_build' },
        { $set: {
          built_at: new Date(),
          year_range: [YEAR_MIN, YEAR_MAX],
          languages: LANG_FILTER ? [LANG_FILTER] : languages,
          total_editions: totalProcessed,
          total_with_scan: totalWithScan,
          total_with_translation: totalWithTranslation,
          total_in_source_library: totalInSL,
          stats,
          works: worksStats,
          storage: 'supabase',
        }},
        { upsert: true }
      );
    } catch (err) {
      console.error(`  MongoDB meta write failed (non-fatal): ${err.message?.slice(0, 100)}`);
    }
  }

  return { totalProcessed, totalWithScan, totalWithTranslation, totalInSL, stats };
}

// --- Main ---

async function main() {
  console.log('=== Catalog Coverage Builder ===');
  console.log(`Year range: ${YEAR_MIN}–${YEAR_MAX}`);
  console.log(`Language: ${LANG_FILTER || 'all'}`);
  console.log(`Dry run: ${DRY_RUN}\n`);

  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI required'); process.exit(1); }
  const pgUrl = process.env.SUPABASE_DB_URL;
  if (!pgUrl) { console.error('SUPABASE_DB_URL required'); process.exit(1); }

  const client = new MongoClient(uri, {
    maxPoolSize: 3,
    serverSelectionTimeoutMS: 30_000,
    connectTimeoutMS: 30_000,
    socketTimeoutMS: 120_000,
    maxIdleTimeMS: 120_000,
  });
  await client.connect();
  const db = client.db('bookstore');

  const pgClient = newPgClient({ connectionString: pgUrl });
  await pgClient.connect();
  console.log('Connected to Supabase Postgres');

  try {
    // Phase 1: Load lookups from MongoDB (scans, translations, SL books, aliases)
    const authorAliases = await loadAuthorAliasMap(db);
    const scanLookup = await loadScanLookup(db);
    const translationLookup = await loadTranslationLookup(db);
    const slLookup = await loadSourceLibraryLookup(db);

    // Phase 2: Build coverage — reads USTC from Supabase REST, writes results to Supabase Postgres
    const start = Date.now();
    const results = await buildCoverage(db, pgClient, scanLookup, translationLookup, slLookup, authorAliases);
    const elapsed = ((Date.now() - start) / 1000).toFixed(0);

    // Summary
    console.log('\n' + '='.repeat(60));
    console.log('  CATALOG COVERAGE BUILD COMPLETE');
    console.log('='.repeat(60));
    console.log(`  Total editions:       ${results.totalProcessed.toLocaleString()}`);
    console.log(`  With digital scan:    ${results.totalWithScan.toLocaleString()} (${(results.totalWithScan / results.totalProcessed * 100).toFixed(1)}%)`);
    console.log(`  With translation:     ${results.totalWithTranslation.toLocaleString()} (${(results.totalWithTranslation / results.totalProcessed * 100).toFixed(1)}%)`);
    console.log(`  In Source Library:     ${results.totalInSL.toLocaleString()} (${(results.totalInSL / results.totalProcessed * 100).toFixed(1)}%)`);
    console.log(`  Elapsed:              ${elapsed}s`);
    if (DRY_RUN) console.log('  (DRY RUN — nothing written)');
  } finally {
    await client.close();
    await pgClient.end();
  }
}

main().catch(err => { console.error(err); process.exit(1); });
