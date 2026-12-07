# Preregistration, stage 3: two stricter self-agreement flags on fresh Chinese print pages (#6871)

Committed before the GPU arm and before any page is judged. Stage 2 (PREREG-print.md) failed at d >= 0.05: the flag
covered 48% of print pages and only 30% of flagged pages were materially wrong. Both thresholds below were fixed on
stage 2's pages (calibration), and are tested here on pages never drawn before.

- **Frame and draw.** The Chinese books of the #6101 print lane. `print-draw.mjs --seed 6874 --exclude <stage 2 pages>`:
  1,022 pages from 351 books (up to 3 per book, interior, >= 40 characters), 1,566 leaves, 0 overlap with stage 2.
  The books largely overlap stage 2's (the frame has 360); the pages do not.
- **Arm.** ON = layout on (`print2-task.sh`); the stored lane reads are the layout-off side (stage 2: no drift).
- **Rule A (order-sensitive):** d = symmetric Han CER between stored and ON >= **0.20**. Stage 2: 11.5% of pages, 5/7 judged bad.
- **Rule B (order-insensitive):** bag = characters one read has and the other lacks, over both reads' lengths, >= **0.08**.
  Chosen to flag the same share as A on stage 2 (12.3%); there 6/7 judged pages were bad.
- **Judged sample** (seed 6875, one page per book, text still the lane's): 30 drawn from A, 30 from B not already
  drawn, 30 flagged by neither, 5 planted controls (as stage 2). Shuffled, blind; Opus, `claude -p`, one fresh process
  each, `prompt-print.txt`. $0.
- **Pass, per rule** (scored on every judged page that rule flags, including pages drawn for the other rule):
  1. material or unusable on >= 50% of the pages it flags;
  2. that rate >= 2x the rate on pages neither rule flags;
  3. all 5 controls caught.
- **Reported regardless:** each rule's flag rate on the 1,022 pages, and the bad rate among pages neither flags (what is missed).
