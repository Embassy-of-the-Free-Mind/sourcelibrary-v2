// The derived layer of a picture (#1358): browse topics, typed named things, kind and technique, read from the
// picture's STORED TEXT (description, museum description, type, book title). It never opens an image, so when a list
// changes the layer is re-run from the text alone.
//
// PRIOR ART: scripts/maintenance/map-image-subjects.mjs maps raw `metadata.subjects` STRINGS onto the same 127 term ids
//   (src/data/image-subjects.json) and drops any id not on the list; this module does the same for a picture's free text,
//   which the OCR-read rows have and the subject map cannot reach (they carry no tags). The typed-thing axes are the table
//   in #1353 (comment 7258294802 and after); the picture-meaning-1353 job had no branch or PR with a shape to reuse when
//   this was written (2026-11-29). Iconclass is retired (v2#5012): no code is asked for.
//
// The stored sub-document (`gallery_images.derived`, one field, never a per-axis top-level field; field-sprawl.md):
//   { version, model, derived_at, topics: [term id], things: [{ name, type, entity_id? }], kind, technique, thin }

/** Bump when the prompt, a list or the parse rules change; the sweep writes only rows whose version differs. */
export const DERIVE_VERSION = 'pd-1';

/** What the thing is. One list for book pictures and museum artworks (artworks' enrichment.genre values come first). */
export const PICTURE_KINDS = Object.freeze([
  'religious', 'mythological', 'scientific', 'allegory', 'portrait', 'genre-scene', 'emblem', 'architectural',
  'landscape', 'anatomical', 'map', 'botanical', 'zoological', 'diagram', 'table', 'title-page', 'printers-device',
  'heraldic', 'decorative', 'other',
]);
/** Kinds that are not pictures a reader looks for (#1358: "the derived layer's kind should say so"). */
export const NOT_PICTURE_KINDS = Object.freeze(['initial', 'ornament', 'binding', 'stamp', 'bookplate', 'library-mark', 'text-only']);
export const KINDS = Object.freeze([...PICTURE_KINDS, ...NOT_PICTURE_KINDS]);
export const isPictureKind = (kind) => !NOT_PICTURE_KINDS.includes(kind);

/** How it was made, when the text says so. null when it does not. */
export const TECHNIQUES = Object.freeze(['woodcut', 'engraving', 'etching', 'mezzotint', 'lithograph', 'drawing', 'painting', 'illumination', 'photograph', 'typeset']);

/** The typed axes of #1353. Subject is the topics list; kind and technique are their own fields. */
export const THING_TYPES = Object.freeze(['motif', 'person', 'place', 'scene', 'object', 'work']);

/**
 * Groups a reader searches by name, implied by any member the text names. A function of the things and a list, so it
 * runs in validateDerived and needs no model call. Only motif-typed members count ("Leo" the pope is a person).
 */
export const GROUPS = Object.freeze({
  zodiac: ['aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo', 'libra', 'scorpio', 'scorpius', 'sagittarius', 'capricorn', 'capricornus', 'aquarius', 'pisces'],
});

/** Caps: a description of 184 characters names a handful of things; a long list is the model padding. */
export const MAX_TOPICS = 4;
export const MAX_THINGS = 40; // 20 cut a 25-panel bestiary's pelican (#1358 regression; 6 of 869 rows sat at 20, the bestiary at 30 too)

/** A term list for the prompt, from src/data/image-subjects.json's shape. */
export function vocabLines(vocab) {
  return vocab.categories.map((c) => c.terms.map((t) => `${t.id} = ${t.label}`).join('\n')).join('\n');
}

export function termIdSet(vocab) {
  return new Set(vocab.categories.flatMap((c) => c.terms.map((t) => t.id)));
}

/**
 * The categorizer's prompt for a batch. items: [{ key, type, book_title, description, museum_description }].
 * The book title is context for a name the text uses (an emblem book's motto, a herbal's plant), never a source of topics.
 */
