// PRIOR ART: none — searched scripts/lib and scripts/workers/lib for a daily gate ("once a day", last_run_at,
// claimDaily); lane-stop.mjs and router-binding.mjs page once a day but keep that state in their own alarm files,
// not in Mongo, so a step that runs from several cron lines or boxes cannot share them.
/**
 * Run a step at most once per window, across every process that might run it (v3#1474).
 *
 * The expensive whole-collection steps (the page-count reconcile, the orchestrator's convergence tail) sit inside
 * workers that run every 15 min or every 2 h for other reasons. This lets such a step keep its place in the worker
 * and run once a day: the first caller after the window has passed takes the stamp, every other caller skips.
 *
 * The stamp is one document in `ops_reports`, `_id: 'once:<key>'`. The claim is a single conditional upsert, so two
 * processes racing for it cannot both win (the loser's upsert hits the duplicate _id and is read as "not yours").
 * A step that fails should give its claim back with releaseWindow(), so the next cycle retries instead of waiting
 * a day.
 */

export const ONCE_COLLECTION = 'ops_reports';
const idOf = (key) => `once:${key}`;

/**
 * True when this caller may run the step now (and has stamped it); false when it ran within `hours`.
 * @returns {Promise<{ claimed: boolean, previous: Date|null, at: Date }>}  pass it to releaseWindow() on failure
 */
export async function claimWindow(db, key, hours, { now = new Date() } = {}) {
  if (!key || !(hours > 0)) throw new Error('claimWindow: pass a key and a positive window in hours');
  const col = db.collection(ONCE_COLLECTION);
  const cutoff = new Date(now.getTime() - hours * 3600_000);
  const before = await col.findOne({ _id: idOf(key) }, { projection: { last_run_at: 1 } });
  try {
    const r = await col.updateOne(
      { _id: idOf(key), $or: [{ last_run_at: { $lt: cutoff } }, { last_run_at: { $exists: false } }] },
      { $set: { type: 'once-per-window', key, window_hours: hours, last_run_at: now } },
      { upsert: true },
    );
    return { claimed: r.modifiedCount + r.upsertedCount > 0, previous: before?.last_run_at ?? null, at: now };
  } catch (e) {
    if (e?.code === 11000) return { claimed: false, previous: before?.last_run_at ?? null, at: now };
    throw e;
  }
}

/** Give a claim back after the step failed: restore the stamp it replaced, so the next caller runs it. */
export async function releaseWindow(db, key, claim) {
  if (!claim?.claimed) return;
  // Only our own stamp: a later claim by someone else stays.
  await db.collection(ONCE_COLLECTION).updateOne({ _id: idOf(key), last_run_at: claim.at },
    claim.previous ? { $set: { last_run_at: claim.previous } } : { $unset: { last_run_at: '' } });
}
