// PRIOR ART: scripts/lib/pipeline-hold.mjs (the hold itself; re-exports these). Split out so a READ-only
// script (the /admin dashboard snapshot) can name the reasons without importing the hold writers, which
// would register it as a books writer in scripts/lib/lanes.mjs.
//
// Catalogue records with no fetched pages (#7343): not decisions about a book but books not yet
// acquired. Reported apart as "not acquired" by scripts/audit/hold-release-check.mjs, and left out of the
// held count on /admin, where 409K of them hid the ~55K holds that are decisions (#7860 group 1).
export const NOT_ACQUIRED_HOLD_REASONS = Object.freeze(['manifest-only-lazy-pages', 'acquisition-wave-2026-10b']);
export const isNotAcquiredReason = (reason) => NOT_ACQUIRED_HOLD_REASONS.includes(reason);

// The books siku-translate-lane.mjs owns and translates while they stay held (#5600). Here so the reader-request lane
// can name them without a cycle: the Siku lane reads that lane's request judge (#7690).
// zh-histories-7546: the Four Histories (Shiji, Hanshu, Hou Hanshu, Sanguozhi), Siku copies OCR'd by the Paddle lane on
// 2026-10-28 (#7546). Derek 2026-10-29: "get more chinese translated". They go first, his 10-27 priority volumes first.
export const SIKU_LANE_HOLDS = Object.freeze(['paddle-zh-5600-ocr-only', 'gpu-backlog-5660', 'zh-histories-7546']);

// zh-shi-ji-8053: the Siku 史部 and 集部 volumes imported from IA's CADAL mirror (#8053), hidden, for OCR only by the
// Paddle SKQS lane (#5600). Deliberately NOT in SIKU_LANE_HOLDS: translating them is out of scope, and the Siku
// translation lane is stopped (#7914). Release only by decision ("release zh-shi-ji-8053"), with --to ocr_complete.
export const ZH_SHI_JI_HOLD = 'zh-shi-ji-8053';

// zh-complete-sets-8053: the missing volumes of Siku 經部/子部 works we already hold in part, imported hidden from IA's
// CADAL mirror (#8053) so each set is whole. For OCR only, by the Paddle SKQS lane (#5600). Deliberately NOT in
// SIKU_LANE_HOLDS: the Siku translation lane is stopped (#7914). Release only by decision ("release
// zh-complete-sets-8053"), with --to ocr_complete.
export const ZH_COMPLETE_SETS_HOLD = 'zh-complete-sets-8053';

// The holds that mean "published as scans, OCR not read yet": the first-read lanes (cli-ocr-lane.mjs run
// --cohort=visible-unread) and `cli-translate-lane.mjs finish --frame=first-read` read these books while the hold stays,
// so the priority queue (priority-queue.mjs) ranks them. Here, not in cli-ocr-lane.mjs, so a reader of the list does
// not import that lane's writers (v3#461). preview-stub-first-read-8181 (#8181): a book the pipeline marked `complete`
// on its 25-page sample before the #4719 guard; holding one is how a wave reaches the first-read lane.
export const PREVIEW_STUB_FIRST_READ_HOLD = 'preview-stub-first-read-8181';
export const FIRST_READ_HOLDS = Object.freeze(['scans-only-publish-7176', 'acquisition-wave-2026-10-images-only', 'warehouse-promotion-5470', 'scans-only-publish-7270', PREVIEW_STUB_FIRST_READ_HOLD]);

// Holds placed FOR repair (v3#627): a check found another leaf's text on a served page, its English was withheld, and
// the book is held so the translate lanes do not translate the same wrong transcription again. The repair is what the
// hold waits for, so the repair queue does not defer these books as it defers every other held one
// (scripts/eval/error-zoo/repair-queue.mjs). wrong-leaf-auto: placed by the recorder when a lane's check records a
// wrong_page finding (scripts/lib/wrong-leaf-containment.mjs). wrong-leaf-contain-627: the 2026-11-20 backlog,
// contained by hand on #627.
export const WRONG_LEAF_AUTO_HOLD = 'wrong-leaf-auto';
export const REPAIR_HOLD_REASONS = Object.freeze([WRONG_LEAF_AUTO_HOLD, 'wrong-leaf-contain-627']);
export const isRepairHold = (reason) => REPAIR_HOLD_REASONS.includes(reason);
