/**
 * #1586: the first-read `run` mode left every page-image copy behind (23 GB of main's root in three days). dropPageImages
 * removes the reader's ws-* workspaces and keeps everything the read produced.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { dropPageImages } from '../../scripts/batch/cli-ocr-lane.mjs';

describe('dropPageImages', () => {
  it('removes ws-<page> and ws-call-<id> folders and keeps the reads', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-images-'));
    const put = (rel: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), 'x'); };
    put('ws-abc/abc.jpg');
    put('ws-abc/.agents/gate.jsonl');
    put('ws-call-cli-ocr-lane-2026-12-03-b-1-4-0/p01.jpg');
    const kept = ['abc.txt', 'abc.raw.txt', 'abc.meta.json', 'calls.jsonl', 'raw/call.txt', 'prompts/h.txt', 'page-ids.json'];
    kept.forEach(put);
    fs.writeFileSync(path.join(dir, 'ws-a-file-not-a-folder'), 'x');

    expect(dropPageImages(dir)).toBe(2);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('ws-'))).toEqual(['ws-a-file-not-a-folder']);
    for (const f of kept) expect(fs.existsSync(path.join(dir, f))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is a no-op on a folder that does not exist', () => {
    expect(dropPageImages(path.join(os.tmpdir(), 'no-such-dir-1586'))).toBe(0);
  });
});
