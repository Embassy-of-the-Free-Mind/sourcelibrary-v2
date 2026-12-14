/**
 * PRIOR ART: scripts/eval/methods/*.md is the methods registry (#6174) — the source of truth for what each instrument
 * is. The app cannot read those files at request time, so this is the small part a reader-facing surface needs: a
 * plain name per method and, for a detector, the issue that defines it. tests/unit/check-methods.test.ts fails when a
 * registered method has no entry here or a detector's issue is not in its registry header.
 */
export interface CheckMethodInfo {
  /** What the method is, in a reader's words. */
  label: string;
  /** Detectors only: the GitHub issue that defines what the detector looks for. */
  issue?: number;
}

export const CHECK_METHODS: Record<string, CheckMethodInfo> = {
  'shelf-overview': { label: 'Shelf overview: four pages spread through the book, read against the page images' },
  'curation-check': { label: 'Curation check: pages read before the book was put on a shelf' },
  'fortnightly-spot-check': { label: 'Random spot check: three consecutive pages read against the page images' },
  'served-audit': { label: 'Library-wide audit: one random page read against its page image' },
  'monthly-corpus-audit': { label: 'Monthly audit of a random sample of the whole library' },
  'retranslation-gate': { label: 'Re-translation check: three consecutive pages read against the page images, new English beside the old' },
  'hide-broken-text': { label: 'Review that led to the book being hidden for broken text' },
  'lane-spot-check': { label: 'Lane spot check: a random page from a translation batch, read by an AI reviewer against the page image' },
  'leftover-opus-check': { label: 'Check before publishing: three pages of a new translation, read by an AI reviewer against the page images before the translation was added' },
  'lane-paired-retranslation-check': { label: 'Re-translation lane check: a random page from a re-translation batch, the new and the old English each read by an AI reviewer against the page image' },
  'stub-books-8181-by-eye': { label: 'Wave check: one random page from a batch of newly read pages, read by an AI reviewer against the page image' },
  'reader-request-route-1346': { label: 'Reader request: a page a reader asked to have translated, its new transcription read by an AI reviewer against the page image before it is used' },
  'opus-upgrade-1359': { label: 'Transcription upgrade check: a page whose transcription an AI reader corrected against the page image, the new and the old text read side by side by an AI reviewer' },
  'reader-report-410': { label: 'Reader report: a page a reader reported as wrong, read by an AI reviewer against the page image and corrected' },
  'kangyur-finish-8482-by-eye': { label: 'Spot check: one page of new English, read by an AI reviewer against the page image and the Tibetan' },
  'paired-arm-stored-english': { label: 'Quality study: one page of English, read by an AI reviewer against the page image, as the baseline of a test of repair passes' },
  'fable-manuscript-cell-1752': { label: 'Routing test: one newly transcribed handwritten page, five places of it compared with the page image by an AI reviewer before it was used' },
  'agree-route-1441': { label: 'Routing test: one page of the stored transcription, read by an AI reviewer against the page image, for a study of whether agreeing machine readings can route pages' },
  'judged-pages': { label: 'Judged pages: an AI reviewer read pages of the transcription against their images, for a quality study or a routing test' },
  'ocr-convergence': { label: 'OCR check: a second machine reading compared with the stored one; where they differ, an AI reader checked the page image' },
  'plate-reread-check': { label: 'Plate re-read check: an AI reviewer read a new transcription of a map or plate page against the page image' },
  'euro-gpu-agy-cell-6871': { label: 'Routing test: one newly transcribed page, read by an AI reviewer against the page image' },
  'persian-cell-851': { label: 'Routing test: one newly transcribed Persian page, read by an AI reviewer against the page image' },
  'cjk-gpu-cell-845': { label: 'Routing test: one newly transcribed early Korean or Japanese page, read by an AI reviewer against the page image' },
  'cjk-gpu-opus-845': { label: 'Routing test: one newly transcribed and corrected early Korean or Japanese page, read by an AI reviewer against the page image' },
  'image-translate-106': { label: 'Routing test: one newly translated page, read by an AI reviewer against the page image' },
  'ustc-imprint-byeye': { label: 'Catalogue check: the printed date and place on the title page or colophon, read by an AI reviewer from the page image and compared with our record' },
  'ustc-edition-byeye': { label: 'Catalogue check: an AI reviewer compared the title page and colophon with a USTC catalogue record, to see whether it describes this edition' },
  'gpu-print-6871': { label: 'Lane check: one page the GPU print lane transcribed, read by an AI reviewer against the page image' },
  'leak-off-leaf-5309': { label: 'Wrong-page check: a page whose text belonged to a neighbouring page, read by an AI reviewer against the page image before and after it was transcribed again' },
  'leak-repair-5026': { label: 'Repeated-English check: two neighbouring pages whose English repeats the same passage, read by an AI reviewer against both page images, before and after re-translation' },
  'leak-strip-5026': { label: 'Repeated-English strip check: a proposed cut of the passage a page’s English shares with its neighbour, read by an AI reviewer against both page images before any write' },
  'paired-fifths-check': { label: 'Book check: two facing pages from each fifth of the book and the break between them, read by an AI reviewer against the page images' },
  'volunteer-paired-check': { label: 'Volunteer check: two facing pages from each fifth of the book, read by a volunteer’s AI assistant against the page images' },
  'fix-feed-8255': { label: 'Repair diagnosis: pages of a book already judged to need fixing, read by an AI reviewer against the page images to name the stage of each defect' },
  'wrong-leaf-repair': { label: 'Repair check: a page found carrying another page’s text or a bad reading, transcribed again against the page image and read by a second AI reviewer against the image' },
  'repair-recheck': { label: 'Repair re-check: a repaired page’s English before and after the repair, each read separately by an AI reviewer against the page image' },
  'household-publish-image-check': { label: 'Quotation check: each page The Household Book quotes, read by an AI reviewer against the page image to confirm the quoted words are on that leaf' },
  'seam-fr-it-104-by-eye': { label: 'Page-break check: the two pages either side of a join the translation was repaired at, read by an AI reviewer against both page images' },
  'reasoning-leak': { label: 'Automated check for the model’s own reasoning stored as the translation', issue: 6117 },
  'refusal-empty': { label: 'Automated check for a transcription that is a refusal or is empty', issue: 4686 },
  'kor-release-845': { label: 'Release check: a page of this Korean print book, its machine transcription read by an AI reviewer against the page image' },
};

const REPO = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2';
export const methodDocUrl = (methodId: string) => `${REPO}/blob/main/scripts/eval/methods/${methodId}.md`;
export const issueUrl = (n: number) => `${REPO}/issues/${n}`;
/** Evidence in the private ops repo (`ops:`), a lane's folder on a box (`box:`) or a database table (`supabase:`) has no public URL. */
export const evidenceUrl = (path: string) =>
  path.startsWith('ops:') || path.startsWith('box:') || path.startsWith('supabase:') ? null : `${REPO}/blob/main/${path.split('/').map(encodeURIComponent).join('/')}`;
