// PRIOR ART: src/lib/first-translation/candidate.ts classifyFirstTranslationClaim — classifies a BOOK from its stored
// verdict fields (first_translation / translation_verification), which are frozen (#4536), not from ledger rows.
// src/lib/first-translation/prior-evidence.ts summarizePriorEvidence — reads ledger rows, but its priorFound ignores
// completeness (a partial prior with a URL counts) and it cannot be imported from node (extensionless './attempt-log').
// src/lib/ft-prior-guard.ts evaluatePrior — judges ONE cited prior (self-match, anthology, study, volume, partial);
// used here as is. derive-from-evidence.ts priorDefeatsClaim + isTrustworthyFound (#3753) — the ledger grader that
// answered exactly this, deleted with the badge machinery in #4536; its two rules are restored below, unchanged.
// scripts/lib/ft-demote-screen.mjs — screens a demote packet for a human, not a yes/no.
/**
 * english-elsewhere (#1764) — does the attempts ledger record a COMPLETE English translation of this book's text,
 * made elsewhere? Read only; for the priority queue's Latin-first lead (soft ordering, never a claim, never a badge).
 *
 * A book is English-elsewhere when one of its `first_translation_attempts` rows:
 *   1. found a prior (`result: 'found'`) with evidence stronger than `weak` — the #3753 grader's trustworthy sighting.
 *      This leaves out the legacy model-knowledge backfills (`[legacy_tc]`, `[legacy_llm]`, `[legacy_ai]`: unverified
 *      Gemini belief, all `weak`) and any other weak row;
 *   2. names a prior that DEFEATS a claim (priorDefeatsClaim, #3753; casebook complete_same_text_defeats): completeness
 *      exactly `complete`, and a relationship absent, `same_text` or `same_work_diff_edition`. A partial, an excerpt,
 *      an unknown completeness, another witness or a related work does not;
 *   3. and that prior passes evaluatePrior (ft-prior-guard.ts): not the book's own record, not an anthology or a study,
 *      not another volume;
 * and no agent or human search (claude_subagent_verify, tier2_agent, human) dated after it came back empty (`none` /
 * `not_found`): a later, higher-effort search that could not find it contests it, and a contested prior keeps the lead.
 * That later empty row is the ledger's only undo for a wrong complete prior: a later `not_applicable`, or a later `found`
 * row with only a partial prior, does not restore the lead.
 *
 * `found` alone is NOT this: a found row can carry only a partial prior and a note "Genuine first" (#1764).
 * A pre-1900 complete prior counts: an English translation exists, if an old one.
 */
import { evaluatePrior } from '../../src/lib/ft-prior-guard.ts';

export const ATTEMPTS_COLLECTION = 'first_translation_attempts';
/** Searches whose later empty result contests an earlier found prior (agent and human families). */
export const REFUTING_METHODS = Object.freeze(['claude_subagent_verify', 'tier2_agent', 'human']);
const DEFEATING_RELATIONSHIPS = new Set(['same_text', 'same_work_diff_edition']);

/** #3753, unchanged: a prior defeats a claim only if it is COMPLETE and of the same text (absent relationship = same). */
export function priorDefeatsClaim(p) {
  const rel = p?.relationship;
  if (rel && !DEFEATING_RELATIONSHIPS.has(rel)) return false;
  return /^complete$/i.test(String(p?.completeness ?? ''));
}

const GUARD_COMPLETENESS = new Set(['complete', 'partial', 'excerpts', 'unknown']);
const toCited = (p) => ({
  english_title: p.english_title ?? p.title, translator: p.translator, pub_year: p.pub_year ?? (p.year != null ? String(p.year) : undefined),
  completeness: GUARD_COMPLETENESS.has(p.completeness) ? p.completeness : undefined, publisher: p.publisher, series: p.series, notes: p.notes,
});
const time = (d) => { const t = Date.parse(d); return Number.isFinite(t) ? t : 0; };

/**
 * The complete English prior the ledger records for one book, or null. `attempts`: that book's ledger rows; `book`:
 * { title, author, language }. Returns { translator, pub_year, english_title, method, date, attempt_id }.
 */
export function completeEnglishElsewhere(attempts, book) {
  const bi = { title: String(book?.title ?? ''), author: book?.author ?? undefined, language: book?.language ?? undefined };
  let best = null;
  for (const a of attempts ?? []) {
    if (a?.result !== 'found' || !a.evidence_strength || a.evidence_strength === 'weak') continue;
    for (const p of a.priors ?? []) {
      if (!priorDefeatsClaim(p) || !evaluatePrior(bi, toCited(p)).trustworthy) continue;
      if (!best || time(a.date) > time(best.date)) {
        best = { translator: p.translator ?? null, pub_year: p.pub_year ?? (p.year != null ? String(p.year) : null), english_title: p.english_title ?? null,
          method: a.method ?? null, date: a.date ?? null, attempt_id: a.attempt_id ?? null };
      }
    }
  }
  if (!best) return null;
  const contested = (attempts ?? []).some((a) => REFUTING_METHODS.includes(a?.method) && (a.result === 'none' || a.result === 'not_found')
    && time(a.date) > time(best.date));
  return contested ? null : best;
}

/**
 * Read the ledger for `books` ([{ id, title, author, language }]) and classify each. Returns { read: true, searched,
 * elsewhere } — `searched` the ids with any ledger row, `elsewhere` a Map id -> prior (completeEnglishElsewhere).
 * Throws on a failed read: the caller builds the queue without the evidence and says so.
 */
export async function readEnglishElsewhere(db, books, { batch = 2000 } = {}) {
  const byBook = new Map();
  const ids = books.map((b) => b.id).filter(Boolean);
  for (let i = 0; i < ids.length; i += batch) {
    const rows = await db.collection(ATTEMPTS_COLLECTION).find({ book_id: { $in: ids.slice(i, i + batch) } },
      { projection: { _id: 0, book_id: 1, attempt_id: 1, method: 1, result: 1, evidence_strength: 1, date: 1, priors: 1 } }).toArray();
    for (const r of rows) { const s = byBook.get(r.book_id) ?? []; s.push(r); byBook.set(r.book_id, s); }
  }
  const elsewhere = new Map();
  for (const b of books) {
    const p = byBook.has(b.id) ? completeEnglishElsewhere(byBook.get(b.id), b) : null;
    if (p) elsewhere.set(b.id, p);
  }
  return { read: true, searched: new Set(byBook.keys()), elsewhere };
}
