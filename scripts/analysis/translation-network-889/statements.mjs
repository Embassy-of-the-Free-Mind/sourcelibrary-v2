/**
 * Title-page translation statements (#889): "e Gallico in Latinum translatus", "aus dem Lateinischen verdeutscht",
 * "translated out of French", "traduit de l'italien", "tradotto di lingua spagnuola", "vertaald uit het Fransch".
 * Returns { says: true, from: '<Language>' | null, phrase } when the title says it is a translation, else null.
 * `from` is the named SOURCE language; null when the statement names only the target ("nunc primum Latine", "Englished").
 *
 * PRIOR ART: scripts/analysis/work-split-audit.mjs and translation-share-* read titles but never parse a translation
 * statement; src/lib text_role (v2#3957) reads translator signals from PAGE text, not catalogue titles. none fits.
 */

// Source-language adjectives in each target language's phrasing, folded (lowercase, no accents, u/v and i/j folded).
const SRC = [
  ['Latin', /\b(latin[ao]?|latino|latine?|latijn\w*|latyn\w*|lateinisch\w*|latein|latina|latinum|latinis|latinae|latein\w*|romain)\b/],
  ['Greek', /\b(graec\w*|grec\w*|greek|greke|griech\w*|griek\w*|greca|greco|griego)\b/],
  ['Hebrew', /\b(hebr\w*|ebrai\w*|ebre\w*)\b/],
  ['Arabic', /\b(arab\w*)\b/],
  ['French', /\b(gallic\w*|frenc\w*|frensh|franc[oa]is\w*|frances[aei]?|franzos\w*|frantzos\w*|frantzoes\w*|fransch\w*|fransche|fransoys\w*|fran[cç]ois|franzosisch\w*|welsch\w*)\b/],
  ['Italian', /\b(italic\w*|italian\w*|italien\w*|italiaen\w*|italiaan\w*|italiani\w*|toscan\w*|tuscan\w*|hetruscho|etrusc\w*)\b/],
  ['Spanish', /\b(hispanic\w*|hispan\w*|spanish|spanisch\w*|spaensch\w*|spaans\w*|spagnuol\w*|spagnol\w*|espagnol\w*|castellan\w*|castillan\w*|hispaniol\w*)\b/],
  ['Dutch', /\b(belgic\w*|flandric\w*|batauic\w*|batauo\w*|nederduyt\w*|nederduit\w*|neder ?duyt\w*|duytsch|duytsche|nederlandsch\w*|niderlandisch\w*|niederlandisch\w*|niderlendisch\w*|flamand|flemish|dutch|flamen\w*|fiamming\w*)\b/],
  ['German', /\b(germanic\w*|teutonic\w*|german|germanico|hoogduyt\w*|hoochduyt\w*|hoogduit\w*|high dutch|allemand\w*|alleman\w*|teutsch\w*|deutsch\w*|teutsche|tedesc\w*|aleman\w*|almain\w*)\b/],
  ['English', /\b(anglic\w*|english|englisch\w*|engelsch\w*|engels|anglois\w*|anglais\w*|inglese|ingles\w*)\b/],
  ['Portuguese', /\b(lusitanic\w*|portugu\w*)\b/],
  ['Polish', /\b(polonic\w*|polnisch\w*|polski\w*)\b/],
  ['Czech', /\b(bohemic\w*|bohmisch\w*|behmisch\w*)\b/],
  ['Syriac', /\b(syriac\w*|chaldaic\w*)\b/],
];