export function buildPrompt(items, vocab) {
  const rows = items.map((it) => JSON.stringify({
    key: it.key,
    type: it.type || null,
    book: it.book_title ? String(it.book_title).slice(0, 160) : null,
    text: [it.description, it.museum_description].filter((s) => typeof s === 'string' && s.trim()).join(' || '),
  }));
  return `You sort pictures from early-modern books into browse topics and pull out the named things in them. You see only each picture's stored TEXT (a description written by someone who looked at it, and its type); you cannot see the picture. Use only what the text says or plainly implies. Never guess past it.

For each picture return:
- "topics": 0 to ${MAX_TOPICS} term ids from TOPICS below that a reader browsing for this picture would expect to find it under. Only ids from the list, exactly as written. Choose from what the text says the picture shows, not from the book's title alone. A printer's device, an initial, an ornament or a bookplate gets "books.*" topics (or none), not the book's subject.
- "things": every specific thing the text names that a reader might search for, each with a type:
    motif  = a symbol or recurring image (ouroboros, pelican, caduceus, hexagram, zodiac sign "Aries", tree of life, skull as memento mori, rose cross, phoenix)
    person = a named person, god, saint or legendary figure (Paracelsus, Hermes Trismegistus, Christ, the Virgin Mary, Saturn the god, Mary Magdalene)
    place  = a named place (Rome, the river Nile, Jerusalem)
    scene  = a named story or event (Annunciation, Crucifixion, Tower of Babel, Flight into Egypt, Judgement of Paris)
    object = a kind of object people search for by name (armillary sphere, astrolabe, alembic, athanor, celestial globe, compass, tarot card, cannon)
    work   = a named book or work that the picture reproduces or illustrates (Splendor Solis, Euclid's Elements)
  Be thorough: every figure, animal, plant, object and symbol the text names is a thing, in every kind of picture, including printer's devices, ornaments and scientific plates (a dolphin's skull gives "skull"; skulls on stakes give "skull"; a printer's device with a caduceus gives "caduceus"). Animals and named plants are motifs (lion, dragon, pelican, serpent, rose, lily).
  Name the group as well as its members: a ring of zodiac signs gives "zodiac" and each sign named; the planets' symbols give each planet.
  When the text hedges between two names ("pelican/phoenix", "trumpet or caduceus"), give both.
  Include a person the text names as the picture's maker or owner (an engraver's signature, a printer whose device it is, the sitter of a portrait), a work the text names as the picture's source (Cellarius's Harmonia Macrocosmica), and the objects the text mentions that have a usual name (telescope, globe, guitar, ship, sword, crown, compass, hourglass).
  Use the usual English name, capitalised as a name ("Hermes Trismegistus", "armillary sphere"). Leave out generic words (man, woman, figure, people, tree, building, border, frame, text, letters, lines, circle). Leave out the book's own title unless the text says the picture reproduces another work. Planets are motifs ("Saturn" as a planet symbol) unless the text makes them gods (person). At most ${MAX_THINGS}.
- "kind": one of ${KINDS.join(', ')}. Use initial, ornament, binding, stamp, bookplate, library-mark or text-only when the text shows it is not a picture a reader would look for (a decorated initial letter with no scene, a headpiece or tailpiece, a book cover, a library stamp, a shelf mark, a block of text). A historiated initial with a scene takes the scene's kind.
- "technique": one of ${TECHNIQUES.join(', ')}, only when the text or type says how it was made; otherwise null.
- "thin": true when the text is too short or vague to say what is shown (e.g. "An illustration."), else false.

TOPICS (id = label):
${vocabLines(vocab)}

PICTURES (one JSON object per line):
${rows.join('\n')}

Answer with ONE JSON object and nothing else, keyed by each picture's "key":
{"<key>": {"topics": [...], "things": [{"name": "...", "type": "..."}], "kind": "...", "technique": null, "thin": false}, ...}`;
}

