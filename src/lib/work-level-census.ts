// PRIOR ART: src/app/census/page.tsx WORK_LEVEL — the same table, moved here so
// /census and /research/translation-gap read one copy (#1872); nothing else in
// src/lib holds phase-11 work counts.
//
// Work-level census (#7751): USTC editions printed 1400-1700 in each language,
// grouped into WORKS by scripts/translation-layer/11-work-graph.mjs (leader
// clustering within an author), run of 2026-10-29 (work-graph-report[-<lang>].json,
// generated 2026-10-29). Replaces ustc_editions.work_cluster_id, a surname +
// first-six-title-words key that split much-printed works (Imitatio Christi:
// 252 editions in 69 "works"). Study results, not live counts: re-run phase 11
// to refresh, and update both pages by updating this file.
//
// catalogued = works with a catalogued external English translation (report
// `held.external`; a floor; outside Latin the catalogues are too thin to read
// as a rate, #7769). held / readable = works Source Library holds / has
// readable in English. Newspaper issues are kept, one work per issue.
export const WORK_LEVEL = {
  date: 'October 2026',
  generated: '2026-10-29',
  languages: [
    { language: 'Latin', editions: 499604, works: 306352, catalogued: 4249, held: 49458, readable: 5243 },
    { language: 'German', editions: 340205, works: 221931, catalogued: 34, held: 22745, readable: 651 },
    { language: 'French', editions: 233563, works: 124168, catalogued: 155, held: 1521, readable: 202 },
    { language: 'Dutch', editions: 113839, works: 74378, catalogued: 8, held: 339, readable: 223 },
    { language: 'Italian', editions: 110331, works: 68819, catalogued: 108, held: 861, readable: 193 },
    { language: 'Spanish', editions: 83510, works: 59582, catalogued: 75, held: 176, readable: 28 },
  ],
};

export const WL_WORKS = WORK_LEVEL.languages.reduce((s, l) => s + l.works, 0);
export const WL_EDITIONS = WORK_LEVEL.languages.reduce((s, l) => s + l.editions, 0);
export const WL_READABLE = WORK_LEVEL.languages.reduce((s, l) => s + l.readable, 0);
export const WL_CATALOGUED = WORK_LEVEL.languages.reduce((s, l) => s + l.catalogued, 0);
