import { getTestDb } from '../setup';

/**
 * Wait until the twin isolation file has written its row too, so the two files' writes overlap in time
 * (shared-mongod-isolation-{a,b}.test.ts, #580). The markers live in a database of their own on the shared
 * mongod, which neither file's own database is.
 *
 * Gives up after `waitMs` and returns false: under --shard the twin can be in another shard, on another
 * mongod, and then there is nothing to wait for.
 */
export async function isolationBarrier(me: string, other: string, waitMs = 5_000): Promise<boolean> {
  const markers = getTestDb().client.db('_isolation_barrier').collection<{ _id: string; at: Date }>('ready');
  await markers.updateOne({ _id: me }, { $set: { at: new Date() } }, { upsert: true });
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if (await markers.findOne({ _id: other })) return true;
    await new Promise(r => setTimeout(r, 50));
  }
  return false;
}
