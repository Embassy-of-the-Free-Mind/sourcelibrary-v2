// #1665 finding 6: repair-black-archive-6305 read masters through loadStores(), which skips R2
// unless R2_BUCKET_NAME is set, while the script itself defaults the bucket it WRITES to.
// The stores it reads from must be its own R2 client and bucket.
import { describe, it, expect } from 'vitest';
import { loadStores } from '../../scripts/lib/master-read.mjs';
import { repairStores } from '../../scripts/maintenance/repair-black-archive-6305.mjs';

const fakeClient = { send: async () => { throw new Error('no network in tests'); } };
// R2 credentials present, bucket name absent: the case the script defaults.
const env = { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' };
const noFiles = { env, boxEnvFile: '/nonexistent/box.env', e2EnvFile: '/nonexistent/e2.env' };

describe('repairStores (#1665 finding 6)', () => {
  it('the defect: loadStores alone skips R2 when R2_BUCKET_NAME is unset', () => {
    expect(loadStores(noFiles).r2.skip).toBeTruthy();
  });

  it('reads R2 from the bucket the script writes to, with R2_BUCKET_NAME unset', () => {
    const stores = repairStores({ r2: fakeClient, bucket: 'sourcelibrary', env, load: (o) => loadStores({ ...noFiles, ...o }) });
    expect(stores.r2.skip).toBeUndefined();
    expect(stores.r2.name).toBe('r2');
    expect(stores.r2.bucket).toBe('sourcelibrary');
    expect(typeof stores.r2.get).toBe('function');
  });

  it('overrides a configured R2 bucket with the script bucket, so read and put name the same bucket', () => {
    const stores = repairStores({ r2: fakeClient, bucket: 'write-here', env: { ...env, R2_BUCKET_NAME: 'other' }, load: (o) => loadStores({ ...noFiles, ...o }) });
    expect(stores.r2.bucket).toBe('write-here');
  });

  it('keeps the other stores from loadStores', () => {
    const stores = repairStores({ r2: fakeClient, bucket: 'b', load: () => ({ r2: { name: 'r2', skip: 'x' }, box: { name: 'box', skip: 'y' }, e2: { name: 'e2', skip: 'z' } }) });
    expect(Object.keys(stores).sort()).toEqual(['box', 'e2', 'r2']);
    expect(stores.box.skip).toBe('y');
  });

  it('refuses without a client or bucket', () => {
    expect(() => repairStores({ bucket: 'b' })).toThrow();
    expect(() => repairStores({ r2: fakeClient })).toThrow();
  });
});