/** The first top-level JSON object in a model reply, or null. */
export function extractJson(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

/** Unicode-safe fold for comparing names: NFKD, marks dropped, lowercase, letters and digits of every script kept. */
export function foldName(s) {
  if (typeof s !== 'string') return '';
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/['’ʻʼ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * One picture's reply, checked against the lists. Unknown topic ids, thing types and kinds are DROPPED or set to a
 * neutral value, never kept; a reply that is not an object returns null (the picture is retried, not stored empty).
 */
export function validateDerived(raw, vocabIds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const dropped = { topics: 0, things: 0 };
  const topics = [];
  for (const t of Array.isArray(raw.topics) ? raw.topics : []) {
    if (typeof t === 'string' && vocabIds.has(t.trim())) { if (!topics.includes(t.trim())) topics.push(t.trim()); }
    else dropped.topics++;
  }
  const things = [];
  const seen = new Set();
  for (const th of Array.isArray(raw.things) ? raw.things : []) {
    const name = typeof th?.name === 'string' ? th.name.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    const type = typeof th?.type === 'string' ? th.type.trim().toLowerCase() : '';
    const key = foldName(name);
    if (!key || !THING_TYPES.includes(type)) { dropped.things++; continue; }
    if (seen.has(`${type}:${key}`)) continue;
    seen.add(`${type}:${key}`);
    things.push({ name, type });
  }
  for (const [group, members] of Object.entries(GROUPS)) {
    const has = things.some((t) => t.type === 'motif' && members.includes(foldName(t.name).replace(/^the /, '').replace(/ sign$/, '')));
    if (has && !seen.has(`motif:${group}`)) { seen.add(`motif:${group}`); things.unshift({ name: group, type: 'motif' }); }
  }
  const kindRaw = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : '';
  const kind = KINDS.includes(kindRaw) ? kindRaw : 'other';
  const techRaw = typeof raw.technique === 'string' ? raw.technique.trim().toLowerCase() : '';
  const technique = TECHNIQUES.includes(techRaw) ? techRaw : null;
  return {
    topics: topics.slice(0, MAX_TOPICS),
    things: things.slice(0, MAX_THINGS),
    kind,
    technique,
    thin: raw.thin === true,
    dropped,
  };
}

/** Parse a batch reply into Map(key -> validated layer). Keys the reply left out are absent (retry them). */
export function parseBatch(text, keys, vocabIds) {
  const obj = extractJson(text);
  const out = new Map();
  if (!obj || typeof obj !== 'object') return out;
  for (const k of keys) {
    const v = validateDerived(obj[k], vocabIds);
    if (v) out.set(k, v);
  }
  return out;
}

/** The stored sub-document. `entity_id` on a thing is added by matchEntities, never by the model. */
export function toStored(v, { model, at = new Date() }) {
  return {
    version: DERIVE_VERSION,
    model,
    derived_at: at,
    topics: v.topics,
    things: v.things.map((t) => (t.entity_id ? { name: t.name, type: t.type, entity_id: t.entity_id } : { name: t.name, type: t.type })),
    kind: v.kind,
    technique: v.technique,
    thin: v.thin,
  };
}

/** Which `entities.type` a thing type may match. Motifs, scenes and objects live as concepts there. */
const ENTITY_TYPES = { person: ['person'], place: ['place'], motif: ['concept'], scene: ['concept'], object: ['concept'], work: ['concept'] };

/** Exact-name forms to look up: as given, Title Case, lower case. The `name` and `aliases` indexes serve `$in`. */
export function nameVariants(name) {
  const n = name.trim();
  const title = n.replace(/\p{L}[\p{L}'’]*/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
  return [...new Set([n, title, n.toLowerCase(), n[0].toUpperCase() + n.slice(1)])];
}

/**
 * Match each distinct (type, name) to an `entities` row by exact name or alias, preferring the row in most books.
 * Returns Map("type:folded name" -> entity _id as string). Never writes. `entities` is 1.7M rows: one indexed
 * `$in` query per distinct name (name index, then aliases index), so cost tracks distinct names, not pictures.
 */
export async function matchEntities(db, things, { log = () => {} } = {}) {
  const want = new Map();
  for (const t of things) want.set(`${t.type}:${foldName(t.name)}`, t);
  const out = new Map();
  const col = db.collection('entities');
  for (const [k, t] of want) {
    const variants = nameVariants(t.name);
    const types = ENTITY_TYPES[t.type];
    let rows = await col.find({ name: { $in: variants }, type: { $in: types } }, { projection: { _id: 1, book_count: 1 } })
      .sort({ book_count: -1 }).limit(1).maxTimeMS(20000).toArray();
    if (!rows.length) {
      rows = await col.find({ aliases: { $in: variants }, type: { $in: types } }, { projection: { _id: 1, book_count: 1 } })
        .sort({ book_count: -1 }).limit(1).maxTimeMS(20000).toArray();
    }
    if (rows.length) out.set(k, String(rows[0]._id));
  }
  log(`entities: ${out.size} of ${want.size} distinct things matched`);
  return out;
}

export function applyEntityMatches(v, matches) {
  return { ...v, things: v.things.map((t) => {
    const id = matches.get(`${t.type}:${foldName(t.name)}`);
    return id ? { ...t, entity_id: id } : { name: t.name, type: t.type };
  }) };
}

/**
 * Does this text name the searched thing? Folded substring, the plain string match #1353 measured with. An empty
 * folded term (nothing comparable) returns null: unjudgeable, never "no" (non-latin-text-operations.md).
 */
export function textNames(text, term) {
  const q = foldName(term);
  if (!q) return null;
  return ` ${foldName(text)} `.includes(q);
}

/** Does a derived layer's typed things name the searched thing? Same rule as textNames, over the thing names only. */
export function derivedNames(derived, term) {
  if (!foldName(term)) return null;
  return (derived?.things || []).some((t) => textNames(t.name, term) === true);
}
