#!/usr/bin/env node
// PRIOR ART: scripts/batch/cli-translate-lane.mjs — the translation twin of this runner (#7442): same shape (count/run,
// per-day output folder, a ledger of pages not to retry, release when nothing is left), for CLI_TRANSLATE_HOLD.
// scripts/batch/cli-ocr.mjs (read + apply) — the reader and writer this drives, unchanged but for --stop-on-quota.
// Nothing drained CLI_FLASH_OCR_HOLD (ocr-flash-cli-7075) before this: the orchestrator has held books there since
// #7087 (2026-10-21) and only hand-run jobs read them (#7089).
/**
 * cli-ocr-lane — OCR the books the pipeline held for the agy CLI Flash lane (#7075, #7089).
 *
 * WHO RUNS IT: cron on a Hetzner box whose `agy` is signed in, or a session by hand. No paid API: every read goes
 * through `agy -p` on the subscription (cli-ocr.mjs read --stop-on-quota), and cli-ocr.mjs apply writes it with its
 * usual guards and provenance. It never falls back to the API (2026-10-08 rule): out of quota, the book waits.
 *
 *   node --env-file=.env.production.local scripts/batch/cli-ocr-lane.mjs count
 *   node --env-file=.env.production.local scripts/batch/cli-ocr-lane.mjs run --out=DIR [--max-pages=120] [--book=ID] [--apply]
 *        [--per-call=N] [--per-call-arabic=N] [--prompt-variant=V] [--concurrency=N] [--deadline-min=M]
 *
 * PACE (#7558). `--per-call=N` (1-4, default 1) reads N consecutive pages a call (cli-ocr.mjs --per-call, #7522:
 * 4/call held quality on German and Latin print); an Arabic-script book uses `--per-call-arabic` (default 1: not in
 * the #7522 test), and a book in any other script reads 1 a call. `--prompt-variant` is passed to the reader.
 * `--concurrency=N` (1-4, default 1) reads N BOOKS at once, each its own reader, sharing the page budget (a held book averages ~5 unread pages, so parallel calls inside
 * one book do little at 4 a call). `--deadline-min=M` starts no new book after M minutes, so a cron run inside
 * `timeout 110m` finishes the books it started instead of being killed mid-apply.
 *
 * WHICH BOOKS. Those held with reason CLI_FLASH_OCR_HOLD.reason, highest processing_priority first, then visible
 * books, then the oldest hold. The lane is recomputed from ocrLaneForBook: a book now routed to the API channel
 * (flash-lite) is released at once, back to the Batch lanes.
 *
 * WHICH MODEL. The router names `gemini-3-flash-preview`, which agy does not offer (its Gemini models are 3.8 Flash
 * and 4 Argon, checked 2026-10-26 on the laptop and on hetzner). CLI_MODEL_FOR maps the routed model to the CLI model
 * that reads in its place; a book routed to a model with no entry stays held and `count` names it. The mapping is a
 * routing choice, recorded in every write's --reason: on Arabic print, 3.8 Flash low read 23/25 Kraus pages usable
 * against Flash-Lite's 20/25 and does not clear the router's CER bar, where only Opus does
 * (scripts/eval/experiments/2026-10-26-kraus-print-route-7341.md).
 *
 * WHICH PAGES. The orchestrator's Phase 2 selection: page_number > 0, no OCR text, not recitation-blocked, with an
 * image. Re-reading a page that has text is not this lane's work.
 *
 * SPREADS. cli-ocr.mjs sends the plain page prompt, so a book whose frames are two-leaf spreads is not read here: a book
 * with `needs_splitting` (Phase 2 reads those with its spread prompt and its post-OCR split) and, as Phase 2 does
 * (#523), a book whose unread pages all lack crop data and that Phase 1.25 has not split_checked. Both stay held and
 * `count` names them. On 2026-10-26 a first run wrote plain reads to a needs_splitting book; they were reverted.
 * Such a book is split first (scripts/maintenance/split-spreads-agy.mjs → split-book.mjs, #7454), and its leaves
 * (split_from_spread) are read here.
 *
 * RELEASE. When a book has no unread page left it is released to the status it was held at; Phase 2 then finds
 * nothing to read and advances it to ocr_complete. A page the reader failed or the writer refused is written to the
 * ledger (DIR/../cli-ocr-ledger.jsonl) and not tried again; a book with ledgered pages stays held and `count` names it.
 *
 * HOW IT FAILS. A quota reply or a locked model makes the reader exit 3; the run stops and the next resumes from the
 * reads already on disk. Without --apply it reads and dry-runs the writer, and releases and ledgers nothing.
 *
 * CORRECT (#7558): the route that passed #7520's router test, lite>agy-flash-low (German 28/30, French 27/29 accepted,
 * against the Flash-Lite draft's 21/30 and 22/30). It spends the main pool's spare quota; it is not the held-book lane.
 *
 *   ... cli-ocr-lane.mjs correct-count
 *   ... cli-ocr-lane.mjs correct --out=DIR [--max-pages=N] [--concurrency=N] [--book-chunk=40] [--deadline-min=M]
 *        [--floor-5h=0.25] [--agy-home=default|auto|DIR] [--weekly-end=0] [--shard=K/N] [--reread-per-call=4] [--book=ID]
 *        [--first=PAGE_ID,PAGE_ID] [--apply | --dry-run]
 *
 * `--first` reads those pages of a book before its others (reader-request-lane.mjs: the pages a reader asked for, #8395).
 * A page named in `--first` is exempt from the 15%-95% interior rule below (#406: a reader asked for p9 of a 557-page
 * book, the interior starts at p84, and every run ended "queue empty"); every other page rule still applies to it.
 * `--first-only` reads those pages and no others; `--reader-hold=REASON` (only with `--book`) admits that book while it is
 * held with exactly REASON (reader-request-lane.mjs READER OVERRIDE, #406: a reader's request reads the asked pages of a
 * book held scans-only; the hold stays). Without it a held book is "0 books in frame", every run. `--reason-note=TEXT`
 * is appended to every write's --reason (reader-request-lane.mjs: the feedback rows that asked for the pages).
 *
 * Pages: the router test's frame (scripts/eval/route-judge-6740/judge.mjs, de-lite / fr-lite): a visible German or
 * French book, idle in the pipeline and not held (or held for the CLI translation lane, whose OCR-first gate waits on this
 * lane, #7263); a page whose stored OCR is a Flash-Lite draft of 300+ characters,
 * not handwritten, not human-edited, not withheld, not a skipped page type, inside the book (15%-95% of its pages,
 * where the test drew). Each is read once by `cli-ocr.mjs read --correct-prompt` (the #5924 one-page template,
 * fc-prompt.mjs, exactly as judged) and written by `cli-ocr.mjs apply` with every guard, stamped `ocr.pipeline =
 * agy-correct-lite-7558`, and `--mark-stale` flags its English (a flag only: no cron re-translates on it). An UNCHANGED
 * answer leaves the page; a CONTAIN answer leaves it and goes to DIR/../correct-contain-claims.jsonl for a by-eye check.
 * Every page tried goes to DIR/../correct-ledger.jsonl with its outcome and is not tried again; once a chunk is
 * ledgered its page images are deleted (only an applied run deletes them).
 *
 * RE-READ (#7853, Derek 2026-11-01: re-read the stored Flash-Lite text, do not correct it). `correct --reread-per-call=4`
 * (and `correct-count --reread-per-call=4`) takes the SAME books and pages as above, but each chunk is read fresh by
 * `cli-ocr.mjs read --per-call=4` (the live first-read prompt, 4 consecutive pages a call, no draft sent) and written by
 * the plain `cli-ocr.mjs apply` over the stored text, with every guard the read path has: refusal and summary, empty and
 * over-long reads, chatter, repetition loops, the truncation guard, the 40% shared-words floor against the stored text
 * (a neighbouring leaf or an invention), a page rewritten since the read, and `--print-only` (the route's cell is print).
 * Kept reads are reused before calling (#7469). The write stamps `ocr.pipeline = agy-reread-lite-7853` (REREAD_LANE)
 * and its run id, the --reason names the route (agy-flash-low@4-read) and the lane run, and `--mark-stale` flags the
 * English. Idempotent: the page selector refuses a page already stamped REREAD_LANE (and a re-read page is no longer a
 * Flash-Lite page), and every page tried goes to DIR/../reread-ledger.jsonl, not the correction ledger, so a page the
 * correction left (UNCHANGED, CONTAIN, the 25% cap) is re-read once. Claims DIR/../claims-reread/. The quota floor and
 * pools are the correction lane's; there is no Claude fallback (the fallback serves Latin, which this mode does not).
 * Router: the cells german-lite/print and french-lite/print, route agy-flash-low@4-read (servedByReread).
 *
 * LATIN RE-READ (#7263, Derek 2026-11-03 "prioritize the queue of the flash 3.8 re-read and retranslate"; V4, PR #8000:
 * 20/30 accepted against the served 9/30). `correct --reread-per-call=4 --reread-languages=Latin [--reread-tiers=readers,period]`
 * is the re-read above with every guard, on visible Latin books, with these additions:
 *   - PRINT ONLY, in three layers. A book that manuscriptReason names, or that the by-eye file marks manuscript
 *     (LATIN_BY_EYE), is out: manuscripts go to the Opus reader (#7947). A page whose stored read is tagged handwritten,
 *     mixed or none, or whose script_type says so, is out. A page with no tag and no printed script_type ("unknown") is
 *     read only in a book dated 1550 or later, or one the by-eye file marks print. The reader's own tag then decides the
 *     write (--print-only).
 *   - English it can be re-translated into: only a book routed to latin-cli-agy4. BPH's Latin books have their own row,
 *     and a stale flag on those would queue the paid translate worker (mark-stale-translations.mjs ACTUATION).
 *   - ORDER: `readers` (human_read_count > 0, most-read first), `period` (1501-1700), `rest` (rereadTier); inside a tier, books
 *     with the most English first. --reread-tiers restricts a run. The `rest` tier runs only while no first read waits
 *     for a book readers opened or requested (REST YIELDS, #8519; readerFirstReadsWaiting). The stale English it leaves is drained by
 *     cli-translate-lane.mjs stale, in the same order.
 *
 * FLASH3 RE-READ (#1827, Derek 2026-12-03 "do it": Hydrogen on agy for all of latin-flash3/print, Opus only for pages
 * flagged afterwards). `correct --reread-per-call=4 --reread-languages=Latin --reread-source=flash3 [--reread-tiers=...]`
 * is the Latin re-read above, with every guard, book rule, tier order and the REST YIELDS rule, on the pages whose stored
 * text is the old 3 Flash read (REREAD_SOURCES.flash3.models) instead of Flash-Lite. It stamps `ocr.pipeline =
 * agy-reread-flash3-1827` (REREAD_FLASH3_LANE) and marks the English stale with that name, so cli-translate-lane.mjs
 * `stale --stale-lane=agy-reread-flash3-1827` re-translates it, and the lane judge draws it as its own lane. No
 * --finish-first step: a 3 Flash page is not a draft a translation waits on. Router: cell latin-flash3/print, route
 * agy-h4-low@4-read. Run it with its own --out root so its ledger and claims are its own. THE STOP: if #1821 finds
 * Hydrogen no better than the stored 3 Flash text, comment the lane line out (lanes.tsv) and leave the pages read; the
 * old text of each is in page_revisions (restore: scripts/batch/greek-reocr-5813/restore-pages.mjs is the pattern).
 *
 * LATIN FIRST (#7263). `latin-first --agy-home=P --max-pages=N --concurrency=C --deadline-min=M [--root=/root/jobs] [--apply]`
 * is one pool's cron run, in order (latinFirstSteps): FINISH FIRST (#8482), the Latin re-read and then the German/French
 * correction with `--finish-first` (books closest to done and books the CLI translation lane holds, finishFirstBook /
 * byFinishFirst; only their UNTRANSLATED Flash-Lite pages, so the OCR-first gate of the translation lanes clears and no
 * English is marked stale); then the quality steps with `--yield-to-finish` (they keep FINISH_RESERVE while the finishing
 * lanes have work, agy-pools.mjs FINISH FIRST): the Latin re-read of the readers and period tiers; with the time left,
 * the German/French re-read at 4 a call (#7853; it was the correction until 2026-11-13); then the rest of Latin. Each step is its own `correct` run with its own folder
 * and ledger, and stops at the pool's floor, so a step that finds the floor shut costs one /quota call. The reserves
 * (LANE_RESERVES) hold in every step. Every correct run ends with the books that crossed into readable or complete.
 * `--quality=flagged` (#380, Derek 2026-11-15 "new books first"; the gex45 lines run it) keeps the finish steps whole and
 * gives every re-read step `--flagged` (FLAGGED): a re-read only of pages a check found an OCR error on. `all` (no flag)
 * is the blanket re-read as before.
 *
 * QUOTA FLOOR (drain by reset, #7911). Before each book chunk the lane reads `agy -p /quota` and stops when the Gemini
 * weekly remaining fraction is below the weekly RESERVE (scripts/lib/agy-pools.mjs weeklyReserve: the declared needs
 * of the lanes that must not starve, 0 in the last 36 h before the reset), or the 5-hour bucket is below --floor-5h
 * (default 0.25, so the other lanes on the pool keep their window). The 5-hour floor does the pacing; there is no
 * even-burn line. An unreadable /quota stops it too. `--pace-off-until=ISO` drops the reserve until that time (the
 * 5-hour floor still holds); an override for a hand run, no cron line needs it. `--weekly-end=F` keeps at least F in
 * the pool, the last 36 h included, so a pool can be spent down to F and no further (#7263).
 *
 * POOL (#7263). `--agy-home` picks the agy login every call of the run uses, its reads and its /quota floor alike:
 * `default` (the box's own login; also what no flag means, as before), a DIR (a second login, scripts/workers/
 * agy-guard.sh AGY_HOME, e.g. /root/.agy-james), or `auto`: the pool with the most Gemini weekly left whose floor is
 * open, chosen once at the start by the Siku lane's picker (scripts/lib/agy-pools.mjs). The lane's processes are
 * marked AGY_POOL_SHARED=1, so the Siku lane does not count a pool this lane shares as busy.
 *
 * TWO RUNS AT ONCE (#7263). One run a pool, each from its own cron line and flock, sharing one --out folder (so one
 * ledger). Before a book chunk the run CLAIMS the book: an exclusive-create file <ledger dir>/claims/<book>.json,
 * removed when the chunk is ledgered. A run skips a book another live run has claimed (a claim whose pid is gone, or
 * older than 3 h, is stale and taken over), and after claiming re-reads the ledger lines other runs appended, so it
 * never takes a page another run has tried. A book a correction reader is reading right now (/proc) is skipped too.
 * Claims, the ledger and /proc are one box's. Runs on DIFFERENT boxes split the books with `--shard=K/N` instead: a run
 * takes only the books whose id hashes to K mod N (bookShard), so no book is in two boxes' queues (#7263: main's
 * main-pool line 0/2, gex45's second-pool line 1/2).
 *
 * GPU-DRAFT CORRECT (#7263, route C, Derek 2026-10-28 "defaults"): Latin PRINT pages with no OCR yet get a PERO-OCR
 * draft on the box (scripts/batch/pero-draft.py, the #7567 c-pick for Latin, its CPU config as in the TEST) and then one
 * agy gemini-3.8-flash-low correction with the page image, on the #7263 TEST's template byte for byte
 * (scripts/eval/euro-gpu-correct-7567/prompts/agy-0601ef30e816f7a7.txt, hash checked at start). Latin TEST, 108 print
 * pages one a book, Opus judging blind against the image: 105 usable (92-99%), 3 misleading
 * (scripts/eval/experiments/2026-10-28-gpu-flash-vs-opus-7263.md).
 *
 *   ... cli-ocr-lane.mjs gpu-count [--book=ID]
 *   ... cli-ocr-lane.mjs gpu-correct --out=DIR [--max-pages=N] [--max-books=N] [--book-chunk=40] [--concurrency=N]
 *        [--deadline-min=M] [--floor-5h=0.25] [--agy-home=default|auto|DIR] [--weekly-end=0] [--book=ID[,ID]] [--apply]
 *
 * Books: visible Latin books HELD for demand with a reason in GPU_LANE_HOLDS (published as scans, OCR waiting for a
 * decision; Derek's 2026-10-28 decision is that one for Latin print), never pipeline_auto.held, never an unsplit spread
 * book or a possible one (spreadReason), most-read first (human_read_count, then processing_priority). The book STAYS
 * HELD: this lane never releases it, so no pipeline phase (Phase 2's paid OCR, Phase 4's paid translation) selects it;
 * the hold is what keeps its new OCR from queueing paid work. Pages: the Phase 2 filter (UNREAD).
 * Per chunk: images to DIR/<book>/img, PERO, `cli-ocr.mjs read --gpu-draft` (the read refuses a page with OCR, a draft
 * under 30 word characters, or a draft made from other image bytes), `cli-ocr.mjs apply` (writes only while the page has
 * no OCR, stamps ocr.pipeline = GPU_LANE, records the change share on every page and sets the check flag at >= 27%;
 * a page the corrector tags handwritten or mixed is not written). Every agy read is kept (candidate-reads, cli-ocr.mjs).
 * The ledger is DIR/../gpu-correct-ledger.jsonl (one row a page tried; never tried again), claims DIR/../claims-gpu/;
 * a book whose first chunk the corrector tags mostly handwritten goes to DIR/../gpu-correct-books-skipped.jsonl.
 * The quota floor and pools are the correction lane's (QUOTA FLOOR, POOL above), but `--agy-home=auto` takes the open
 * pool with the most weekly left; `--wait-quota` (hand-run pilots) waits for a floor instead of stopping.
 * NOT SCHEDULED: the 2026-10-28 pilot (20 books, the first 15 unread pages each) was accepted 53/60, under the 0.92 bar
 * fixed before judging (scripts/eval/experiments/2026-10-28-gpu-latin-route-pilot-7263.md). No cron line runs this mode.
 *
 * FIRST READS (#7701, Derek 2026-10-29 "focus on books that haven't been OCRd yet"): visible books published as scans
 * whose pages have no OCR get a first read on the subscription instead of the correction lane spending it.
 *
 *   ... cli-ocr-lane.mjs count --cohort=visible-unread [--languages=la,de,fr]
 *   ... cli-ocr-lane.mjs run --cohort=visible-unread --out=DIR [--languages=la,de,fr] [--max-pages=N] [--max-books=N]
 *        [--book-chunk=40] [--per-call=4] [--concurrency=N] [--deadline-min=M] [--floor-5h=0.25] [--weekly-end=0]
 *        [--pace-off-until=ISO] [--agy-home=default|auto|DIR] [--shard=K/N] [--book=ID[,ID]] [--apply]
 *
 * Books (firstReadSkip): visible, held with a reason in FIRST_READ_HOLDS (published as scans, OCR not read), never
 * pipeline_auto.held, not an unsplit spread nor a possible one (spreadReason on its unread pages), not a manuscript by
 * library, title or date (manuscriptReason), routed to a print model (flash-lite or Flash), in --languages. Order: the
 * priority queue's ranks (scripts/lib/priority-queue.mjs, v3#461; #1054), and without a fresh ranks document books with
 * no OCR first, then Latin and German, then processing_priority, then fewest pages read. Pages: UNREAD.
 * Each chunk is read by `cli-ocr.mjs read` on gemini-3.8-flash-low (--per-call for Latin, German and French: #7522,
 * #7701 cheap routes; every other language 1 a call) and written by `cli-ocr.mjs apply --lane=agy-first-read-7701 --first-read-only
 * --print-only`: only while the page has no OCR, only when the reader tags it printed, stamped ocr.pipeline with the
 * lane. A book whose chunk the reader tags mostly not printed goes to DIR/../first-read-books-skipped.jsonl.
 * `--correct=deu` (#7701 arm B, the router's pick for German): the pages just written get the correction lane's second
 * pass (cli-ocr.mjs read --correct-prompt, the #5924 template, the image; apply's correct-mode guards), stamped
 * agy-first-read-correct-7701; an UNCHANGED, CONTAIN or refused correction leaves the first read. Never flash-lite.
 * THE HOLD STAYS: this lane never releases a book, so no pipeline phase (Phase 2's paid OCR, Phase 4's paid
 * translation, the chained Batch enrolment, which refuses a held book) selects it because it now has text.
 * Ledger DIR/../first-read-ledger.jsonl (every page tried, never tried again), claims DIR/../../cli-ocr-first-read-claims/ (firstReadClaimsDir), quota
 * floor and pools as the correction lane's (QUOTA FLOOR, POOL above).
 * IMAGE-SET GATE (v3#466): a book whose stored images sit off their page rows is asked about BEFORE it is drawn
 * (imageSetLaneStep): refused, it costs no page of the budget and no ledger row, and its verdict is kept in
 * DIR/../first-read-image-sets.jsonl so it is not drawn again for seven days or until it is repaired. A run samples at
 * most `--gate-checks=N` (default 40) unchecked books; the rest wait for a later run. A ledger row with outcome
 * `released` takes its page out of the ledger again (the pages written off before this rule).
 *
 * ARMC (#7567 arm c, Derek 2026-10-29): the CORRECT frame (a stored Flash-Lite draft of 300+ characters, visible idle
 * unheld book, interior page, not handwritten, edited or withheld; plus E5's: `year` 1450-1800, no manuscript tag, and
 * no page the stored read calls an illustration, plate, map or blank) for Latin and Italian, where E5 passed arm c:
 * the language's GPU draft (la PERO-OCR, it LightOnOCR-3-1B) corrected by agy Flash-low with the image on the #7263
 * template, written OVER the stored draft (cli-ocr.mjs read --over-stored) with the E3 diff guard putting every flagged
 * number, negation and expansion back to the stored reading. Lane dir L (/root/jobs/euro-armc-7567):
 *
 *   ... cli-ocr-lane.mjs armc-plan --lane-dir=L [--ahead=N] [--langs=la,it] [--per-book=N --books-per-lang=M] [--book=ID]
 *        L/plan/<book>.json; tops up to N pages planned and not ledgered (default: what the lane ledgered in 48 h, at
 *        least 600), most-read books first, so the GPU drafts at most ~2 days ahead of the correction
 *   ... armc-fetch --lane-dir=L / armc-collect ...   (scripts/gpu/euro-draft-task.sh, an ocr-filler `euro-draft` chunk)
 *        images to L/drafts/<book>/img/<page>.jpg, one draft a page in L/drafts/<book>/<page>.json
 *   ... armc-left --lane-dir=L                       "<pages> <books>" planned with no draft (the filler's pages left)
 *   ... armc-count --lane-dir=L
 *   ... armc --lane-dir=L --out=DIR [--max-pages=N] [--book-chunk=40] [--concurrency=N] [--deadline-min=M]
 *        [--floor-5h=0.25] [--agy-home=default|auto|DIR] [--weekly-end=0] [--wait-quota] [--weekly-floor=F] [--book=ID] [--apply]
 *        (--weekly-floor: a hand-run pilot's fixed weekly floor in place of the weekly reserve, as E2/E5 ran; never on cron)
 *        drafted pages, re-checked against the frame, read and applied a book chunk at a time (claims L/claims-armc/),
 *        stamped ocr.pipeline = ARMC_LANE, --mark-stale (a flag; nothing re-translates on it). Every page tried goes to
 *        L/armc-ledger.jsonl and is not tried again; its image is deleted once ledgered. CONTAIN claims go to
 *        L/armc-contain-claims.jsonl for a by-eye check. Undo: scripts/maintenance/revert-run.mjs --run-id <run>.
 *   `--frame=translate-held` (#7263): the Latin books the CLI translation lane waits on (ARMC_TRANSLATE_LANGS and the
 *        comment above it): idle or held for that lane, routed to a cli translation row; untranslated Flash-Lite pages
 *        anywhere in the book. Same read, guards, stamp and ledger shape; its own lane dir (/root/jobs/armc-translate-7263).
 *   `--frame=campaign --campaign=ID` (#8049): the hidden books an acquisition campaign holds under its own reason
 *        (ARMC_CAMPAIGNS: the languages whose cell test passed, their draft engines, the tiers file); UNREAD pages of
 *        tier A books (whole) then tier B (the content screen's hit pages); written as the first-read frame writes
 *        (unread only, --diff-guard=gpu-draft, printed only), stamped ARMC_CAMPAIGN_LANE; the campaign hold stays.
 *   `--frame=euro --cell=es19|fr19|en19|fr19r` (#6871): 1800-1929 Spanish, French or English print with page records,
 *        unheld or held scans-only only (ARMC_EURO_CELLS, armcEuroSkip); UNREAD pages; written as the first-read frame
 *        writes, stamped ARMC_EURO_LANE or the cell's own `lane`; holds stay. One lane dir a cell (/root/jobs/euro-<cell>-6871;
 *        en19 /root/jobs/en19-6871). en19 leaves out the books gpu-print-en planned.
 *        A book not read yet is probed with ARMC_EURO_PROBE pages; one the corrector tags half or more handwritten or
 *        mixed goes to <lane>/armc-books-skipped.jsonl and is planned and read no more (armcHandSkip). fr19r is planned only by
 *   ... armc-import --frame=euro --cell=fr19r --lane-dir=L --from=DIR [--min-free-g=G]
 *        GPU reads already on disk in the gpu-print format (DIR/manifest.tsv, DIR/out/<bid>/<pn>.json): a read the gpu-print
 *        guards pass (pageVerdict 'write'), whose book and page are in the cell's frame now, and whose image still hashes to
 *        the sha the GPU read (fetched to drafts/<bid>/img) becomes a plan row and a draft; armc then corrects and writes it.
 *   Disk guards (#6871; any frame, on the cron lines of the euro frame): --min-free-g=G (plan, fetch and armc refuse to
 *        start under G GB free on the root disk), armc-fetch --max-lane-gb=G (stage no more images than keep the lane dir
 *        under G GB), and the euro frame drops a book's img/ once every page planned for it is ledgered.
 *        armc --after-lane=DIR corrects nothing while DIR has drafted pages waiting (French ranked after Spanish).
 *
 * CLAUDE FALLBACK (#7545). When the run's pool (--agy-home; `auto` never picks an empty pool, so name it) has an EMPTY Gemini weekly bucket, the lane does not
 * stop on the floor: if agyClaudeGate opens (the Claude group's weekly and 5-hour buckets both at 10% or more, the
 * account not held to one model by allowed-model), the run corrects the cells whose router route is Opus and where
 * Opus through agy passed its test (rules.json `fallback_routes` with passes: true): Latin Flash-Lite pages, on
 * claude-opus-5-5-low, stamped `ocr.pipeline = agy-opus-correct-lite-7545`. Same frame rules, template, writer and
 * ledger. The mode is chosen once per run; before each chunk the gate is read again (cached 10 min), and the run
 * stops when it closes: a Claude bucket under 10%, or a Gemini reset, after which the next run is the Gemini lane.
 * German translation failed the test (4/30 marker failures) and Tibetan translation was not tested: neither is here.
 */
import { VISIBLE_PAGE_MATCH } from '../lib/page-counts.mjs';
import { FIRST_READ_HOLDS, PREVIEW_STUB_FIRST_READ_HOLD } from '../lib/hold-reasons.mjs';
import { FINISH_MIN_SHARE, queueRankOrder, readQueueRanks, bookCounts } from '../lib/priority-queue.mjs';
import { isReadable, workFromCounts } from '../lib/priority-score.mjs';
import { extractVolume } from '../lib/identity-fields.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { REQUEST_MESSAGE, parseRequestUrl } from '../lib/translation-request-eligibility.mjs';
import { ocrLaneForBook, CLI_FLASH_OCR_HOLD, OCR_MODEL_LITE, OCR_MODEL_FLASH, OCR_MODEL_AGY } from '../lib/ocr-routing.mjs';
import { releaseBook, HOLD_STATUS, NOT_UNSPLIT_SPREAD, isUnsplitSpread } from '../lib/pipeline-hold.mjs';
import { CLI_TRANSLATE_HOLD } from '../lib/translation-routing.mjs';
import { translateLaneForBook } from '../lib/translate-core.mjs';
import { toLanguageCodes } from '../lib/language-normalize.mjs';
import { scriptFamily } from '../lib/quality-gate-screens.mjs';
import { agyClaudeGate, AGY_GEMINI_EMPTY } from '../lib/agy-cli.mjs';
import { AGY_BULK_MODEL, AGY_WITHDRAWN_BULK, routeForModel } from '../lib/agy-bulk-model.mjs';
import { agyEnv, quotaBuckets, readQuotaStdout, readPools, choosePool, poolName, weeklyReserve, pullFinishQueue, finishQueueNote } from '../lib/agy-pools.mjs';
import { laneRouteCheck, servedByFirstRead, servedByCorrect, servedByReread, servedByArmcFirstRead } from '../lib/router-binding.mjs';
import { pairChunk } from '../lib/production-pairs.mjs';
import { bookImageSet, imageSetReadRefusal, imageSetWaitReason, imageSetRepaired, imageSetLaneStep, isSettledVerdict, shiftPronePageMatch, stoppedWriters, gateWriteOffs, IMAGE_SET_RECHECK_DAYS } from '../lib/image-set-gate.mjs';
import { ntfyPost } from '../lib/ntfy-send.mjs';
import { fetchPageImage } from '../lib/master-read.mjs';
import { budgetAllowsDispatchScoped } from '../lib/spend-guard.mjs';
import { enrolBrake } from '../lib/quality-gate.mjs';  // R7 OCR quality brake for the paid corrector (v3 #1962)
import { isPaused } from '../lib/pause.mjs';
import { CORRECTOR_MODELS } from '../lib/gemini-batch-corrector.mjs';  // e-rara through its one door (v3#466); a master that left R2 from the Storage Box or e2 (#1637)
import { skipIfEngineUnavailable } from '../lib/engines.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Why this lane must not read the book with the plain page prompt (see SPREADS above), or null. */
export function spreadReason(book, pages) {
  if (book.needs_splitting) return 'needs_splitting: wants the spread prompt and post-OCR split';
  // A leaf written by split-book.mjs carries split_from_spread and no crop (#7454): it is a split page, not a suspect.
  if (pages.length && !book.pipeline_auto?.split_checked && pages.every((p) => !p.crop && !p.cropped_photo && !p.split_from_spread)) return 'no page has crop data and the book is not split_checked: possible unsplit spreads (#523)';
  return null;
}

/** The CLI model that reads in place of each routed model agy does not offer (see WHICH MODEL above). */
// flash-lite: since 2026-11-06 no OCR model runs on the paid API (API_OCR_MODELS is empty, Derek "everything on agy"),
// so a book the router labels lite is held for this lane and read by the agy bulk model, 4 pages a call (#7522, #7701):
// 3.8 Flash-low until Google withdrew it on 2026-12-01, Gemini 4 Hydrogen low since (v3 #1472, AGY_BULK_MODEL).
export const CLI_MODEL_FOR = Object.freeze({
  'gemini-3-flash-preview': AGY_BULK_MODEL,
  'gemini-3.1-flash-lite': AGY_BULK_MODEL,
  // a routed label naming a withdrawn reader (3.8 Flash low, or any bulk model the #1599 swap retired); the writer
  // records the model that runs
  ...Object.fromEntries(AGY_WITHDRAWN_BULK.map((m) => [m, AGY_BULK_MODEL])),
  [OCR_MODEL_AGY]: OCR_MODEL_AGY,   // the router table names the reader itself (#8283)
});

