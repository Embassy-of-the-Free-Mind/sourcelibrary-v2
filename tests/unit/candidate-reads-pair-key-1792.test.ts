/**
 * v3 #1792: a production pair's challenger read is kept under its own key. With the same model as the live arm
 * (Hydrogen one page a call against four), its text can equal the live read's; under the text-hash key it would be lost
 * as 'existed', and the judge would skip the page as one-armed, dropping exactly the pages where the two agree.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = new Map<string, string>();
vi.mock('@aws-sdk/client-s3', () => {
  class PutObjectCommand { input: Record<string, string>; constructor(i: Record<string, string>) { this.input = i; } }
  class S3Client {
    async send(cmd: PutObjectCommand) {
      const { Key, Body, IfNoneMatch } = cmd.input;
      if (IfNoneMatch === '*' && store.has(Key)) throw Object.assign(new Error('pre-conditions'), { $metadata: { httpStatus: 412 } });
      store.set(Key, Body);
      return {};
    }
  }
  return { S3Client, PutObjectCommand };
});

import { keepRead } from '../../scripts/lib/candidate-reads.mjs';
import { PAIR_ENV } from '../../scripts/lib/production-pairs.mjs';

const BOOK = '6990527b8d19cbc90d9d6242', PAGE = '6990527b8d19cbc90d9d6279';
const TEXT = '<page-type>body</page-type>\nIn principio erat verbum, et verbum erat apud Deum';
const pair = (arm: string) => JSON.stringify({ id: 'pp-1381-v1', arm, seed: 1, cell: 'latin-blank/print', live: 'agy-h4-low@4-written', challenger: 'agy-h4-low-read', admitted_by: { issue: 218 }, pages: [PAGE] });

describe('keepRead: the challenger arm keeps its own copy (#1792)', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    store.clear();
    Object.assign(process.env, { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' });
    delete process.env.CANDIDATE_READS;
  });
  afterEach(() => { process.env = { ...saved }; });

  it('a challenger text identical to the kept live read is still written, stamped, under another key', async () => {
    process.env[PAIR_ENV] = pair('live');
    const live = await keepRead({ page_id: PAGE, book_id: BOOK, field: 'ocr', text: TEXT, model: 'gemini-4-hydrogen-low' });
    process.env[PAIR_ENV] = pair('challenger');
    const ch = await keepRead({ page_id: PAGE, book_id: BOOK, field: 'ocr', text: TEXT, model: 'gemini-4-hydrogen-low' });
    expect(live.kept).toBe('written');
    expect(ch.kept).toBe('written');
    expect(ch.key).not.toBe(live.key);
    const body = JSON.parse(store.get(ch.key) as string);
    expect(body.experiment).toMatchObject({ arm: 'challenger', page_id: PAGE });
    expect(body.content_hash).toBe(JSON.parse(store.get(live.key) as string).content_hash);   // the text's hash is unchanged
  });
  it('a read with no pair, or the live arm, keeps the text-hash key as before', async () => {
    delete process.env[PAIR_ENV];
    const a = await keepRead({ page_id: PAGE, book_id: BOOK, field: 'ocr', text: TEXT, model: 'm' });
    process.env[PAIR_ENV] = pair('live');
    const b = await keepRead({ page_id: PAGE, book_id: BOOK, field: 'ocr', text: TEXT, model: 'm' });
    expect(b.key).toBe(a.key);
    expect(b.kept).toBe('existed');
  });
});
