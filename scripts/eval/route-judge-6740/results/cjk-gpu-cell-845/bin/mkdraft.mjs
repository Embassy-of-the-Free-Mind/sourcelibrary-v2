// PRIOR ART: the #845 agy cell test's bin/ (cloudlayer job import-early-cjk-845) — this is its copy for the GPU arms, kept as the run's record; run from $JOB_SCRATCH, not from the repo.
import fs from 'fs'; import crypto from 'crypto';
const R='/root/jobs/cjk-gpu-cell-845';
const s=JSON.parse(fs.readFileSync(R+'/cell/sample.json','utf8'));
const run=JSON.parse(fs.readFileSync(R+'/paddle/run.json','utf8'));
const out={_engine:{name:'paddleocr-vl',model:'PaddleOCR-VL-1.6-0.9B',...run,layout:0}}; const ids=[];
for(const r of s){ if(r.excluded||r.cell==='jms') continue;
  const f=`${R}/paddle/out/${r.unit}/leaf.txt`; if(!fs.existsSync(f)){console.log('missing',r.unit);continue;}
  const buf=fs.readFileSync(r.leaf_file); const sha=crypto.createHash('sha256').update(buf).digest('hex');
  if(sha!==r.leaf_sha256) console.log('SHA MISMATCH',r.unit);
  fs.copyFileSync(r.leaf_file,`${R}/agy/img/${r.page_id}.jpg`);
  out[r.page_id]={text:fs.readFileSync(f,'utf8').trim(),image_sha256:sha}; ids.push(r.page_id);}
fs.writeFileSync(R+'/agy/gpu-draft.json',JSON.stringify(out)); fs.writeFileSync(R+'/agy/ids.json',JSON.stringify(ids));
console.log(ids.length,'drafts');
