/**
 * Two test files on the run's shared mongod cannot see each other's data (#580). This file and its twin
 * shared-mongod-isolation-a.test.ts write the SAME _id to the SAME collection name; each must find
 * only its own row. When both are in one vitest run they wait for each other first, so the writes overlap
 * in time: on one database the second insert fails with a duplicate key. Each also requires its database
 * to start empty, which a previous file's leftovers would break.
 *
 * Negative control, run when this was written: setup.ts with one fixed database name for every file turns
 * both files red.
 */
import { getTestDb } from '../setup';
import { isolationBarrier } from './shared-mongod-isolation-barrier';

const ME = 'b';

describe(`a file's database on the shared mongod (${ME})`, () => {
  it('starts empty', async () => {
    expect(await getTestDb().listCollections().toArray()).toEqual([]);
  });

  it("holds this file's row and never the other file's", async () => {
    const probe = getTestDb().collection<{ _id: string; owner: string }>('isolation_probe');
    await probe.insertOne({ _id: 'same-id', owner: ME });
    const overlapped = await isolationBarrier(ME, 'a');
    console.log(`isolation-b: ran beside isolation-a: ${overlapped}`);
    expect(await probe.find().toArray()).toEqual([{ _id: 'same-id', owner: ME }]);
  });
});
