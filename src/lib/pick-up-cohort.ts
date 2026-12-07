/**
 * Who gets the "pick up where you left off" note, and for which book and page
 * (#77 item 2). Pure: no database, no clock of its own, so the rule is testable.
 *
 * PRIOR ART: src/app/api/reading-history/route.ts — writes the `reading_history`
 * rows this reads (one row per reading session, collapsed inside a gap) and
 * lists them for /reading-history; it has no notion of a first read or of a
 * reader who did not come back. scripts/send-user-broadcast.mjs picks cohorts by
 * sign-up date for a broadcast, not by reading. Neither fits.
 *
 * The rule, in the words of the brief: accounts whose FIRST read was 7 to 14
 * days ago and who have not read since.
 *
 * - "First read" is the earliest `started_at` over every row the account has,
 *   partner reading rooms included: a reader who came back to a reading room
 *   has come back.
 * - "Has not read since" allows the first sitting to run long: activity inside
 *   24 hours of the first read is the same visit, anything later is a return.
 * - The book named is the one they were in LAST, at its last page. Rows from a
 *   partner reading room are never named (tenant-lockdown.md): the note links to
 *   sourcelibrary.org, and a room's books may not be readable there.
 */

export interface ReadingRow {
  user_id: string;
  book_id: string;
  last_page_number?: number | null;
  started_at: Date;
  updated_at: Date;
  tenantId?: string | null;
}

export const PICK_UP_WINDOW = { minDays: 7, maxDays: 14, sameVisitMs: 24 * 60 * 60 * 1000 } as const;

export type PickUpSkip = 'no-rows' | 'outside-window' | 'returned' | 'reading-room-only' | 'no-page';

export type PickUpResult =
  | { ok: true; book_id: string; page: number; first_read_at: Date; last_read_at: Date }
  | { ok: false; skip: PickUpSkip };

const DAY = 24 * 60 * 60 * 1000;

/** `rows` is every reading_history row of ONE account. */
export function pickUpCandidate(rows: ReadingRow[], now: Date): PickUpResult {
  if (!rows.length) return { ok: false, skip: 'no-rows' };
  let first = Infinity;
  let last = -Infinity;
  for (const r of rows) {
    first = Math.min(first, new Date(r.started_at).getTime());
    last = Math.max(last, new Date(r.updated_at).getTime(), new Date(r.started_at).getTime());
  }
  const age = now.getTime() - first;
  if (!(age >= PICK_UP_WINDOW.minDays * DAY && age < PICK_UP_WINDOW.maxDays * DAY)) return { ok: false, skip: 'outside-window' };
  if (last - first > PICK_UP_WINDOW.sameVisitMs) return { ok: false, skip: 'returned' };

  const open = rows.filter((r) => !r.tenantId);
  if (!open.length) return { ok: false, skip: 'reading-room-only' };
  open.sort((a, z) => new Date(z.updated_at).getTime() - new Date(a.updated_at).getTime());
  const row = open.find((r) => Number.isInteger(r.last_page_number) && (r.last_page_number as number) >= 1 && r.book_id);
  if (!row) return { ok: false, skip: 'no-page' };
  return {
    ok: true,
    book_id: row.book_id,
    page: row.last_page_number as number,
    first_read_at: new Date(first),
    last_read_at: new Date(last),
  };
}

/** Same test the audience job uses: a real-looking address that is not a test artifact. */
export function isSendableAddress(email: string | null | undefined): boolean {
  const e = (email || '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !/@(?:[^@\s]+\.)?example\.com$|\.(?:test|invalid|localhost)$/.test(e);
}
