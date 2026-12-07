# Preregistration: is the corrector's edit size a wrong-page flag on the live Spanish, French and JCB lanes? (#6871)

PRIOR ART: `2026-10-28-gpu-flash-vs-opus-7263.md` (T3, "Flash changed >= 27% of the draft's words": 3 of 4 bad pages on
a 185-page Latin panel; adopted as the lanes' `check_flag`), and `euro-edit-size.json` in this folder's results (the
flag scored on every verdict that exists). Committed before any page is drawn or judged.

**What existing verdicts already say** (`euro-edit-size.json`; Opus, blind, against the image):
- Latin, PERO draft, pages the lane flagged (>= 27%): 380 of 864 rejected (44%), 221 with wrong text (26%).
- Latin and Italian, random pages of live-lane books: 4 of 41 flagged rejected, 4 of 90 unflagged (4.4%).
- French, Spanish, Italian cell tests and the route gate, one page a book: 3 of 12 flagged rejected, 13 of 212
  unflagged (6%). The cell tests' share is stamped only on pages later written, so 17 rejected pages are missing
  from that count: it understates both sides. The route gate alone (pages written before judging): 0 of 2
  flagged, 3 of 58 unflagged.

**The gap.** On the three lanes named in the question almost no flagged page has been judged (Spanish and French:
133 flagged pages written, 2 judged), and no JCB page at all in a store this box can read. JCB's corrections are also
much larger (median change 9% against 2%; 8.7% of pages flagged against 1.5%).

- **Frame.** Pages the lanes `euro-es19-6871`, `euro-fr19-6871` and `jcb-campaign-8049` wrote (ledger outcome
  `written`) that still carry the lane's text and its stamped change share (`ocr.engine.input.draft.change_share`).
- **Flag.** change share >= 0.27, the production bar. Not tuned here.
- **Draw** (`euro-draw.mjs`, seed 68711, one page a book, a book's page chosen uniformly among its eligible pages):
  - EF: 30 flagged pages, Spanish and French pooled;
  - JF: 30 flagged JCB pages;
  - JU: 30 unflagged JCB pages;
  - 4 wrong-page controls (a page's image with another book's text).
  **94 Opus calls**, `claude -p` on the subscription, judge.mjs's prompt and parser unchanged, blind, shuffled.
  Unflagged Spanish and French pages are not re-judged: the route gate's 58 stand for them.
- **Truth.** bad = the judge does not accept the page. Wrong text is reported beside it.
- **Rule, per group (EF against the gate's 58 unflagged; JF against JU).** The flag is worth routing on if both hold:
  1. at least 25% of flagged pages are bad;
  2. that rate is at least 2x the unflagged rate.
  All 4 controls must be rejected, or the judge run is not used.
- **Reported regardless.** Both sides with Wilson intervals; the share of each lane's pages the flag covers; from the
  two, the share of all bad pages the flag can catch; defect classes of flagged-bad and unflagged-bad pages.
- **Expected failure, stated now.** A large edit can mean the draft was bad and the correction good. If so flagged
  pages are no worse than the rest, and edit size is a draft-quality meter, not a page-quality one. On Spanish and
  French the flag covers 1.5% of pages while about 5% are bad, so even at 100% precision it finds under a third.
- **What could make this lie.** One page a book says how often a flagged page is bad, not whether flagged pages in a
  bad book are worse than its other pages (the Latin flagged stratum is 864 pages in 53 books; 3 books hold 365).
  Opus's judge misses about half of what a typed reference calls bad (#7866 calibration), so every rate is a floor.
  The judge and the corrector are different families (Claude, Gemini).
- **Kept.** Each judged page's text and verdict stay in the job folder; nothing is written to production.
