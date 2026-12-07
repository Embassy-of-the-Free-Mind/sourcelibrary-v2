/**
 * One in-memory mongod per vitest process for the integration suite (#580).
 *
 * Every integration file used to start its own mongod in tests/setup.ts: 32 starts for one full run, and on a
 * loaded CI runner a different handful of them missed the launch window on each run (`GenericMMSError: Instance
 * failed to start within 60000ms`; #37, #580). This starts one and hands its URI to the workers; tests/setup.ts
 * gives each test FILE its own database on it and drops that database when the file ends.
 */
import os from 'os';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
  }
}

/** One line saying how loaded the box was, so the next failed start is readable from the CI log alone. */
export function loadLine(): string {
  const [l1, l5, l15] = os.loadavg();
  const cores = os.cpus().length;
  const host = process.env.RUNNER_NAME || os.hostname();
  return `${host}: load ${l1.toFixed(1)}/${l5.toFixed(1)}/${l15.toFixed(1)} on ${cores} cores (${(l1 / cores).toFixed(2)} per core)`;
}

/** Start an in-memory mongod; a failed start names the runner and its load. */
export async function startMongod(): Promise<MongoMemoryServer> {
  // One start per run now, so it can afford a wide window on CI: there the clock measures runner load, not
  // the code (#37). Locally a slow start is worth seeing.
  // tests/setup.ts gives its beforeAll (a usePrivateMongod file's start) a hook limit above this.
  const launchTimeout = process.env.CI ? 180_000 : 30_000;
  const t0 = Date.now();
  try {
    return await MongoMemoryServer.create({ instance: { launchTimeout } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`in-memory mongod did not start (${((Date.now() - t0) / 1000).toFixed(0)} s, limit ${launchTimeout / 1000} s) on ${loadLine()}: ${msg}`, { cause: err });
  }
}

let mongod: MongoMemoryServer | undefined;

export async function setup(project: TestProject) {
  mongod = await startMongod();
  project.provide('mongoUri', mongod.getUri());
}

export async function teardown() {
  await mongod?.stop();
}
