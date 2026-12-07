/**
 * The Wikidata WORK item a /work page stands for (#1689).
 *
 * PRIOR ART: src/components/seo/SchemaOrgMetadata.tsx editionSameAs() names the EDITION item of
 * one book (books.wikidata_id) and knows nothing of works. scripts/audit/work-id-qid-class.mjs
 * checks the class of every QID carried as a work_id, but on a box, not at render.
 *
 * A book page already says it is an edition of its work (`exampleOfWork` -> the work node). When
 * the work page names its Wikidata item, every edition under it is joined to Wikidata through the
 * work: "an edition of that work", which is true, and not "the same thing as that work".
 *
 * The id comes from `books.work_id`, which is a QID for works matched to Wikidata. Two guards:
 *  - one id only. A page whose editions carry more than one work_id, or a canon entry that lists
 *    two QIDs, names none: `sameAs` to two items says those two items are the same thing.
 *  - not a withheld id. `work-qid-withheld.json` lists the QIDs the audit fails (an edition item,
 *    an untyped item, a redirect) or a reader found wrong. They stay as work_ids until re-keyed,
 *    and until then the page does not claim them. The audit's `--exposed` flag fails when a
 *    failing id is missing from the list, or a listed id is no longer carried.
 */
import withheld from './work-qid-withheld.json';

const QID = /^Q\d+$/;
const WITHHELD = new Set(withheld.ids.map((r) => r.qid));

/** True when the audit or a reader has said this QID does not name the work its books are. */
export function isWithheldWorkQid(qid: string): boolean {
  return WITHHELD.has(qid);
}

/**
 * The QID to publish for a work page, or null.
 * `canonWorkIds`: the canon entry's verified ids, when the page is a canon page.
 * `editionWorkIds`: the work_id of every edition on the page (used when there is no canon entry).
 */
export function workWikidataId(page: {
  canonWorkIds?: string[] | null;
  editionWorkIds: (string | null | undefined)[];
}): string | null {
  let candidates: string[];
  if (page.canonWorkIds) {
    // a canon entry also lists legacy slugs and local ids of the same work; only the QIDs count
    candidates = [...new Set(page.canonWorkIds.filter((id) => QID.test(id)))];
  } else {
    // a missing work_id counts as its own value, so a page mixing ids names none
    const distinct = [...new Set(page.editionWorkIds.map((id) => id ?? ''))];
    candidates = distinct.length === 1 && QID.test(distinct[0]) ? distinct : [];
  }
  if (candidates.length !== 1) return null;
  return WITHHELD.has(candidates[0]) ? null : candidates[0];
}

export function wikidataItemUrl(qid: string): string {
  return `https://www.wikidata.org/wiki/${qid}`;
}
