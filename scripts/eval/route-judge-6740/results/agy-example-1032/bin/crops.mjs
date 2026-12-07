// PRIOR ART: /data/scratch/sl/jobs/speculum-reread-1004/bin (the #1004 judge, reused) and scripts/eval/route-judge-6740/paired-arm.mjs — this file is the #1032 job's copy, kept so the run can be repeated; paired-arm.mjs scores, it does not judge multi-arm packets
// Leaf + six overlapping enlarged crops per page, as the #1004 judge made them. Usage: crops.mjs <ids.json> <wsRoot>
import fs from 'node:fs'; import { createRequire } from 'node:module';
const W = '/data/scratch/sl/sourcelibrary/.claude/worktrees/job-agy-example-1032';
const req = createRequire(W + '/package.json'); const sharp = req('sharp'); const { MongoClient } = req('mongodb');
const { getPageSource } = await import(W + '/scripts/lib/page-image-url.mjs');
const [idsFile, root] = process.argv.slice(2); const ids = JSON.parse(fs.readFileSync(idsFile, 'utf8'));
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const pages = await c.db('bookstore').collection('pages').find({ id: { $in: ids } }).toArray(); await c.close();
for (const pg of pages) {
  const cwd = `${root}/${pg.id}`; if (fs.existsSync(cwd + '/r3c2.jpg')) continue; fs.mkdirSync(cwd, { recursive: true });
  const buf = Buffer.from(await (await fetch(getPageSource(pg))).arrayBuffer()); const m = await sharp(buf).metadata();
  await sharp(buf).resize({ width: 2000, height: 2000, fit: 'inside' }).jpeg({ quality: 88 }).toFile(cwd + '/page.jpg');
  const cw = Math.round(m.width * 0.55), chh = Math.round(m.height * 0.38);
  for (let r = 0; r < 3; r++) for (let col = 0; col < 2; col++) {
    const left = col ? m.width - cw : 0, top = Math.min(m.height - chh, Math.round(r * (m.height - chh) / 2));
    await sharp(buf).extract({ left, top, width: cw, height: chh }).resize({ width: 2000, height: 2000, fit: 'inside' }).jpeg({ quality: 90 }).toFile(`${cwd}/r${r + 1}c${col + 1}.jpg`);
  }
  console.log('crops', pg.page_number, pg.id);
}
