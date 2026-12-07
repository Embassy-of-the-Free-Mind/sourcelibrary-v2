import crypto from 'crypto';
import path from 'path';
import { expect, inject } from 'vitest';
import { MongoClient, Db } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startMongod } from './mongo-global-setup';

/**
 * The integration suite's database: one per test FILE, on the run's shared in-memory mongod.
 *
 * tests/mongo-global-setup.ts starts one mongod per vitest process (#580). Each file gets a database named
 * after it plus a random suffix, so no other file can see it: not one running beside it on another worker,
 * and not the next file the same worker runs. The database is dropped when the file ends.
 * tests/integration/shared-mongod-isolation-{a,b}.test.ts prove it.
 *
 * A file that needs a server of its own (it runs code that hardcodes a database name, or stops or
 * reconfigures the server) calls usePrivateMongod() at its top level.
 */

const sharedUri = inject('mongoUri');
const testPath = expect.getState().testPath ?? 'file';
// A database name is at most 63 bytes and may not contain / \ . " $ or spaces.
const dbName = `f_${path.basename(testPath).replace(/\.test\.tsx?$/, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}_${crypto.randomBytes(4).toString('hex')}`;

// Set before the test file is imported, so a module that reads them at load time sees this file's values
// and never a previous file's (a worker process runs many files and keeps its environment).
process.env.MONGODB_URI = sharedUri;
process.env.MONGODB_DB = dbName;

let privateMongod = false;
let mongod: MongoMemoryServer | undefined;
let client: MongoClient;
let db: Db;

/**
 * Give this file its own mongod instead of a database on the shared one. Call at the file's top level.
 * For code that cannot be pointed at a per-file database (a spawned script that opens `bookstore` by name).
 */
export function usePrivateMongod(): void {
  privateMongod = true;
}

beforeAll(async () => {
  let uri = sharedUri;
  if (privateMongod) {
    mongod = await startMongod();
    uri = mongod.getUri();
    process.env.MONGODB_URI = uri;
  }
  client = new MongoClient(uri);
  await client.connect();
  db = client.db(dbName);
  // Above startMongod's launch window, which is wider than the config's hook limit on CI.
}, 200_000);

afterAll(async () => {
  if (db && !privateMongod) await db.dropDatabase();
  await client?.close();
  await mongod?.stop();
});

/** Get the test database instance for seeding data in tests. */
export function getTestDb(): Db {
  return db;
}

/** Drop all collections between tests for isolation. */
export async function cleanDb(): Promise<void> {
  const collections = await db.listCollections().toArray();
  await Promise.all(collections.map(c => db.collection(c.name).deleteMany({})));
}
