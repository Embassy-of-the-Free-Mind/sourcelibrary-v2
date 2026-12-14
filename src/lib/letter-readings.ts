/**
 * Timed readings of a member letter, and the table that compares its versions (#658).
 *
 * PRIOR ART: scripts/email/send-member-letter.ts (--report) — it asked the mail service for each
 * letter's LATEST event, so a batch sent on Saturday and one sent on Wednesday could only be
 * compared at different ages. These are the pure rules; the script does the reading and writing.
 *
 * Each ledger row (`email_sends`) keeps the mail service's last event for its letter at one,
 * three and seven days after it was sent: `readings.d1 = { event, at }`. A reading taken more
 * than LATE_HOURS after its time is not taken at all: a day-1 figure read on day 2 would look
 * like a better letter.
 */

export const READING_DAYS = [1, 3, 7] as const;
export type ReadingDay = (typeof READING_DAYS)[number];
export const LATE_HOURS = 12;

const HOUR = 3_600_000;

export interface LetterRow {
  user_id?: unknown;
  batch?: number;
  version?: string;
  status?: string;
  sent_at?: Date;
  resend_id?: string;
  readings?: Partial<Record<`d${ReadingDay}`, { event: string; at: Date }>>;
}

/** The reading this letter is due now, or null. At most one is ever due: the windows do not overlap. */
export function dueReading(row: LetterRow, now: Date): ReadingDay | null {
  if (!row.sent_at || !row.resend_id) return null;
  const age = now.getTime() - new Date(row.sent_at).getTime();
  for (const day of READING_DAYS) {
    if (age >= day * 24 * HOUR && age < (day * 24 + LATE_HOURS) * HOUR && !row.readings?.[`d${day}`]) return day;
  }
  return null;
}

/** The mail service keeps only the LAST event, and a click comes after an open. */
const OPENED = new Set(['opened', 'clicked']);
/** The letter did not arrive, or the reader called it spam. */
export const UNDELIVERABLE = new Set(['bounced', 'suppressed', 'complained', 'failed']);

/** This address gets no further letters. `failed` is an error in sending, not in the address, so it may be tried again. */
export function isUndeliverable(row: LetterRow): boolean {
  return Object.values(row.readings || {}).some((r) => !!r && r.event !== 'failed' && UNDELIVERABLE.has(r.event));
}

export interface LetterTally {
  version: string;
  batch: number;
  sent: number;
  /** Letters with a reading at this age: the denominator for the rest. */
  read: number;
  opened: number;
  clicked: number;
  undeliverable: number;
}

/** One line per version and batch. `eventOf` picks the event to count: a timed reading, or the live one. */
export function tallyLetters(rows: LetterRow[], defaultVersion: string, eventOf: (row: LetterRow) => string | undefined): LetterTally[] {
  const out = new Map<string, LetterTally>();
  for (const row of rows) {
    if (row.status !== 'sent') continue;
    const version = row.version || defaultVersion;
    const batch = row.batch ?? 0;
    const key = `${version}|${batch}`;
    let t = out.get(key);
    if (!t) out.set(key, (t = { version, batch, sent: 0, read: 0, opened: 0, clicked: 0, undeliverable: 0 }));
    t.sent++;
    const event = eventOf(row);
    if (!event) continue;
    t.read++;
    if (OPENED.has(event)) t.opened++;
    if (event === 'clicked') t.clicked++;
    if (UNDELIVERABLE.has(event)) t.undeliverable++;
  }
  return [...out.values()].sort((a, b) => a.batch - b.batch || a.version.localeCompare(b.version));
}

/**
 * Why a batch must not go out, or null. Both mistakes are easy to make with a second body file:
 * without --campaign the ledger is a new, empty one and everyone is mailed again; and a batch
 * finished with another version can no longer be compared with anything.
 */
export function sendRefusal(x: {
  campaign: string; version: string; batch: number;
  /** This campaign's ledger rows, all batches. */
  rows: LetterRow[];
  /** Other letters that have a ledger. */
  otherLetters: string[];
  newCampaign: boolean;
}): string | null {
  if (!x.rows.length && x.otherLetters.length && !x.newCampaign) {
    return `"${x.campaign}" has sent nothing yet, so people who had ${x.otherLetters.join(', ')} would be mailed again. For another version of that letter pass its --campaign; for a new letter add --new-campaign.`;
  }
  const other = x.rows.find((r) => r.batch === x.batch && (r.version || x.campaign) !== x.version);
  if (other) return `batch ${x.batch} was begun with version "${other.version || x.campaign}", not "${x.version}". Finish it with the same version.`;
  return null;
}