/** The pages this lane reads: the orchestrator's Phase 2 filter (submitOcrForBook), without the per-model block. */
export const UNREAD = Object.freeze({
  ...VISIBLE_PAGE_MATCH,
  'ocr.recitation_blocked': { $ne: true },
  $or: [{ 'ocr.data': { $exists: false } }, { 'ocr.data': null }, { 'ocr.data': '' }],
  $and: [{
    $or: [
      { archived_photo: { $exists: true, $regex: /^https?:\/\// } },
      { cropped_photo: { $exists: true, $nin: [null, ''] } },
      { photo: { $exists: true, $ne: null } },
      { photo_original: { $exists: true, $ne: null } },
    ],
  }],
});

/** Highest processing_priority first, then visible, then the oldest hold. */
export const byQueueOrder = (a, b) => (b.processing_priority ?? 0) - (a.processing_priority ?? 0)
  || (b.visible ? 1 : 0) - (a.visible ? 1 : 0)
  || String(a.pipeline_auto?.hold?.held_at ?? '').localeCompare(String(b.pipeline_auto?.hold?.held_at ?? ''));

function run(args, tag = '', env = process.env) {
  console.log(`${tag}$ node ${args.map((a) => path.relative(process.cwd(), a) || a).join(' ')}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, AGY_JOB: env.AGY_JOB || 'cli-ocr-lane-7089' } });
    // Books read in parallel (--concurrency): each line carries its book's tag so the log stays readable.
    const pipe = (src, dst) => { let buf = ''; src.on('data', (d) => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) dst.write(`${tag}${l}\n`); }); src.on('end', () => { if (buf) dst.write(`${tag}${buf}\n`); }); };
    pipe(child.stdout, process.stdout); pipe(child.stderr, process.stderr);
    child.on('close', (code) => resolve(code));
  });
}

/**
 * Pages a call for a book (#7558): `perCall` for Latin-script books (the #7522 cell), `perCallArabic` for Arabic
 * script (its own 20-page check), and 1 for every other script, which no block test has covered.
 */
export function perCallFor(book, { perCall = 1, perCallArabic = 1 } = {}) {
  const family = scriptFamily(book.language);
  return family === 'latin' ? perCall : family === 'arabic' ? perCallArabic : 1;
}

/**
 * Removes the page-image copies cli-ocr.mjs read puts in a book's folder: one ws-<page_id> workspace a page, or one
 * ws-call-<id> a call when it reads several pages a call. They are copies of images the library already holds (the
 * meta keeps each one's URL and sha256), and nothing reads them after the reader exits: apply compares the recorded
 * hash. The first-read `run` mode never removed them, and from 2026-12-01 (4 pages a call) they took 23 GB of main's
 * root in three days, about 4 GB a day, all of it headed for R2 with the day folder (#1586). Text, metas and raw
 * replies stay. Returns how many folders it removed.
 */
export function dropPageImages(dir) {
  let n = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith('ws-')) continue;
    fs.rmSync(path.join(dir, e.name), { recursive: true, force: true });
    n++;
  }
  return n;
}
const readLedger = (f) => new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).page_id) : []);

async function heldBooks(db) {
  const books = await db.collection('books').find(
    // The status first: it is indexed, and a held book carries both (pipeline-hold.mjs).
    { 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': CLI_FLASH_OCR_HOLD.reason },
    { projection: { id: 1, title: 1, language: 1, visible: 1, image_source: 1, processing_priority: 1, created_at: 1, needs_splitting: 1, 'pipeline_auto.hold': 1, 'pipeline_auto.split_checked': 1 } },
  ).toArray();
  return books.sort(byQueueOrder);
}

// ── correct (#7558) ──
export const CORRECT_LANE = 'agy-correct-lite-7558';
// The agy bulk model (v3 #1472: gemini-4-hydrogen-low since 2026-12-01; 3.8 Flash low before, which every router k/n
// named agy-flash-low was measured on).
export const CORRECT_MODEL = AGY_BULK_MODEL;
/** The cells the correction passed (#7520): German and French. Latin is re-read, not corrected (#7263: REREAD_LANGUAGE_NAMES). */
export const CORRECT_LANGUAGES = /^(German|French)/;
/** The Claude fallback (#7545, header): Latin lite>opus, where lite>agy-opus accepted 15/15 against claude -p's 15/15. */
export const FALLBACK = Object.freeze({ model: 'claude-opus-5-5-low', languages: /^(Latin)/, lane: 'agy-opus-correct-lite-7545',
  why: "lite>agy-opus passed #7545's test against lite>opus (Latin 15/15 each, 0 wrong text)" });
/**
 * Which correction this run makes: the Gemini lane, the Claude fallback, or none. `quota` is readQuota()'s Gemini
 * buckets (undefined = read them); `gate` is agyClaudeGate.
 */
export function correctMode({ buckets, gate = () => agyClaudeGate(process.env.AGY_HOME || ''), floor5h = 0.25, weeklyEnd = 0, paceOffUntil = null, now = Date.now(), yieldToFinish = false } = {}) {
  const weekly = buckets?.find((b) => b.id === 'gemini-weekly');
  // Empty as agyClaudeGate counts it: a spent pool keeps a residue (0.00028 on 2026-10-30) and never reads exactly 0.
  if (weekly && typeof weekly.remaining_fraction === 'number' && weekly.remaining_fraction < AGY_GEMINI_EMPTY) {
    const g = gate();
    return g.ok ? { mode: 'fallback', model: FALLBACK.model, lane: FALLBACK.lane, languages: FALLBACK.languages, why: g.reason }
      : { mode: null, why: `Gemini weekly empty and the Claude fallback is closed: ${g.reason}` };
  }
  const q = quotaFloor(buckets, { now, floor5h, weeklyEnd, paceOffUntil, yieldToFinish });
  return q.ok ? { mode: 'gemini', model: CORRECT_MODEL, lane: CORRECT_LANE, languages: CORRECT_LANGUAGES, q } : { mode: null, why: `quota floor: ${q.why}` };
}
// ── re-read (#7853, header: RE-READ) ──
/** The re-read's ocr.pipeline stamp: the provenance marker the page selector refuses, so a page is re-read once. */
export const REREAD_LANE = 'agy-reread-lite-7853';
/** `--reread-per-call` value → pages a call (1-4, the lanes' cap), or null when the flag is absent. Throws on a bad value. */
export function parseRereadPerCall(v) {
  if (v == null) return null;
  const n = Number(v);
  if (!(Number.isInteger(n) && n >= 1 && n <= 4)) throw new Error(`--reread-per-call must be 1 to 4, got ${v}`);
  return n;
}
/** The router's id for the route a re-read run serves: agy-h4-low@4-read at 4 a call, agy-h4-low-read at 1 (the stage names the model, v3 #1472). */
export const rereadRoute = (perCall, model = CORRECT_MODEL) => routeForModel(perCall > 1 ? `agy-flash-low@${perCall}-read` : 'agy-flash-low-read', model);
/** Which run this is: the re-read when the Gemini floor is open, else none (no Claude fallback: it serves Latin only). */
export function rereadMode({ buckets, floor5h = 0.25, weeklyEnd = 0, paceOffUntil = null, now = Date.now(), languages = CORRECT_LANGUAGES, yieldToFinish = false } = {}) {
  const q = quotaFloor(buckets, { now, floor5h, weeklyEnd, paceOffUntil, yieldToFinish });
  return q.ok ? { mode: 'reread', model: CORRECT_MODEL, lane: REREAD_LANE, languages, q } : { mode: null, why: `quota floor: ${q.why}` };
}
/**
 * WHICH STORED TEXT the re-read replaces (`--reread-source`, header: FLASH3 RE-READ). `lite` (no flag, as before): the
 * Flash-Lite pages, cells `<lang>-lite/print`, stamped REREAD_LANE. `flash3` (#1827, Derek 2026-12-03 "do it"): the old
 * 3 Flash pages of Latin print, cell `latin-flash3/print`, stamped REREAD_FLASH3_LANE, so the lane judge, the English
 * stale lane, a stop and a restore can find them apart from the Flash-Lite re-read.
 */
export const REREAD_FLASH3_LANE = 'agy-reread-flash3-1827';
export const REREAD_SOURCES = Object.freeze({
  lite: Object.freeze({ models: ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'], lane: REREAD_LANE, cell: 'lite', label: 'Flash-Lite', languages: ['Latin', 'German', 'French'] }),
  flash3: Object.freeze({ models: ['gemini-3-flash-preview'], lane: REREAD_FLASH3_LANE, cell: 'flash3', label: '3 Flash', languages: ['Latin'] }),
});
/** `--reread-source=lite|flash3` → its REREAD_SOURCES entry (lite when absent). Throws on another value. */
export function parseRereadSource(v) {
  const k = v == null ? 'lite' : String(v);
  if (!Object.hasOwn(REREAD_SOURCES, k)) throw new Error(`--reread-source must be ${Object.keys(REREAD_SOURCES).join(' or ')}, got ${v}`);
  return { key: k, ...REREAD_SOURCES[k] };
}
// ── Latin re-read (#7263, header: LATIN RE-READ) ──
export const REREAD_LANGUAGE_NAMES = Object.freeze(['Latin', 'German', 'French']);
/** `--reread-languages=Latin[,German]` → names, or null when absent. Throws on a language the route has no cell for. */
export function parseRereadLanguages(v) {
  if (v == null) return null;
  const names = String(v).split(',').filter(Boolean);
  for (const n of names) if (!REREAD_LANGUAGE_NAMES.includes(n)) throw new Error(`--reread-languages: ${n} is not one of ${REREAD_LANGUAGE_NAMES.join(', ')}`);
  if (!names.length) throw new Error('--reread-languages: name a language');
  return names;
}
export const REREAD_TIERS = Object.freeze(['readers', 'period', 'rest']);
/** `--reread-tiers=readers,period` → names, or null when absent. Throws on an unknown tier. */
export function parseRereadTiers(v) {
  if (v == null) return null;
  const tiers = String(v).split(',').filter(Boolean);
  for (const t of tiers) if (!REREAD_TIERS.includes(t)) throw new Error(`--reread-tiers: ${t} is not one of ${REREAD_TIERS.join(', ')}`);
  return tiers;
}
/** A book's year: `year`, else the first four digits of `published`; null when it has neither. */
export function bookYear(book) {
  const y = Number(book?.year);
  if (Number.isInteger(y) && y > 0) return y;
  const m = /\b(\d{4})\b/.exec(String(book?.published || ''));
  return m ? Number(m[1]) : null;
}
export function rereadTier(book) {
  if ((book?.human_read_count ?? 0) > 0) return 'readers';
  const y = bookYear(book);
  return y != null && y >= 1501 && y <= 1700 ? 'period' : 'rest';
}
/** Tier, then most-read, then most English (the pages a reader sees the fix in twice), then id. */
export const byRereadPriority = (a, b) => REREAD_TIERS.indexOf(rereadTier(a)) - REREAD_TIERS.indexOf(rereadTier(b))
  || (b.human_read_count ?? 0) - (a.human_read_count ?? 0) || (b.pages_translated ?? 0) - (a.pages_translated ?? 0) || String(a.id).localeCompare(String(b.id));
/**
 * REST YIELDS (#8519, Derek 2026-11-11). The `rest` tier re-reads pages that already have a read, in books nobody has
 * opened; its quota is better spent on books readers want and cannot read at all. So a re-read whose frame holds the
 * rest tier checks once at start for FIRST reads waiting: a book readers opened (human_read_count > 0) or requested (an
 * open "Translation requested" feedback row, reader-request-lane.mjs), in a scheduled agy first-read frame
 * (visible-unread or finish, firstReadSkip / finishReadSkip, in REST_YIELD_LANGUAGES), with an UNREAD page. While any
 * wait, the rest tier's books leave the frame; `readers` and `period` keep their place.
 */
export const REST_YIELD_LANGUAGES = Object.freeze(['lat', 'deu', 'fra']);   // the first-read cron lines' languages (gex45)
/** Is this a book readers opened or requested that a first-read frame would read? `requested`: Set of book ids/_ids. */
export function readerFirstReadBook(book, { requested = new Set() } = {}) {
  if (!((book?.human_read_count ?? 0) > 0 || requested.has(book?.id) || (book?._id && requested.has(String(book._id))))) return false;
  return !firstReadSkip(book, { languages: REST_YIELD_LANGUAGES }) || !finishReadSkip(book, { languages: REST_YIELD_LANGUAGES });
}
/** { open, why }: may the rest tier run, given the waiting first reads ({ first, books, pages_est })? */
export function restTierOpen(waiting) {
  return waiting.first
    ? { open: false, why: `first reads wait for books readers opened or requested (${waiting.first} first; ~${waiting.pages_est} pages in ${waiting.books} candidate books)` }
    : { open: true, why: 'no first reads wait for books readers opened or requested' };
}
/**
 * The first reads the rest tier yields to: { first, books, pages_est }. `first` is the first candidate (most-read
 * first) with an UNREAD page, found page by page; the search stops there (a full page count took 127 s, 2026-11-10).
 * `books` and `pages_est` (pages_count - pages_ocr) size the candidates for the log.
 */
export async function readerFirstReadsWaiting(db) {
  const rows = await db.collection('feedback').find({ addressed: { $ne: true }, message: REQUEST_MESSAGE }, { projection: { page: 1 } }).toArray();
  const requested = new Set(rows.map((r) => parseRequestUrl(r.page)?.bookRef).filter(Boolean));
  const oids = [...requested].filter((r) => /^[0-9a-f]{24}$/i.test(r)).map((r) => ObjectId.createFromHexString(r));
  const projection = { ...FIRST_READ_PROJECTION, year: 1, human_read_count: 1 };
  const candidates = await db.collection('books').find({
    $and: [{ $or: [FIRST_READ_BOOKS, FINISH_READ_BOOKS] }, { $or: [{ human_read_count: { $gt: 0 } }, { id: { $in: [...requested] } }, { _id: { $in: oids } }] }],
  }, { projection }).toArray();
  const want = candidates.filter((b) => readerFirstReadBook(b, { requested })).sort(byReaders);
  let first = null;
  for (const b of want) if (await db.collection('pages').findOne({ book_id: b.id, ...UNREAD }, { projection: { _id: 1 } })) { first = b.id; break; }
  return { first, books: want.length, pages_est: want.reduce((s, b) => s + Math.max(0, (b.pages_count ?? 0) - (b.pages_ocr ?? 0)), 0) };
}
/** The translation row a re-read Latin book's stale English goes to (scripts/lib/translation-routing-table.json). */
export const LATIN_TRANSLATE_ROW = 'latin-cli-agy4';
/** Year from which a page with no script tag is read on the reader's own tag; earlier or undated books need a by-eye verdict. */
export const UNKNOWN_SCRIPT_FROM_YEAR = 1550;
const LATIN_BY_EYE_FILE = path.join(HERE, 'latin-reread-script-by-eye.json');
/** The by-eye verdicts on early books with untagged pages: { print: Set, manuscript: Set } of book ids. */
export function loadLatinByEye(file = LATIN_BY_EYE_FILE) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { print: new Set(Object.keys(j.print || {})), manuscript: new Set(Object.keys(j.manuscript || {})) };
}
/** Why the Latin re-read leaves this book, or null. */
export function latinRereadSkip(book, byEye = { manuscript: new Set() }) {
  const ms = manuscriptReason(book);
  if (ms) return ms;
  if (byEye.manuscript.has(book.id)) return 'manuscript by eye';
  const row = translateLaneForBook(book).row?.id;
  return row === LATIN_TRANSLATE_ROW ? null : `translation row ${row ?? 'batch'}, not ${LATIN_TRANSLATE_ROW}`;
}
/** May a page with no script tag in this book be read? From UNKNOWN_SCRIPT_FROM_YEAR on, or with a by-eye print verdict. */
export function untaggedPagesAllowed(book, byEye = { print: new Set() }) {
  const y = bookYear(book);
  return (y != null && y >= UNKNOWN_SCRIPT_FROM_YEAR) || byEye.print.has(book.id);
}
/** One pool's `latin-first` run (header: LATIN FIRST): [{ step, args, minMinutes }], each a `correct` run of this file. */
/** latin-first's default --root, and the re-read's day folder under it: its ledger and claims sit in the folder above. */
export const LATIN_FIRST_ROOT = '/root/jobs';
export const rereadOutDir = (root, date) => `${root}/cli-ocr-reread/${date}`;
/** `--first=ID,ID`: those pages first, the rest in their order (reader-request-lane.mjs puts a reader's pages first). */
export const firstPagesFirst = (pages, first) => (first?.size ? [...pages.filter((p) => first.has(p.id)), ...pages.filter((p) => !first.has(p.id))] : pages);
/** latin-first --quality (#380): `all` re-reads every page in the tiers (as before), `flagged` only FLAGGED pages. */
export const LATIN_FIRST_QUALITY = Object.freeze(['all', 'flagged']);
export function latinFirstSteps({ home, root, date, maxPages, latinMaxPages = 8000, concurrency, chunk = 40, apply, quality = 'all' }) {
  if (!LATIN_FIRST_QUALITY.includes(quality)) throw new Error(`--quality: ${LATIN_FIRST_QUALITY.join(' or ')}`);
  const common = [`--concurrency=${concurrency}`, `--book-chunk=${chunk}`, `--agy-home=${home}`, ...(apply ? ['--apply'] : [])];
  // The quality steps' page rule (#380, Derek 2026-11-15 "new books first"): with `flagged`, a re-read only of pages a check flagged.
  const q = quality === 'flagged' ? ['--flagged'] : [];
  const latinBase = ['correct', '--reread-per-call=4', '--reread-languages=Latin', `--out=${rereadOutDir(root, date)}`, `--max-pages=${latinMaxPages}`];
  const latin = (tiers) => [...latinBase, `--reread-tiers=${tiers}`, '--yield-to-finish', ...q, ...common];
  // German/French are RE-READ at 4 a call, not corrected (#7853, Derek 2026-11-01: read@4 accepted 0.82 German / 0.91
  // French against the correction's 0.72 / 0.78, at 0.34 agy calls a page against 1.0). #8007 carried the plain
  // correction forward here, and the router flagged french-lite/print MISMATCH (2026-11-13). Without
  // --reread-languages the re-read takes CORRECT_LANGUAGES; its own day folder and ledger (shared with Latin's).
  const deFr = ['correct', '--reread-per-call=4', `--out=${rereadOutDir(root, date)}`, `--max-pages=${maxPages}`];
  return [
    // FINISH FIRST (#8482): the untranslated Flash-Lite pages a translation waits on (the OCR-first gate), books
    // closest to done first; same route, ledger and claims as the steps below, so no page is read twice.
    { step: 'finish-latin', args: [...latinBase, '--finish-first', ...common] },
    { step: 'finish-german-french', args: [...deFr, '--finish-first', ...common] },
    // Quality re-reads of pages that have text: only with what the finishing lanes leave (agy-pools.mjs FINISH FIRST).
    { step: 'latin-priority', args: latin('readers,period') },
    { step: 'german-french-reread', args: [...deFr, '--yield-to-finish', ...q, ...common] },
    { step: 'latin-rest', args: latin('rest') },
  ];
}
/** The re-read's reader: the plain read (live first-read prompt, no draft), N pages a call, kept reads reused (no --fresh). */
export function rereadReadArgs({ cli, ids, dir, model = CORRECT_MODEL, job, perCall, lane = REREAD_LANE }) {
  return [cli, 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${model}`, `--lane=${lane}`, `--job=${job}`, '--stop-on-quota', ...(perCall > 1 ? [`--per-call=${perCall}`] : [])];
}
/** The re-read's writer: the plain apply over the stored text, this chunk only, stamped and flagged with REREAD_LANE. */
export function rereadApplyArgs({ cli, ids, dir, reason, apply, lane = REREAD_LANE }) {
  return [cli, 'apply', `--out=${dir}`, `--only=${ids}`, `--reason=${reason}`, `--lane=${lane}`, '--print-only', `--mark-stale=${lane}`, ...(apply ? ['--apply'] : [])];
}
/**
 * FLAGGED (#380, Derek 2026-11-15: re-reads only of pages a check flags). `correct --flagged` takes only the pages a
 * book_checks row (scripts/lib/book-checks.mjs) found an OCR-stage error on (page_findings[].errors[].stage 'ocr'), and
 * only while that check is newer than the page's OCR: a page re-OCRed after its check is no longer flagged, so it is
 * read once. Map book_id → Map(page_number → latest check ms).
 */
export async function flaggedOcrPages(db) {
  const rows = await db.collection('book_checks').aggregate([
    { $match: { 'page_findings.errors.stage': 'ocr' } },
    { $project: { _id: 0, book_id: 1, checked_at: 1, page_findings: 1 } },
    { $unwind: '$page_findings' },
    { $match: { 'page_findings.errors.stage': 'ocr' } },
    { $group: { _id: { b: '$book_id', p: '$page_findings.page_number' }, at: { $max: '$checked_at' } } },
  ]).toArray();
  const m = new Map();
  for (const r of rows) {
    const at = new Date(r.at).getTime();
    if (!m.has(r._id.b)) m.set(r._id.b, new Map());
    m.get(r._id.b).set(r._id.p, Number.isFinite(at) ? at : Infinity);
  }
  return m;
}
/** Pure: is this page still flagged? A check exists for its number and is not older than the page's OCR (`ocr_at`). */
export function flaggedLive(flags, bookId, page) {
  const at = flags?.get(bookId)?.get(page.page_number);
  if (at == null) return false;
  const ocr = page.ocr_at == null ? NaN : new Date(page.ocr_at).getTime();   // a Date from Mongo, or an ISO string
  return !Number.isFinite(ocr) || ocr <= at;
}
export const LITE_MODELS = Object.freeze(['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview']);
export const IDLE_STATUSES = Object.freeze(['complete', 'archive_complete', 'failed', 'parked', 'ocr_complete']);

// ── finish books first (#8482, agy-pools.mjs FINISH FIRST) ──
/** A book at or over this share of its translatable pages translated is a FINISH book (tier 1). */
export { FINISH_MIN_SHARE } from '../lib/priority-queue.mjs';   // one copy, v3#461
/** Share of translatable pages translated, from the stored translation_state (page-counts.mjs); 0 when unknown. */
export function translatedShare(book) {
  const s = book?.translation_state;
  return s && s.translatable > 0 ? Math.min(1, (s.translated ?? 0) / s.translatable) : 0;
}
/** Pages a book still lacks for `complete` (translation_state counters), or Infinity when unknown. */
export const pagesToComplete = (book) => {
  const s = book?.translation_state;
  return s && s.translatable > 0 ? Math.max(0, s.translatable - (s.translated ?? 0)) : Infinity;
};
/** A finish book: >= FINISH_MIN_SHARE translated and not complete. */
export const isFinishBook = (book) => translatedShare(book) >= FINISH_MIN_SHARE && book?.translation_state?.rung !== 'complete';
/** --finish-first's frame: a finish book, or one the CLI translation lane holds (its OCR-first gate waits on this lane). */
export const finishFirstBook = (book) => isFinishBook(book)
  || (book?.pipeline_auto?.status === HOLD_STATUS && book?.pipeline_auto?.hold?.reason === CLI_TRANSLATE_HOLD.reason);
/** Closest to done first: finish books, then the share translated (high first), then fewest pages left, then id. */
export const byFinishFirst = (a, b) => isFinishBook(b) - isFinishBook(a) || translatedShare(b) - translatedShare(a)
  || pagesToComplete(a) - pagesToComplete(b) || String(a.id).localeCompare(String(b.id));

/**
 * Books FINISHED by a run (#8482): the stored translation_state rung (restamped by the writers' recountBook) before a
 * book's first chunk and after its last one; a book that crossed into `readable` or `complete` is counted. One line a
 * run (summary()), so a lane's throughput reads in books, not pages.
 */
export function rungTracker(db) {
  const before = new Map(), after = new Map();
  const rung = async (id) => (await db.collection('books').findOne({ id }, { projection: { _id: 0, 'translation_state.rung': 1 } }))?.translation_state?.rung ?? null;
  return {
    async before(id) { if (!before.has(id)) before.set(id, await rung(id)); },
    async after(id) { after.set(id, await rung(id)); },
    tally() { return finishedTally(before, after); },
    summary(lane) { const t = finishedTally(before, after); return `books finished this run (${lane}): ${t.finished} (readable ${t.readable}, complete ${t.complete}) of ${t.touched} book(s) touched`; },
  };
}
/** Pure: before/after Maps of book id → rung → { touched, finished, readable, complete } (crossings into each rung). */
export function finishedTally(before, after) {
  const R = ['readable', 'complete'];
  const t = { touched: before.size, finished: 0, readable: 0, complete: 0 };
  for (const [id, b] of before) {
    const a = after.get(id);
    if (a === b || !R.includes(a)) continue;
    if (a === 'complete' && b !== 'complete') { t.complete++; t.finished++; }
    else if (a === 'readable' && !R.includes(b)) { t.readable++; t.finished++; }
  }
  return t;
}
/**
 * The router test drew interior pages only (scripts/eval/ground-truth-5935/lib.mjs isInterior). The second argument is
 * the book's LAST page_number, not `pages_count`: a hidden repeat capture (#5056) keeps its number but leaves the count,
 * so a window cut from `pages_count` slides toward the front and drops the tail of the book (PR #7777 review S2).
 */
export const isInterior = (pn, lastPage) => pn > Math.floor(lastPage * 0.15) && pn <= Math.ceil(lastPage * 0.95);
/**
 * The page-position rule of the correction and re-read frame: interior, or named in `--first` (a page a reader asked for,
 * #406). The interior rule is where the router test drew, a default for a whole-book sweep; it is not a reason to leave a
 * reader's asked page on its Flash-Lite draft, which is what the alternative is.
 */
export const inCorrectFrame = (p, lastPage, first = null) => !!first?.has(p.id) || isInterior(p.page_number, lastPage);
/** The highest page_number a book lists (repeats included: they sit inside the span). Index-covered, one key. */
export async function lastPageNumber(db, bookId) {
  const p = await db.collection('pages').findOne({ book_id: bookId, page_number: { $gt: 0 } }, { sort: { page_number: -1 }, projection: { _id: 0, page_number: 1 } });
  return p?.page_number ?? 0;
}
/**
 * The quota floor (header: QUOTA FLOOR). `buckets`: agy /quota's Gemini buckets {id, remaining_fraction, reset_time};
 * `lane`: the caller's key in LANE_RESERVES, if it has one (its own reserve is not kept from it); `yieldToFinish`: a
 * quality lane, which also keeps FINISH_RESERVE while the finish queue is open (agy-pools.mjs FINISH FIRST). Returns
 * { ok, why, weekly, line, five_h } (`line` = the weekly floor in force): not ok when the weekly bucket is under the
 * reserve (or --weekly-end, or a pilot's weeklyFloor), the 5-hour bucket is under `floor5h`, or either bucket is missing.
 */
export function quotaFloor(buckets, { now = Date.now(), floor5h = 0.25, weeklyEnd = 0, paceOffUntil = null, weeklyFloor = null, lane = null, yieldToFinish = false, finishOpen = null } = {}) {
  const weekly = buckets?.find((b) => b.id === 'gemini-weekly'), five = buckets?.find((b) => b.id === 'gemini-5h');
  if (!weekly || typeof weekly.remaining_fraction !== 'number' || !weekly.reset_time) return { ok: false, why: 'no Gemini weekly bucket in /quota' };
  // --pace-off-until: no reserve until then (Derek 2026-10-29 "spend it out"); the 5-hour floor still holds
  const paceOff = paceOffUntil != null && now < paceOffUntil;
  // yieldToFinish (#8482, a quality lane): FINISH_RESERVE is kept too while a finishing lane has work (agy-pools.mjs)
  const reserve = paceOff ? 0 : weeklyReserve({ resetTime: weekly.reset_time, now, lane, yieldToFinish, finishOpen });
  // weeklyFloor (a hand-run pilot, armc --weekly-floor=F, #7567): a fixed floor in place of the reserve, as E2/E5 ran (0.40)
  const line = weeklyFloor != null ? weeklyFloor : Math.max(weeklyEnd, reserve);
  const r = { weekly: weekly.remaining_fraction, line, five_h: five?.remaining_fraction ?? null };
  if (weekly.remaining_fraction < line) return { ok: false, why: `weekly ${(100 * weekly.remaining_fraction).toFixed(1)}% is under the ${weeklyFloor != null ? 'weekly floor' : line === reserve ? 'weekly reserve' : '--weekly-end floor'} ${(100 * line).toFixed(1)}%`, ...r };
  if (typeof five?.remaining_fraction !== 'number') return { ok: false, why: 'no Gemini 5-hour bucket in /quota', ...r };
  if (five.remaining_fraction < floor5h) return { ok: false, why: `5-hour bucket ${(100 * five.remaining_fraction).toFixed(1)}% is under ${100 * floor5h}%`, ...r };
  return { ok: true, why: null, ...r };
}
const readQuota = (home) => quotaBuckets(readQuotaStdout(home));

/** `--agy-home` value → { home } for a fixed pool (null = the default login), or { auto: true }. */
export function parseAgyHome(v, env = process.env) {
  if (v === 'auto') return { auto: true };
  if (v === 'default') return { home: null };
  if (v) return { home: path.resolve(v) };
  return { home: env.AGY_HOME || null };
}

const CLAIM_STALE_MS = 3 * 3600 * 1000;
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** Is this claim still held by a live run? claim = parsed claim file. */
export function claimLive(claim, { now = Date.now(), alive = pidAlive } = {}) {
  if (!claim || !Number.isInteger(claim.pid)) return false;
  if (!(now - Date.parse(claim.at) < CLAIM_STALE_MS)) return false;
  return alive(claim.pid);
}
/** Claim a book for this run (see TWO RUNS AT ONCE). Returns true when this run holds it. */
export function claimBook(dir, bookId, me) {
  const f = path.join(dir, `${bookId}.json`);
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 3; i++) {
    try { fs.writeFileSync(f, JSON.stringify({ ...me, at: new Date().toISOString() }), { flag: 'wx' }); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    let held = null;
    try { held = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* half-written or gone: treat as stale */ }
    if (claimLive(held)) return false;
    // Stale: move it aside, then try again. A rename succeeds for one run only, so two runs taking over the same stale
    // claim cannot both remove it and both write their own (the loser's rename fails, and its next write finds the winner's).
    try { fs.renameSync(f, `${f}.stale-${process.pid}-${i}`); fs.rmSync(`${f}.stale-${process.pid}-${i}`, { force: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return false;
}
/**
 * Books a correction reader is reading right now on this box, from /proc (cli-ocr.mjs read --lane=<CORRECT_LANE>; the
 * book is the folder of its --page-ids-file). Covers a run that does not claim (code from before the claims).
 */
export function liveReaderBooks(procDir = '/proc', lanes = [CORRECT_LANE, REREAD_LANE, REREAD_FLASH3_LANE]) {
  const out = new Set();
  for (const pid of fs.readdirSync(procDir).filter((d) => /^\d+$/.test(d))) {
    let argv;
    try { argv = fs.readFileSync(path.join(procDir, pid, 'cmdline'), 'utf8').split('\0'); } catch { continue; }
    if (!argv.some((a) => a.endsWith('cli-ocr.mjs')) || !argv.includes('read') || !lanes.some((l) => argv.includes(`--lane=${l}`))) continue;
    const f = argv.find((a) => a.startsWith('--page-ids-file='));
    if (f) out.add(path.basename(path.dirname(f.slice('--page-ids-file='.length))));
  }
  return out;
}
/** The shard (0..n-1) a book belongs to: the first 8 hex digits of sha1(book id), mod n. Stable across boxes and runs. */
export const bookShard = (bookId, n) => parseInt(createHash('sha1').update(String(bookId)).digest('hex').slice(0, 8), 16) % n;
/** `--shard=K/N` → { k, n }, or null for no flag; throws on a malformed value. */
export function parseShard(v) {
  if (!v) return null;
  const m = /^(\d+)\/(\d+)$/.exec(v);
  if (!m || +m[2] < 1 || +m[1] >= +m[2]) throw new Error(`--shard must be K/N with 0 <= K < N, got ${v}`);
  return { k: +m[1], n: +m[2] };
}
export const releaseBookClaim = (dir, bookId) => fs.rmSync(path.join(dir, `${bookId}.json`), { force: true });

/**
 * NOT READ IS NOT TRIED (#406). A page the reader never read (no read came back, the cli was killed or stopped, the model
 * never opened the image or asked for it under another path, the image was never fetched) says nothing about the page.
 * Until #406 every mode ledgered it like a page tried, and a ledgered page is never selected again: a reader's page whose
 * image-set check waited on e-rara was written off in four seconds (Trois traitez p10-14, 2026-12-01), and 1,064 armc
 * rows say only "cli exit -9". Such a row now has `outcome: not_read` and the page is selected again on later runs; after
 * NOT_READ_TRIES of them it is ledgered for good with the reason, so a page whose read fails the same way every time
 * cannot head every run's budget (the shape of v3#466's 21 runs). A page the image-set gate held back for a latched
 * source stop is not ledgered at all (it waits; nothing was tried).
 */
export const NOT_READ_TRIES = 3;
/** Pure: does an apply/lane reason say the page was never read? */
export const notRead = (why) => /^(not_read$|cli exit |no image fetched)|never opened the page image|^a denied image read/.test(String(why ?? ''));
/** Pure: the ledger outcome of a page with this reason; `k` is the mode's own outcome for a page that was read. */
export const ledgerOutcome = (why, k) => (notRead(why) ? 'not_read' : k);
/** Pure: one ledger row into the skip set. `counts` holds each page's not_read rows (NOT READ IS NOT TRIED). */
export function ledgerApply(set, counts, r) {
  if (!r?.page_id) return;
  if (r.outcome === 'released') { set.delete(r.page_id); counts.delete(r.page_id); return; }
  if (r.outcome === 'not_read') {
    const n = (counts.get(r.page_id) ?? 0) + 1;
    counts.set(r.page_id, n);
    if (n >= NOT_READ_TRIES) set.add(r.page_id);
    return;
  }
  set.add(r.page_id);
}
/** The image-set gate's wait (a latched source stop) for `bookId` as the reader kept it in `dir`, or null. */
export function readerImageSetWait(dir, bookId) {
  try { return imageSetWaitReason(JSON.parse(fs.readFileSync(path.join(dir, 'image-set.json'), 'utf8'))[bookId]); } catch { return null; }
}

/** Ledger lines appended since the last call (other runs write the same file): adds their page ids to `set`. */
function ledgerTail(file, set, state) {
  if (!file || !fs.existsSync(file)) return;
  const size = fs.statSync(file).size;
  if (size <= state.offset) return;
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(size - state.offset);
  fs.readSync(fd, buf, 0, buf.length, state.offset);
  fs.closeSync(fd);
  const text = buf.toString('utf8');
  const cut = text.lastIndexOf('\n') + 1;      // a line still being written waits for the next call
  state.offset += Buffer.byteLength(text.slice(0, cut));
  // A `released` row takes its page out again: the attempt it cancels was a book the image-set gate refused (v3#466).
  // A `not_read` row counts towards NOT_READ_TRIES only (NOT READ IS NOT TRIED, #406).
  state.notRead ??= new Map();
  for (const l of text.slice(0, cut).split('\n').filter(Boolean)) { try { ledgerApply(set, state.notRead, JSON.parse(l)); } catch { /* skip */ } }
}

/**
 * The Mongo match of the correctable pages of one book (see CORRECT in the header), shared by correct and the re-read.
 * A page the re-read wrote carries ocr.pipeline = REREAD_LANE (and a Flash model): never selected again.
 */
export const correctablePageMatch = (bookId, skipPageTypes, { untranslatedOnly = false, models = LITE_MODELS, lane = REREAD_LANE } = {}) => ({
  book_id: bookId, ...VISIBLE_PAGE_MATCH, 'ocr.model': { $in: models }, 'ocr.pipeline': { $ne: lane }, 'ocr.edited_by': { $exists: false },
  'ocr.source': { $ne: 'manual' }, translation_withheld: { $ne: true }, page_type: { $nin: skipPageTypes }, 'ocr.data': { $type: 'string' },
  // --finish-first (#8482): only the pages a translation waits on, so the re-read marks no English stale
  ...(untranslatedOnly && { 'translation.data': { $in: [null, ''] } }),
});
/** The correctable pages of one book (see CORRECT in the header), filtered in Mongo; ids and page numbers only. */
async function correctablePages(db, book, { SKIP_TRANSLATION_PAGE_TYPES, printOnly = null, untranslatedOnly = false, first = null, source = REREAD_SOURCES.lite }) {
  const rows = await db.collection('pages').aggregate([
    // strlen-safe: correctablePageMatch carries 'ocr.data': { $type: 'string' }, the stage before
    { $match: correctablePageMatch(book.id, SKIP_TRANSLATION_PAGE_TYPES, { untranslatedOnly, models: source.models, lane: source.lane }) },
    { $project: { _id: 0, id: 1, page_number: 1, script_type: 1, ocr_at: '$ocr.updated_at', n:{ $strLenCP: '$ocr.data' }, hw: { $regexMatch: { input: '$ocr.data', regex: printOnly ? '<script>\\s*(handwrit|manuscript|mixed|none|n/a)' : '<script>\\s*handwritten', options: 'i' } }, printed: { $regexMatch: { input: '$ocr.data', regex: '<script>\\s*print', options: 'i' } } } },
    { $match: { n: { $gte: 300 }, hw: false } },
    { $sort: { page_number: 1 } },
  ]).toArray();
  const last = await lastPageNumber(db, book.id);
  // printOnly (the Latin re-read, header): scriptClass's order, the tag and then the field; an unknown page only where allowed
  const script = (p) => (p.printed ? 'print' : p.script_type === 'printed' ? 'print' : p.script_type ? 'other' : 'unknown');
  return rows.filter((p) => inCorrectFrame(p, last, first) && (!printOnly || script(p) === 'print' || (script(p) === 'unknown' && printOnly.untagged)));
}

/**
 * #7809: at start, compare the routes this run serves with the current router table's decisions
 * (scripts/lib/router-binding.mjs). --route-check=warn (default) prints and pages once a day per cell;
 * refuse also exits 9 on a mismatch; off skips it.
 */
function routeCheck(served, arg) {
  const mode = arg('route-check') || 'warn';
  if (!['off', 'warn', 'refuse'].includes(mode)) { console.error('--route-check: off | warn | refuse'); process.exit(2); }
  return laneRouteCheck(served, {
    mode,
    page: (title, body) => ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: 'high', Tags: 'twisted_rightwards_arrows' }, body }),
  });
}

async function correctMain(mode, arg) {
  const APPLY = process.argv.includes('--apply');
  // --dry-run says so out loud (no --apply is already a dry run); both together is a mistake, not a choice.
  if (APPLY && process.argv.includes('--dry-run')) { console.error('--apply and --dry-run together'); process.exit(2); }
  const OUT = arg('out') && path.resolve(arg('out'));
  if (mode === 'correct' && !OUT) { console.error('correct needs --out=DIR'); process.exit(2); }
  // --reread-per-call=N (#7853, header: RE-READ): the same frame, re-read N a call instead of corrected
  let REREAD;
  try { REREAD = parseRereadPerCall(arg('reread-per-call')); } catch (e) { console.error(e.message); process.exit(2); }
  const LEDGER = arg('ledger') || (OUT ? path.join(path.dirname(OUT), REREAD ? 'reread-ledger.jsonl' : 'correct-ledger.jsonl') : null);
  const CLAIMS = OUT ? path.join(path.dirname(OUT), 'correct-contain-claims.jsonl') : null;
  let REREAD_NAMES, TIERS;
  try { REREAD_NAMES = parseRereadLanguages(arg('reread-languages')); TIERS = parseRereadTiers(arg('reread-tiers')); } catch (e) { console.error(e.message); process.exit(2); }
  if ((REREAD_NAMES || TIERS) && !REREAD) { console.error('--reread-languages and --reread-tiers go with --reread-per-call'); process.exit(2); }
  // --reread-source (header: FLASH3 RE-READ): which stored text is replaced; lite unless named
  let SOURCE;
  try { SOURCE = parseRereadSource(arg('reread-source')); } catch (e) { console.error(e.message); process.exit(2); }
  if (SOURCE.key !== 'lite' && !REREAD) { console.error('--reread-source goes with --reread-per-call'); process.exit(2); }
  if (SOURCE.key !== 'lite' && (!REREAD_NAMES || REREAD_NAMES.some((n) => !SOURCE.languages.includes(n)))) { console.error(`--reread-source=${SOURCE.key}: name --reread-languages=${SOURCE.languages.join(',')} (its only cells)`); process.exit(2); }
  if (SOURCE.key !== 'lite' && process.argv.includes('--finish-first')) { console.error(`--reread-source=${SOURCE.key} has no --finish-first step (header: FLASH3 RE-READ)`); process.exit(2); }
  const RLANE = SOURCE.lane;
  const LANGUAGE_NAMES = REREAD_NAMES ?? CORRECT_LANGUAGES.source.match(/\(([^)]*)\)/)[1].split('|');
  const REREAD_LANGUAGES = new RegExp(`^(${LANGUAGE_NAMES.join('|')})`);
  // The Latin re-read's book and page rules and its order (header: LATIN RE-READ); German and French keep theirs.
  const LATIN = !!REREAD_NAMES?.includes('Latin');
  if (LATIN && REREAD_NAMES.length > 1) { console.error('--reread-languages: Latin runs alone (its own frame and order)'); process.exit(2); }
  const BY_EYE = LATIN ? loadLatinByEye() : null;
  if (mode === 'correct') await routeCheck(REREAD ? servedByReread({ languages: LANGUAGE_NAMES, perCall: REREAD, source: SOURCE.cell }) : servedByCorrect({ languages: LANGUAGE_NAMES }), arg);
  const { SKIP_TRANSLATION_PAGE_TYPES } = await import('../lib/translate-core.mjs');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  const ledger = new Set(), tailState = { offset: 0 };
  ledgerTail(LEDGER, ledger, tailState);
  let SHARD;
  try { SHARD = parseShard(arg('shard')); } catch (e) { console.error(e.message); process.exit(2); }
  const FLOOR5H = Number(arg('floor-5h') ?? 0.25);
  const WEEKLY_END = Number(arg('weekly-end') ?? 0);
  if (!(WEEKLY_END >= 0 && WEEKLY_END < 1)) { console.error('--weekly-end must be in [0, 1)'); process.exit(2); }
  const PACE_OFF_UNTIL = arg('pace-off-until') ? Date.parse(arg('pace-off-until')) : null;
  if (PACE_OFF_UNTIL !== null && !Number.isFinite(PACE_OFF_UNTIL)) { console.error('--pace-off-until must be an ISO time'); process.exit(2); }
  // FINISH FIRST (#8482, agy-pools.mjs): --yield-to-finish marks a quality run (it keeps FINISH_RESERVE while the finish
  // queue is open); --finish-first takes only the books a translation waits on, and only their untranslated pages.
  const YIELD = process.argv.includes('--yield-to-finish'), FINISH = process.argv.includes('--finish-first');
  if (YIELD && FINISH) { console.error('--yield-to-finish and --finish-first together'); process.exit(2); }
  // The finishing lane may run on another box: read its stamp from Mongo too, before the first floor is judged
  // (agy-pools.mjs THE STAMP IS IN TWO PLACES, v3#70). The line names the stamp that decided, and the box that wrote it.
  if (YIELD) { await pullFinishQueue(db); console.log(finishQueueNote()); }
  const want = parseAgyHome(arg('agy-home'));
  let HOME = want.home ?? null;
  if (want.auto) {
    const pools = readPools();
    for (const p of pools) console.log(`pool ${poolName(p)}: ${p.reading ? `weekly ${(100 * p.reading.weekly).toFixed(1)}%, 5h ${p.reading.fiveHour == null ? '-' : (100 * p.reading.fiveHour).toFixed(1) + '%'}` : 'NO READING'}${p.busy ? `, busy (pid ${p.busy})` : ''}`);
    const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
    const pick = choosePool(pools, (r) => { const q = quotaFloor(toBuckets(r), { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL, yieldToFinish: YIELD }); return { open: q.ok, why: q.why }; });
    if (!pick) { console.log('correct: no pool has its floor open; nothing read'); await client.close(); return; }
    HOME = pick.home;
  } else if (HOME && !fs.existsSync(HOME)) { console.error(`--agy-home: ${HOME} does not exist`); await client.close(); process.exit(2); }
  const POOL = poolName({ home: HOME });
  const CHILD_ENV = agyEnv(HOME);
  const CLAIMS_DIR = path.join(path.dirname(LEDGER), REREAD ? 'claims-reread' : 'claims');
  const ME = { pid: process.pid, pool: POOL };
  const held = new Set();
  process.on('exit', () => { for (const id of held) releaseBookClaim(CLAIMS_DIR, id); });
  // The run's mode (header: CLAUDE FALLBACK; RE-READ has none). correct-count counts the Gemini lane's frame unless --fallback.
  const gate = () => (REREAD ? rereadMode : correctMode)({ buckets: readQuota(HOME), gate: () => agyClaudeGate(HOME || ''), floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL, languages: REREAD_LANGUAGES, yieldToFinish: YIELD });
  const M = mode === 'correct-count' ? (REREAD ? { mode: 'reread', languages: REREAD_LANGUAGES, lane: RLANE } : process.argv.includes('--fallback') ? { mode: 'fallback', ...FALLBACK } : { mode: 'gemini', languages: CORRECT_LANGUAGES, lane: CORRECT_LANE })
    : gate();
  if (!M.mode) { console.log(`correct: not run: ${M.why}`); await client.close(); return; }
  if (M.mode === 'reread') M.lane = RLANE;
  // A book held for the CLI translation lane (CLI_TRANSLATE_HOLD, #7263) is in the frame too: that lane's OCR-first gate
  // skips a book whose OCR is mostly a Flash-Lite draft, so this lane is the one that can unblock it. Without this, the
  // German and French cli rows of translation-routing-table.json would take those books out of the correction frame.
  // REST YIELDS (#8519): a quality re-read whose frame holds the rest tier drops it while first reads wait for books
  // readers want. Not for --finish-first (finishing work) or --book (a named book: reader-request-lane.mjs re-reads one).
  // A check that fails shuts the rest tier only (fail closed), so readers and period still run.
  const REST = LATIN && !FINISH && !arg('book') && (!TIERS || TIERS.includes('rest'))
    ? await readerFirstReadsWaiting(db).then(restTierOpen, (e) => ({ open: false, why: `the first-read check failed (${e.message})` }))
    : { open: true };
  if (!REST.open) console.log(`correct: the rest tier yields: ${REST.why}`);
  // --flagged (header: FLAGGED, #380): only the books and pages a check flagged, whose OCR the check read.
  const FLAGGED = process.argv.includes('--flagged') ? await flaggedOcrPages(db) : null;
  if (FLAGGED) console.log(`correct --flagged: ${FLAGGED.size} book(s) carry a book_checks OCR finding; only those pages are read`);
  const books = (await db.collection('books').find(
    { visible: true, pages_count: { $gt: 0 }, language: { $regex: M.languages }, 'pipeline_auto.held': { $ne: true },
      $or: [{ 'pipeline_auto.status': { $in: IDLE_STATUSES }, 'pipeline_auto.hold': { $exists: false } }, { 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': CLI_TRANSLATE_HOLD.reason },
        ...(arg('book') && arg('reader-hold') ? [{ id: arg('book'), 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': arg('reader-hold') }] : [])] },
    { projection: { id: 1, title: 1, language: 1, pages_count: 1, processing_priority: 1, translation_state: 1, 'pipeline_auto.status': 1, 'pipeline_auto.hold.reason': 1, ...(LATIN && { year: 1, published: 1, publisher: 1, image_source: 1, human_read_count: 1, pages_translated: 1 }) } },
  ).toArray()).filter((b) => (!arg('book') || b.id === arg('book')) && (!SHARD || bookShard(b.id, SHARD.n) === SHARD.k)
      && (!FLAGGED || FLAGGED.has(b.id))
      && (!LATIN || (!latinRereadSkip(b, BY_EYE) && (!TIERS || TIERS.includes(rereadTier(b))) && (REST.open || rereadTier(b) !== 'rest')))
      && (!FINISH || finishFirstBook(b)))
    .sort(FINISH ? byFinishFirst : LATIN ? byRereadPriority : (a, b) => (b.processing_priority ?? 0) - (a.processing_priority ?? 0) || a.id.localeCompare(b.id));
  // A Latin page's print rule (header: LATIN RE-READ); undefined elsewhere, as before. --finish-first: untranslated pages only.
  const pageRule = (b) => ({ ...(LATIN && { printOnly: { untagged: untaggedPagesAllowed(b, BY_EYE) } }), ...(FINISH && { untranslatedOnly: true }), source: SOURCE });
  if (mode === 'correct-count') {
    const t = {};
    for (const b of books) {
      const ps = (await correctablePages(db, b, { SKIP_TRANSLATION_PAGE_TYPES, ...pageRule(b) })).filter((p) => !ledger.has(p.id) && (!FLAGGED || flaggedLive(FLAGGED, b.id, p)));
      const k = LATIN ? rereadTier(b) : String(b.language).match(M.languages)[1];
      t[k] ??= { books: 0, books_with_pages: 0, pages: 0 };
      t[k].books++; t[k].pages += ps.length; if (ps.length) t[k].books_with_pages++;
    }
    console.log(`${REREAD ? 're-read' : 'correction'} queue (${M.lane}): ${JSON.stringify(t)}`);
    await client.close(); return;
  }
  const MAX = Number(arg('max-pages') || 200), CHUNK = Number(arg('book-chunk') || 40);
  const FIRST = arg('first') ? new Set(arg('first').split(',').filter(Boolean)) : null;
  const FIRST_ONLY = process.argv.includes('--first-only');
  if (FIRST_ONLY && !FIRST?.size) { console.error('--first-only needs --first'); process.exit(2); }
  const CONCURRENCY = Number(arg('concurrency') || 1);
  // Up to 8 (#7263): each book is one agy process (~0.8 of a core); main is CPU-bound at 3, gex45 has 20 threads.
  if (!(Number.isInteger(CONCURRENCY) && CONCURRENCY >= 1 && CONCURRENCY <= 8)) { console.error('--concurrency must be 1 to 8'); process.exit(2); }
  const DEADLINE = arg('deadline-min') ? Date.now() + Number(arg('deadline-min')) * 60_000 : Infinity;
  const job = `cli-ocr-${REREAD ? 'reread' : 'correct'}-${new Date().toISOString().slice(0, 10)}`;
  // The re-read's lane run id, named in every write's --reason and ledger row (each write's own run id is cli-ocr.mjs's).
  const LANE_RUN = `cli-ocr-reread-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${process.pid}`;
  const ROUTE = REREAD ? rereadRoute(REREAD) : null;
  fs.mkdirSync(OUT, { recursive: true });
  // The template, built once per day folder by the #5924 builder, which refuses if the live OCR prompt has moved.
  const TPL = path.join(OUT, 'fc-correct-prompt.txt');
  if (!REREAD && !fs.existsSync(TPL)) {
    const r = spawnSync(process.execPath, [path.join(HERE, '../eval/flash-reread-5924/fc-prompt.mjs'), TPL], { stdio: 'inherit', env: process.env });
    if (r.status !== 0) { console.error('fc-prompt.mjs refused: the correction template could not be built; nothing read'); await client.close(); process.exit(1); }
  }
  console.log(`correct${FINISH ? ' --finish-first' : YIELD ? ' (yields to the finishing lanes)' : ''} (${M.mode}: ${M.model}, ${M.lane}${M.mode === 'fallback' ? `; ${M.why}` : ''}${REREAD ? `; route ${ROUTE}, run ${LANE_RUN}${APPLY ? '' : ', DRY RUN'}` : ''}): pool ${POOL}${WEEKLY_END ? ` (weekly floor ${100 * WEEKLY_END}%)` : ''}; ${books.length} books in frame${SHARD ? ` (shard ${SHARD.k}/${SHARD.n})` : ''}, up to ${MAX} pages, ${CONCURRENCY} book(s) at a time, ${CHUNK} pages a book chunk${Number.isFinite(DEADLINE) ? `, no new chunk after ${new Date(DEADLINE).toISOString()}` : ''}`);
  let budget = MAX, stop = null, bi = 0;
  const tally = { written: 0, unchanged: 0, contain: 0, other: 0, not_read: 0 };
  const rungs = rungTracker(db);
  const dryWhy = {};   // a dry run's would-write / skip reasons (nothing is ledgered)
  const nextChunk = async () => {
    while (bi < books.length) {
      const b = books[bi++];
      if (liveReaderBooks().has(b.id)) continue;       // a reader (of any run) is on this book now
      if (!claimBook(CLAIMS_DIR, b.id, ME)) continue;  // another live run is on this book
      held.add(b.id);
      ledgerTail(LEDGER, ledger, tailState);
      const open = firstPagesFirst((await correctablePages(db, b, { SKIP_TRANSLATION_PAGE_TYPES, ...pageRule(b), first: FIRST })).filter((p) => !ledger.has(p.id) && (!FLAGGED || flaggedLive(FLAGGED, b.id, p)) && (!FIRST_ONLY || FIRST.has(p.id))), FIRST);
      if (open.length) return { book: b, open };
      releaseBookClaim(CLAIMS_DIR, b.id); held.delete(b.id);
    }
    return null;
  };
  const worker = async () => {
    while (!stop) {
      if (budget <= 0) { stop ??= 'page budget spent'; break; }
      if (Date.now() >= DEADLINE) { stop ??= 'deadline'; break; }
      // A quality run keeps the shared finish-first stamp current (asks Mongo at most every 10 minutes; v3#70).
      if (YIELD) await pullFinishQueue(db);
      // The mode's own gate, read again before every chunk: a reset or a spent Claude group ends the run.
      const now = gate();
      if (now.mode !== M.mode) { stop ??= now.mode ? `mode changed to ${now.mode}: the next run takes it` : now.why; break; }
      const q = now.q;
      const c = await nextChunk();
      if (!c) { stop ??= 'queue empty'; break; }
      // Sized after the await, so two workers never both spend the same budget.
      const { book } = c;
      const release = () => { releaseBookClaim(CLAIMS_DIR, book.id); held.delete(book.id); };
      if (budget <= 0) { release(); stop ??= 'page budget spent'; break; }
      const take = c.open.slice(0, Math.min(CHUNK, budget));
      budget -= take.length;
      const tag = CONCURRENCY > 1 ? `[${book.id.slice(-6)}] ` : '';
      const dir = path.join(OUT, book.id);
      fs.mkdirSync(dir, { recursive: true });
      const ids = path.join(dir, `page-ids-${Date.now()}.json`);
      fs.writeFileSync(ids, JSON.stringify(take.map((p) => p.id)));
      await rungs.before(book.id);
      console.log(`\n${tag}${book.id} ${String(book.title || '').slice(0, 40)} (${book.language}): ${take.length} of ${c.open.length} pages; pool ${POOL} ${q ? `weekly ${(100 * q.weekly).toFixed(1)}% (line ${(100 * q.line).toFixed(1)}%), 5h ${(100 * q.five_h).toFixed(1)}%` : now.why}`);
      const CLI = path.join(HERE, 'cli-ocr.mjs');
      const read = await run(REREAD ? rereadReadArgs({ cli: CLI, ids, dir, model: M.model, job, perCall: REREAD, lane: RLANE })
        : [CLI, 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${M.model}`, `--correct-prompt=${TPL}`, `--lane=${M.lane}`, `--job=${job}`, '--stop-on-quota'], tag, CHILD_ENV);
      if (read === 3) { release(); stop ??= 'quota'; console.log(`${tag}quota reached: stopping; the next run resumes`); break; }
      if (read !== 0) { release(); console.log(`${tag}  reader exited ${read}: chunk skipped this run`); continue; }
      const reason = (SOURCE.key === 'flash3' ? `#1827 Latin 3 Flash re-read lane, route ${ROUTE}: the stored 3 Flash text replaced by a fresh ${M.model} read of the image through agy, ${REREAD} page(s) a call (Derek 2026-12-03 "do it": Hydrogen for all of latin-flash3/print, Opus only for flagged pages; 26/28 read at 4 a call; stop check #1821); lane run ${LANE_RUN}`
        : LATIN ? `#7263 Latin re-read lane, route ${ROUTE}: the stored Flash-Lite text replaced by a fresh ${M.model} read of the image through agy, ${REREAD} page(s) a call (Derek 2026-11-03; V4, PR #8000: 20/30 accepted against the served 9/30); lane run ${LANE_RUN}`
        : REREAD ? `#7853 re-read lane, route ${ROUTE}: the stored Flash-Lite text replaced by a fresh ${M.model} read of the image through agy, ${REREAD} page(s) a call (Derek 2026-11-01: re-read, not correct; read@4 accepted 0.82 German / 0.91 French against the correction's 0.72 / 0.78); lane run ${LANE_RUN}`
        : M.mode === 'fallback' ? `#7545 Claude fallback of the correction lane: Flash-Lite draft corrected by ${M.model} through agy on an account whose Gemini pool is empty (${FALLBACK.why})`
        : `#7558 correction lane: Flash-Lite draft corrected by ${CORRECT_MODEL} through agy (lite>agy-flash-low passed #7520's router test on German and French, measured on 3.8 Flash low)`)
        + (arg('reason-note') ? `; ${arg('reason-note')}` : '');
      const t0 = Date.now();
      const applied = await run(REREAD ? rereadApplyArgs({ cli: CLI, ids, dir, reason, apply: APPLY, lane: RLANE })
        : [CLI, 'apply', `--out=${dir}`, `--reason=${reason}`, `--mark-stale=${M.lane}`, ...(APPLY ? ['--apply'] : [])], tag, CHILD_ENV);
      if (!APPLY && applied === 0) {
        // Dry run: say what the writer would do with each page of the chunk; ledger nothing, delete nothing.
        let dry = {};
        try { dry = JSON.parse(fs.readFileSync(path.join(dir, 'apply-summary-dry.json'), 'utf8')); } catch { /* none */ }
        // a dry apply lists only its skips: a page it read and did not skip is one it would write
        for (const p of take) { const why = dry.skipped_pages?.[p.id] ?? (fs.existsSync(path.join(dir, `${p.id}.meta.json`)) ? 'would write' : 'not_read'); dryWhy[why] = (dryWhy[why] || 0) + 1; }
        console.log(`${tag}  dry: ${JSON.stringify(dryWhy)}`);
      }
      if (!APPLY || applied !== 0) { release(); continue; }
      const summaryFile = fs.readdirSync(dir).filter((f) => /^apply-summary-(?!dry|refused).*\.json$/.test(f)).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).mtimeMs >= t0).sort().pop();
      const sum = summaryFile ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : {};
      const written = new Set(sum.written_page_ids || []);
      await rungs.after(book.id);
      for (const cl of sum.contain_claims || []) if (take.some((p) => p.id === cl.page_id)) fs.appendFileSync(CLAIMS, JSON.stringify({ ...cl, at: new Date().toISOString(), lane: M.lane }) + '\n');
      // The reader held the book back for a latched source stop (v3#466): it read nothing of it, and nothing was tried.
      const readerWait = readerImageSetWait(dir, book.id);
      for (const p of take) {
        const why = written.has(p.id) ? 'written' : sum.skipped_pages?.[p.id] ?? 'not_read';
        // Held back by a latched source stop at the write or the read (v3#466): not a failure of the page, so not ledgered.
        if (/^image-set check waits/.test(why) || (why === 'not_read' && readerWait)) { tally.image_set_later = (tally.image_set_later ?? 0) + 1; continue; }
        const k = ledgerOutcome(why, why === 'written' ? 'written' : /UNCHANGED/.test(why) ? 'unchanged' : /CONTAIN/.test(why) ? 'contain' : 'other');
        tally[k] = (tally[k] ?? 0) + 1;
        fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, outcome: k, why, at: new Date().toISOString(), ...(REREAD && { lane: RLANE, route: ROUTE, lane_run: LANE_RUN, run: sum.run ?? null }) }) + '\n');
        ledger.add(p.id);
      }
      // The chunk is written and ledgered: its page images (~420 KB a page, ~1.3 GB a full run) are not needed again
      // (apply checks the recorded image hash; the prompt sent is in each write's provenance). The root disk is #6223.
      for (const p of take) fs.rmSync(path.join(dir, `ws-${p.id}`), { recursive: true, force: true });
      // A block read keeps its images in one ws-call-<id> folder a call; this run holds the book's claim, so all are this chunk's.
      if (REREAD) for (const w of fs.readdirSync(dir).filter((f) => f.startsWith('ws-call-'))) fs.rmSync(path.join(dir, w), { recursive: true, force: true });
      release();
      console.log(`${tag}  ${JSON.stringify(tally)}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`\n${REREAD ? 're-read' : 'correct'} run ended (pool ${POOL}): ${stop ?? 'done'}; ${MAX - budget} page(s) taken; ${APPLY ? JSON.stringify(tally) : `dry run: ${JSON.stringify(dryWhy)}`}`);
  console.log(rungs.summary(`${M.lane}${FINISH ? ' --finish-first' : ''}`));
  await client.close();
}

/** One pool's cron run: latinFirstSteps in order, each with the minutes left (header: LATIN FIRST). */
async function latinFirstMain(arg) {
  const home = arg('agy-home'), maxPages = Number(arg('max-pages')), concurrency = Number(arg('concurrency')), minutes = Number(arg('deadline-min'));
  if (!home || !(maxPages > 0) || !(concurrency > 0) || !(minutes > 0)) { console.error('latin-first needs --agy-home --max-pages --concurrency --deadline-min'); process.exit(2); }
  const end = Date.now() + minutes * 60_000;
  const quality = arg('quality') || 'all';
  if (!LATIN_FIRST_QUALITY.includes(quality)) { console.error(`latin-first --quality: ${LATIN_FIRST_QUALITY.join(' or ')}`); process.exit(2); }
  const steps = latinFirstSteps({ home, root: arg('root') || LATIN_FIRST_ROOT, date: new Date().toISOString().slice(0, 10), maxPages, concurrency, apply: process.argv.includes('--apply'), quality });
  if (quality !== 'all') console.log(`latin-first --quality=${quality}: the re-read steps read only pages a check flagged (#380)`);
  for (const { step, args } of steps) {
    const left = Math.floor((end - Date.now()) / 60_000);
    if (left < 5) { console.log(`latin-first: ${left} min left: stop before ${step}`); break; }
    console.log(`\nlatin-first: ${step}, ${left} min left`);
    const code = await run([fileURLToPath(import.meta.url), ...args, `--deadline-min=${left}`]);
    console.log(`latin-first: ${step} exited ${code}`);
  }
}

// ── gpu-correct (#7263, route C) ──
export const GPU_LANE = 'pero-agy-flash-low-7263';
export const GPU_ROUTE = routeForModel('pero>agy-flash-low', CORRECT_MODEL);
export const GPU_LANE_REASON = '#7263 GPU-draft lane';
/** The #7263 TEST template (arm C), byte for byte; its sha256 prefix is checked before any call. */
export const GPU_TEMPLATE = Object.freeze({ file: 'scripts/eval/euro-gpu-correct-7567/prompts/agy-0601ef30e816f7a7.txt', hash: '0601ef30e816f7a7' });
/** Holds that mean "published as scans, OCR waits for a decision" (reader-request-lane.mjs LANE_HOLDS, demand side). */
export const GPU_LANE_HOLDS = Object.freeze(['scans-only-publish-7176', 'scans-only-publish-7270', 'acquisition-wave-2026-10-images-only', 'acquisition-wave-2026-10b']);
export const GPU_LANGUAGES = /^Latin/;
/** Most-read first, then processing_priority, then id (stable). */
export const byReaders = (a, b) => (b.human_read_count ?? 0) - (a.human_read_count ?? 0) || (b.processing_priority ?? 0) - (a.processing_priority ?? 0) || String(a.id).localeCompare(String(b.id));
const GPU_PAGE_PROJECTION = { id: 1, book_id: 1, page_number: 1, crop: 1, cropped_photo: 1, split_from_spread: 1, split_from_pecha: 1, archived_photo: 1, photo: 1, enhanced_photo: 1, photo_original: 1 };

async function gpuMain(mode, arg) {
  const APPLY = process.argv.includes('--apply');
  const OUT = arg('out') && path.resolve(arg('out'));
  if (mode === 'gpu-correct' && !OUT) { console.error('gpu-correct needs --out=DIR'); process.exit(2); }
  const LEDGER = arg('ledger') || (OUT ? path.join(path.dirname(OUT), 'gpu-correct-ledger.jsonl') : null);
  const BOOKS_SKIPPED = LEDGER ? path.join(path.dirname(LEDGER), 'gpu-correct-books-skipped.jsonl') : null;
  const CLAIMS = LEDGER ? path.join(path.dirname(LEDGER), 'gpu-contain-claims.jsonl') : null;
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  const ledger = new Set(), tailState = { offset: 0 };
  ledgerTail(LEDGER, ledger, tailState);
  const skippedBooks = readLedger(BOOKS_SKIPPED);   // rows carry page_id = the book id
  const ONLY = arg('book') ? new Set(arg('book').split(',')) : null;
  const books = (await db.collection('books').find(
    { language: { $regex: GPU_LANGUAGES }, visible: true, pages_count: { $gt: 0 }, 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': { $in: GPU_LANE_HOLDS }, 'pipeline_auto.held': { $ne: true }, ...NOT_UNSPLIT_SPREAD },
    { projection: { id: 1, title: 1, language: 1, pages_count: 1, pages_ocr: 1, human_read_count: 1, processing_priority: 1, needs_splitting: 1, 'pipeline_auto.hold.reason': 1, 'pipeline_auto.split_checked': 1 } },
  ).toArray()).filter((b) => (!ONLY || ONLY.has(b.id)) && !skippedBooks.has(b.id)).sort(byReaders);
  const openPages = async (b) => {
    const pages = await db.collection('pages').find({ book_id: b.id, ...UNREAD }, { projection: GPU_PAGE_PROJECTION }).sort({ page_number: 1 }).toArray();
    return { pages, spread: spreadReason(b, pages), open: pages.filter((p) => !ledger.has(p.id)) };
  };
  if (mode === 'gpu-count') {
    // Sized from the book counters (pages_count - pages_ocr), so the count is one query; the run reads the pages.
    const t = { books: books.length, pages_est: 0, by_hold: {}, read_by_humans: 0, split_checked: 0 };
    for (const b of books) {
      const u = Math.max(0, (b.pages_count ?? 0) - (b.pages_ocr ?? 0)); t.pages_est += u;
      const r = b.pipeline_auto?.hold?.reason; (t.by_hold[r] ??= { books: 0, pages_est: 0 }); t.by_hold[r].books++; t.by_hold[r].pages_est += u;
      if ((b.human_read_count ?? 0) > 0) t.read_by_humans++;
      if (b.pipeline_auto?.split_checked) t.split_checked++;
    }
    console.log(`GPU-draft queue (${GPU_LANE}): ${JSON.stringify(t)}`);
    // --list=N: the first N books in queue order that the run would take (open pages, no spread wait), as ids.
    const LIST = Number(arg('list') || 0);
    const shown = [];
    for (const b of ONLY || LIST ? books : []) {
      if (LIST && shown.length >= LIST) break;
      const o = await openPages(b);
      if (LIST && (!o.open.length || o.spread)) continue;
      shown.push(b.id);
      console.log(`  ${b.id} ${String(b.title || '').slice(0, 50)} (${b.human_read_count ?? 0} readers): ${o.open.length} open pages${o.spread ? `; waits: ${o.spread}` : ''}`);
    }
    if (LIST) console.log(`--book=${shown.join(',')}`);
    await client.close(); return;
  }
  const tplText = fs.readFileSync(path.join(HERE, '../..', GPU_TEMPLATE.file), 'utf8');
  if (createHash('sha256').update(tplText).digest('hex').slice(0, 16) !== GPU_TEMPLATE.hash) { console.error(`${GPU_TEMPLATE.file} is not template ${GPU_TEMPLATE.hash}: nothing read`); await client.close(); process.exit(1); }
  const MAX = Number(arg('max-pages') || 400), MAX_BOOKS = Number(arg('max-books') || Infinity), CHUNK = Number(arg('book-chunk') || 40), FLOOR5H = Number(arg('floor-5h') ?? 0.25);
  const WEEKLY_END = Number(arg('weekly-end') ?? 0);
  if (!(WEEKLY_END >= 0 && WEEKLY_END < 1)) { console.error('--weekly-end must be in [0, 1)'); process.exit(2); }
  const PACE_OFF_UNTIL = arg('pace-off-until') ? Date.parse(arg('pace-off-until')) : null;
  if (PACE_OFF_UNTIL !== null && !Number.isFinite(PACE_OFF_UNTIL)) { console.error('--pace-off-until must be an ISO time'); process.exit(2); }
  const want = parseAgyHome(arg('agy-home'));
  let HOME = want.home ?? null;
  // --wait-quota (a hand-run pilot): when every floor is shut, wait for one to open (re-picking the pool) until the
  // deadline, instead of stopping. Never reads below a floor either way.
  const WAIT = process.argv.includes('--wait-quota');
  if (want.auto) {
    const pools = readPools();
    for (const p of pools) console.log(`pool ${poolName(p)}: ${p.reading ? `weekly ${(100 * p.reading.weekly).toFixed(1)}%, 5h ${p.reading.fiveHour == null ? '-' : (100 * p.reading.fiveHour).toFixed(1) + '%'}` : 'NO READING'}${p.busy ? `, busy (pid ${p.busy})` : ''}`);
    const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
    // The open pool with the most weekly left.
    const gate = (r) => { const q = quotaFloor(toBuckets(r), { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL }); return { open: q.ok, why: q.why }; };
    const pick = pools.filter((p) => p.reading && !p.busy && gate(p.reading).open).sort((x, y) => y.reading.weekly - x.reading.weekly)[0];
    if (!pick && !WAIT) { console.log('gpu-correct: no pool has its floor open; nothing read'); await client.close(); return; }
    HOME = pick?.home ?? null;
  } else if (HOME && !fs.existsSync(HOME)) { console.error(`--agy-home: ${HOME} does not exist`); await client.close(); process.exit(2); }
  let POOL = poolName({ home: HOME });
  let CHILD_ENV = agyEnv(HOME);
  const repick = () => {
    if (!want.auto) return quotaFloor(readQuota(HOME), { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL }).ok;
    const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
    const p = readPools().filter((x) => x.reading && !x.busy && quotaFloor(toBuckets(x.reading), { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL }).ok).sort((x, y) => y.reading.weekly - x.reading.weekly)[0];
    if (!p) return false;
    HOME = p.home; POOL = poolName({ home: HOME }); CHILD_ENV = agyEnv(HOME); return true;
  };
  const CLAIMS_DIR = path.join(path.dirname(LEDGER), 'claims-gpu');
  const ME = { pid: process.pid, pool: POOL, lane: GPU_LANE };
  const held = new Set();
  process.on('exit', () => { for (const id of held) releaseBookClaim(CLAIMS_DIR, id); });
  const CONCURRENCY = Number(arg('concurrency') || 1);
  if (!(Number.isInteger(CONCURRENCY) && CONCURRENCY >= 1 && CONCURRENCY <= 8)) { console.error('--concurrency must be 1 to 8'); process.exit(2); }
  const DEADLINE = arg('deadline-min') ? Date.now() + Number(arg('deadline-min')) * 60_000 : Infinity;
  const job = `cli-ocr-gpu-${new Date().toISOString().slice(0, 10)}`;
  fs.mkdirSync(OUT, { recursive: true });
  const TPL = path.join(OUT, `gpu-correct-prompt-${GPU_TEMPLATE.hash}.txt`);
  fs.writeFileSync(TPL, tplText);
  const { getPageSource } = await import('../lib/page-image-url.mjs');
  console.log(`gpu-correct: pool ${POOL}${WEEKLY_END ? ` (weekly floor ${100 * WEEKLY_END}%)` : ''}; ${books.length} books in frame, up to ${MAX} pages${Number.isFinite(MAX_BOOKS) ? ` in ${MAX_BOOKS} books` : ''}, ${CONCURRENCY} book(s) at a time, ${CHUNK} pages a chunk; template ${GPU_TEMPLATE.hash}`);
  let budget = MAX, stop = null, bi = 0, booksTaken = 0;
  const tally = { written: 0, check_flagged: 0, unchanged: 0, contain: 0, manuscript: 0, blank: 0, other: 0, not_read: 0, agy_calls: 0, pero_secs: 0, books: 0 };
  const nextChunk = async () => {
    while (bi < books.length) {
      const b = books[bi++];
      if (!claimBook(CLAIMS_DIR, b.id, ME)) continue;
      held.add(b.id);
      ledgerTail(LEDGER, ledger, tailState);
      const o = await openPages(b);
      if (o.open.length && !o.spread && booksTaken < MAX_BOOKS) { booksTaken++; return { book: b, open: o.open }; }
      if (o.spread) console.log(`  ${b.id}: waits for a split (${o.spread})`);
      releaseBookClaim(CLAIMS_DIR, b.id); held.delete(b.id);
      if (booksTaken >= MAX_BOOKS) return null;
    }
    return null;
  };
  const worker = async () => {
    while (!stop) {
      if (budget <= 0) { stop ??= 'page budget spent'; break; }
      if (Date.now() >= DEADLINE) { stop ??= 'deadline'; break; }
      let q = quotaFloor(readQuota(HOME), { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL });
      if (!q.ok && WAIT) {
        console.log(`  pool ${POOL}: ${q.why}; waiting for a floor to open (--wait-quota)`);
        while (!repick() && Date.now() < DEADLINE) await new Promise((r) => setTimeout(r, 300_000));
        q = quotaFloor(readQuota(HOME), { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL });
      }
      if (!q.ok) { stop ??= `quota floor: ${q.why}`; break; }
      const c = await nextChunk();
      if (!c) { stop ??= 'queue empty'; break; }
      const { book } = c;
      const env = CHILD_ENV, pool = POOL;
      const release = () => { releaseBookClaim(CLAIMS_DIR, book.id); held.delete(book.id); };
      if (budget <= 0) { release(); stop ??= 'page budget spent'; break; }
      const take = c.open.slice(0, Math.min(CHUNK, budget));
      budget -= take.length;
      tally.books++;
      const tag = CONCURRENCY > 1 ? `[${book.id.slice(-6)}] ` : '';
      const dir = path.join(OUT, book.id), imgDir = path.join(dir, `img-${Date.now()}`);
      fs.mkdirSync(imgDir, { recursive: true });
      console.log(`\n${tag}${book.id} ${String(book.title || '').slice(0, 40)} (${book.language}, ${book.human_read_count ?? 0} readers): ${take.length} of ${c.open.length} pages; pool ${pool} weekly ${(100 * q.weekly).toFixed(1)}% (line ${(100 * q.line).toFixed(1)}%), 5h ${(100 * q.five_h).toFixed(1)}%`);
      // 1. The images PERO reads: the same resolver, the same bytes the reader fetches (the read checks the hash).
      for (const p of take) {
        const src = getPageSource(p);
        try { const r = src && await fetchPageImage(src); if (r?.ok) fs.writeFileSync(path.join(imgDir, `${p.id}.jpg`), Buffer.from(await r.arrayBuffer())); } catch { /* no draft: the read skips it */ }
      }
      // 2. PERO drafts (CPU, as in the TEST).
      const peroOut = path.join(dir, `pero-${path.basename(imgDir)}.json`);
      const pr = spawnSync('python3', [path.join(HERE, 'pero-draft.py'), imgDir, peroOut, `--threads=${arg('pero-threads') || 8}`], { encoding: 'utf8', env: process.env, timeout: 3600_000 });
      console.log(`${tag}  ${(pr.stdout || '').trim() || `pero exited ${pr.status}: ${(pr.stderr || '').slice(-300)}`}`);
      if (pr.status !== 0 || !fs.existsSync(peroOut)) { release(); fs.rmSync(imgDir, { recursive: true, force: true }); console.log(`${tag}  PERO failed: chunk skipped this run`); continue; }
      const pero = JSON.parse(fs.readFileSync(peroOut, 'utf8'));
      tally.pero_secs += pero._engine?.wall_secs ?? 0;
      // Why a page the reader never sent was not sent (cli-ocr.mjs read applies the same 30-character floor).
      const unsent = (p) => (!fs.existsSync(path.join(imgDir, `${p.id}.jpg`)) ? 'no image fetched' : !pero[p.id] ? 'PERO wrote no draft' : pero[p.id].text.replace(/[^\p{L}\p{N}]/gu, '').length < 30 ? 'GPU draft under 30 word characters (blank or near-blank page)' : null);
      const unsentWhy = new Map(take.map((p) => [p.id, unsent(p)]));
      // 3. The agy correction with the image, 4. the write.
      const ids = path.join(dir, `page-ids-${Date.now()}.json`);
      fs.writeFileSync(ids, JSON.stringify(take.map((p) => p.id)));
      const read = await run([path.join(HERE, 'cli-ocr.mjs'), 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${CORRECT_MODEL}`, `--correct-prompt=${TPL}`, `--lane=${GPU_LANE}`, `--gpu-draft=${peroOut}`, `--image-dir=${imgDir}`, `--job=${job}`, '--stop-on-quota', `--concurrency=${arg('read-concurrency') || 2}`], tag, env);
      if (read !== 0) fs.rmSync(imgDir, { recursive: true, force: true });
      if (read === 3) { release(); stop ??= 'quota'; console.log(`${tag}quota reached: stopping; the next run resumes`); break; }
      if (read !== 0) { release(); console.log(`${tag}  reader exited ${read}: chunk skipped this run`); continue; }
      const reason = `${GPU_LANE_REASON}: PERO-OCR draft (${book.language} print, no OCR before) corrected by ${CORRECT_MODEL} through agy with the page image, template ${GPU_TEMPLATE.hash} (route ${GPU_ROUTE}; its 3.8 Flash low form pero>agy-flash-low: #7263 Latin TEST 105/108 usable, Derek 2026-10-28; v3 #1472)`;
      const t0 = Date.now();
      const applied = await run([path.join(HERE, 'cli-ocr.mjs'), 'apply', `--out=${dir}`, `--only=${ids}`, `--reason=${reason}`, ...(APPLY ? ['--apply'] : [])], tag, env);
      for (const p of take) { try { tally.agy_calls += JSON.parse(fs.readFileSync(path.join(dir, `${p.id}.meta.json`), 'utf8')).calls ?? 0; } catch { /* not read */ } }
      if (!APPLY || applied !== 0) { fs.rmSync(imgDir, { recursive: true, force: true }); release(); continue; }
      const summaryFile = fs.readdirSync(dir).filter((f) => /^apply-summary-(?!dry|refused).*\.json$/.test(f)).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).mtimeMs >= t0).sort().pop();
      const sum = summaryFile ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : {};
      const written = new Set(sum.written_page_ids || []);
      for (const cl of sum.contain_claims || []) if (take.some((p) => p.id === cl.page_id)) fs.appendFileSync(CLAIMS, JSON.stringify({ ...cl, at: new Date().toISOString(), lane: GPU_LANE }) + '\n');
      let hand = 0;
      for (const p of take) {
        const why = written.has(p.id) ? 'written' : sum.skipped_pages?.[p.id] ?? unsentWhy.get(p.id) ?? 'not_read';
        const k = ledgerOutcome(why, why === 'written' ? 'written' : /UNCHANGED/.test(why) ? 'unchanged' : /CONTAIN/.test(why) ? 'contain' : /print only/.test(why) ? 'manuscript' : /under 30 word/.test(why) ? 'blank' : 'other');
        if (k === 'manuscript') hand++;
        tally[k] = (tally[k] ?? 0) + 1;
        const share = sum.change_shares?.[p.id];
        if (k === 'written' && share >= 0.27) tally.check_flagged++;
        fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, outcome: k, why, change_share: share ?? null, run: sum.run ?? null, at: new Date().toISOString() }) + '\n');
        ledger.add(p.id);
      }
      // A book the corrector reads as mostly handwritten is not this route's: its other pages are not drafted again.
      if (hand * 2 >= take.length && take.length >= 4) { fs.appendFileSync(BOOKS_SKIPPED, JSON.stringify({ page_id: book.id, why: `corrector tagged ${hand}/${take.length} pages handwritten or mixed`, at: new Date().toISOString() }) + '\n'); console.log(`${tag}  book skipped from now on: ${hand}/${take.length} pages handwritten or mixed`); }
      for (const p of take) fs.rmSync(path.join(dir, `ws-${p.id}`), { recursive: true, force: true });
      fs.rmSync(imgDir, { recursive: true, force: true });
      release();
      console.log(`${tag}  ${JSON.stringify(tally)}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`\ngpu-correct run ended (pool ${POOL}): ${stop ?? 'done'}; ${MAX - budget} page(s) taken; ${JSON.stringify(tally)}`);
  if (OUT) fs.appendFileSync(path.join(path.dirname(LEDGER), 'gpu-correct-runs.jsonl'), JSON.stringify({ at: new Date().toISOString(), pool: POOL, apply: APPLY, stop: stop ?? 'done', taken: MAX - budget, ...tally }) + '\n');
  await client.close();
}

// ── armc (#7567 arm c over the correct frame) ──
export const ARMC_LANE = 'gpu-agy-correct-lite-7567';
export const ARMC_REASON = '#7567 arm-c lane';
/** The languages arm c passed in E5 (la 23→4, it 8→2 misleading against lite→Flash), each one's GPU draft engine and router cell/route. */
export const ARMC_ENGINES = Object.freeze({
  la: { language: /^Latin/, engine: 'pero', cell: 'latin-lite', route: routeForModel('pero>agy-flash-low', CORRECT_MODEL) },
  it: { language: /^Italian/, engine: 'lightonocr', cell: 'italian-lite', route: routeForModel('lighton>agy-flash-low', CORRECT_MODEL) },
});
export const ARMC_YEARS = Object.freeze([1450, 1800]);
/** E2's draftText (scripts/eval/euro-gpu-correct-7567/e2-correct.mjs), unchanged: the GPU read as E5's arm c sent it. */
export function armcDraftText(t) {
  t = String(t || '').replace(/^\s*```[a-zA-Z]*\s*$/gm, '');
  if (/<HistoricalDocument|<Metadata>/.test(t)) {
    t = t.replace(/<Metadata>[\s\S]*?<\/Metadata>/g, '').replace(/<\/(Line|Paragraph|Heading|PageNumber|Header|Footer)>/g, '\n')
      .replace(/<[^>\n]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n\s*\n\s*\n+/g, '\n\n')
      .split('\n').map((l) => l.trim()).join('\n');
  }
  return t.trim();
}
/** The lane dir's files (see ARMC in the header). */
export const armcPaths = (L) => ({ plan: path.join(L, 'plan'), drafts: path.join(L, 'drafts'), stage: path.join(L, 'stage'), ledger: path.join(L, 'armc-ledger.jsonl'), claims: path.join(L, 'claims-armc'), contain: path.join(L, 'armc-contain-claims.jsonl'), runs: path.join(L, 'armc-runs.jsonl'), booksSkipped: path.join(L, 'armc-books-skipped.jsonl') });
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
/** Planned pages with no draft file yet (what the GPU chunk drafts; what ocr-filler.sh counts as pages left). */
export function armcUndrafted(L) {
  const P = armcPaths(L), out = [];
  if (!fs.existsSync(P.plan)) return out;
  for (const f of fs.readdirSync(P.plan).filter((x) => x.endsWith('.json'))) {
    const pl = readJson(path.join(P.plan, f)); if (!pl) continue;
    for (const pg of pl.pages) if (!fs.existsSync(path.join(P.drafts, pl.bid, `${pg.id}.json`))) out.push({ ...pg, bid: pl.bid, lang: pl.lang });
  }
  return out;
}
/**
 * The correct frame for one book (correctablePages) plus E5's two extra filters (not withheld, no manuscript tag) and one
 * of this lane's: a page whose stored read calls it an illustration, a plate, a map or a blank, or names no script, is
 * not a text page (the pilot's planner drew a tarot deck whose 300+ characters were an image description).
 */
async function armcPages(db, bookId, SKIP, ids = null, { whole = false } = {}) {
  // whole (the translate-held frame): untranslated pages only, anywhere in the book
  const untranslated = whole ? { $or: [{ 'translation.data': { $exists: false } }, { 'translation.data': null }, { 'translation.data': '' }] } : {};
  const rows = await db.collection('pages').aggregate([
    { $match: { book_id: bookId, ...(ids && { id: { $in: ids } }), ...VISIBLE_PAGE_MATCH, 'ocr.model': { $in: LITE_MODELS }, 'ocr.edited_by': { $exists: false }, 'ocr.source': { $ne: 'manual' }, translation_withheld: { $ne: true }, withheld: { $ne: true }, page_type: { $nin: SKIP }, 'ocr.data': { $type: 'string' }, ...untranslated } },
    { $project: { _id: 0, id: 1, page_number: 1, n: { $strLenCP: '$ocr.data' }, hw: { $regexMatch: { input: '$ocr.data', regex: '<script>\\s*(handwrit|manuscript|mixed|none)|<page-type>\\s*(illustration|plate|map|blank)', options: 'i' } } } },
    { $match: { n: { $gte: 300 }, hw: false } },
    { $sort: { page_number: 1 } },
  ]).toArray();
  if (whole) return rows;
  const last = await lastPageNumber(db, bookId);
  return rows.filter((p) => isInterior(p.page_number, last));
}
const armcBookFilter = (langs) => ({ visible: true, pages_count: { $gt: 0 }, year: { $gte: ARMC_YEARS[0], $lte: ARMC_YEARS[1] }, $or: langs.map((l) => ({ language: { $regex: ARMC_ENGINES[l].language } })), 'pipeline_auto.status': { $in: IDLE_STATUSES }, 'pipeline_auto.hold': { $exists: false }, 'pipeline_auto.held': { $ne: true }, needs_splitting: { $ne: true } });
export const armcLang = (language) => Object.entries(ARMC_ENGINES).find(([, v]) => v.language.test(String(language || '')))?.[0] ?? null;
/**
 * `--frame=first-read` (#7701, the router's pick for Latin pages with NO stored text, 2026-10-29 cheap-routes cell
 * test: pero>agy-flash-low 18/18 written, 0 wrong text): the same plan / GPU draft / agy correction, over the first-read
 * lane's frame (FIRST_READ_BOOKS + firstReadSkip, Latin; a possible unsplit spread waits) and its UNREAD pages. The read
 * is the unread GPU-draft path (no --over-stored), one page a call; apply writes only while the page is still unread,
 * printed by the corrector's tag, after #7695's put-back rule run against the PERO draft (--diff-guard=gpu-draft);
 * stamped ARMC_FIRST_READ_LANE; no --mark-stale (the page has no translation). The book keeps its scans-only hold.
 */
export const ARMC_FIRST_READ_LANE = 'pero-agy-first-read-7701';
export const ARMC_FIRST_READ_REASON = '#7701 first-read arm-c lane';
export const ARMC_FIRST_READ_LANGS = Object.freeze(['la']);
/**
 * `--frame=translate-held` (#7263, Derek 2026-11-02: GPU OCR → agy Flash correction → agy Flash translation): the books
 * the CLI translation lane waits on. A visible Latin book (1450-1800, not an unsplit spread, not pipeline_auto.held) whose
 * translation row is a `channel: "cli"` row of translation-routing-table.json (latin-cli-agy4, #7917), idle and unheld
 * or held for that lane (CLI_TRANSLATE_HOLD). The lane's OCR-first gate (scripts/lib/ocr-first-gate.mjs) skips such a
 * book while more than 20% of the pages it takes are unchecked Flash-Lite drafts. Pages: the correct frame's page rules
 * (a stored Flash-Lite read of 300+ characters, not edited or withheld, not a skipped page type, no handwritten /
 * illustration / blank tag) over UNTRANSLATED pages only, and over the WHOLE book, not its 15%-95% interior: the
 * translation lane reads from page 1, so a front matter left on Flash-Lite would fail the gate on the book's first
 * batch (measured 2026-11-02: with the interior rule 218 of 1,370 gate-skipped books would pass, 435 without it). The
 * route on whole books is the one the first-read frame already runs (pero>agy-flash-low, every unread page). The read
 * and the write are the correct frame's (--over-stored, the E3 put-back, --mark-stale, stamped ARMC_LANE), so the
 * corrected page carries the corrector's model and the gate no longer counts it.
 */
export const ARMC_TRANSLATE_LANGS = Object.freeze(['la']);
const ARMC_FRAMES = ['correct', 'first-read', 'translate-held', 'campaign', 'euro'];
/** Is this book in the translate-held frame's book rule (its query, plus the routing table's cli row)? */
export function armcTranslateBookOk(book) {
  const st = book.pipeline_auto?.status, hold = book.pipeline_auto?.hold;
  const idle = IDLE_STATUSES.includes(st) && !hold;
  const heldHere = st === HOLD_STATUS && hold?.reason === CLI_TRANSLATE_HOLD.reason;
  return !!(book.visible && !book.needs_splitting && !book.pipeline_auto?.held && (idle || heldHere) && translateLaneForBook(book).channel === 'cli');
}
const armcTranslateBookFilter = (langs) => ({ visible: true, pages_count: { $gt: 0 }, year: { $gte: ARMC_YEARS[0], $lte: ARMC_YEARS[1] }, $or: langs.map((l) => ({ language: { $regex: ARMC_ENGINES[l].language } })), 'pipeline_auto.held': { $ne: true }, needs_splitting: { $ne: true },
  $and: [{ $or: [{ 'pipeline_auto.status': { $in: IDLE_STATUSES }, 'pipeline_auto.hold': { $exists: false } }, { 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': CLI_TRANSLATE_HOLD.reason }] }] });
const ARMC_TRANSLATE_PROJECTION = { id: 1, title: 1, language: 1, year: 1, pages_count: 1, human_read_count: 1, processing_priority: 1, visible: 1, needs_splitting: 1, publisher: 1, image_source: 1, 'pipeline_auto.status': 1, 'pipeline_auto.hold': 1, 'pipeline_auto.held': 1 };
/**
 * `--frame=campaign --campaign=ID` (#8049, Derek 2026-11-04: "these are print, so use the GPU"; GPU draft then agy Flash
 * low with the image, never a bare GPU read): the books an acquisition campaign imported hidden and holds under its own
 * reason (`acquisition_campaign: ID`, pipeline_auto.hold.reason ID), read for the first time by the first-read frame's
 * plan / GPU draft / agy correction. ARMC_CAMPAIGNS fixes, per campaign, the languages whose cell test passed (each with
 * its draft engine and its evidence) and the tiers file (default `<lane-dir>/tiers.jsonl`, one row a book: {book_id,
 * tier, ocr_idx}: tier A every page, tier B the pages at ocr_idx in page order (the content screen's hit pages and two
 * either side), tier C none). Books: tier A before B, then processing_priority, not needs_splitting; planned only once
 * archive_status is archive_complete (the images come from R2, not a second box on archive.org beside the archive lane,
 * and a page's failed fetch would ledger it); a possible unsplit spread waits (spreadReason, so run
 * backfill-split-check.mjs --campaign=ID first). Pages: UNREAD only. The read and the
 * write are the first-read frame's (no --over-stored; apply --diff-guard=gpu-draft --print-only), stamped
 * ARMC_CAMPAIGN_LANE. The book keeps its campaign hold: nothing here releases it, so translation does not start. A
 * page the route does not write is ledgered like every page tried; what reads it next is the campaign's business.
 */
export const ARMC_CAMPAIGN_LANE = 'gpu-agy-campaign-first-read';
export const ARMC_CAMPAIGN_REASON = 'campaign first-read arm-c lane';
const LO_ROUTE = routeForModel('lighton>agy-flash-low', CORRECT_MODEL);
export const ARMC_CAMPAIGNS = Object.freeze({
  'jcb-1600-8049': {
    issue: 8049,
    // filled from the #8049 cell test (scripts/eval/route-judge-6740/jcb-1600-8049, RULE.md): a language is here only if it passed
    // 2026-11-04, two draws pooled a language, one page a book, blind Opus judge: Latin 60 pages, 30 written, 29/30
    // accepted, 0 wrong text, P(acc>=0.8) 0.99 (unwritten half ledgered, waits); French 60 pages, 55 written, 51/55
    // accepted, 2 wrong text (3.6%), P 0.99. HELD (one draw): es 15/18, it 23/27, de 13/19, en 19/25, nl 15/22, pt 26/29
    // (wrong text over 4% or P under 0.9; Portuguese has no unsampled A/B book left for a second draw).
    langs: {
      la: { language: /^Latin/, engine: 'pero', route: routeForModel('pero>agy-flash-low', CORRECT_MODEL), evidence: '#8049 cell test (on 3.8 Flash low), two draws pooled: 29/30 written accepted, 0 wrong text' },
      fr: { language: /^French/, engine: 'lightonocr', route: LO_ROUTE, evidence: '#8049 cell test (on 3.8 Flash low), two draws pooled: 51/55 written accepted, 2 wrong text' },
    },
  },
});
/** The campaign's language key for a book's language, or null (not a language the campaign's cell test passed). */
export const campaignLang = (campaign, language) => Object.entries(ARMC_CAMPAIGNS[campaign]?.langs ?? {}).find(([, v]) => v.language.test(String(language || '')))?.[0] ?? null;
/** The campaign's tiers file: book id → {tier, ocr_idx}. */
export function campaignTiers(file) {
  const m = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(l); m.set(r.book_id, { tier: r.tier, ocr_idx: r.ocr_idx ?? null }); }
  return m;
}
/** Is this book in the campaign frame's book rule? */
export const armcCampaignBookOk = (book, campaign, tier) => !!(book && book.acquisition_campaign === campaign && book.pipeline_auto?.status === HOLD_STATUS
  && book.pipeline_auto?.hold?.reason === campaign && !book.needs_splitting && (tier?.tier === 'A' || tier?.tier === 'B') && campaignLang(campaign, book.language));
/** The campaign frame's pages of a book: tier A all, tier B the ocr_idx pages, in page order; UNREAD only; [] for a possible unsplit spread. */
async function armcCampaignPages(db, book, tier, ids = null) {
  const all = await db.collection('pages').find({ book_id: book.id }, { projection: { _id: 0, id: 1, page_number: 1, crop: 1, cropped_photo: 1, split_from_spread: 1 } }).sort({ page_number: 1 }).toArray();
  if (!ids && spreadReason(book, all)) return [];
  const pick = tier.tier === 'A' ? all : (tier.ocr_idx ?? []).map((i) => all[i]).filter(Boolean);
  const want = new Set(pick.map((p) => p.id).filter((id) => !ids || ids.includes(id)));
  if (!want.size) return [];
  const unread = new Set((await db.collection('pages').find({ book_id: book.id, id: { $in: [...want] }, ...UNREAD }, { projection: { _id: 0, id: 1 } }).toArray()).map((p) => p.id));
  return pick.filter((p) => want.has(p.id) && unread.has(p.id));
}
const ARMC_CAMPAIGN_PROJECTION = { id: 1, work_id: 1, title: 1, language: 1, year: 1, pages_count: 1, processing_priority: 1, acquisition_campaign: 1, needs_splitting: 1, 'pipeline_auto.status': 1, 'pipeline_auto.hold': 1, 'pipeline_auto.split_checked': 1 };
const byCampaignOrder = (tiers) => (a, b) => String(tiers.get(a.id)?.tier).localeCompare(String(tiers.get(b.id)?.tier)) || (b.processing_priority ?? 0) - (a.processing_priority ?? 0) || String(a.id).localeCompare(String(b.id));
/** The unread pages of a first-read book, in page order (the frame's own page rule), or [] when it may be an unsplit spread. */
async function armcFirstReadPages(db, book, ids = null) {
  const pages = await db.collection('pages').find({ book_id: book.id, ...UNREAD, ...(ids && { id: { $in: ids } }) }, { projection: { _id: 0, id: 1, page_number: 1, crop: 1, cropped_photo: 1, split_from_spread: 1 } }).sort({ page_number: 1 }).toArray();
  return ids || !spreadReason(book, pages) ? pages : [];
}
/**
 * `--frame=euro --cell=es19|fr19` (#6871, Derek 2026-11-07 "go": Spanish first, then French if its check holds): the
 * books of a #6871 cell test (scripts/eval/route-judge-6740/jcb-1600-8049/run.mjs --study=euro-6871, drawEuro), read
 * for the first time by the first-read frame's plan / GPU draft (LightOnOCR-3-1B) / agy Flash-low correction with the
 * image. Books: the book's first language is the cell's, a parsed `year` inside the cell (no year, no book), page
 * records exist (pages_state not manifest_only: a lazy book is never materialized here), not an unsplit spread, not a
 * manuscript (manuscriptReason), not pipeline_auto.held, and not held, or held only scans-only-publish-7270. Every
 * other hold (a containment such as wrong-leaf or recitation, a lane, a campaign, a person's decision) keeps the book
 * out; nothing here releases a hold. French also leaves out the books the gex45 `run --cohort=visible-unread
 * --languages=deu,fra` cron reads (firstReadSkip null for fra: visible, held scans-only), so no page is paid for twice.
 * Pages: UNREAD with no human edit. The read and the write are the first-read frame's (no --over-stored; apply
 * --diff-guard=gpu-draft --print-only), stamped ARMC_EURO_LANE, the cell test's own stamp.
 */
export const ARMC_EURO_LANE = 'gpu-agy-first-read-euro-6871';
export const ARMC_EURO_REASON = '#6871 euro first-read arm-c lane';
export const ARMC_EURO_HOLDS = Object.freeze(['scans-only-publish-7270']);
export const ARMC_EURO_CELLS = Object.freeze({
  // the cell test (scripts/eval/experiments/2026-11-07-euro-gpu-agy-cells-6871.md), with the #8296 marker refusal
  es19: { lang: 'es', language: 'Spanish', code: 'spa', years: [1800, 1929], route: LO_ROUTE, evidence: '#6871 cell test: 23/23 written accepted with #8296, 0 wrong text, P 0.995; gate on new pages 28/30, 1 wrong text, P 0.962' },
  fr19: { lang: 'fr', language: 'French', code: 'fra', years: [1800, 1929], route: LO_ROUTE, evidence: '#6871 cell test, two draws: 28/30 written accepted with #8296, 0 wrong text, P 0.962; gate on new pages 29/30, 0 wrong text, P 0.992', skipFirstRead: true },
  // English 1800-1929 beyond the gpu-print-en frame (#6871, Derek 2026-11-07): GPU draft > agy, not a bare GPU read. The
  // books gpu-print-en planned are its own (their unread pages are its rejects): skipPlannedIn keeps them out. statuses:
  // only books the pipeline has finished with (a free book `archiving` or `archive_complete` is about to be read by the
  // pipeline's own OCR, and this lane places no hold), or held scans-only.
  en19: { lang: 'en', language: 'English', code: 'eng', years: [1800, 1929], route: LO_ROUTE, lane: 'gpu-agy-first-read-en-6871', skipPlannedIn: '/root/jobs/gpu-print-6871/plan', statuses: ['complete', 'ocr_complete', 'needs_attention', 'parked', 'failed', HOLD_STATUS], evidence: '#6871 2026-10-29 print1800 engine lanes (LightOnOCR drafts for agy Flash, use c) and the en19 pilot gate (scripts/eval/experiments/2026-11-07-en1800-gpu-agy-widen-6871.md)' },
  // The French 1800+ pages Flash-Lite refused, already read on the GPU (job gpu-steward-20261106, gpu-print-read.py):
  // planned only by armc-import from those reads (importOnly), corrected and written as the other cells are. The
  // visible-unread lane is the one that refused them, so no skipFirstRead.
  fr19r: { lang: 'fr', language: 'French', code: 'fra', years: [1800, 1929], route: LO_ROUTE, lane: 'gpu-agy-first-read-fr-refusal-6871', importOnly: true, evidence: '#6871 2026-11-06 French lite refusals: 770 GPU reads, 627 past the guards, 10/10 usable by eye; fr19 cell test 28/30 with #8296' },
});
/** The ocr.pipeline stamp a cell writes under. */
export const armcEuroLane = (cell) => ARMC_EURO_CELLS[cell]?.lane ?? ARMC_EURO_LANE;
const ARMC_EURO_PROJECTION = { id: 1, work_id: 1, title: 1, language: 1, year: 1, published: 1, visible: 1, pages_count: 1, pages_ocr: 1, human_read_count: 1, processing_priority: 1, image_source: 1, needs_splitting: 1, split_completed: 1, pages_state: 1, 'pipeline_auto.status': 1, 'pipeline_auto.hold': 1, 'pipeline_auto.held': 1, 'pipeline_auto.split_checked': 1 };
const armcEuroBookFilter = (C) => ({ language: { $regex: `^${C.language}` }, year: { $gte: C.years[0], $lte: C.years[1] }, pages_count: { $gt: 0 }, 'pages_state.state': { $nin: ['manifest_only', 'materializing'] },
  'pipeline_auto.held': { $ne: true }, ...NOT_UNSPLIT_SPREAD, $or: [{ 'pipeline_auto.hold': { $exists: false } }, { 'pipeline_auto.hold.reason': { $in: ARMC_EURO_HOLDS } }], $expr: { $lt: [{ $ifNull: ['$pages_ocr', 0] }, '$pages_count'] } });
/** Why this book is not in the euro cell's book rule (a short key), or null. */
export function armcEuroSkip(book, cell, { skipPlannedIn = null } = {}) {
  const C = ARMC_EURO_CELLS[cell];
  if (!C) return 'no such cell';
  if (!book || !(book.pages_count > 0)) return 'no pages';
  if (firstReadLanguage(book) !== C.code) return 'other first language';
  if (!(book.year >= C.years[0] && book.year <= C.years[1])) return 'year outside the cell';
  if (['manifest_only', 'materializing'].includes(book.pages_state?.state)) return 'no page records (manifest only)';
  if (book.pipeline_auto?.held === true) return 'pipeline_auto.held';
  const hold = book.pipeline_auto?.hold;
  if (hold && !ARMC_EURO_HOLDS.includes(hold.reason)) return `other hold (${hold.reason})`;
  if (isUnsplitSpread(book)) return 'unsplit spread (needs_splitting)';
  if (manuscriptReason(book)) return 'manuscript';
  if (C.skipFirstRead && !firstReadSkip(book, { languages: [C.code] })) return 'read by the visible-unread first-read lane';
  if (C.statuses && !C.statuses.includes(book.pipeline_auto?.status)) return `pipeline status ${book.pipeline_auto?.status ?? 'none'} (the pipeline reads it)`;
  const planned = skipPlannedIn ?? C.skipPlannedIn;
  if (planned && fs.existsSync(path.join(planned, `${book.id}.json`))) return 'planned by gpu-print-en';
  return null;
}
/** The euro frame's pages of a book: UNREAD, no human edit, in page order; [] for a possible unsplit spread. */
export async function armcEuroPages(db, book, ids = null) {
  const pages = await db.collection('pages').find({ book_id: book.id, ...UNREAD, 'ocr.edited_by': { $exists: false }, 'ocr.edited_at': { $exists: false }, 'ocr.source': { $ne: 'manual' }, ...(ids && { id: { $in: ids } }) }, { projection: { _id: 0, id: 1, page_number: 1, crop: 1, cropped_photo: 1, split_from_spread: 1 } }).sort({ page_number: 1 }).toArray();
  return ids || !spreadReason(book, pages) ? pages : [];
}

// #6871: a catalogue's "French print" can be a bound manuscript (the euro pilot: 41 of 210 French pages tagged
// handwritten, 14 books with none written). A book the euro frame has not read yet is probed with ARMC_EURO_PROBE pages;
// if the corrector tags half or more of a chunk handwritten or mixed, the book is skipped from then on (planned and read
// no more), as the gpu-correct and first-read lanes skip theirs. Rows carry page_id = the book id, as theirs do.
export const ARMC_EURO_PROBE = 4;

/**
 * PAID CORRECTOR (v3 #1962). agy Flash-low, the armc corrector, can no longer be used. `armc --corrector=flash-lite-batch`
 * (the cron lines) or `--corrector=flash-lite-api` (a hand pilot) sends the same prompt, draft and image to
 * gemini-3.1-flash-lite on the paid Gemini API (scripts/batch/gpu-draft-api-correct.mjs, its own reader) and never calls agy:
 * no pool, no quota floor. Instead every chunk asks the `ocr` pause and the spend gate (budgetAllowsDispatchScoped,
 * label ARMC_PAID_LABEL: the lane-wide envelope that funds it names that label and meters CORRECTOR_ENDPOINT), and stops
 * when either is shut. The write is apply's, every guard unchanged; the page is stamped ocr.model gemini-3.1-flash-lite,
 * engine api batch|realtime, and its own ocr.pipeline (armcPaidLane: the agy lane id with agy → flashlite).
 * Evidence: #1915 round 2, 60 random stored drafts: 42 written, 42/42 accepted by a blind Opus judge, 0 wrong text.
 * Batch: a run first collects the lane's open jobs (L/armc-batches/<chunk>.json; gpu-draft-api-correct.mjs batch-collect) and applies
 * and ledgers each finished one, then submits new chunks; a book with an open job is not submitted again until it is
 * collected. A dead job's pages are not ledgered, so a later run submits them again.
 */
export const ARMC_CORRECTORS = Object.freeze(['agy', 'flash-lite-batch', 'flash-lite-api']);
export const ARMC_PAID_LABEL = 'cli-ocr-lane:armc-flash-lite';
export const ARMC_PAID_ROUTE = 'gpu>flash-lite-api';
export const ARMC_PAID_EVIDENCE = '#1915 round 2: 60 random stored drafts, 42 written, 42/42 accepted by a blind Opus judge, 0 wrong text; Derek approved the restart 2026-12-08 (v3 #1962)';
export const armcPaidLane = (lane) => String(lane).replace('agy', 'flashlite');
/** Why a book should be skipped after a chunk's ledger rows (a sentence), or null. */
export function armcHandSkip(rows) {
  const hand = rows.filter((r) => /<script>\s*(handwrit|mixed)/i.test(String(r.why ?? ''))).length;
  return rows.length >= ARMC_EURO_PROBE && hand * 2 >= rows.length ? `corrector tagged ${hand}/${rows.length} pages handwritten or mixed` : null;
}
/** Root disk free, in GB (the disk guard: a lane dir's images fill the box's root, #6223). */
export const rootFreeGb = (dir = '/') => { const s = fs.statfsSync(dir); return (s.bavail * s.bsize) / 1e9; };
/** Bytes under a dir (the lane cap). */
export function dirBytes(d) {
  let n = 0;
  let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return 0; }
  for (const e of ents) { const f = path.join(d, e.name); if (e.isDirectory()) n += dirBytes(f); else if (e.isFile()) { try { n += fs.statSync(f).size; } catch { /* gone */ } } }
  return n;
}
/** Drop a book's staged images once every page planned for it is ledgered, or the book is skipped (drafts, ledger and results stay). */
export function dropBookImagesIfDone(P, pl, ledger, { skipped = false } = {}) {
  if (!pl?.pages?.length || (!skipped && !pl.pages.every((pg) => ledger.has(pg.id)))) return false;
  const img = path.join(P.drafts, pl.bid, 'img');
  if (!fs.existsSync(img)) return false;
  fs.rmSync(img, { recursive: true, force: true });
  return true;
}

async function armcMain(mode, arg) {
  const L = arg('lane-dir') && path.resolve(arg('lane-dir'));
  if (!L) { console.error(`${mode} needs --lane-dir=DIR`); process.exit(2); }
  const P = armcPaths(L);
  for (const d of [P.plan, P.drafts, P.stage]) fs.mkdirSync(d, { recursive: true });
  const FRAME = arg('frame') || 'correct';
  if (!ARMC_FRAMES.includes(FRAME)) { console.error(`--frame must be ${ARMC_FRAMES.join(' or ')}`); process.exit(2); }
  // first-read: only the languages the router picked arm c for on unread pages (Latin, #7701)
  const CAMPAIGN = FRAME === 'campaign' ? arg('campaign') : null;
  if (FRAME === 'campaign' && !ARMC_CAMPAIGNS[CAMPAIGN]) { console.error(`--frame=campaign needs --campaign=${Object.keys(ARMC_CAMPAIGNS).join('|')}`); process.exit(2); }
  const CELL = FRAME === 'euro' ? arg('cell') : null;
  if (FRAME === 'euro' && !ARMC_EURO_CELLS[CELL]) { console.error(`--frame=euro needs --cell=${Object.keys(ARMC_EURO_CELLS).join('|')}`); process.exit(2); }
  if (mode === 'armc-import' && !ARMC_EURO_CELLS[CELL]?.importOnly) { console.error(`armc-import needs --frame=euro and an import cell (${Object.keys(ARMC_EURO_CELLS).filter((c) => ARMC_EURO_CELLS[c].importOnly).join('|')})`); process.exit(2); }
  // --min-free-g=G (#6871 disk guard): plan, fetch and correct refuse to start while the root disk has under G GB free
  const MIN_FREE = Number(arg('min-free-g') || 0);
  if (MIN_FREE && ['armc-plan', 'armc-fetch', 'armc', 'armc-import'].includes(mode)) {
    const free = rootFreeGb();
    if (free < MIN_FREE) { console.log(`${mode}: root disk ${free.toFixed(1)} GB free < --min-free-g=${MIN_FREE}: not starting`); if (mode === 'armc') fs.appendFileSync(P.runs, JSON.stringify({ at: new Date().toISOString(), stop: `root disk ${free.toFixed(1)} GB free < ${MIN_FREE}`, taken: 0 }) + '\n'); return; }
  }
  // --after-lane=DIR (#6871 ranking): correct nothing while that lane dir still has drafted pages waiting for a correction
  if (mode === 'armc' && arg('after-lane')) {
    const A = armcPaths(path.resolve(arg('after-lane'))), seen = new Set();
    ledgerTail(A.ledger, seen, { offset: 0 });
    const waiting = fs.existsSync(A.plan) ? fs.readdirSync(A.plan).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(A.plan, f))).filter(Boolean)
      .reduce((n, pl) => n + pl.pages.filter((pg) => !seen.has(pg.id) && fs.existsSync(path.join(A.drafts, pl.bid, `${pg.id}.json`))).length, 0) : 0;
    if (waiting) { console.log(`armc: ranked after ${arg('after-lane')}, which has ${waiting} drafted pages waiting: nothing read`); return; }
  }
  const LANGS = CELL ? [ARMC_EURO_CELLS[CELL].lang] : CAMPAIGN ? (arg('langs')?.split(',') ?? Object.keys(ARMC_CAMPAIGNS[CAMPAIGN].langs)).filter((l) => ARMC_CAMPAIGNS[CAMPAIGN].langs[l])
    : (arg('langs') || 'la,it').split(',').filter((l) => ARMC_ENGINES[l] && (FRAME !== 'first-read' || ARMC_FIRST_READ_LANGS.includes(l)) && (FRAME !== 'translate-held' || ARMC_TRANSLATE_LANGS.includes(l)));
  if (CAMPAIGN && !LANGS.length) { console.log(`armc campaign ${CAMPAIGN}: no language has passed its cell test; nothing to do`); return; }
  if (mode === 'armc' && FRAME === 'first-read') await routeCheck(servedByArmcFirstRead({ langs: LANGS }), arg);
  const ledger = new Set(), tailState = { offset: 0 };
  ledgerTail(P.ledger, ledger, tailState);
  if (mode === 'armc-left') { const u = armcUndrafted(L).filter((p) => !ledger.has(p.id)); console.log(`${u.length} ${new Set(u.map((p) => p.bid)).size}`); return; }
  if (mode === 'armc-collect') {
    // --engine-out=FILE --engine=pero|lightonocr: the engine's output over a stage folder, split into one draft file a page.
    const eng = arg('engine'), file = arg('engine-out'), stageDir = arg('stage-dir');
    const where = new Map();   // page id → book id, from the plan
    for (const f of fs.readdirSync(P.plan)) { const pl = readJson(path.join(P.plan, f)); for (const pg of pl?.pages ?? []) where.set(pg.id, pl.bid); }
    const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    let rows, engine;
    if (eng === 'pero') { const j = readJson(file, {}); engine = j._engine; if (engine?.exit !== 0) { console.error(`armc-collect: PERO exited ${engine?.exit}; nothing collected`); process.exit(1); } rows = Object.entries(j).filter(([k]) => k !== '_engine').map(([id, r]) => ({ id, text: r.text, sha: r.image_sha256 })); }
    else if (eng === 'lightonocr') {
      engine = { name: 'lightonocr', model: 'lightonai/LightOnOCR-3-1B', ...readJson(`${file}.engine.json`, {}), ...(readJson(`${file}.run.json`) && { run: readJson(`${file}.run.json`) }) };
      rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.error).map((r) => ({ id: r.page_id, text: r.text, sha: sha(path.join(stageDir, `${r.page_id}.jpg`)), finish: r.finish }));
    } else { console.error('--engine must be pero or lightonocr'); process.exit(2); }
    let n = 0;
    for (const r of rows) {
      const bid = where.get(r.id); if (!bid) continue;
      const text = armcDraftText(r.text);
      fs.writeFileSync(path.join(P.drafts, bid, `${r.id}.json`), JSON.stringify({ text, image_sha256: r.sha, engine, ...(r.finish && { finish: r.finish }), at: new Date().toISOString() }));
      n++;
    }
    // a staged page the engine wrote nothing for gets an empty draft, so it is not drafted again (the run ledgers it)
    let empty = 0;
    if (stageDir) for (const f of fs.readdirSync(stageDir).filter((x) => x.endsWith('.jpg'))) {
      const id = f.slice(0, -4), bid = where.get(id);
      if (bid && !fs.existsSync(path.join(P.drafts, bid, `${id}.json`))) { fs.writeFileSync(path.join(P.drafts, bid, `${id}.json`), JSON.stringify({ text: '', error: `${eng} wrote no draft`, engine, at: new Date().toISOString() })); empty++; }
    }
    if (stageDir) fs.rmSync(stageDir, { recursive: true, force: true });
    console.log(`armc-collect ${eng}: ${n} drafts, ${empty} pages with none`);
    return;
  }
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  const { SKIP_TRANSLATION_PAGE_TYPES: SKIP } = await import('../lib/translate-core.mjs');
  try {
    if (mode === 'armc-plan' && CELL && ARMC_EURO_CELLS[CELL].importOnly) { console.log(`armc-plan: cell ${CELL} is planned by armc-import only`); return; }
    if (mode === 'armc-plan') return await armcPlan(db, P, arg, LANGS, ledger, SKIP, FRAME, CAMPAIGN, CELL);
    if (mode === 'armc-import') return await armcImport(db, P, arg, ledger, CELL);
    if (mode === 'armc-fetch') return await armcFetch(db, P, arg, LANGS, ledger);
    if (mode === 'armc-count') {
      const u = armcUndrafted(L).filter((p) => !ledger.has(p.id));
      const planned = fs.readdirSync(P.plan).map((f) => readJson(path.join(P.plan, f))).filter(Boolean);
      const drafted = planned.flatMap((pl) => pl.pages.filter((pg) => !ledger.has(pg.id) && fs.existsSync(path.join(P.drafts, pl.bid, `${pg.id}.json`))));
      const t = {};
      for (const pl of planned) { const k = pl.lang; t[k] ??= { books: 0, planned: 0, ledgered: 0 }; t[k].books++; t[k].planned += pl.pages.length; t[k].ledgered += pl.pages.filter((pg) => ledger.has(pg.id)).length; }
      console.log(`arm-c lane (${ARMC_LANE}): ${JSON.stringify(t)}; drafted, waiting for a correction: ${drafted.length}; planned, no draft yet: ${u.length}`);
      return;
    }
    return await armcRun(db, P, arg, ledger, tailState, SKIP, FRAME, CAMPAIGN, CELL);
  } finally { await client.close(); }
}

/**
 * armc-plan: tops the plan up to the drafting horizon (--ahead=N pages planned and not yet ledgered; default the pages the
 * lane ledgered in the last 48 h, at least --ahead-min=600), so the GPU never drafts more than ~2 days ahead of the
 * correction. Books most-read first; a book is planned whole (every page in frame), unless --per-book=N (a pilot: N
 * pages spread evenly) with --books-per-lang=M. --skip-books=ID,ID leaves books out (a gate pilot on books not judged before).
 */
/**
 * QUEUE ORDER AND ONE SCAN PER WORK (Derek 2026-12-08 on v3 #1962, the euro cells and the JCB campaign): the frame's own
 * book rules stay the filter; this changes only the order and drops duplicates.
 *   order   the library priority queue's ranks (priority-queue.mjs readQueueRanks / queueRankOrder, priority-score.mjs
 *           v2): tier 0 reader requests, then finish, then value per page of work. Books the queue does not rank (the
 *           JCB books are hidden, so none are) keep `fallback`, behind every ranked one.
 *   drop    a book whose work_id already has ANOTHER visible edition of the same volume readable in English
 *           (priority-score.mjs isReadable over translation_state, the queue's readableWork rule), and every scan of a
 *           work and volume after the first in this order (`keep`: units already taken by a planned book).
 * VOLUMES ARE NOT DUPLICATES: work_id keys the volumes of a set TOGETHER (Las Casas, Historia de las Indias, Tomos I–V
 * share one), so the unit is work_id + the title's volume (identity-fields.mjs extractVolume; none = its own unit),
 * as edition_key keys volumes apart (edition-identity.md). Measured 2026-12-08 on es19: a work_id-only rule dropped
 * Tomos II and V and a Vol. 1 whose Vol. 2 was readable.
 * Books with no work_id are never dropped (one scan per work cannot be checked). Pure but for one books query.
 * Returns { books, readable: [ids], dupes: [ids], requests: n ranked in tier 0, note }.
 */
export async function armcQueueOrder(db, books, fallback, { keep = new Map(), ranks } = {}) {
  const doc = ranks === undefined ? await db.collection('ops_reports').findOne({ _id: 'priority-queue:ranks' }, { projection: { ids: 1, version: 1, generated_at: 1, tier_starts: 1 } }) : ranks;
  const q = queueRankOrder(doc, fallback);
  const sorted = [...books].sort(q.order ?? fallback);
  // tier 0 ends where the next non-empty tier starts (a tier with no books has start -1)
  const ends = [1, 2].map((t) => Number(doc?.tier_starts?.[t])).filter((n) => n >= 0);
  const t0end = ends.length ? Math.min(...ends) : (doc?.ids?.length ?? 0);
  const asked = q.rank && doc?.tier_starts?.[0] === 0 ? new Set(doc.ids.slice(0, t0end)) : new Set();
  const works = [...new Set(sorted.map((b) => b.work_id).filter(Boolean))];
  const unit = (b) => `${b.work_id}|v${extractVolume(b.title) ?? ''}`;
  const readableBy = new Map();
  for (let i = 0; i < works.length; i += 500) {
    for (const e of await db.collection('books').find({ work_id: { $in: works.slice(i, i + 500) }, visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 0, id: 1, work_id: 1, title: 1, translation_state: 1 } }).toArray()) {
      if (isReadable(workFromCounts(bookCounts(e)))) (readableBy.get(unit(e)) ?? readableBy.set(unit(e), new Set()).get(unit(e))).add(e.id);
    }
  }
  const taken = new Map(keep), out = [], readable = [], dupes = [];
  for (const b of sorted) {
    const w = b.work_id && unit(b);
    if (w && [...(readableBy.get(w) ?? [])].some((id) => id !== b.id)) { readable.push(b.id); continue; }
    if (w && taken.has(w) && taken.get(w) !== b.id) { dupes.push(b.id); continue; }
    if (w) taken.set(w, b.id);
    out.push(b);
  }
  const requests = out.filter((b) => asked.has(b.id)).length;
  // the dropped ids are named, so a wrong work_id cluster shows in the log instead of reading as "nothing to do"
  const ids = (a) => (a.length ? ` [${a.slice(0, 40).join(',')}${a.length > 40 ? ',…' : ''}]` : '');
  return { books: out, readable, dupes, requests, note: `${q.note}${q.rank ? `; ${out.filter((b) => q.rank.has(b.id)).length} of ${out.length} books ranked, ${requests} asked for by a reader` : ''}; dropped ${readable.length} with another edition readable in English${ids(readable)}, ${dupes.length} second scans of a work and volume${ids(dupes)}` };
}

async function armcPlan(db, P, arg, LANGS, ledger, SKIP, FRAME = 'correct', CAMPAIGN = null, CELL = null) {
  const planned = new Map(fs.readdirSync(P.plan).filter((f) => f.endsWith('.json')).map((f) => { const pl = readJson(path.join(P.plan, f)); return [pl.bid, pl]; }));
  // A book armc skipped for good (armcHandSkip: handwritten or mixed) is never read again, so its unledgered pages are not
  // open work: counted, they held the euro fr19 horizon shut with 528 pages of 30 skipped books (v3 #1962).
  const handSkipped = CELL ? readLedger(P.booksSkipped) : new Set();
  // Euro cells and campaigns (v3 #1962): a planned book now dropped by armcQueueOrder (another edition readable in English,
  // a second scan of a work) is not corrected (armcRun drops it too), so its pages are not open work either.
  const QO = Boolean(CELL || CAMPAIGN);
  let plannedKeep = new Map(), plannedDropped = new Set();
  if (QO && planned.size) {
    const pb = await db.collection('books').find({ id: { $in: [...planned.keys()] } }, { projection: CELL ? ARMC_EURO_PROJECTION : ARMC_CAMPAIGN_PROJECTION }).toArray();
    const tiersP = CAMPAIGN ? campaignTiers(arg('tiers') || path.join(path.dirname(P.plan), 'tiers.jsonl')) : null;
    const r = await armcQueueOrder(db, pb.filter((b) => !handSkipped.has(b.id)), CAMPAIGN ? byCampaignOrder(tiersP) : byReaders);
    plannedDropped = new Set([...r.readable, ...r.dupes]);
    for (const b of r.books) if (b.work_id) plannedKeep.set(`${b.work_id}|v${extractVolume(b.title) ?? ''}`, b.id);
    console.log(`armc-plan: planned books: ${r.note}`);
  }
  const open = [...planned.values()].filter((pl) => !handSkipped.has(pl.bid) && !plannedDropped.has(pl.bid)).reduce((n, pl) => n + pl.pages.filter((pg) => !ledger.has(pg.id)).length, 0);
  const since = Date.now() - 48 * 3600_000;
  const recent = fs.existsSync(P.ledger) ? fs.readFileSync(P.ledger, 'utf8').split('\n').filter(Boolean).filter((l) => { try { return Date.parse(JSON.parse(l).at) >= since; } catch { return false; } }).length : 0;
  const AHEAD = Number(arg('ahead') || Math.max(Number(arg('ahead-min') || 600), recent));
  const PER_BOOK = Number(arg('per-book') || 0), PER_LANG = Number(arg('books-per-lang') || Infinity);
  const ONLY = arg('book') ? new Set(arg('book').split(',')) : null;
  const NOT = new Set([...(arg('skip-books') || '').split(',').filter(Boolean), ...(CELL ? readLedger(P.booksSkipped) : [])]);
  let room = AHEAD - open;
  console.log(`armc-plan: ${open} pages planned and not ledgered, horizon ${AHEAD} (${recent} ledgered in 48 h): room for ${Math.max(0, room)}`);
  if (room <= 0) return;
  const FR = FRAME === 'first-read', TH = FRAME === 'translate-held', frLangs = LANGS.map((l) => toLanguageCodes(l).codes[0] ?? l);
  const tiers = CAMPAIGN ? campaignTiers(arg('tiers') || path.join(path.dirname(P.plan), 'tiers.jsonl')) : null;
  const books = (CELL
    ? (await db.collection('books').find(armcEuroBookFilter(ARMC_EURO_CELLS[CELL]), { projection: ARMC_EURO_PROJECTION }).toArray()).filter((b) => !armcEuroSkip(b, CELL))
    : CAMPAIGN
    ? (await db.collection('books').find({ acquisition_campaign: CAMPAIGN, pages_count: { $gt: 0 }, 'pipeline_auto.hold.reason': CAMPAIGN, archive_status: 'archive_complete' }, { projection: ARMC_CAMPAIGN_PROJECTION }).toArray())
      .filter((b) => armcCampaignBookOk(b, CAMPAIGN, tiers.get(b.id)) && LANGS.includes(campaignLang(CAMPAIGN, b.language)))
    : FR
    ? (await db.collection('books').find(FIRST_READ_BOOKS, { projection: { ...FIRST_READ_PROJECTION, year: 1, human_read_count: 1 } }).toArray()).filter((b) => !firstReadSkip(b, { languages: frLangs }))
    : TH ? (await db.collection('books').find(armcTranslateBookFilter(LANGS), { projection: ARMC_TRANSLATE_PROJECTION }).toArray()).filter(armcTranslateBookOk)
    : await db.collection('books').find(armcBookFilter(LANGS), { projection: { id: 1, title: 1, language: 1, year: 1, pages_count: 1, human_read_count: 1, processing_priority: 1 } }).toArray())
    .filter((b) => (!ONLY || ONLY.has(b.id)) && !NOT.has(b.id) && !planned.get(b.id)?.whole && !(PER_BOOK && planned.has(b.id))).sort(CAMPAIGN ? byCampaignOrder(tiers) : FR ? byFirstReadOrder : byReaders);
  if (QO) {
    const r = await armcQueueOrder(db, books.filter((b) => !plannedDropped.has(b.id)), CAMPAIGN ? byCampaignOrder(tiers) : byReaders, { keep: plannedKeep });
    books.length = 0; books.push(...r.books);
    console.log(`armc-plan: candidates: ${r.note}`);
  }
  const perLang = {};
  let added = 0;
  for (const b of books) {
    if (room <= 0) break;
    const lang = CELL ? ARMC_EURO_CELLS[CELL].lang : CAMPAIGN ? campaignLang(CAMPAIGN, b.language) : armcLang(b.language);
    if (!lang || (perLang[lang] ?? 0) >= PER_LANG) continue;
    const prev = planned.get(b.id);
    const have = new Set(prev?.pages.map((pg) => pg.id) ?? []);
    let rows = (CELL ? await armcEuroPages(db, b) : CAMPAIGN ? await armcCampaignPages(db, b, tiers.get(b.id)) : FR ? await armcFirstReadPages(db, b) : await armcPages(db, b.id, SKIP, null, { whole: TH })).filter((p) => !ledger.has(p.id) && !have.has(p.id));
    if (PER_BOOK) { if (rows.length < PER_BOOK) continue; rows = Array.from({ length: PER_BOOK }, (_, i) => rows[Math.floor((i + 0.5) * rows.length / PER_BOOK)]); }
    const whole = !PER_BOOK && rows.length <= room;
    rows = rows.slice(0, room);
    if (!rows.length) { if (!PER_BOOK) fs.writeFileSync(path.join(P.plan, `${b.id}.json`), JSON.stringify({ ...(prev ?? { bid: b.id, lang, title: b.title, year: b.year, pages: [] }), whole: true })); continue; }
    fs.mkdirSync(path.join(P.drafts, b.id), { recursive: true });
    fs.writeFileSync(path.join(P.plan, `${b.id}.json`), JSON.stringify({ bid: b.id, lang, title: b.title, year: b.year, language: b.language, ...(CAMPAIGN && { campaign: CAMPAIGN, tier: tiers.get(b.id).tier }), ...(CELL && { cell: CELL }), whole, planned_at: new Date().toISOString(), pages: [...(prev?.pages ?? []), ...rows.map((p) => ({ id: p.id, pn: p.page_number }))] }));
    perLang[lang] = (perLang[lang] ?? 0) + 1;
    room -= rows.length; added += rows.length;
    console.log(`  ${b.id} ${String(b.title || '').slice(0, 50)} (${lang}, ${b.year}, ${CAMPAIGN ? `tier ${tiers.get(b.id).tier}` : `${b.human_read_count ?? 0} readers`}): ${rows.length} pages${whole ? '' : ' (part)'}`);
  }
  console.log(`armc-plan: ${added} pages added (${JSON.stringify(perLang)} books)`);
}

/** armc-fetch: the page images of undrafted planned pages, to drafts/<book>/img, and a stage folder per language for the engines. */
async function armcFetch(db, P, arg, LANGS, ledger) {
  const { getPageSource } = await import('../lib/page-image-url.mjs');
  let MAX = Number(arg('max-pages') || 2000);
  // --max-lane-gb=G (#6871 disk guard): stage no more pages than keep the whole lane dir under G GB (~1.2 MB an image)
  if (arg('max-lane-gb')) {
    const used = dirBytes(path.dirname(P.plan)), cap = Number(arg('max-lane-gb')) * 1e9, room = Math.max(0, Math.floor((cap - used) / 1.5e6));
    if (room < MAX) console.log(`armc-fetch: lane dir ${(used / 1e9).toFixed(2)} GB of --max-lane-gb=${arg('max-lane-gb')}: room for ${room} images`);
    MAX = Math.min(MAX, room);
  }
  // A planned page is in frame by its plan. The draft task passes no --frame, so LANGS is the `correct` default (la,it) there: narrow only on an explicit --langs, or a campaign's French would never be staged (#8049).
  const todo = armcUndrafted(path.dirname(P.plan)).filter((p) => !ledger.has(p.id) && (!arg('langs') || LANGS.includes(p.lang))).slice(0, MAX);
  const docs = new Map();
  for (let i = 0; i < todo.length; i += 500) for (const d of await db.collection('pages').find({ id: { $in: todo.slice(i, i + 500).map((p) => p.id) } }, { projection: GPU_PAGE_PROJECTION }).toArray()) docs.set(d.id, d);
  const t = {}; let failed = 0;
  const one = async (p) => {
    const img = path.join(P.drafts, p.bid, 'img', `${p.id}.jpg`);
    fs.mkdirSync(path.dirname(img), { recursive: true });
    if (!fs.existsSync(img)) {
      const src = docs.get(p.id) && getPageSource(docs.get(p.id));
      let ok = false;
      for (let a = 0; a < 2 && !ok; a++) { try { const r = src && await fetchPageImage(src); if (r?.status === 403 || r?.status === 429) break; if (r?.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > 2000) { fs.writeFileSync(img, b); ok = true; } } } catch { /* retry once */ } }
      if (!ok) { failed++; fs.writeFileSync(path.join(P.drafts, p.bid, `${p.id}.json`), JSON.stringify({ text: '', error: 'no image fetched', at: new Date().toISOString() })); return; }
    }
    const st = path.join(P.stage, p.lang); fs.mkdirSync(st, { recursive: true });
    try { fs.linkSync(img, path.join(st, `${p.id}.jpg`)); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    t[p.lang] = (t[p.lang] ?? 0) + 1;
  };
  const q = [...todo];
  await Promise.all(Array.from({ length: 8 }, async () => { while (q.length) await one(q.shift()); }));
  console.log(`armc-fetch: ${JSON.stringify(t)} staged, ${failed} with no image`);
}

/**
 * armc-import (#6871): GPU reads already on disk in the gpu-print lane's format (--from=DIR: manifest.tsv rows
 * <bid>\t<pn>\t<pid>\t<url>, out/<bid>/<pn>.json from scripts/gpu/gpu-print-read.py) into this lane's plan and drafts,
 * so armc corrects them instead of reading the page again. A read is imported only when the gpu-print guards pass
 * (pageVerdict 'write': no loop, other script, engine note or transliteration-dense text, 30+ word characters), the
 * book is in the cell's book rule and the page in its page rule NOW (unread, no human edit), and the image fetched today
 * hashes to the image_sha256 the GPU read (the draft and the image the corrector sees are one leaf). Tally → import.json.
 */
async function armcImport(db, P, arg, ledger, CELL) {
  const { pageVerdict } = await import('../lib/gpu-print-lane.mjs');
  const FROM = arg('from') && path.resolve(arg('from'));
  if (!FROM || !fs.existsSync(path.join(FROM, 'manifest.tsv'))) { console.error('armc-import needs --from=DIR with manifest.tsv and out/'); process.exit(2); }
  const C = ARMC_EURO_CELLS[CELL];
  const rows = fs.readFileSync(path.join(FROM, 'manifest.tsv'), 'utf8').split('\n').filter(Boolean).map((l) => { const [bid, pn, pid, url] = l.split('\t'); return { bid, pn: Number(pn), pid, url }; });
  const runFile = fs.existsSync(path.join(FROM, 'runs')) ? fs.readdirSync(path.join(FROM, 'runs')).filter((f) => /^lo-.*\.json$/.test(f)).sort().pop() : null;
  const engine = { name: 'lightonocr', model: 'lightonai/LightOnOCR-3-1B', read: 'scripts/gpu/gpu-print-read.py (the gpu-print-en reader, fp8 vLLM)', from: FROM, ...(runFile && { run: readJson(path.join(FROM, 'runs', runFile)) }) };
  const byBook = new Map();
  for (const r of rows) { if (!byBook.has(r.bid)) byBook.set(r.bid, []); byBook.get(r.bid).push(r); }
  const books = new Map((await db.collection('books').find({ id: { $in: [...byBook.keys()] } }, { projection: ARMC_EURO_PROJECTION }).toArray()).map((b) => [b.id, b]));
  const t = { reads: rows.length, imported: 0, already: 0, no_read: 0, guard: {}, book: {}, page_left_frame: 0, image_changed: 0, no_image: 0 };
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  for (const [bid, list] of byBook) {
    const book = books.get(bid);
    const skip = book ? armcEuroSkip(book, CELL) : 'book not found';
    if (skip) { t.book[skip] = (t.book[skip] ?? 0) + list.length; continue; }
    const inFrame = new Set((await armcEuroPages(db, book, list.map((r) => r.pid))).map((p) => p.id));
    const planFile = path.join(P.plan, `${bid}.json`), prev = readJson(planFile, null);
    const have = new Set(prev?.pages.map((pg) => pg.id) ?? []);
    const add = [];
    for (const r of list) {
      if (have.has(r.pid) || ledger.has(r.pid)) { t.already++; continue; }
      const read = readJson(path.join(FROM, 'out', bid, `${r.pn}.json`), null);
      if (!read || read.page_id !== r.pid) { t.no_read++; continue; }
      const v = pageVerdict(read.text, { finish: read.finish ?? null });
      if (v.verdict !== 'write') { const k = `${v.verdict}:${v.reason}`; t.guard[k] = (t.guard[k] ?? 0) + 1; continue; }
      if (!inFrame.has(r.pid)) { t.page_left_frame++; continue; }
      let buf = null;
      for (let a = 0; a < 2 && !buf; a++) { try { const res = await fetchPageImage(r.url); if (res.status === 403 || res.status === 429) break; if (res.ok) { const b = Buffer.from(await res.arrayBuffer()); if (b.length > 2000) buf = b; } } catch { /* retry once */ } }
      if (!buf) { t.no_image++; continue; }
      if (read.image_sha256 && sha(buf) !== read.image_sha256) { t.image_changed++; continue; }
      fs.mkdirSync(path.join(P.drafts, bid, 'img'), { recursive: true });
      fs.writeFileSync(path.join(P.drafts, bid, 'img', `${r.pid}.jpg`), buf);
      fs.writeFileSync(path.join(P.drafts, bid, `${r.pid}.json`), JSON.stringify({ text: armcDraftText(v.body), image_sha256: read.image_sha256 ?? sha(buf), engine, ...(read.finish && { finish: read.finish }), imported_from: path.join(FROM, 'out', bid, `${r.pn}.json`), at: new Date().toISOString() }));
      add.push({ id: r.pid, pn: r.pn });
    }
    if (!add.length) continue;
    const pages = [...(prev?.pages ?? []), ...add].sort((a, b) => a.pn - b.pn);
    fs.writeFileSync(planFile, JSON.stringify({ bid, lang: C.lang, title: book.title, year: book.year, language: book.language, cell: CELL, whole: false, imported: true, planned_at: prev?.planned_at ?? new Date().toISOString(), pages }));
    t.imported += add.length;
    console.log(`  ${bid} ${String(book.title || '').slice(0, 50)} (${book.year}${book.pipeline_auto?.hold ? `, held ${book.pipeline_auto.hold.reason}` : ''}): ${add.length} drafts`);
  }
  fs.writeFileSync(path.join(path.dirname(P.plan), 'import.json'), JSON.stringify({ at: new Date().toISOString(), from: FROM, cell: CELL, tally: t }, null, 1));
  console.log(`armc-import ${CELL}: ${JSON.stringify(t)}`);
}

/** armc: the agy correction of drafted pages, guarded, written; every page tried ledgered. */
async function armcRun(db, P, arg, ledger, tailState, SKIP, FRAME = 'correct', CAMPAIGN = null, CELL = null) {
  // the campaign and euro frames read and write as the first-read frame does (unread pages, no --over-stored, the draft put-back)
  const CF = FRAME === 'campaign', FR = FRAME === 'first-read', EU = FRAME === 'euro', FIRST = FR || CF || EU, LANE_ID = EU ? armcEuroLane(CELL) : CF ? ARMC_CAMPAIGN_LANE : FR ? ARMC_FIRST_READ_LANE : ARMC_LANE;
  const tiers = CF ? campaignTiers(arg('tiers') || path.join(path.dirname(P.plan), 'tiers.jsonl')) : null;
  const APPLY = process.argv.includes('--apply');
  const OUT = arg('out') && path.resolve(arg('out'));
  if (!OUT) { console.error('armc needs --out=DIR'); process.exit(2); }
  const tplText = fs.readFileSync(path.join(HERE, '../..', GPU_TEMPLATE.file), 'utf8');
  if (createHash('sha256').update(tplText).digest('hex').slice(0, 16) !== GPU_TEMPLATE.hash) { console.error(`${GPU_TEMPLATE.file} is not template ${GPU_TEMPLATE.hash}: nothing read`); process.exit(1); }
  // --corrector (v3 #1962, PAID CORRECTOR above): agy (default) or gemini-3.1-flash-lite on the paid API.
  const CORRECTOR = arg('corrector') || 'agy';
  if (!ARMC_CORRECTORS.includes(CORRECTOR)) { console.error(`--corrector must be ${ARMC_CORRECTORS.join(' | ')}`); process.exit(2); }
  const PAID = CORRECTOR !== 'agy', BATCH = CORRECTOR === 'flash-lite-batch';
  if (PAID && !FIRST) { console.error('--corrector=flash-lite-* corrects first reads only (--frame=euro | campaign | first-read)'); process.exit(2); }
  const PAID_MODEL = CORRECTOR_MODELS[0];
  const WRITE_LANE = PAID ? armcPaidLane(LANE_ID) : LANE_ID;
  const corrBy = PAID ? `${PAID_MODEL} on the paid Gemini ${BATCH ? 'Batch ' : ''}API (thinking off)` : `${CORRECT_MODEL} through agy`;
  const B = path.join(path.dirname(P.plan), 'armc-batches');
  // The spend gate and the pause, asked before every chunk a paid corrector submits or applies (spend-controls.md).
  const paidGate = async () => {
    const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
    if (isPaused(control, 'ocr')) return 'the ocr step is paused';
    // The OCR quality brake (quality-gate.mjs, R7): a NO-GO gate on `ocr` stops this paid lane's enrolment like any other's.
    const brake = await enrolBrake(db, 'ocr', { control });
    if (brake.paused) return `ocr enrolment paused (quality gate ${brake.gate_id})`;
    // The daily dial is set aside here on purpose: this lane runs only inside its own lane-wide envelope, so the
    // envelope's ceiling binds on a day the dial is open too (v3 #1962 reader: the dial answer comes before envelopes).
    const g = await budgetAllowsDispatchScoped(db, `${ARMC_PAID_LABEL}:${WRITE_LANE}`, { control: { ...control, daily_budget_usd: null } });
    if (!g.allowed) return 'spend gate closed (no open lane-wide envelope)';
    if (g.envelopeIds) return 'only a book-scoped envelope is open: this lane needs its lane-wide envelope';
    return null;
  };
  const MAX = Number(arg('max-pages') || 400), CHUNK = Number(arg('book-chunk') || 40), FLOOR5H = Number(arg('floor-5h') ?? 0.25);
  const WEEKLY_END = Number(arg('weekly-end') ?? 0);
  if (!(WEEKLY_END >= 0 && WEEKLY_END < 1)) { console.error('--weekly-end must be in [0, 1)'); process.exit(2); }
  const CONCURRENCY = Number(arg('concurrency') || 1);
  if (!(Number.isInteger(CONCURRENCY) && CONCURRENCY >= 1 && CONCURRENCY <= 8)) { console.error('--concurrency must be 1 to 8'); process.exit(2); }
  const DEADLINE = arg('deadline-min') ? Date.now() + Number(arg('deadline-min')) * 60_000 : Infinity;
  const WAIT = process.argv.includes('--wait-quota');
  // --weekly-floor=F: a hand-run pilot's fixed floor instead of the weekly reserve (never on the cron line)
  const WEEKLY_FLOOR = arg('weekly-floor') != null ? Number(arg('weekly-floor')) : null;
  if (WEEKLY_FLOOR != null && !(WEEKLY_FLOOR >= 0.2 && WEEKLY_FLOOR < 1)) { console.error('--weekly-floor must be in [0.2, 1)'); process.exit(2); }
  // --pace-off-until=ISO (#7701): no weekly reserve before that time (an override; #7911 needs no cron line to set it)
  const PACE_OFF_UNTIL = arg('pace-off-until') ? Date.parse(arg('pace-off-until')) : null;
  if (PACE_OFF_UNTIL !== null && !Number.isFinite(PACE_OFF_UNTIL)) { console.error('--pace-off-until must be an ISO time'); process.exit(2); }
  const floorOpts = { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, weeklyFloor: WEEKLY_FLOOR, paceOffUntil: PACE_OFF_UNTIL };
  const want = parseAgyHome(arg('agy-home'));
  const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
  const openPool = () => readPools().filter((x) => x.reading && !x.busy && quotaFloor(toBuckets(x.reading), floorOpts).ok).sort((x, y) => y.reading.weekly - x.reading.weekly)[0];
  let HOME = want.home ?? null;
  if (want.auto) {
    const pick = openPool();
    if (!pick && !WAIT) { console.log('armc: no pool has its floor open; nothing read'); fs.appendFileSync(P.runs, JSON.stringify({ at: new Date().toISOString(), apply: APPLY, stop: 'no pool open', taken: 0 }) + '\n'); return; }
    HOME = pick?.home ?? null;
  } else if (HOME && !fs.existsSync(HOME)) { console.error(`--agy-home: ${HOME} does not exist`); process.exit(2); }
  let POOL = PAID ? `paid:${PAID_MODEL}` : poolName({ home: HOME }), CHILD_ENV = PAID ? process.env : agyEnv(HOME);
  const repick = () => {
    if (!want.auto) return quotaFloor(readQuota(HOME), floorOpts).ok;
    const p = openPool(); if (!p) return false;
    HOME = p.home; POOL = poolName({ home: HOME }); CHILD_ENV = agyEnv(HOME); return true;
  };
  const ONLY = arg('book') ? new Set(arg('book').split(',')) : null;
  const plans = fs.readdirSync(P.plan).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(P.plan, f))).filter((pl) => pl && (!ONLY || ONLY.has(pl.bid)));
  const TH = FRAME === 'translate-held';
  const books = new Map((await db.collection('books').find({ id: { $in: plans.map((pl) => pl.bid) } }, { projection: { ...(FR && FIRST_READ_PROJECTION), ...ARMC_TRANSLATE_PROJECTION, ...(CF && ARMC_CAMPAIGN_PROJECTION), ...(EU && ARMC_EURO_PROJECTION) } }).toArray()).map((b) => [b.id, b]));
  let order = plans.filter((pl) => books.has(pl.bid)).sort((a, b) => (CF ? byCampaignOrder(tiers) : byReaders)(books.get(a.bid), books.get(b.bid)));
  if (EU || CF) {
    // the priority queue's order and one scan per work (armcQueueOrder, v3 #1962): a dropped book's drafts are not corrected
    // a scan with pages already ledgered keeps its work and volume: a rank shift never abandons it half-done for another scan
    const started = new Map();
    for (const pl of order) { const b = books.get(pl.bid); if (b.work_id && pl.pages.some((pg) => ledger.has(pg.id))) { const u = `${b.work_id}|v${extractVolume(b.title) ?? ''}`; if (!started.has(u)) started.set(u, b.id); } }
    const r = await armcQueueOrder(db, order.map((pl) => books.get(pl.bid)), CF ? byCampaignOrder(tiers) : byReaders, { keep: started });
    const at = new Map(r.books.map((b, i) => [b.id, i]));
    order = order.filter((pl) => at.has(pl.bid)).sort((a, b) => at.get(a.bid) - at.get(b.bid));
    console.log(`armc: ${r.note}`);
  }
  const job = `cli-ocr-armc-${new Date().toISOString().slice(0, 10)}`;
  fs.mkdirSync(OUT, { recursive: true });
  const TPL = path.join(OUT, `gpu-correct-prompt-${GPU_TEMPLATE.hash}.txt`);
  fs.writeFileSync(TPL, tplText);
  const ME = { pid: process.pid, pool: POOL, lane: WRITE_LANE };
  const held = new Set();
  process.on('exit', () => { for (const id of held) releaseBookClaim(P.claims, id); });
  console.log(`armc: pool ${POOL}; ${order.length} planned books, up to ${MAX} pages, ${CONCURRENCY} book(s) at a time, ${CHUNK} pages a chunk; template ${GPU_TEMPLATE.hash}`);
  let budget = MAX, stop = null, bi = 0;
  const tally = { written: 0, unchanged: 0, contain: 0, put_back_all: 0, put_back_unsafe: 0, no_draft: 0, out_of_frame: 0, other: 0, not_read: 0, agy_calls: 0, ...(PAID && { api_calls: 0 }), pages_flagged: 0, put_back: 0, books: 0 };
  const ledgerRow = (r) => { fs.appendFileSync(P.ledger, JSON.stringify({ ...r, at: new Date().toISOString() }) + '\n'); ledger.add(r.page_id); };
  const skippedBooks = EU ? readLedger(P.booksSkipped) : new Set();   // rows carry page_id = the book id
  const nextChunk = async () => {
    while (bi < order.length) {
      const pl = order[bi++], b = books.get(pl.bid);
      if (skippedBooks.has(b.id) || openBooks.has(b.id) || !claimBook(P.claims, b.id, ME)) continue;
      held.add(b.id);
      ledgerTail(P.ledger, ledger, tailState);
      const drafted = pl.pages.filter((pg) => !ledger.has(pg.id) && fs.existsSync(path.join(P.drafts, b.id, `${pg.id}.json`)));
      if (drafted.length) return { book: b, plan: pl, drafted };
      releaseBookClaim(P.claims, b.id); held.delete(b.id);
    }
    return null;
  };
  // The apply and the ledger of one corrected chunk (agy, a paid realtime read, or a collected Batch job).
  // Returns false when the chunk was not applied (dry run, or apply failed): nothing ledgered, the pages are tried again.
  const finishChunk = async ({ book, plan, take, unsent, send, dir, ids, engineName, tag, env }) => {
    const imgDir = path.join(P.drafts, book.id, 'img');
    const t0 = Date.now();
    let sum = {};
    if (send.length) {
      const reason = EU ? `${ARMC_EURO_REASON} (${CELL}): ${engineName ?? 'GPU'} draft (${book.language} print, ${book.year}, a page with no OCR${book.pipeline_auto?.hold ? `; the ${book.pipeline_auto.hold.reason} hold stays` : ''}) corrected by ${corrBy} with the page image, template ${GPU_TEMPLATE.hash}; #7695 put-back against the draft (route ${PAID ? `${ARMC_PAID_ROUTE}: ${ARMC_PAID_EVIDENCE}` : `${ARMC_EURO_CELLS[CELL].route}: ${ARMC_EURO_CELLS[CELL].evidence}`})`
        : CF ? `#${ARMC_CAMPAIGNS[CAMPAIGN].issue} ${ARMC_CAMPAIGN_REASON} (${CAMPAIGN}, tier ${plan.tier}): ${engineName ?? 'GPU'} draft (${book.language} print, a page with no OCR in a hidden book the campaign holds; the hold stays) corrected by ${corrBy} with the page image, template ${GPU_TEMPLATE.hash}; #7695 put-back against the draft (route ${PAID ? `${ARMC_PAID_ROUTE}: ${ARMC_PAID_EVIDENCE}` : `${ARMC_CAMPAIGNS[CAMPAIGN].langs[plan.lang].route}: ${ARMC_CAMPAIGNS[CAMPAIGN].langs[plan.lang].evidence}`})`
        : FR ? `${ARMC_FIRST_READ_REASON}: ${engineName ?? 'GPU'} draft (${book.language} print, a page with no OCR in a book published as scans; the hold stays) corrected by ${corrBy} with the page image, template ${GPU_TEMPLATE.hash}; #7695 put-back against the draft (route ${PAID ? `${ARMC_PAID_ROUTE}: ${ARMC_PAID_EVIDENCE}` : 'pero>agy-flash-low: #7701 cheap-routes cell test 18/18 written, 0 wrong text'})`
        : `${ARMC_REASON}${TH ? ' (translate-held frame, #7263: a book the CLI translation lane waits on)' : ''}: ${engineName ?? 'GPU'} draft (${book.language} print) corrected by ${CORRECT_MODEL} through agy with the page image, template ${GPU_TEMPLATE.hash}, replacing the stored Flash-Lite draft; E3 diff guard put back every flagged number, negation and expansion (route ${ARMC_ENGINES[plan.lang].route}: #7567 E5 misleading la 23→4, it 8→2 against lite→Flash; Derek 2026-10-29)`;
      const applied = await run([path.join(HERE, 'cli-ocr.mjs'), 'apply', `--out=${dir}`, `--only=${ids}`, `--reason=${reason}`, ...(FIRST ? ['--diff-guard=gpu-draft', '--print-only'] : [`--mark-stale=${ARMC_LANE}`]), ...(APPLY ? ['--apply'] : [])], tag, env);
      for (const p of send) { try { tally[PAID ? 'api_calls' : 'agy_calls'] += JSON.parse(fs.readFileSync(path.join(dir, `${p.id}.meta.json`), 'utf8')).calls ?? 0; } catch { /* not read */ } }
      if (!APPLY || applied !== 0) return false;
      const summaryFile = fs.readdirSync(dir).filter((f) => /^apply-summary-(?!dry|refused).*\.json$/.test(f)).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).mtimeMs >= t0).sort().pop();
      sum = summaryFile ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : {};
      for (const cl of sum.contain_claims || []) if (send.some((p) => p.id === cl.page_id)) fs.appendFileSync(P.contain, JSON.stringify({ ...cl, at: new Date().toISOString(), lane: WRITE_LANE }) + '\n');
      tally.pages_flagged += sum.diff_guard?.pages_flagged ?? 0; tally.put_back += sum.diff_guard?.put_back ?? 0;
    } else if (!APPLY) return false;
    const written = new Set(sum.written_page_ids || []);
    const chunkRows = [];
    const whyOf = (p) => (unsent[p.id] ? unsent[p.id][1] : written.has(p.id) ? 'written' : sum.skipped_pages?.[p.id] ?? 'not_read');
    for (const p of take) {
      const pre = unsent[p.id];
      const why = whyOf(p);
      const k = pre ? pre[0] : notRead(why) ? 'not_read' : why === 'written' ? 'written' : /UNCHANGED/.test(why) ? 'unchanged' : /CONTAIN/.test(why) ? 'contain' : /put back by the diff guard/.test(why) ? 'put_back_all' : /put-back cannot be spliced|put-back changed/.test(why) ? 'put_back_unsafe' : 'other';
      tally[k]++;
      ledgerRow({ page_id: p.id, book_id: book.id, page_number: p.pn, lang: plan.lang, outcome: k, why, run: sum.run ?? null, ...(PAID && { corrector: PAID_MODEL }) });
      chunkRows.push({ why });
    }
    // ledgered: the images and the read workspaces are not needed again (the draft json stays, a few KB a page). A paid
    // corrector's NOT READ page keeps its image: it is sent again (NOT READ IS NOT TRIED), and the image must be the draft's.
    for (const p of take) { fs.rmSync(path.join(dir, `ws-${p.id}`), { recursive: true, force: true }); if (!(PAID && notRead(whyOf(p)))) fs.rmSync(path.join(imgDir, `${p.id}.jpg`), { force: true }); }
    if (EU) dropBookImagesIfDone(P, plan, ledger);
    const hand = EU && armcHandSkip(chunkRows);
    if (hand) { skippedBooks.add(book.id); fs.appendFileSync(P.booksSkipped, JSON.stringify({ page_id: book.id, why: hand, at: new Date().toISOString() }) + '\n'); dropBookImagesIfDone(P, plan, ledger, { skipped: true }); console.log(`${tag}  book skipped from now on: ${hand}`); }
    return true;
  };
  // The book and its pages still in this lane's frame (asked before a read, and again before a collected Batch job is applied).
  const frameOf = async (book, plan, pageIds) => {
    const bookOk = EU ? !armcEuroSkip(book, CELL) && plan.cell === CELL
      : CF ? armcCampaignBookOk(book, CAMPAIGN, tiers.get(book.id)) && plan.campaign === CAMPAIGN
      : FR ? !firstReadSkip(book, { languages: ARMC_FIRST_READ_LANGS.map((l) => toLanguageCodes(l).codes[0]) })
      : TH ? armcTranslateBookOk(book)
      : book.visible && !book.needs_splitting && IDLE_STATUSES.includes(book.pipeline_auto?.status) && !book.pipeline_auto?.hold && !book.pipeline_auto?.held;
    const inFrame = new Set(bookOk ? (EU ? await armcEuroPages(db, book, pageIds) : CF ? await armcCampaignPages(db, book, tiers.get(book.id), pageIds) : FR ? await armcFirstReadPages(db, book, pageIds) : await armcPages(db, book.id, SKIP, pageIds, { whole: TH })).map((p) => p.id) : []);
    return { bookOk, inFrame };
  };
  // Batch: collect, apply and ledger every open job of this lane before submitting anything new.
  const openBooks = new Set();
  if (BATCH) {
    fs.mkdirSync(B, { recursive: true });
    for (const f of fs.readdirSync(B).filter((x) => x.endsWith('.json')).sort()) {
      const c = readJson(path.join(B, f), null);
      if (!c) continue;
      if (stop || Date.now() >= DEADLINE) { openBooks.add(c.book_id); continue; }
      // Collecting spends nothing (the job is billed at submit), so the pause and the quality brake stop it, not the envelope:
      // a closed envelope must not strand paid results until Google expires them.
      const ctl = await db.collection('system_config').findOne({ _id: 'processing_control' });
      if (isPaused(ctl, 'ocr')) { stop ??= 'the ocr step is paused'; openBooks.add(c.book_id); continue; }
      // a NO-GO quality gate (R7) raised while the job waited stops its pages too: they wait (Google keeps results ~2 days)
      const brk = await enrolBrake(db, 'ocr', { control: ctl });
      if (brk.paused) { stop ??= `ocr enrolment paused (quality gate ${brk.gate_id})`; openBooks.add(c.book_id); continue; }
      const code = await run([path.join(HERE, 'gpu-draft-api-correct.mjs'), 'batch-collect', `--out=${c.dir}`], '', process.env);
      if (code === 4) { openBooks.add(c.book_id); continue; }
      if (code === 5) { fs.rmSync(path.join(B, f)); console.log(`  batch for ${c.book_id} died: its ${c.send.length} page(s) are submitted again later`); continue; }
      if (code !== 0) { openBooks.add(c.book_id); console.log(`  batch-collect exited ${code} for ${c.book_id}: kept for the next run`); continue; }
      const plan = plans.find((pl) => pl.bid === c.book_id);
      // the book as it is NOW (a job can wait hours): a book held, withheld or hidden since submit is not written
      const book = plan && await db.collection('books').findOne({ id: c.book_id }, { projection: { ...(FR && FIRST_READ_PROJECTION), ...ARMC_TRANSLATE_PROJECTION, ...(CF && ARMC_CAMPAIGN_PROJECTION), ...(EU && ARMC_EURO_PROJECTION) } });
      if (!book || !plan || !claimBook(P.claims, book.id, ME)) { openBooks.add(c.book_id); continue; }
      held.add(book.id);
      tally.books++;
      const { bookOk, inFrame } = await frameOf(book, plan, c.send.map((p) => p.id));
      const unsent = { ...c.unsent };
      for (const p of c.send) if (!inFrame.has(p.id)) unsent[p.id] = ['out_of_frame', bookOk ? 'the page left the frame while its Batch job waited (re-read, edited, withheld)' : 'the book left the frame while its Batch job waited (held, busy, hidden)'];
      const send = c.send.filter((p) => !unsent[p.id]);
      if (send.length < c.send.length) { fs.writeFileSync(c.ids, JSON.stringify(send.map((p) => p.id))); console.log(`  ${c.book_id}: ${c.send.length - send.length} page(s) left the frame while the job waited: not applied`); }
      const ok = await finishChunk({ book, plan, take: c.take, unsent, send, dir: c.dir, ids: c.ids, engineName: c.engine, tag: '', env: process.env });
      releaseBookClaim(P.claims, book.id); held.delete(book.id);
      if (ok) { fs.rmSync(path.join(B, f)); console.log(`  collected ${c.book_id}: ${JSON.stringify(tally)}`); }
      else openBooks.add(c.book_id);
    }
    // --collect-only: collect and apply the open jobs, submit nothing (a hand check, or a last run before a stop)
    if (process.argv.includes('--collect-only')) stop ??= 'collect only';
  }
  const worker = async () => {
    while (!stop) {
      if (budget <= 0) { stop ??= 'page budget spent'; break; }
      if (Date.now() >= DEADLINE) { stop ??= 'deadline'; break; }
      let q = PAID ? { ok: true, weekly: 1, line: 0, five_h: 1 } : quotaFloor(readQuota(HOME), floorOpts);
      if (!q.ok && WAIT) {
        console.log(`  pool ${POOL}: ${q.why}; waiting for a floor to open (--wait-quota)`);
        while (!repick() && Date.now() < DEADLINE) await new Promise((r) => setTimeout(r, 300_000));
        q = quotaFloor(readQuota(HOME), floorOpts);
      }
      if (!q.ok) { stop ??= `quota floor: ${q.why}`; break; }
      if (PAID) { const why = await paidGate(); if (why) { stop ??= why; break; } }
      const c = await nextChunk();
      if (!c) { stop ??= 'queue empty'; break; }
      const { book, plan } = c;
      const env = CHILD_ENV, pool = POOL;
      const release = () => { releaseBookClaim(P.claims, book.id); held.delete(book.id); };
      if (budget <= 0) { release(); stop ??= 'page budget spent'; break; }
      // euro: a book with nothing ledgered yet is probed first (ARMC_EURO_PROBE pages), so a manuscript costs a few calls
      const probe = EU && !plan.pages.some((pg) => ledger.has(pg.id));
      const take = c.drafted.slice(0, Math.min(probe ? ARMC_EURO_PROBE : CHUNK, budget));
      budget -= take.length;
      tally.books++;
      const tag = CONCURRENCY > 1 ? `[${book.id.slice(-6)}] ` : '';
      const t0 = Date.now();
      // a Batch chunk keeps its own folder until it is collected (batch.json, its read files and apply summary)
      const dir = BATCH ? path.join(OUT, book.id, `chunk-${t0}`) : path.join(OUT, book.id), imgDir = path.join(P.drafts, book.id, 'img');
      fs.mkdirSync(dir, { recursive: true });
      console.log(`\n${tag}${book.id} ${String(book.title || '').slice(0, 40)} (${book.language}, ${plan.lang}): ${take.length} of ${c.drafted.length} drafted pages; ${PAID ? `corrector ${PAID_MODEL} (${CORRECTOR})` : `pool ${pool} weekly ${(100 * q.weekly).toFixed(1)}% (line ${(100 * q.line).toFixed(1)}%), 5h ${(100 * q.five_h).toFixed(1)}%`}`);
      // The book and the page must still be in frame now: a page re-read, edited or withheld since the plan is not this lane's.
      const { bookOk, inFrame } = await frameOf(book, plan, take.map((p) => p.id));
      const drafts = { _engine: null };
      const unsent = {};
      for (const p of take) {
        const d = readJson(path.join(P.drafts, book.id, `${p.id}.json`), {});
        if (!inFrame.has(p.id)) { unsent[p.id] = ['out_of_frame', bookOk ? 'the page left the frame since the plan (re-read, edited, withheld)' : 'the book left the frame since the plan (held, busy, hidden)']; continue; }
        if (!d.text || d.text.replace(/[^\p{L}\p{N}]/gu, '').length < 30) { unsent[p.id] = ['no_draft', d.error || 'GPU draft under 30 word characters']; continue; }
        drafts._engine ??= d.engine;
        if (d.engine?.name !== drafts._engine?.name) { unsent[p.id] = ['other', 'draft from another engine than the chunk\'s']; continue; }
        drafts[p.id] = { text: d.text, image_sha256: d.image_sha256 };
      }
      const send = take.filter((p) => drafts[p.id]);
      const ids = path.join(dir, `page-ids-${t0}.json`);
      if (send.length) {
        const draftFile = path.join(dir, `drafts-${t0}.json`);
        fs.writeFileSync(draftFile, JSON.stringify(drafts));
        fs.writeFileSync(ids, JSON.stringify(send.map((p) => p.id)));
        // The paid corrector reads in its own script (gpu-draft-api-correct.mjs): this lane's agy reader names no paid client.
        const engineArgs = PAID ? [`--engine=${BATCH ? 'gemini-batch' : 'gemini-api'}`, `--model=${PAID_MODEL}`] : [`--model=${CORRECT_MODEL}`, '--stop-on-quota'];
        const read = await run([path.join(HERE, PAID ? 'gpu-draft-api-correct.mjs' : 'cli-ocr.mjs'), 'read', `--page-ids-file=${ids}`, `--out=${dir}`, ...engineArgs, `--correct-prompt=${TPL}`, `--lane=${WRITE_LANE}`, `--gpu-draft=${draftFile}`, `--image-dir=${imgDir}`, ...(FIRST ? [] : ['--over-stored']), `--job=${job}`, `--concurrency=${arg('read-concurrency') || 2}`], tag, env);
        if (read === 3) { release(); budget += take.length; stop ??= 'quota'; console.log(`${tag}quota reached: stopping; the next run resumes`); break; }
        if (read !== 0) { release(); console.log(`${tag}  reader exited ${read}: chunk skipped this run`); continue; }
        if (BATCH && fs.existsSync(path.join(dir, 'batch.json'))) {
          // Submitted: the chunk waits for its job. Pages decided before the read (out of frame, no draft) are ledgered now.
          const sentIds = new Set(JSON.parse(fs.readFileSync(path.join(dir, 'batch.json'), 'utf8')).keys);
          const waiting = take.filter((p) => sentIds.has(p.id));
          for (const p of take) if (unsent[p.id]) { tally[unsent[p.id][0]]++; ledgerRow({ page_id: p.id, book_id: book.id, page_number: p.pn, lang: plan.lang, outcome: unsent[p.id][0], why: unsent[p.id][1], run: null, corrector: PAID_MODEL }); }
          fs.writeFileSync(path.join(B, `${book.id}-${t0}.json`), JSON.stringify({ book_id: book.id, dir, ids, engine: drafts._engine?.name ?? null, take: waiting, send: send.filter((p) => sentIds.has(p.id)), unsent: {}, submitted_at: new Date().toISOString() }));
          tally.submitted = (tally.submitted ?? 0) + waiting.length;
          openBooks.add(book.id);
          release();
          console.log(`${tag}  ${waiting.length} page(s) in a Batch job; collected and applied by a later run`);
          continue;
        }
      }
      if (await finishChunk({ book, plan, take, unsent, send, dir, ids, engineName: drafts._engine?.name, tag, env }) === false) { release(); continue; }
      release();
      console.log(`${tag}  ${JSON.stringify(tally)}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`\narmc run ended (pool ${POOL}): ${stop ?? 'done'}; ${MAX - budget} page(s) taken; ${JSON.stringify(tally)}`);
  fs.appendFileSync(P.runs, JSON.stringify({ at: new Date().toISOString(), pool: POOL, apply: APPLY, stop: stop ?? 'done', taken: MAX - budget, ...tally }) + '\n');
}

// ── run --cohort=visible-unread (#7701) ──
export const FIRST_READ_COHORT = 'visible-unread';
export const FIRST_READ_LANE = 'agy-first-read-7701';
export const FIRST_READ_MODEL = AGY_BULK_MODEL;   // v3 #1472
/** The second pass (#7701 arm B, `--correct=deu`): the #7558 correction of the first read, its own ocr.pipeline stamp. */
export const FIRST_READ_CORRECT_LANE = 'agy-first-read-correct-7701';
export const FIRST_READ_REASON = '#7701 first-read lane';
export const FIRST_READ_CORRECT_REASON = '#7701 first-read lane correction';
/**
 * #8181: a book the pipeline marked `complete` on its 25-page sample before the #4719 guard. Nothing revisits those, and
 * without a hold this lane skips them as "the pipeline owns it". Holding one here is how a wave reaches this lane.
 */
// Defined in scripts/lib/hold-reasons.mjs (v3#461: the priority queue reads it without importing this lane's writers).
export { PREVIEW_STUB_FIRST_READ_HOLD } from '../lib/hold-reasons.mjs';
/** The holds that mean "published as scans, OCR not read yet" (the brief's four, less the wave-b hold, plus the stubs above). */
export { FIRST_READ_HOLDS } from '../lib/hold-reasons.mjs';
/** The routed models that mean a print route: flash-lite (Latin-script print) and Flash (print in the flash families). */
export const PRINT_ROUTE_MODELS = Object.freeze([OCR_MODEL_LITE, OCR_MODEL_FLASH, OCR_MODEL_AGY]);
/** Languages read 4 pages a call (#7522 held quality on German and Latin print; French by the #7701 cheap-routes cell test,
 * 2026-10-29: read@4 24/24 written, 0 wrong text, against read@1's 20/21, 1 wrong text); every other language reads 1. */
export const FIRST_READ_PER_CALL_LANGUAGES = Object.freeze(['lat', 'deu', 'fra']);
/** Languages read MORE pages a call than --per-call, when --per-call > 1 (so --per-call=1 still reads one). Empty since
 * 2026-12-01 (v3 #1462): German ran 8 a call from 2026-11-01 (#6740) under a router waiver whose stop rule was "back to 4
 * if the lane's acceptance k/n falls below live's". At 8 it stood 18/22 against @4's 63/68, and the second waiver lapsed
 * 11-30, so German is back to 4 a call like Latin and French. Latin stays 4 (8 reads long s as f). To raise a language
 * again, the router table's cell must name that route, or carry a dated waiver. */
export const FIRST_READ_PER_CALL_BY_LANGUAGE = Object.freeze({});
/** Pages a call for a first read in `lang` under `--per-call=perCall`. */
export function firstReadPerCall(lang, perCall) {
  if (!(perCall > 1) || !FIRST_READ_PER_CALL_LANGUAGES.includes(lang)) return 1;
  return Math.max(perCall, FIRST_READ_PER_CALL_BY_LANGUAGE[lang] ?? perCall);
}
/** The languages read first after books with no OCR (the order before French moved to 4 a call). */
const FIRST_READ_FIRST_LANGUAGES = Object.freeze(['lat', 'deu']);
/** Libraries whose held, unread books here are manuscripts and archival hands (census 2026-10-29: Vat.sir., Morgan, Museums of India).
 * Heidelberg was removed (#1407): digi.ub.uni-heidelberg.de hosts both manuscripts (Palatinus, Salem, Heid. Hs.,
 * Universitätsarchiv, partner Hs. collections) and ~4,400 digitized early prints; heidelbergManuscriptReason separates them. */
export const MANUSCRIPT_PROVIDERS = Object.freeze(['vatican', 'morgan', 'museumsofindia']);
// `BSB Clm 27788` / `Cgm`: Munich shelfmarks (Codices latini / germanici monacenses) are manuscripts; seven Clm lecture
// notes catalogued Greek reached the Greek print first-read set (#1026). `Heid. Hs.` / `Hs. 5664` / `Urkunde` /
// `Universitätsarchiv Heidelberg` cover Heidelberg's German manuscript & archival charter shelfmarks (#1407).
const MANUSCRIPT_TITLE = /\bC[lg]m\s?\d|\bmanuscripts?\b|\bMS\.?\s?[A-Z]*\s?\d|\bcodex\b|\bmss?\b|\bcod\.\s|handschrift|\bVat\.\s?[a-z]+\.\s?\d|\bHeid\.\s*Hs\.|\bHs\.?\s*(?:[IVXLCDM]+\s*)?\d|\bUrkunde\b|Universitätsarchiv\s+Heidelberg/i;
// Heidelberg diglit slugs for manuscript & archival collections (Palatinus, Salem, Heid. Hs., Lehmann, Barth,
// Universitätsarchiv, music seminar, partner libraries' Hs. collections, Lorsch codices; #1407).
const HEIDELBERG_MANUSCRIPT_SLUG = /^(?:cpg|cpl|cpgraec|cod|sal(?:vii|viii|ix|x|xi|xii|xiii|xiv)(?:[_\d]|$)|heidhs|heidurk|lehm|barth|uah|d-hems|bav_pal|mzstb_hs|gnm_hs|gnm_merkel_hs|gnm_hk|de-2498-hs|bodleian|bl_or|slub_|mergentheim_)|(?:^|_)hs(?:_|\d)/i;
const HEIDELBERG_CENTURY_DATE = /\b\d{1,2}\.\s*Jh\.|\b\d{1,2}(?:st|nd|rd|th)\s+cent/i;

function heidelbergManuscriptReason(book) {
  const url = String(book?.image_source?.iiif_manifest || book?.image_source?.source_url || book?.image_source?.identifier || '');
  if (/archivum-laureshamense/i.test(url)) return 'manuscript library (heidelberg: archivum-laureshamense)';
  const slug = (/diglit\/(?:iiif\/)?([^/]+)/i.exec(url)?.[1] || String(book?.image_source?.identifier || '')).toLowerCase();
  if (slug && HEIDELBERG_MANUSCRIPT_SLUG.test(slug)) return `manuscript shelfmark (heidelberg: ${slug})`;
  const pub = String(book?.published || '');
  if (HEIDELBERG_CENTURY_DATE.test(pub)) return `manuscript date (heidelberg: ${pub})`;
  return null;
}

/** The book's first language code, ISO 639-3 (`Latin` and `la` alike → 'lat'), or null. */
export const firstReadLanguage = (book) => toLanguageCodes(book?.language).codes[0] ?? null;

/** Why this book may be handwritten (a sentence), or null. Book-level only; the reader's <script> tag decides per page. */
export function manuscriptReason(book) {
  const provider = String(book?.image_source?.provider || '').toLowerCase();
  if (MANUSCRIPT_PROVIDERS.includes(provider)) return `manuscript library (${provider})`;
  if (MANUSCRIPT_TITLE.test(String(book?.title || ''))) return 'manuscript by title';
  if (provider === 'heidelberg') {
    const heid = heidelbergManuscriptReason(book);
    if (heid) return heid;
  }
  const year = /\b(\d{4})\b/.exec(String(book?.published || ''))?.[1];
  if (year && +year < 1450) return `published ${year}: before print`;
  return null;
}

/**
 * Greek print the first-read and finish lanes may read (#1026): published 1450 or later (print era; undated books
 * still stay out because they cannot be placed). On 2026-12-03 Derek adopted Option A (2026-12-03-greek-print-hydrogen-1026.md):
 * Gemini 4 Hydrogen low (1 page/call) + scripts/batch/greek-diplomatic-instruction.txt cuts pre-1600 Greek corrected CER
 * in half (1.91% vs 4.36% median, excess upper 0.0094, 0 invented lines) and clears 1600on (2.03%, excess upper 0.0040),
 * opening greek-print-pre1600/print (1.16M HOLD pages) alongside greek-print-1600on/print.
 */
export const GREEK_FIRST_READ_FROM_YEAR = 1450;
export const GREEK_DIPLOMATIC_INSTRUCTION = path.join(HERE, 'greek-diplomatic-instruction.txt');
export function greekInstructionArgs(book) {
  return firstReadLanguage(book) === 'grc' ? [`--instruction-file=${GREEK_DIPLOMATIC_INSTRUCTION}`] : [];
}
export function greekPeriodReason(book) {
  if (firstReadLanguage(book) !== 'grc') return null;
  const year = /\b(\d{4})\b/.exec(String(book?.published || ''))?.[1];
  if (!year) return 'Greek with no year: no CER cell (#1026)';
  if (+year < GREEK_FIRST_READ_FROM_YEAR) return `Greek before ${GREEK_FIRST_READ_FROM_YEAR}: before print (#1026)`;
  return null;
}

/**
 * Why the first-read lane does not read this book (a short key for `count`), or null. `languages`: codes the run reads
 * (null = every language). Book-level: the page-level spread check (spreadReason) runs on the unread pages.
 */
export function firstReadSkip(book, { languages = null } = {}) {
  const pa = book?.pipeline_auto ?? {};
  if (!book?.visible || !(book.pages_count > 0)) return 'not visible';
  if (pa.status !== HOLD_STATUS || !pa.hold) return 'not held: the pipeline owns it';
  if (pa.held === true) return 'pipeline_auto.held';
  if (!FIRST_READ_HOLDS.includes(pa.hold.reason)) return `other hold (${pa.hold.reason})`;
  if (isUnsplitSpread(book)) return 'unsplit spread (needs_splitting)';
  if (manuscriptReason(book)) return 'manuscript';
  const { model } = ocrLaneForBook(book);
  if (!PRINT_ROUTE_MODELS.includes(model)) return `route ${model}: not a print route`;
  if (languages && !languages.includes(firstReadLanguage(book))) return 'language not in --languages';
  const greek = greekPeriodReason(book);
  if (greek) return greek;
  return null;
}

/** Books with no OCR first, then Latin and German, then processing_priority, then the fewest pages read, then id. */
export const byFirstReadOrder = (a, b) => ((a.pages_ocr ?? 0) > 0) - ((b.pages_ocr ?? 0) > 0)
  || !FIRST_READ_FIRST_LANGUAGES.includes(firstReadLanguage(a)) - !FIRST_READ_FIRST_LANGUAGES.includes(firstReadLanguage(b))
  || (b.processing_priority ?? 0) - (a.processing_priority ?? 0)
  || (a.pages_ocr ?? 0) - (b.pages_ocr ?? 0)
  || String(a.id).localeCompare(String(b.id));

/** The Mongo selector the run reads from: firstReadSkip's book-level rules that a query can carry. */
export const FIRST_READ_BOOKS = Object.freeze({
  visible: true, pages_count: { $gt: 0 }, 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': { $in: FIRST_READ_HOLDS },
  'pipeline_auto.held': { $ne: true }, ...NOT_UNSPLIT_SPREAD, $expr: { $lt: [{ $ifNull: ['$pages_ocr', 0] }, '$pages_count'] },
});
/**
 * FINISH COHORT (#8482): `run --cohort=finish` is the first read above on the books closest to done: visible, not an
 * English original, >= FINISH_MIN_SHARE of their translatable pages translated and not complete (isFinishBook), idle
 * and unheld, held for the CLI translation lane, or held "published as scans" (FIRST_READ_HOLDS, below), never
 * pipeline_auto.held, with unread pages. finishReadSkip's book rules are firstReadSkip's with the hold rule widened.
 * Order: the priority queue's ranks (v3#461), else byFinishFirst. Same reader, writer (--first-read-only --print-only),
 * lane stamp and guards; its own --out (ledger), the claims of every first-read cohort on the box (firstReadClaimsDir).
 * Nothing here changes a hold; the CLI translation lane (cli-translate-lane.mjs finish, and --frame=first-read for the
 * held books) translates what this writes.
 *
 * HELD FINISH BOOKS (#378). The priority queue puts a book held under FIRST_READ_HOLDS in tier 1 when it is 80%+ in
 * English (those holds are served by the lanes: priority-queue.mjs blockingHold), but this selector took only unheld
 * books, and the visible-unread cohort that reads held books runs Latin only. Measured 2026-12-02: 6,550 unread pages
 * in 1,762 tier-1 books (German 4,201, Latin 1,640, French 709) were read by no lane. They are read here now, under
 * the same rules as the visible-unread cohort (firstReadSkip), and the hold stays.
 */
export const FINISH_READ_COHORT = 'finish';
/**
 * The claims folder of every first-read cohort on a box: the lane folders' parent (/root/jobs/cli-ocr-first and
 * /root/jobs/cli-ocr-finish on gex45 share /root/jobs/cli-ocr-first-read-claims). Each cohort kept its own folder
 * beside its ledger, which was enough while their books never met; since the finish cohort reads held finish books
 * too (#378), the Latin ones are also in the visible-unread frame, in the same queue order, so both would claim and
 * read the same book at once (the writer's --first-read-only keeps the second read out, after its quota is spent).
 */
export const firstReadClaimsDir = (ledger) => path.join(path.dirname(path.dirname(path.resolve(ledger))), 'cli-ocr-first-read-claims');
export const FINISH_READ_BOOKS = Object.freeze({
  visible: true, pages_count: { $gt: 0 }, 'translation_state.english_original': { $ne: true },
  'translation_state.rung': { $in: ['transcribing', 'translating', 'readable'] }, 'pipeline_auto.held': { $ne: true }, ...NOT_UNSPLIT_SPREAD,
  $expr: { $lt: [{ $ifNull: ['$pages_ocr', 0] }, '$pages_count'] },
  $or: [
    { 'pipeline_auto.status': { $in: IDLE_STATUSES }, 'pipeline_auto.hold': { $exists: false } },
    { 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': { $in: [CLI_TRANSLATE_HOLD.reason, ...FIRST_READ_HOLDS] } },
  ],
});
/** Pure twin of FINISH_READ_BOOKS' hold clause: null when the finish cohort may read the book, else why not. */
export function finishReadHoldReason(book) {
  const pa = book?.pipeline_auto ?? {};
  if (pa.status === HOLD_STATUS) {
    const r = pa.hold?.reason;
    return r === CLI_TRANSLATE_HOLD.reason || FIRST_READ_HOLDS.includes(r) ? null : `other hold (${r ?? 'no reason'})`;
  }
  if (pa.hold) return `hold marker on a ${pa.status ?? 'statusless'} book`;
  return IDLE_STATUSES.includes(pa.status) ? null : `pipeline status ${pa.status ?? 'none'}`;
}
/** Why the finish cohort does not read this book, or null (firstReadSkip with the hold rule above). */
export function finishReadSkip(book, { languages = null } = {}) {
  if (!book?.visible || !(book.pages_count > 0)) return 'not visible';
  if (book.pipeline_auto?.held === true) return 'pipeline_auto.held';
  const hold = finishReadHoldReason(book);
  if (hold) return hold;
  if (!isFinishBook(book)) return `under ${100 * FINISH_MIN_SHARE}% translated, or complete`;
  if (isUnsplitSpread(book)) return 'unsplit spread (needs_splitting)';
  if (manuscriptReason(book)) return 'manuscript';
  const { model } = ocrLaneForBook(book);
  if (!PRINT_ROUTE_MODELS.includes(model)) return `route ${model}: not a print route`;
  if (languages && !languages.includes(firstReadLanguage(book))) return 'language not in --languages';
  const greek = greekPeriodReason(book);
  if (greek) return greek;
  return null;
}
/**
 * The books a `run --cohort` run reads, in order: the cohort's rows minus --book, the books ledgered as skipped, the
 * cohort's skip rules and, with --shard=K/N, every book outside shard K (#70: a run on another box takes the other
 * shard, so no book is in two boxes' queues; claims and ledgers are one box's).
 */
export function firstReadFrame(rows, { finish = false, languages = null, only = null, skippedBooks = new Set(), shard = null } = {}) {
  return rows
    .filter((b) => (!only || only.has(b.id)) && !skippedBooks.has(b.id) && (!shard || bookShard(b.id, shard.n) === shard.k)
      && !(finish ? finishReadSkip : firstReadSkip)(b, { languages }))
    .sort(finish ? byFinishFirst : byFirstReadOrder);
}
const FIRST_READ_PROJECTION = { id: 1, title: 1, language: 1, published: 1, visible: 1, pages_count: 1, pages_ocr: 1, processing_priority: 1, image_source: 1, needs_splitting: 1, split_completed: 1, translation_state: 1, 'pipeline_auto.status': 1, 'pipeline_auto.hold': 1, 'pipeline_auto.held': 1, 'pipeline_auto.split_checked': 1, 'archive_metadata.jp2_offset_repaired': 1, 'archive_metadata.jp2_offset_post_verdict': 1 };

/** The quota flags every agy lane here shares (QUOTA FLOOR and POOL in the header), validated; exits 2 on a bad one. */
function quotaFlags(arg) {
  const FLOOR5H = Number(arg('floor-5h') ?? 0.25), WEEKLY_END = Number(arg('weekly-end') ?? 0);
  if (!(WEEKLY_END >= 0 && WEEKLY_END < 1)) { console.error('--weekly-end must be in [0, 1)'); process.exit(2); }
  const PACE_OFF_UNTIL = arg('pace-off-until') ? Date.parse(arg('pace-off-until')) : null;
  if (PACE_OFF_UNTIL !== null && !Number.isFinite(PACE_OFF_UNTIL)) { console.error('--pace-off-until must be an ISO time'); process.exit(2); }
  return { floor5h: FLOOR5H, weeklyEnd: WEEKLY_END, paceOffUntil: PACE_OFF_UNTIL };
}

async function firstReadMain(mode, arg) {
  const APPLY = process.argv.includes('--apply');
  const OUT = arg('out') && path.resolve(arg('out'));
  if (mode === 'run' && !OUT) { console.error('run needs --out=DIR'); process.exit(2); }
  const LEDGER = arg('ledger') || (OUT ? path.join(path.dirname(OUT), 'first-read-ledger.jsonl') : null);
  const BOOKS_SKIPPED = LEDGER ? path.join(path.dirname(LEDGER), 'first-read-books-skipped.jsonl') : null;
  const LANGS = arg('languages') ? arg('languages').split(',').map((l) => toLanguageCodes(l).codes[0] ?? l) : null;
  // --correct=deu[,…]: the languages whose first reads get the second pass (the router picks it per cell, #7701 arm B)
  const CORRECT_LANGS = arg('correct') ? arg('correct').split(',').map((l) => toLanguageCodes(l).codes[0] ?? l) : [];
  if (mode === 'run') await routeCheck(servedByFirstRead({ languages: LANGS, correct: CORRECT_LANGS, perCall: Number(arg('per-call') || 1), perCallLanguages: FIRST_READ_PER_CALL_LANGUAGES, perCallByLanguage: FIRST_READ_PER_CALL_BY_LANGUAGE }), arg);
  const ONLY = arg('book') ? new Set(arg('book').split(',')) : null;
  const COHORT = arg('cohort'), FINISH = COHORT === FINISH_READ_COHORT;
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  const ledger = new Set(), tailState = { offset: 0 };
  ledgerTail(LEDGER, ledger, tailState);
  const skippedBooks = readLedger(BOOKS_SKIPPED);   // rows carry page_id = the book id
  const unreadPages = (b) => db.collection('pages').find({ book_id: b.id, ...UNREAD }, { projection: { id: 1, page_number: 1, crop: 1, cropped_photo: 1, split_from_spread: 1 } }).sort({ page_number: 1 }).toArray();

  if (mode === 'count' && FINISH) {
    // The finish cohort, by the reason a book is left out (book rules only; pages estimated from the counters).
    const t = {};
    for (const b of (await db.collection('books').find(FINISH_READ_BOOKS, { projection: FIRST_READ_PROJECTION }).toArray()).filter((x) => !ONLY || ONLY.has(x.id))) {
      const k = finishReadSkip(b, { languages: LANGS }) ?? (skippedBooks.has(b.id) ? 'skipped: reader tagged it handwritten' : 'read');
      t[k] ??= { books: 0, pages_est: 0 };
      t[k].books++; t[k].pages_est += Math.max(0, b.pages_count - (b.pages_ocr ?? 0));
    }
    console.log(`finish cohort (${FIRST_READ_LANE}, #8482)${LANGS ? `; --languages=${LANGS.join(',')}` : ''}; ${ledger.size} page(s) ledgered`);
    for (const [k, v] of Object.entries(t).sort((a, b) => b[1].pages_est - a[1].pages_est)) console.log(`  ${k.padEnd(60)} ${String(v.books).padStart(6)} books ${String(v.pages_est).padStart(8)} pages`);
    await client.close(); return;
  }
  if (mode === 'count') {
    // Every visible book with unread pages that is held or has no OCR at all, by the reason the lane skips it; pages
    // are estimated from the counters (pages_count - pages_ocr), so the count is a few queries, not one per book.
    const books = (await db.collection('books').find(
      { visible: true, pages_count: { $gt: 0 }, $expr: { $lt: [{ $ifNull: ['$pages_ocr', 0] }, '$pages_count'] }, $or: [{ 'pipeline_auto.status': HOLD_STATUS }, { pages_ocr: { $in: [0, null] } }] },
      { projection: FIRST_READ_PROJECTION },
    ).toArray()).filter((b) => !ONLY || ONLY.has(b.id));
    const why = new Map(books.map((b) => [b.id, firstReadSkip(b, { languages: LANGS }) ?? (skippedBooks.has(b.id) ? 'skipped: reader tagged it handwritten' : null)]));
    // The page-level spread check (spreadReason) for the books still in: a book is in only if Phase 1.25 checked it
    // or some page carries crop data.
    const unchecked = books.filter((b) => !why.get(b.id) && !b.pipeline_auto?.split_checked).map((b) => b.id);
    const cropped = new Set();
    for (let i = 0; i < unchecked.length; i += 300) {
      for (const id of await db.collection('pages').distinct('book_id', { book_id: { $in: unchecked.slice(i, i + 300) }, $or: [{ crop: { $exists: true, $ne: null } }, { cropped_photo: { $exists: true, $nin: [null, ''] } }, { split_from_spread: { $exists: true } }] })) cropped.add(id);
    }
    for (const id of unchecked) if (!cropped.has(id)) why.set(id, 'possible unsplit spreads (not split_checked, no crop data, #523)');
    const t = {};
    for (const b of books) {
      const k = why.get(b.id) ? `skip: ${why.get(b.id)}` : `read: ${b.pages_ocr ? 'partly read' : 'no OCR'}`;
      const lang = firstReadLanguage(b) ?? String(b.language ?? '?');
      t[k] ??= { books: 0, pages_est: 0, by_language: {} };
      const u = Math.max(0, b.pages_count - (b.pages_ocr ?? 0));
      t[k].books++; t[k].pages_est += u;
      (t[k].by_language[lang] ??= { books: 0, pages_est: 0 }); t[k].by_language[lang].books++; t[k].by_language[lang].pages_est += u;
    }
    console.log(`first-read cohort (${FIRST_READ_LANE}): ${books.length} visible books with unread pages, held or with no OCR${LANGS ? `; --languages=${LANGS.join(',')}` : ''}; ${ledger.size} page(s) ledgered`);
    for (const [k, v] of Object.entries(t).sort((a, b) => b[1].pages_est - a[1].pages_est)) {
      const top = Object.entries(v.by_language).sort((a, b) => b[1].pages_est - a[1].pages_est).slice(0, 8).map(([l, x]) => `${l} ${x.books}/${x.pages_est}`).join(', ');
      console.log(`  ${k.padEnd(72)} ${String(v.books).padStart(6)} books ${String(v.pages_est).padStart(9)} pages  [${top}]`);
    }
    await client.close(); return;
  }

  let SHARD;
  try { SHARD = parseShard(arg('shard')); } catch (e) { console.error(e.message); await client.close(); process.exit(2); }
  const books = firstReadFrame(await db.collection('books').find(FINISH ? FINISH_READ_BOOKS : FIRST_READ_BOOKS, { projection: FIRST_READ_PROJECTION }).toArray(),
    { finish: FINISH, languages: LANGS, only: ONLY, skippedBooks, shard: SHARD });
  {
    // Both cohorts take books in the priority queue's order (v3#461; the first-read cohort since #1054, whose 4,934
    // held preview stubs sat behind ~3.8M no-OCR Latin pages in byFirstReadOrder). Without a fresh ranks document each
    // keeps its own order (byFinishFirst / byFirstReadOrder, already applied by firstReadFrame), and the log says which.
    const q = queueRankOrder(await readQueueRanks(db), FINISH ? byFinishFirst : byFirstReadOrder);
    if (q.order) books.sort(q.order);
    console.log(`${q.note}${q.order ? `; ${books.filter((b) => q.rank.has(b.id)).length} of ${books.length} books ranked` : ''}`);
  }
  const MAX = Number(arg('max-pages') || 400), MAX_BOOKS = Number(arg('max-books') || Infinity), CHUNK = Number(arg('book-chunk') || 40);
  const QF = quotaFlags(arg);
  const int = (name, dflt, hi) => { const v = Number(arg(name) || dflt); if (!(Number.isInteger(v) && v >= 1 && v <= hi)) { console.error(`--${name} must be 1 to ${hi}`); process.exit(2); } return v; };
  const PER_CALL = int('per-call', 1, 4), CONCURRENCY = int('concurrency', 1, 8);
  const want = parseAgyHome(arg('agy-home'));
  let HOME = want.home ?? null;
  if (want.auto) {
    const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
    const pick = choosePool(readPools(), (r) => { const q = quotaFloor(toBuckets(r), QF); return { open: q.ok, why: q.why }; });
    if (!pick) { console.log('run: no pool has its floor open; nothing read'); await client.close(); return; }
    HOME = pick.home;
  } else if (HOME && !fs.existsSync(HOME)) { console.error(`--agy-home: ${HOME} does not exist`); await client.close(); process.exit(2); }
  const POOL = poolName({ home: HOME });
  const CHILD_ENV = agyEnv(HOME, process.env, { AGY_JOB: 'cli-ocr-first-read-7701' });
  const CLAIMS_DIR = firstReadClaimsDir(LEDGER);
  const ME = { pid: process.pid, pool: POOL, lane: FIRST_READ_LANE };
  const held = new Set();
  process.on('exit', () => { for (const id of held) releaseBookClaim(CLAIMS_DIR, id); });
  const DEADLINE = arg('deadline-min') ? Date.now() + Number(arg('deadline-min')) * 60_000 : Infinity;
  const job = `cli-ocr-first-read-${new Date().toISOString().slice(0, 10)}`;
  fs.mkdirSync(OUT, { recursive: true });
  // The second pass's template: the #5924 one-page template the correction lane sends, built once per day folder.
  const TPL = path.join(OUT, 'fc-correct-prompt.txt');
  if (CORRECT_LANGS.length && !fs.existsSync(TPL)) {
    const r = spawnSync(process.execPath, [path.join(HERE, '../eval/flash-reread-5924/fc-prompt.mjs'), TPL], { stdio: 'inherit', env: process.env });
    if (r.status !== 0) { console.error('fc-prompt.mjs refused: the correction template could not be built; nothing read'); await client.close(); process.exit(1); }
  }
  console.log(`run --cohort=${COHORT}: pool ${POOL}; ${books.length} books in frame${LANGS ? ` (${LANGS.join(',')})` : ''}${SHARD ? ` (shard ${SHARD.k}/${SHARD.n})` : ''}, up to ${MAX} pages${Number.isFinite(MAX_BOOKS) ? ` in ${MAX_BOOKS} books` : ''}, ${CONCURRENCY} book(s) at a time, ${CHUNK} pages a chunk, ${FIRST_READ_PER_CALL_LANGUAGES.map((l) => `${l} ${firstReadPerCall(l, PER_CALL)}`).join(', ')} a call${Number.isFinite(DEADLINE) ? `, no new chunk after ${new Date(DEADLINE).toISOString()}` : ''}`);
  let budget = MAX, stop = null, bi = 0, booksTaken = 0;
  const tally = { written: 0, handwritten: 0, has_ocr_now: 0, failed: 0, not_read: 0, other: 0, books: 0, books_skipped_handwritten: 0, spread_wait: 0, corrected: 0, correct_unchanged: 0, correct_other: 0, image_set_refused: 0, image_set_wait: 0, image_set_later: 0, released: 0 };
  const rungs = rungTracker(db);

  // IMAGE-SET GATE, LANE SIDE (v3#466; scripts/lib/image-set-gate.mjs). The reader refuses a book whose stored images sit
  // off their page rows, but only after this lane has charged the pages to the run and, on an empty read, ledgered
  // them. So the lane asks first. Verdicts are kept in DIR/../first-read-image-sets.jsonl (one row a check, the last
  // row a book decides): a refused book is not drawn again for IMAGE_SET_RECHECK_DAYS or until it is repaired, and a
  // run samples at most --gate-checks unchecked books, so the source is not asked for every book of the frame at once.
  const LANE_DIR = path.dirname(LEDGER);
  const IMAGE_SETS = path.join(LANE_DIR, 'first-read-image-sets.jsonl');
  const GATE_CHECKS = Number(arg('gate-checks') ?? 40);
  const imageSets = new Map();
  const releasePage = (r, why) => {
    fs.appendFileSync(LEDGER, JSON.stringify({ page_id: r.page_id, book_id: r.book_id, page_number: r.page_number ?? null, outcome: 'released', why, pool: POOL, at: new Date().toISOString() }) + '\n');
    ledger.delete(r.page_id); tally.released++;
  };
  const noteImageSet = (bookId, v, { write = APPLY } = {}) => {   // a dry run keeps what it learns to itself
    if (!isSettledVerdict(v?.verdict) && v?.verdict !== 'unknown') return null;
    const row = { book_id: bookId, verdict: v.verdict, writers: v.writers ?? null, at: v.checked_at ?? v.at ?? new Date().toISOString() };
    imageSets.set(bookId, row);
    if (write) fs.appendFileSync(IMAGE_SETS, JSON.stringify(row) + '\n');
    return row;
  };
  // Once, by an --apply run that finds no verdict file: take the verdicts the reader left in the day folders, and
  // release the pages this lane wrote off for the books it refused (41,871 between 2026-11-17 and 11-18). The verdict
  // file is written last, so a run that dies part-way is done again by the next one; a page already released is not
  // owed a second row (gateWriteOffs reads each page's last row), and two runs seeding at once only repeat rows.
  if (APPLY && !fs.existsSync(IMAGE_SETS)) {
    const days = fs.readdirSync(LANE_DIR).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-IMAGE_SET_RECHECK_DAYS);
    for (const d of days) for (const id of fs.readdirSync(path.join(LANE_DIR, d))) {
      let v = null;
      try { v = JSON.parse(fs.readFileSync(path.join(LANE_DIR, d, id, 'image-set.json'), 'utf8'))[id]; } catch { /* no verdict kept for this book that day */ }
      if (v) noteImageSet(id, v, { write: false });
    }
    const refused = new Set([...imageSets.values()].filter((r) => imageSetReadRefusal(r)).map((r) => r.book_id));
    const owed = fs.existsSync(LEDGER) ? gateWriteOffs(fs.readFileSync(LEDGER, 'utf8'), refused) : [];
    for (const r of owed) releasePage(r, 'image-set gate (v3#466): the book was refused, so the page was never tried');
    // Appended, never truncated: another run may have seeded and added its own checks in the meantime.
    fs.appendFileSync(IMAGE_SETS, [...imageSets.values()].map((r) => JSON.stringify(r) + '\n').join(''));
    console.log(`image-set verdicts taken from ${days.length} day folder(s): ${imageSets.size} book(s), ${refused.size} refused; ${owed.length} ledgered page(s) released`);
  } else if (fs.existsSync(IMAGE_SETS)) {
    for (const l of fs.readFileSync(IMAGE_SETS, 'utf8').split('\n').filter(Boolean)) { try { const r = JSON.parse(l); imageSets.set(r.book_id, r); } catch { /* a line still being written */ } }
  }
  const shiftProne = new Set();
  const unrepaired = books.filter((b) => !imageSetRepaired(b)).map((b) => b.id);
  for (let i = 0; i < unrepaired.length; i += 1000) for (const id of await db.collection('pages').distinct('book_id', shiftPronePageMatch(unrepaired.slice(i, i + 1000)))) shiftProne.add(id);
  // A source whose stop is latched (e-rara after two 403/429 in a row, scripts/lib/erara-fetch.mjs, v3#466): its books
  // that need a check wait (`later`) instead of being checked or read unchecked. Asked once here; a stop that latches
  // part-way through the run comes back from the check itself as a `stopped` verdict and is handled the same way.
  const stopped = stoppedWriters();
  const sourceStopped = new Set();
  if (stopped.length) {
    for (let i = 0; i < unrepaired.length; i += 1000) for (const id of await db.collection('pages').distinct('book_id', shiftPronePageMatch(unrepaired.slice(i, i + 1000), stopped))) sourceStopped.add(id);
    console.log(`image-set gate: the source stop is latched for ${stopped.join(', ')}: ${sourceStopped.size} book(s) in frame wait for a run after it lifts`);
  }
  let gateChecks = 0;
  /** The gate's verdict for a book, kept in the file the reader reads (DIR/<book>/image-set.json), so it is fetched once a day. */
  const laneImageSet = async (b) => {
    const f = path.join(OUT, b.id, 'image-set.json');
    let kept = {};
    try { kept = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* not checked today */ }
    const v = await bookImageSet(db, b.id, kept);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(kept));
    return v;
  };
  const refuseBook = (b, v, tag = '') => {
    noteImageSet(b.id, v);
    tally.image_set_refused++;
    console.log(`${tag}${b.id} ${String(b.title || '').slice(0, 40)} not drawn: ${imageSetReadRefusal(v)} (${JSON.stringify(v.writers)}); no page charged or ledgered`);
  };
  console.log(`image-set gate: ${shiftProne.size} of ${books.length} books in frame need a check; ${[...shiftProne].filter((id) => imageSetLaneStep({ shiftProne: true, known: imageSets.get(id) }) === 'wait').length} wait on a refusal, up to ${GATE_CHECKS} new check(s) this run`);

  const nextChunk = async () => {
    while (bi < books.length) {
      if (booksTaken >= MAX_BOOKS) return null;
      const b = books[bi++];
      // A book the reader refused is the gate's business even when the three-row sample did not name it.
      const step = imageSetLaneStep({ shiftProne: shiftProne.has(b.id) || !!imageSetReadRefusal(imageSets.get(b.id)), book: b, known: imageSets.get(b.id), checksLeft: GATE_CHECKS - gateChecks, stopped: sourceStopped.has(b.id) });
      if (step === 'wait') { tally.image_set_wait++; continue; }
      if (step === 'later') { tally.image_set_later++; continue; }
      if (!claimBook(CLAIMS_DIR, b.id, ME)) continue;  // another live run is on this book
      held.add(b.id);
      if (step === 'check') {
        gateChecks++;   // before the await, so two workers never both take the last check
        const v = await laneImageSet(b);
        if (imageSetReadRefusal(v)) { refuseBook(b, v); releaseBookClaim(CLAIMS_DIR, b.id); held.delete(b.id); continue; }
        if (imageSetWaitReason(v)) {   // the stop latched since the run began: the book waits, its check is not counted
          gateChecks--; sourceStopped.add(b.id); tally.image_set_later++;
          console.log(`${b.id} not drawn: ${imageSetWaitReason(v)}`);
          releaseBookClaim(CLAIMS_DIR, b.id); held.delete(b.id); continue;
        }
        noteImageSet(b.id, v);
      }
      ledgerTail(LEDGER, ledger, tailState);
      const pages = await unreadPages(b);
      const spread = spreadReason(b, pages);
      const open = pages.filter((p) => !ledger.has(p.id));
      if (open.length && !spread) { booksTaken++; return { book: b, open }; }
      if (spread && open.length) tally.spread_wait++;
      releaseBookClaim(CLAIMS_DIR, b.id); held.delete(b.id);
    }
    return null;
  };
  const worker = async () => {
    while (!stop) {
      if (budget <= 0) { stop ??= 'page budget spent'; break; }
      if (Date.now() >= DEADLINE) { stop ??= 'deadline'; break; }
      const q = quotaFloor(readQuota(HOME), QF);
      if (!q.ok) { stop ??= `quota floor: ${q.why}`; break; }
      const c = await nextChunk();
      if (!c) { stop ??= 'queue empty'; break; }
      const { book } = c;
      const release = () => { releaseBookClaim(CLAIMS_DIR, book.id); held.delete(book.id); };
      if (budget <= 0) { release(); stop ??= 'page budget spent'; break; }
      const take = c.open.slice(0, Math.min(CHUNK, budget));
      budget -= take.length;
      tally.books++;
      const { model: routed } = ocrLaneForBook(book);
      const perCall = perCallFor(book, { perCall: firstReadPerCall(firstReadLanguage(book), PER_CALL) });
      const tag = CONCURRENCY > 1 ? `[${book.id.slice(-6)}] ` : '';
      const dir = path.join(OUT, book.id);
      fs.mkdirSync(dir, { recursive: true });
      const ids = path.join(dir, `page-ids-${Date.now()}.json`);
      fs.writeFileSync(ids, JSON.stringify(take.map((p) => p.id)));
      await rungs.before(book.id);
      console.log(`\n${tag}${book.id} ${String(book.title || '').slice(0, 40)} (${book.language}, ${book.pages_ocr ?? 0}/${book.pages_count} read, ${FINISH ? `${Math.floor(100 * translatedShare(book))}% translated` : `hold ${book.pipeline_auto.hold.reason}`}): ${take.length} of ${c.open.length} pages, ${perCall}/call; pool ${POOL} weekly ${(100 * q.weekly).toFixed(1)}% (line ${(100 * q.line).toFixed(1)}%), 5h ${(100 * q.five_h).toFixed(1)}%`);
      const read = await run([path.join(HERE, 'cli-ocr.mjs'), 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${FIRST_READ_MODEL}`, `--job=${job}`, '--stop-on-quota',
        ...(perCall > 1 ? [`--per-call=${perCall}`] : []), ...greekInstructionArgs(book)], tag, CHILD_ENV);
      if (read === 3) { release(); stop ??= 'quota'; console.log(`${tag}quota reached: stopping; the next run resumes`); break; }
      if (read !== 0) { release(); console.log(`${tag}  reader exited ${read}: chunk skipped this run`); continue; }
      // The reader's own gate refused a book the lane let through (not in the three-row sample, or a kept verdict that
      // no longer holds): nothing was read, so the pages go back to the budget and stay out of the ledger.
      let readerSet = null;
      try { readerSet = JSON.parse(fs.readFileSync(path.join(dir, 'image-set.json'), 'utf8'))[book.id]; } catch { /* the reader kept no verdict */ }
      if (imageSetReadRefusal(readerSet) || imageSetWaitReason(readerSet)) {
        budget += take.length; tally.books--; booksTaken--;   // the book cost nothing: not the page budget, not a --max-books place
        if (stop === 'page budget spent') stop = null;       // another worker stopped on the pages this one just gave back
        if (imageSetWaitReason(readerSet)) {   // the reader could not check it (source stop latched): unread, unledgered, later
          sourceStopped.add(book.id); tally.image_set_later++;
          console.log(`${tag}  not read: ${imageSetWaitReason(readerSet)}`);
          release(); continue;
        }
        // A book repaired since the reader kept that verdict today: drop the kept verdict, so the next run samples the
        // new images. Without this the reader answers from its day file until midnight.
        if (imageSetRepaired(book)) { fs.rmSync(path.join(dir, 'image-set.json'), { force: true }); console.log(`${tag}  the reader refused from a verdict kept before the repair: verdict dropped, read on the next run`); }
        else refuseBook(book, readerSet, tag);
        release(); continue;
      }
      // PRODUCTION PAIRS (v3 #1381, scripts/lib/production-pairs.mjs; off unless production-pairs.json enables it): the
      // chunk's seeded paired pages are read again by the cell's admitted challenger, kept and never applied here, and
      // the live apply below stamps the same pages (engine.run.experiment). Any failure leaves the chunk as it was.
      // The pairs are drawn from c.open, the book's unread pages this lane will read, never the whole book: pages that
      // already had text were drawn and read by neither arm, so no pair got its live stamp (#1381, 2026-12-01).
      const servedList = servedByFirstRead({ languages: [firstReadLanguage(book)], correct: CORRECT_LANGS, perCall: PER_CALL, perCallLanguages: FIRST_READ_PER_CALL_LANGUAGES, perCallByLanguage: FIRST_READ_PER_CALL_BY_LANGUAGE });
      const bookYear = Number(/\b(\d{4})\b/.exec(String(book?.published || ''))?.[1] ?? NaN);
      const served = (firstReadLanguage(book) === 'grc' && bookYear < 1600
        ? servedList.find((s) => s.cell.startsWith('greek-print-pre1600'))
        : servedList[0]) ?? servedList[0];
      const pair = await pairChunk({ db, fn: 'ocr', book, ctx: { cell: served?.cell, live: served?.route }, chunkIds: take.map((p) => p.id), root: path.resolve(HERE, '../..'), dir, job, apply: APPLY, env: CHILD_ENV, spawn: (argv, env) => run(argv, tag, env), log: (m) => console.log(`${tag}${m}`), pagesOf: async () => c.open });
      const reason = `${FIRST_READ_REASON}: ${FINISH ? `finish cohort (#8482): visible book ${Math.floor(100 * translatedShare(book))}% translated${book.pipeline_auto?.hold?.reason ? `, held ${book.pipeline_auto.hold.reason} (the hold stays, #378)` : ''}` : `visible book held ${book.pipeline_auto.hold.reason} (the hold stays)`}, routed ${routed}, first read by ${FIRST_READ_MODEL} through agy${perCall > 1 ? `, ${perCall} pages a call (#7522)` : ''}`;
      const t0 = Date.now();
      const applied = await run([path.join(HERE, 'cli-ocr.mjs'), 'apply', `--out=${dir}`, `--only=${ids}`, `--reason=${reason}`, `--lane=${FIRST_READ_LANE}`, '--first-read-only', '--print-only', ...(APPLY ? ['--apply'] : [])], tag, pair.env);
      if (!APPLY || applied !== 0) { release(); continue; }
      const summaryFile = fs.readdirSync(dir).filter((f) => /^apply-summary-(?!dry|refused).*\.json$/.test(f)).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).mtimeMs >= t0).sort().pop();
      const sum = summaryFile ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : {};
      const written = new Set(sum.written_page_ids || []);
      await rungs.after(book.id);
      let hand = 0;
      for (const p of take) {
        const why = written.has(p.id) ? 'written' : sum.skipped_pages?.[p.id] ?? 'not_read';
        const k = ledgerOutcome(why, why === 'written' ? 'written' : /--print-only/.test(why) ? 'handwritten' : /has OCR now/.test(why) ? 'has_ocr_now' : /cli exit|empty read|refus|wrapper|not_read/.test(why) ? 'failed' : 'other');
        if (k === 'handwritten') hand++;
        tally[k] = (tally[k] ?? 0) + 1;
        fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, outcome: k, why, run: sum.run ?? null, pool: POOL, at: new Date().toISOString() }) + '\n');
        ledger.add(p.id);
      }
      // A book the reader tags mostly handwritten is not this lane's: its other pages are not read again (the gpu-correct rule).
      if (hand * 2 >= take.length && take.length >= 4) { tally.books_skipped_handwritten++; fs.appendFileSync(BOOKS_SKIPPED, JSON.stringify({ page_id: book.id, why: `reader tagged ${hand}/${take.length} pages not printed`, at: new Date().toISOString() }) + '\n'); console.log(`${tag}  book skipped from now on: ${hand}/${take.length} pages not printed`); }
      // The second pass (--correct): the pages just written, corrected by the correction lane's own read and apply
      // (cli-ocr.mjs --correct-prompt on the stored first read, the image; UNCHANGED, CONTAIN or a > 25% change leaves the
      // first read), stamped FIRST_READ_CORRECT_LANE. A quota stop leaves the first read standing.
      if (CORRECT_LANGS.includes(firstReadLanguage(book)) && written.size) {
        const cdir = path.join(dir, 'correct');
        fs.mkdirSync(cdir, { recursive: true });
        const cids = path.join(cdir, `page-ids-${Date.now()}.json`);
        fs.writeFileSync(cids, JSON.stringify([...written]));
        const cread = await run([path.join(HERE, 'cli-ocr.mjs'), 'read', `--page-ids-file=${cids}`, `--out=${cdir}`, `--model=${FIRST_READ_MODEL}`, `--correct-prompt=${TPL}`, `--lane=${FIRST_READ_CORRECT_LANE}`, `--job=${job}`, '--stop-on-quota'], tag, CHILD_ENV);
        if (cread === 0) {
          const t1 = Date.now();
          const creason = `${FIRST_READ_CORRECT_REASON}: the first read (${FIRST_READ_LANE}) corrected by ${FIRST_READ_MODEL} through agy with the image (the #7558 template; #7701 arm B, the router's pick for ${firstReadLanguage(book)})`;
          // The correction is the live route's second stage: a paired page it rewrites keeps the live arm's stamp (pair.env).
          const capplied = await run([path.join(HERE, 'cli-ocr.mjs'), 'apply', `--out=${cdir}`, `--only=${cids}`, `--reason=${creason}`, ...(APPLY ? ['--apply'] : [])], tag, pair.env);
          const cf = capplied === 0 && APPLY ? fs.readdirSync(cdir).filter((f) => /^apply-summary-(?!dry|refused).*\.json$/.test(f)).map((f) => path.join(cdir, f)).filter((f) => fs.statSync(f).mtimeMs >= t1).sort().pop() : null;
          const cs = cf ? JSON.parse(fs.readFileSync(cf, 'utf8')) : {};
          for (const id of written) { const w = (cs.written_page_ids || []).includes(id) ? 'corrected' : /UNCHANGED/.test(cs.skipped_pages?.[id] ?? '') ? 'correct_unchanged' : 'correct_other'; tally[w]++; }
          for (const cl of cs.contain_claims || []) fs.appendFileSync(path.join(path.dirname(LEDGER), 'first-read-contain-claims.jsonl'), JSON.stringify({ ...cl, at: new Date().toISOString(), lane: FIRST_READ_CORRECT_LANE }) + '\n');
        } else if (cread === 3) { stop ??= 'quota'; console.log(`${tag}quota reached in the second pass: the first reads stand; stopping`); }
        for (const id of written) fs.rmSync(path.join(cdir, `ws-${id}`), { recursive: true, force: true });
      }
      // Ledgered: the page images are not needed again (apply checked the image hash; provenance keeps the prompt). #6223.
      for (const p of take) fs.rmSync(path.join(dir, `ws-${p.id}`), { recursive: true, force: true });
      // A block read (--per-call > 1) keeps its images in one ws-call-<id> folder a call; this run holds the book's claim, so all
      // are this chunk's. Left behind, they took 50 GB of gex45's root in six days (2026-11-04).
      for (const w of fs.readdirSync(dir).filter((f) => f.startsWith('ws-call-'))) fs.rmSync(path.join(dir, w), { recursive: true, force: true });
      release();
      console.log(`${tag}  ${JSON.stringify(tally)}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`\nfirst-read run ended (pool ${POOL}): ${stop ?? 'done'}; ${MAX - budget} page(s) taken; ${JSON.stringify(tally)}`);
  console.log(rungs.summary(`${FIRST_READ_LANE} --cohort=${COHORT}`));
  fs.appendFileSync(path.join(path.dirname(LEDGER), 'first-read-runs.jsonl'), JSON.stringify({ at: new Date().toISOString(), pool: POOL, apply: APPLY, stop: stop ?? 'done', taken: MAX - budget, ...tally }) + '\n');
  await client.close();
}

async function main() {
  const mode = process.argv[2];
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
  // #2182 step 2: the modes that read or correct on agy end here, before any pool or quota read, when
  // infrastructure/engines.json says agy cannot run (exit 0, one line). Counts, plans and the paid corrector go on.
  if (['correct', 'run', 'latin-first'].includes(mode) || (mode === 'armc' && (arg('corrector') || 'agy') === 'agy')) skipIfEngineUnavailable('agy', `cli-ocr-lane ${mode}`);
  if (mode === 'correct' || mode === 'correct-count') return correctMain(mode, arg);
  if (mode === 'gpu-correct' || mode === 'gpu-count') return gpuMain(mode, arg);
  if (/^armc(-(plan|fetch|collect|count|left|import))?$/.test(mode)) return armcMain(mode, arg);
  if ((mode === 'run' || mode === 'count') && arg('cohort')) {
    if (![FIRST_READ_COHORT, FINISH_READ_COHORT].includes(arg('cohort'))) { console.error(`--cohort: ${FIRST_READ_COHORT} or ${FINISH_READ_COHORT}`); process.exit(2); }
    return firstReadMain(mode, arg);
  }
  if (mode === 'latin-first') { await latinFirstMain(arg); return; }
  if (!['count', 'run'].includes(mode)) { console.error('usage: cli-ocr-lane.mjs count | run --out=DIR [--max-pages=120] [--book=ID] [--apply] | count --cohort=visible-unread | run --cohort=visible-unread --out=DIR [--apply] | correct-count | correct --out=DIR [--apply]'); process.exit(2); }
  const APPLY = process.argv.includes('--apply');
  const OUT = arg('out') && path.resolve(arg('out'));
  const LEDGER = arg('ledger') || (OUT ? path.join(path.dirname(OUT), 'cli-ocr-ledger.jsonl') : null);
  if (mode === 'run' && !OUT) { console.error('run needs --out=DIR'); process.exit(2); }
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  const ledger = LEDGER ? readLedger(LEDGER) : new Set();

  const ONLY_BOOK = arg('book');
  const books = (await heldBooks(db)).filter((b) => !ONLY_BOOK || b.id === ONLY_BOOK);
  const plan = [];
  for (const book of books) {
    const lane = ocrLaneForBook(book);
    const pages = await db.collection('pages').find({ book_id: book.id, ...UNREAD }, { projection: { id: 1, page_number: 1, crop: 1, cropped_photo: 1, split_from_spread: 1 } }).sort({ page_number: 1 }).toArray();
    plan.push({ book, lane, cliModel: CLI_MODEL_FOR[lane.model] ?? null, spread: spreadReason(book, pages), pages, open: pages.filter((p) => !ledger.has(p.id)) });
  }
  const tally = {};
  for (const r of plan) {
    const k = r.lane.channel !== 'cli' ? 'now api channel: release' : r.spread ? 'spread book: waits for a spread read' : r.cliModel ? `${r.book.language ?? '?'} → ${r.cliModel}` : `no CLI model for ${r.lane.model}: waits`;
    tally[k] ??= { books: 0, pages: 0, ledgered: 0, visible: 0 };
    tally[k].books++; tally[k].pages += r.open.length; tally[k].ledgered += r.pages.length - r.open.length; tally[k].visible += r.book.visible ? 1 : 0;
  }
  console.log(`books held for the CLI OCR lane (${CLI_FLASH_OCR_HOLD.reason}): ${books.length}`);
  for (const [k, t] of Object.entries(tally)) console.log(`  ${k.padEnd(48)} ${String(t.books).padStart(4)} books (${t.visible} visible) · ${String(t.pages).padStart(6)} pages to read · ${t.ledgered} ledgered`);
  for (const r of plan.filter((x) => x.open.length === 0 && x.pages.length > 0)) console.log(`  stuck: ${r.book.id} ${String(r.book.title || '').slice(0, 50)} — ${r.pages.length} ledgered page(s) only; look at ${LEDGER ?? 'the ledger'}`);
  for (const r of plan.filter((x) => x.spread && x.pages.length)) console.log(`  spread: ${r.book.id} ${String(r.book.title || '').slice(0, 50)} — ${r.spread}`);
  if (mode === 'count') { await client.close(); return; }

  const MAX = Number(arg('max-pages') || 120);
  const int14 = (name, dflt) => { const v = Number(arg(name) || dflt); if (!(Number.isInteger(v) && v >= 1 && v <= 4)) { console.error(`--${name} must be 1 to 4`); process.exit(2); } return v; };
  const PER_CALL = int14('per-call', 1), PER_CALL_ARABIC = int14('per-call-arabic', 1), CONCURRENCY = int14('concurrency', 1);
  const VARIANT = arg('prompt-variant');
  const DEADLINE = arg('deadline-min') ? Date.now() + Number(arg('deadline-min')) * 60_000 : Infinity;
  const job = `cli-ocr-lane-${new Date().toISOString().slice(0, 10)}`;
  let budget = MAX, stop = null;
  console.log(`run: up to ${MAX} pages, ${CONCURRENCY} book(s) at a time, ${PER_CALL}/call (Arabic ${PER_CALL_ARABIC}/call)${VARIANT ? `, prompt ${VARIANT}` : ''}${Number.isFinite(DEADLINE) ? `, no new book after ${new Date(DEADLINE).toISOString()}` : ''}`);
  // Releases first, in order (no read, no quota): then the books to read go to the workers.
  const toRead = [];
  for (const r of plan) {
    const { book, lane, cliModel } = r;
    const label = `${book.id} ${String(book.title || '').slice(0, 40)}`;
    if (lane.channel !== 'cli') {
      console.log(`\n${label}: now routed to ${lane.model} on the API channel; releasing to the Batch lanes`);
      if (APPLY) console.log(`  ${JSON.stringify(await releaseBook(db, book.id, { note: `ocr routing now sends this book to ${lane.model} (API channel)`, source: 'cli-ocr-lane' }))}`);
      continue;
    }
    if (r.pages.length === 0) {
      console.log(`\n${label}: nothing left to read; releasing`);
      if (APPLY) console.log(`  ${JSON.stringify(await releaseBook(db, book.id, { note: 'every unread page read by the CLI OCR lane (#7089)', source: 'cli-ocr-lane' }))}`);
      continue;
    }
    if (r.spread) continue;
    if (!cliModel || r.open.length === 0) continue;
    toRead.push(r);
  }
  const readBook = async (r) => {
    const { book, lane, cliModel } = r;
    const tag = CONCURRENCY > 1 ? `[${book.id.slice(-6)}] ` : '';
    const label = `${book.id} ${String(book.title || '').slice(0, 40)}`;
    const take = r.open.slice(0, budget);
    budget -= take.length;
    const perCall = perCallFor(book, { perCall: PER_CALL, perCallArabic: PER_CALL_ARABIC });
    const dir = path.join(OUT, book.id);
    fs.mkdirSync(dir, { recursive: true });
    const ids = path.join(dir, 'page-ids.json');
    fs.writeFileSync(ids, JSON.stringify(take.map((p) => p.id)));
    console.log(`\n${tag}${label}: ${take.length} of ${r.open.length} pages on ${cliModel} (routed ${lane.model}), ${perCall}/call`);
    // Whatever the outcome, the page-image copies go when this book's turn ends: a page read again is fetched again.
    try { await readAndApply({ book, lane, cliModel, tag, take, perCall, dir, ids }); } finally { dropPageImages(dir); }
  };
  const readAndApply = async ({ book, lane, cliModel, tag, take, perCall, dir, ids }) => {
    const read = await run([path.join(HERE, 'cli-ocr.mjs'), 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${cliModel}`, `--job=${job}`, '--stop-on-quota',
      ...(perCall > 1 ? [`--per-call=${perCall}`] : []), ...(VARIANT ? [`--prompt-variant=${VARIANT}`] : []), ...greekInstructionArgs(book)], tag);
    if (read === 3) { stop ??= 'quota'; console.log(`${tag}quota reached: stopping; the next run resumes`); return; }
    if (read !== 0) { console.log(`${tag}  reader exited ${read}: book skipped this run`); return; }
    const reason = `#7089 CLI OCR lane: routed ${lane.model}, read by ${cliModel} through agy (agy offers no 3 Flash)${perCall > 1 ? `, ${perCall} pages a call (#7558)` : ''}`;
    const applied = await run([path.join(HERE, 'cli-ocr.mjs'), 'apply', `--out=${dir}`, `--reason=${reason}`, ...(APPLY ? ['--apply'] : [])], tag);
    if (!APPLY || applied !== 0) return;
    // What this run tried and could not write goes to the ledger, so it is not read again every run.
    const left = new Set((await db.collection('pages').find({ id: { $in: take.map((p) => p.id) }, ...UNREAD }, { projection: { id: 1 } }).toArray()).map((p) => p.id));
    for (const p of take.filter((x) => left.has(x.id))) {
      let meta = null;
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, `${p.id}.meta.json`), 'utf8')); } catch { /* not read */ }
      fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, model: cliModel, exit: meta?.exit ?? null, error_class: meta?.error_class ?? (meta ? 'not_written' : 'not_read'), at: new Date().toISOString() }) + '\n');
    }
    if (left.size) console.log(`${tag}  ${left.size} page(s) not written: ledgered, not retried`);
    const remaining = await db.collection('pages').countDocuments({ book_id: book.id, ...UNREAD });
    if (remaining === 0) console.log(`${tag}  released: ${JSON.stringify(await releaseBook(db, book.id, { note: 'every unread page read by the CLI OCR lane (#7089)', source: 'cli-ocr-lane' }))}`);
  };
  const queue = [...toRead];
  // A HIDDEN book reads only on spare quota (v3 #95, Derek 2026-11-21: the printed Sanskrit books "queue for agy reading
  // when quota allows"; 2026-11-17 "too much agy on OCR"): before each hidden book, the weekly straight line and the
  // 5-hour floor (quotaFloor, yielding to the finish queue). Under it, the hidden books wait for the next run and the
  // visible ones still read until agy itself answers with a quota reply, as before.
  let hiddenWait = null;
  const hiddenMayRead = () => {
    if (hiddenWait) return false;
    const q = quotaFloor(readQuota(process.env.AGY_HOME || ''), { yieldToFinish: true });
    if (!q.ok) { hiddenWait = q.why; console.log(`hidden books wait for the next run: ${q.why}`); }
    return q.ok;
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length && !stop) {
      if (budget <= 0) { stop ??= 'page budget spent'; break; }
      if (Date.now() >= DEADLINE) { stop ??= 'deadline'; break; }
      const next = queue.shift();
      if (!next.book.visible && !hiddenMayRead()) continue;
      await readBook(next);
    }
  }));
  console.log(`\nrun ended: ${stop ?? 'queue empty'}; ${MAX - budget} page(s) taken, ${queue.length} book(s) left for the next run${hiddenWait ? `; hidden books waited (${hiddenWait})` : ''}`);
  await client.close();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
