// PRIOR ART: scripts/eval/translation-notes-free/run-arms.mjs (#5919) — its PLAIN list of anchored in-memory edits to the
// live v13 prompt (each anchor found exactly once, else throw; no prompt row seeded) is the pattern here. #5919 kept
// <summary>, <keywords>, <term> and <meta>; #6728 removes those too (the issue: "notes/summary/keywords/terms/gloss/meta
// removed; keep structural tags"). bodyOf() below is new: the one tag strip both arms are judged through.
/**
 * #6728 prompts: CURRENT = the live default translation prompt (translate-core's buildTranslationPrompt, page-break
 * devices scoped, as cli-translate.mjs sends it); PLAIN = the same text with the interpretive instructions edited out.
 */
import crypto from 'node:crypto';

export const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

// #1434: PLAIN_EDITS, plainPrompt and plainSeed moved to scripts/lib/plain-translation.mjs (the production PLAIN prompt is
// built from them); imported back so the eval and the pipeline send the same bytes.
export { PLAIN_EDITS, plainPrompt, plainSeed } from '../../lib/plain-translation.mjs';

// The BODY a judge scores, the same function for every arm: editorial blocks removed with their content (what the
// house prompt adds: notes, definitions, summary, keywords, metadata, image descriptions, warnings, OCR metadata tags);
// every other tag unwrapped so its words stay (term, gloss, margin, insert, unclear, header, heading, page-num …).
// <gloss> is KEPT: both prompts define it to carry interlinear text printed in the source (pilot, Sanguo yanyi p. 22) —
// EXCEPT a <gloss> straight after </term>, which is CURRENT's definition of a term (the prompt's own pattern): dropped.
const termGlossRe = /(<\/term>)\s*<gloss\b[^>]*>[\s\S]*?<\/gloss>/gi;
const DROP = ['note', 'summary', 'keywords', 'meta', 'vocab', 'warning', 'image-desc', 'scan-quality', 'language', 'page-type', 'sig', 'columns', 'script'];
const dropRe = new RegExp(`<(${DROP.join('|')})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi');
const loneRe = new RegExp(`</?(${DROP.join('|')})\\b[^>]*>`, 'gi');
export function bodyOf(text) {
  return String(text || '')
    .replace(termGlossRe, '$1')
    .replace(dropRe, '')
    .replace(loneRe, '')
    .replace(/<(column-break|leaf-break)\s*\/?>/gi, '\n')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(\s[^<>]*)?\/?>/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Characters per interpretive tag kind (content included), for the output-composition table. */
export function tagChars(text) {
  const out = {};
  for (const m of String(text || '').matchAll(/<(note|gloss|term|summary|keywords|meta|warning|image-desc)\b[^>]*>[\s\S]*?<\/\1>/gi)) {
    const k = m[1].toLowerCase(); out[k] = (out[k] || 0) + m[0].length;
  }
  return out;
}
