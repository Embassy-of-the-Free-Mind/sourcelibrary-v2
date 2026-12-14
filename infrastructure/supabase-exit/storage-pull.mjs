#!/usr/bin/env node
// Download every stored file of one Supabase project; check each size, and the md5 when the etag is one.
// Env: PGURL, SB_URL, SB_KEY (service key). Arg: output folder. Exit 1 if any file failed. Read-only on Supabase.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const { PGURL, SB_URL, SB_KEY } = process.env;
const out = path.resolve(process.argv[2] || '');
if (!PGURL || !process.argv[2]) throw new Error('need PGURL and an output folder');
const sql = "select json_build_object('b',bucket_id,'n',name,'s',(metadata->>'size')::bigint,'e',metadata->>'eTag') from storage.objects";
const rows = execFileSync('psql', [PGURL, '-At', '-c', sql], {
  encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
}).split('\n').filter(Boolean).map((l) => JSON.parse(l));
if (rows.length && (!SB_URL || !SB_KEY)) throw new Error(`${rows.length} stored files: need SB_URL and SB_KEY`);

let ok = 0, bad = 0, md5ok = 0, bytes = 0;
for (const r of rows) {
  const dest = path.resolve(out, r.b, r.n);
  if (!dest.startsWith(out + path.sep)) throw new Error('object name leaves the output folder');
  const url = `${SB_URL}/storage/v1/object/${encodeURIComponent(r.b)}/${r.n.split('/').map(encodeURIComponent).join('/')}`;
  let buf = null;
  for (let t = 0; t < 4 && !buf; t++) {
    const res = await fetch(url, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }).catch(() => null);
    if (res?.ok) buf = Buffer.from(await res.arrayBuffer());
    else await new Promise((f) => setTimeout(f, 1000 * (t + 1)));
  }
  const etag = (r.e || '').replace(/"/g, '');
  const md5 = buf && createHash('md5').update(buf).digest('hex');
  if (!buf || buf.length !== Number(r.s) || (/^[0-9a-f]{32}$/.test(etag) && etag !== md5)) { bad++; continue; }
  if (etag === md5) md5ok++;
  ok++; bytes += buf.length;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
}
console.log(JSON.stringify({ objects: rows.length, ok, bad, md5ok, bytes }));
process.exit(bad ? 1 : 0);
