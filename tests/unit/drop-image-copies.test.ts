/**
 * #1586: scripts/workers/drop-image-copies.py removes copies of library page images before an archive (folder mode)
 * and from an archive that exists (stream mode), keeps every picture we made, and lists what it dropped.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SCRIPT = path.resolve(__dirname, '../../scripts/workers/drop-image-copies.py');
const ID = '69b51dbef23ccdcced3095c4';
const IMG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3996, 7)]);   // a JPEG header
const b64 = IMG.toString('base64');
// The two shapes Claude Code writes: a message's image block, and the Read tool's result.
const transcriptLine = JSON.stringify({ message: { content: [{ type: 'image', source: { type: 'base64', data: b64, media_type: 'image/jpeg' } }, { type: 'text', text: 'page read' }] } });
const toolLine = JSON.stringify({ toolUseResult: { type: 'image', file: { base64: b64, type: 'image/jpeg' } } });

function fixture() {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'dic-'));
  const dir = path.join(top, 'job-x');
  const put = (rel: string, body: Buffer | string = IMG) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
  put(`book/ws-${ID}/${ID}.jpg`);                    // reader workspace
  put('book/ws-call-lane-b-1-4-0/p01.jpg');          // per-call workspace
  put(`chunk/img/${ID}.jpg`);                        // a page fetched by id
  put(`book/${ID}.txt`, 'the transcription');
  put(`book/${ID}.meta.json`, '{"image_sha256":"x"}');
  put(`crops/${ID}.r90.jpg`);                        // a rotation we made
  put(`split/${ID}_1.jpg`);                          // a split half
  put('plates/plate-3.png');                         // a restored plate
  put('session.jsonl', transcriptLine + '\n' + toolLine + '\n' + JSON.stringify({ text: 'no image here', long: 'A'.repeat(3000) }) + '\n');
  return { top, dir };
}
const kept = ['book/' + ID + '.txt', 'book/' + ID + '.meta.json', `crops/${ID}.r90.jpg`, `split/${ID}_1.jpg`, 'plates/plate-3.png', 'session.jsonl'];

describe('drop-image-copies.py folder', () => {
  it('drops the copies, keeps what we made, strips transcript images, writes the list', () => {
    const { top, dir } = fixture();
    const mtime = new Date('2026-11-01T00:00:00Z');
    fs.utimesSync(path.join(dir, 'session.jsonl'), mtime, mtime);
    const out = JSON.parse(execFileSync('python3', [SCRIPT, 'folder', dir], { encoding: 'utf8' }).trim());
    expect(out.dropped).toBe(3);
    expect(out.transcript_images).toBe(2);
    expect(fs.existsSync(path.join(dir, `book/ws-${ID}/${ID}.jpg`))).toBe(false);
    expect(fs.existsSync(path.join(dir, `chunk/img/${ID}.jpg`))).toBe(false);
    for (const k of kept) expect(fs.existsSync(path.join(dir, k))).toBe(true);
    const lines = fs.readFileSync(path.join(dir, 'session.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const src = lines[0].message.content[0].source;
    expect(src.data).toBe('');
    expect(src.stripped).toMatch(/^4000 bytes sha256 [0-9a-f]{64}$/);
    expect(lines[0].message.content[1].text).toBe('page read');
    expect(lines[1].toolUseResult.file.base64).toBe('');
    expect(lines[2].long).toBe('A'.repeat(3000));   // long text that is not an image stays
    expect(fs.statSync(path.join(dir, 'session.jsonl')).mtime.getTime()).toBe(mtime.getTime());
    const tsv = fs.readFileSync(path.join(dir, 'IMAGE-COPIES-DROPPED.tsv'), 'utf8').trim().split('\n');
    expect(tsv[0]).toBe('path\tbytes\tsha256\trule');
    expect(tsv.slice(1).map((l) => l.split('\t')[3]).sort()).toEqual(['page-id', 'transcript-image', 'transcript-image', 'ws', 'ws']);
    fs.rmSync(top, { recursive: true, force: true });
  });

  it('--dry-run changes nothing', () => {
    const { top, dir } = fixture();
    const out = JSON.parse(execFileSync('python3', [SCRIPT, 'folder', dir, '--dry-run'], { encoding: 'utf8' }).trim());
    expect(out.dropped).toBe(3);
    expect(fs.existsSync(path.join(dir, `chunk/img/${ID}.jpg`))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'IMAGE-COPIES-DROPPED.tsv'))).toBe(false);
    fs.rmSync(top, { recursive: true, force: true });
  });
});

describe('drop-image-copies.py stream', () => {
  it('rewrites a tar the same way and appends the list under the top folder', () => {
    const { top } = fixture();
    const tarIn = path.join(top, 'in.tar'), tarOut = path.join(top, 'out.tar'), sum = path.join(top, 'sum.json');
    execFileSync('tar', ['-C', top, '-cf', tarIn, './job-x']);
    const r = spawnSync('python3', [SCRIPT, 'stream', '--summary', sum], { input: fs.readFileSync(tarIn), maxBuffer: 1 << 26 });
    expect(r.status).toBe(0);
    fs.writeFileSync(tarOut, r.stdout);
    const names = execFileSync('tar', ['-tf', tarOut], { encoding: 'utf8' }).trim().split('\n').map((n) => n.replace(/^\.\//, '').replace(/\/$/, ''));
    expect(names).not.toContain(`job-x/chunk/img/${ID}.jpg`);
    expect(names).not.toContain('job-x/book/ws-call-lane-b-1-4-0/p01.jpg');
    for (const k of kept) expect(names).toContain(`job-x/${k}`);
    expect(names).toContain('job-x/IMAGE-COPIES-DROPPED.tsv');
    const s = JSON.parse(fs.readFileSync(sum, 'utf8'));
    expect(s.dropped).toBe(3);
    expect(s.members_out).toBe(names.length);
    const ex = path.join(top, 'x'); fs.mkdirSync(ex);
    execFileSync('tar', ['-C', ex, '-xf', tarOut]);
    expect(JSON.parse(fs.readFileSync(path.join(ex, 'job-x/session.jsonl'), 'utf8').split('\n')[0]).message.content[0].source.data).toBe('');
    fs.rmSync(top, { recursive: true, force: true });
  });
});
