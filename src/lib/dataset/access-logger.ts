import { ObjectId } from 'mongodb';
import { getDb } from '@/lib/mongodb';
import { anonymizeIp } from '@/lib/anonymize-ip';
import { DatasetAccessLog } from './types';

const COLLECTION = 'dataset_access_log';
const DAILY_COLLECTION = 'dataset_usage_daily';

/** Log a dataset API access event (EU AI Act compliance).
 *  `countPages: false` records the access without charging the caller's daily
 *  page quota — for endpoints returning metadata records, not pages (books). */
export async function logAccess(
  entry: DatasetAccessLog,
  opts?: { countPages?: boolean },
): Promise<void> {
  const db = await getDb();

  // Anonymize at the write boundary so no call site can forget. The caller is
  // already identified by api_key_id; a full IP adds nothing the compliance
  // log needs, and /privacy promises we don't store full IPs.
  entry.ip_address = anonymizeIp(entry.ip_address);

  // Callers that do not await this stay fire-and-forget. The bulk pages door
  // awaits it (#828): its daily cap is read from these rows, and a write still
  // in the air when the function is frozen is pages the next call cannot see.
  await Promise.all([
    db.collection(COLLECTION).insertOne(entry),
    incrementDailyUsage(
      entry.api_key_id,
      opts?.countPages === false ? 0 : entry.records_returned
    ),
  ]).catch(err => console.error('[dataset] access log failed:', err));
}

const PAGES_ENDPOINT = '/api/dataset/v1/pages';
let logIndexed: Promise<unknown> | null = null;

/**
 * Pages these keys took from the bulk door in the last 24 hours (#828), read
 * from the access log so the window ROLLS, as the /text count does. The daily
 * counter below resets at midnight UTC: read against a rolling text count, a
 * key could take its cap at 23:50 and again at 00:05.
 */
export async function getBulkPagesLast24h(apiKeyIds: string[]): Promise<number> {
  if (apiKeyIds.length === 0) return 0;
  const db = await getDb();
  logIndexed ??= db.collection(COLLECTION).createIndex({ api_key_id: 1, timestamp: -1 }).catch(() => null);
  await logIndexed;
  // The log stores the key's ObjectId; identities carry it as a string.
  const ids: unknown[] = [];
  for (const id of apiKeyIds) {
    ids.push(id);
    if (ObjectId.isValid(id)) ids.push(new ObjectId(id));
  }
  const rows = await db.collection(COLLECTION).aggregate([
    { $match: { api_key_id: { $in: ids }, timestamp: { $gte: new Date(Date.now() - 24 * 3600 * 1000) }, endpoint: PAGES_ENDPOINT } },
    { $group: { _id: null, total: { $sum: '$records_returned' } } },
  ]).toArray();
  return rows[0]?.total || 0;
}

/** Pages a key took from the bulk door today (UTC). The cap reads getBulkPagesLast24h, not this. */
export async function getDailyPageCount(apiKeyId: string): Promise<number> {
  const db = await getDb();
  const today = new Date().toISOString().slice(0, 10);
  const doc = await db.collection(DAILY_COLLECTION).findOne({
    _id: `${apiKeyId}:${today}` as any,
  });
  return doc?.pages_served ?? 0;
}

async function incrementDailyUsage(
  apiKeyId: any,
  pagesServed: number
): Promise<void> {
  const db = await getDb();
  const today = new Date().toISOString().slice(0, 10);

  await db.collection(DAILY_COLLECTION).updateOne(
    { _id: `${apiKeyId}:${today}` as any },
    {
      $inc: { requests: 1, pages_served: pagesServed },
      $setOnInsert: {
        api_key_id: apiKeyId,
        date: new Date(today),
      },
    },
    { upsert: true }
  );
}