// A translation verb or formula, per language (folded text).
// word-bounded: unbounded, 'uersi' matched 'diuersi' and 'uersionis' (#889 precision check)
const VERB = new RegExp('\\b(?:' + [
  // Latin
  'translat\\w*', 'conuers\\w*', 'reddit\\w*', 'redditu\\w*', 'latinitate donat\\w*', 'latine donat\\w*', 'in latinum sermonem',
  'latino sermone donat\\w*', 'interprete', 'interpretatione', 'uersi', 'uersa', 'uersus', 'uersum', 'transfus\\w*', 'traduct\\w*',
  // German
  'ubersetzt', 'ubergesetzt', 'uebersetzt', 'verdeutscht', 'verteutscht', 'verdeutschet', 'verteutschet', 'vbersetzt', 'vbergesetzt',
  'verdolmetscht', 'transferiert', 'gebracht', 'gezogen', 'teutsch gemacht',
  // English
  'translated', 'englished', 'done into english', 'turned into english', 'put into english', 'translated out',
  // French
  'traduit\\w*', 'translat[ée]\\w*', 'mis en francois', 'mis en fran\\w*', 'tourne\\w*', 'faict francois',
  // Italian
  'tradott\\w*', 'tradutt\\w*', 'volgarizat\\w*', 'volgarizzat\\w*', 'fatt[oaie] volgar\\w*', 'ridott\\w*', 'trasportat\\w*', 'recat\\w*',
  // Spanish / Portuguese
  'traduzid\\w*', 'traducid\\w*', 'romancad\\w*', 'romanzad\\w*', 'traslad\\w*', 'tresladad\\w*', 'buelt\\w*', 'vuelt\\w*',
  // Dutch
  'vertaelt', 'vertaald', 'vertaalt', 'vertaeld', 'overgeset', 'overgezet', 'overgesett\\w*', 'overgestelt', 'ouergeset', 'ouergestelt',
  'ouergesett\\w*', 'overghesett\\w*', 'ouerghesett\\w*', 'getranslateert', 'gemaeckt',
].join('|') + ')');
// Statements that name only the target: "nunc primum Latine", "Englished", "verdeutscht".
const TARGET_ONLY = /\b(nunc primum latin\w*|latine (reddit\w*|conuers\w*|fact\w*|donat\w*|uers\w*|edit\w*)|latinitate donat\w*|latino sermone|englished|verdeutsch\w*|verteutsch\w*|volgarizzat\w*|volgarizat\w*|romancad\w*|in romance|en romance|mis en francois|in lingua (toscana|volgare|italiana)|in nederduytsch\w*|in de nederduytsche|in onse nederduytsche|in teutsche sprach|in das teutsch|in die teutsche|in deutsche sprach|into english|in englishe|en lengua castellana|en nuestra lengua|in hochteutsch\w*)\b/;
// Source preposition + language, inside a few words of the verb.
const FROM_PREP = /\b(e|ex|aus|out of|from|de|du|d|del|dal|dalla|dalle|dallo|di|uit|uyt|wt|uut|vt|van|from the|out of the|aus dem|aus der|auss dem|auss|ausz|ausm)\b/;

export const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[ſ]/g, 's').replace(/v/g, 'u').replace(/j/g, 'i').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
// u/v-folded copies of the patterns: titles are folded with v→u, so patterns must be too
const foldRe = (re) => new RegExp(re.source.replace(/v/g, 'u').replace(/j/g, 'i'), re.flags);
const SRC_F = SRC.map(([l, re]) => [l, foldRe(re)]);
const VERB_F = foldRe(VERB);
const TARGET_ONLY_F = foldRe(TARGET_ONLY);

/** Parse a title. `editionLang` is the edition's own language: a source equal to it is ignored (it names the target). */
export function translationStatement(title, editionLang) {
  const t = fold(title);
  if (!t) return null;
  const vm = VERB_F.exec(t);
  const tm = TARGET_ONLY_F.exec(t);
  if (!vm && !tm) return null;
  // the window around the verb: 80 characters each side
  const at = vm ? vm.index : tm.index;
  const win = t.slice(Math.max(0, at - 90), at + 110);
  // a named source language, preceded by a source preposition within ~3 words (e Gallico, aus dem Frantzösischen,
  // out of French, de l'italien, dal latino, uit het Fransch), or a Latin ablative "Gallico sermone/idiomate"
  let from = null;
  for (const [lang, re] of SRC_F) {
    if (lang === editionLang) continue;
    const m = new RegExp(`(?:\\b(?:e|ex|aus|auss|ausz|out of|from|de|du|d|del|dal|dalla|dalle|dallo|di|uit|uyt|wt|uut|van)\\b(?:\\s+\\S+){0,3}?\\s+)(?:${re.source.replace(/^\\b\(|\)\\b$/g, '')})`).exec(win)
      || new RegExp(`(?:${re.source.replace(/^\\b\(|\)\\b$/g, '')})\\s+(?:sermone|idiomate|lingua|linguae|tongue|tonge|sprach\\w*|tale|taele|langue|lengua|idioma)`).exec(win);
    if (m) { from = lang; break; }
  }
  // a "translated" verb with no named language is too weak alone ("translatio", "translata sede" are not translations):
  // keep it only with a named source or a target-only formula
  if (!from && !tm) return null;
  // "translatio" of relics, of an empire, of a bishop: not a text translation
  if (!tm && /\btranslatio(ne|nis)?\b/.test(win) && !from) return null;
  return { says: true, from, phrase: win.slice(0, 200) };
}
