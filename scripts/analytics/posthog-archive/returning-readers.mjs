#!/usr/bin/env node
// PRIOR ART: scripts/analytics/posthog-archive/export.mjs: it asks PostHog for aggregates by month.
// This one cannot be an aggregate query: it joins one visitor's visits over months, so it reads the
// private event download (#822) and writes counts only.
//
// Returning readers among visitors who pressed Accept on the cookie bar (the only visitors with a
// PostHog id that lasted past one page load). Output: returning-accepters.json's `result` block.
//
// The event download is PRIVATE (IP addresses, person ids) and is not in this repo:
//   /mnt/HC_Volume_105839809/posthog-export-2026-11/events/YYYY-MM.jsonl.gz   (main box, root only)
// The working table this writes holds person ids too, so POSTHOG_WORK must be outside the repo.
//
// Run: POSTHOG_EXPORT=/mnt/HC_Volume_105839809/posthog-export-2026-11 POSTHOG_WORK=/some/private/dir \
//        node scripts/analytics/posthog-archive/returning-readers.mjs
import fs from 'node:fs'; import zlib from 'node:zlib'; import readline from 'node:readline';
const EXPORT = process.env.POSTHOG_EXPORT, WORK = process.env.POSTHOG_WORK;
if (!EXPORT || !WORK || WORK.includes('/sourcelibrary')) { console.error('Set POSTHOG_EXPORT and POSTHOG_WORK (a private directory outside the repo).'); process.exit(1); }
const LITE = `${WORK}/lite.jsonl`;

// Step 1: one pass over the download into a compact table (pageviews, clicks, Accept presses).
if (!fs.existsSync(LITE)) {
  const D=`${EXPORT}/events`; const out=fs.createWriteStream(LITE);
  const ACC=/^button\.bg-white\/15\.hover:bg-white\/25\.px-4\.py-1\.5\.rounded\.text-sm\.text-white\.transition-colors:[^;]*nth-child="2"/;
  let n=0,kept=0;
  for(const f of fs.readdirSync(D).filter(f=>/^2026-(0[6-9]|1[01])\.jsonl\.gz$/.test(f)).sort()){
    for await(const line of readline.createInterface({input:fs.createReadStream(D+'/'+f).pipe(zlib.createGunzip()),crlfDelay:Infinity})){
      n++; const e=JSON.parse(line); const p=e.properties||{}; if(!['sourcelibrary.org','www.sourcelibrary.org'].includes(p.$host)) continue;
      let k=null; if(e.event==='$pageview') k='pv'; else if(e.event==='$autocapture'){ const ec=e.elements_chain||''; if(ACC.test(ec)&&ec.includes('slide-in-from-bottom')) k='acc'; else k='c' } else if(e.event==='$pageleave') k='pl'; else continue;
      const row={k,t:e.timestamp,p:e.person_id,d:e.distinct_id,s:p.$session_id};
      if(k==='pv'||k==='acc'){ row.path=p.$pathname; row.ref=p.$referring_domain; row.utm=(/[?&]utm_source=([A-Za-z0-9_.-]+)/.exec(p.$current_url||'')||[])[1]||''; row.dev=p.$device_type; row.lang=(p.$browser_language||'').slice(0,2).toLowerCase(); row.cc=p.$geoip_country_code||''; row.os=p.$os; row.br=p.$browser }
      out.write(JSON.stringify(row)+'\n'); kept++;
    }
    console.log(f,n,kept);
  }
  out.end(); await new Promise(r=>out.on('finish',r));
}

// Step 2: visits per Accepter. A visit ends after 6 hours with no event.
const GAP=6*3600e3; const END=Date.parse('2026-11-24T00:00:00Z'); const ACC_FROM=Date.parse('2026-06-01T00:00:00Z'), ACC_TO=Date.parse('2026-11-23T00:00:00Z'); // implied consent began 11-23 (#799)
const P=new Map(); // person -> {t0, dev, pv:[...]}
const pass=async(fn)=>{for await(const l of readline.createInterface({input:fs.createReadStream(LITE),crlfDelay:Infinity})) fn(JSON.parse(l))};
await pass(r=>{ if(r.k!=='acc')return; const t=Date.parse(r.t); if(t<ACC_FROM||t>=ACC_TO)return; const x=P.get(r.p); if(!x||t<x.t0) P.set(r.p,{t0:t,dev:r.dev,lang:r.lang,cc:r.cc,os:r.os,pv:x?.pv||[],dids:new Set()}) });
await pass(r=>{ const x=P.get(r.p); if(!x)return; x.dids.add(r.d); const t=Date.parse(r.t); if(t>=END)return; (x.act??=[]).push(t); if(r.k!=='pv')return; x.pv.push({t,path:r.path||'',ref:r.ref||'',utm:r.utm||''}) });
const day=(t)=>Math.floor(t/86400e3); const ptype=(p)=>/^(\/[a-z]{2})?\/book\/[^/]+\/?$/.test(p)?'book front page':/^(\/[a-z]{2})?\/book\/[^/]+\/(page|read)/.test(p)?'reader page':/^(\/[a-z]{2})?\/?$/.test(p)?'homepage':/^(\/[a-z]{2})?\/collections/.test(p)?'collection':/^(\/[a-z]{2})?\/search/.test(p)?'search':/^(\/[a-z]{2})?\/(gallery|artwork|image)/.test(p)?'gallery or image':/^(\/[a-z]{2})?\/auth\//.test(p)?'sign-in pages':/^(\/[a-z]{2})?\/(account|welcome|library|shelf)/.test(p)?'account pages':'other';
const book=(p)=>(/^(?:\/[a-z]{2})?\/book\/([^/?#]+)/.exec(p)||[])[1]||'';
const src=(v)=>v.utm==='chatgpt.com'||v.ref==='chatgpt.com'?'ChatGPT':v.utm?'campaign link (utm)':/google\.|bing\.|duckduckgo|yandex|ya\.ru|baidu|ecosia|brave|yahoo|qwant|startpage|googlequicksearchbox/.test(v.ref)?'search engine':/instagram|facebook|threads|t\.co$|twitter|x\.com|reddit|vk\.|youtube|linkedin|pinterest|tiktok|telegram|t\.me/.test(v.ref)?'social':/accounts\.google|mail|gmail|android\.gm|outlook/.test(v.ref)?'mail or sign-in':v.ref==='$direct'||v.ref===''?'no referrer':/sourcelibrary\.org$/.test(v.ref)?'no referrer':'another site';
const inc=(o,k,n=1)=>{o[k]=(o[k]||0)+n}; const med=(a)=>{a=[...a].sort((x,y)=>x-y); return a.length?a[Math.floor((a.length-1)/2)]:null}; const q=(a,p)=>{a=[...a].sort((x,y)=>x-y); return a.length?a[Math.min(a.length-1,Math.floor(p*a.length))]:null};
const R={accepters:0,by_month:{},by_device:{},by_first_source:{},gap:{},gaps:[],return_days_hist:{},return_first_page:{},return_source:{},return_book:{},per_month_days:[],signed_in:{accepters:0,returned:0},follow30:{n:0,ret30:0,phone_n:0,phone_ret30:0,other_n:0,other_ret30:0},follow7:{n:0,ret7:0},lang:{},heavy:0,top_return_books:{}};
for(const [pid,x] of P){ x.pv.sort((a,b)=>a.t-b.t); const d0=day(x.t0); const after=x.pv.filter(v=>v.t>=x.t0-3600e3); const first=after[0]; if(!first) continue;
  const act=(x.act||[]).filter(t=>t>=x.t0-3600e3).sort((a,b)=>a-b); const starts=[]; let last=-1e18; for(const t of act){ if(t-last>=GAP) starts.push(t); last=t } // visits: 6 h without any event ends one
  const vis=(t)=>{let i=0; while(i+1<starts.length&&starts[i+1]<=t)i++; return i}; for(const v of after) v.vi=vis(v.t);
  const days=[...new Set(after.map(v=>v.vi))].sort((a,b)=>a-b).filter(i=>i>0); const utcDays=[...new Set(after.map(v=>day(v.t)))].filter(d=>d>d0); if(utcDays.length) R.returned_utc_day=(R.returned_utc_day||0)+1; const ret=days.length>0; const dev=x.dev==='Mobile'?'phone':'desktop or tablet'; const ym=new Date(x.t0).toISOString().slice(0,7);
  if(days.length>120) {R.heavy++; continue} // not a reader
  R.accepters++; const signed=[...x.dids].some(d=>!/^[0-9a-f]{8}-/.test(d)); if(signed){R.signed_in.accepters++; if(ret)R.signed_in.returned++}
  for(const [o,k] of [[R.by_month,ym],[R.by_device,dev],[R.by_first_source,src(first)],[R.lang,['en','es','ru','zh','pt','fr','de','nl','it','ar','uk'].includes(x.lang)?x.lang:'other']]){ o[k]??={accepters:0,returned:0,return_days:0}; o[k].accepters++; if(ret){o[k].returned++; o[k].return_days+=days.length} }
  const fu=day(END)-1-d0; if(fu>=30){R.follow30.n++; const r30=ret&&(starts[days[0]]-x.t0)/86400e3<=30; if(r30)R.follow30.ret30++; if(dev==='phone'){R.follow30.phone_n++; if(r30)R.follow30.phone_ret30++} else {R.follow30.other_n++; if(r30)R.follow30.other_ret30++}} if(fu>=7){R.follow7.n++; if(ret&&(starts[days[0]]-x.t0)/86400e3<=7)R.follow7.ret7++}
  if(!ret) continue;
  const g=(starts[days[0]]-x.t0)/86400e3; R.gaps.push(+g.toFixed(2)); inc(R.gap,g<1?'under 1 day':g<3?'1-3 days':g<7?'3-7 days':g<14?'7-14 days':g<30?'14-30 days':g<60?'30-60 days':'60+ days');
  inc(R.return_days_hist,days.length===1?'1':days.length<=4?'2-4':days.length<=9?'5-9':days.length<=19?'10-19':'20+');
  const months={}; for(const d of days) inc(months,new Date(starts[d]).toISOString().slice(0,7)); for(const m in months) R.per_month_days.push(months[m]);
  const seen=new Set(after.filter(v=>v.vi===0).map(v=>book(v.path)).filter(Boolean));
  for(const d of days){ const vs=after.filter(v=>v.vi===d); const f=vs[0]; inc(R.return_first_page,ptype(f.path)); inc(R.return_source,src(f)); const bs=[...new Set(vs.map(v=>book(v.path)).filter(Boolean))];
    inc(R.return_book, !bs.length?'no book page that day':bs.some(b=>seen.has(b))?(bs.some(b=>!seen.has(b))?'a book opened before and a new one':'only a book opened before'):'only a new book'); for(const b of bs){ if(!R.top_return_books[b]) R.top_return_books[b]=new Set(); R.top_return_books[b].add(pid); seen.add(b)} }
}
const g=R.gaps; R.gap_days={median:med(g),p25:q(g,.25),p75:q(g,.75),p90:q(g,.9),n:g.length}; delete R.gaps;
const pm=R.per_month_days; R.return_days_per_active_month={mean:+(pm.reduce((s,x)=>s+x,0)/pm.length).toFixed(2),median:med(pm),p90:q(pm,.9),reader_months:pm.length,share_one_day:+(pm.filter(x=>x===1).length/pm.length).toFixed(3)}; delete R.per_month_days;
R.top_return_books=Object.entries(R.top_return_books).map(([b,s])=>({book:b,returning_readers:s.size})).sort((a,b)=>b.returning_readers-a.returning_readers).filter(r=>r.returning_readers>=5).slice(0,40);
R.returned=Object.values(R.by_device).reduce((s,x)=>s+x.returned,0);
fs.writeFileSync(`${WORK}/returning-accepters-result.json`,JSON.stringify(R,null,1)); const {top_return_books,...rest}=R; console.log(JSON.stringify(rest)); console.log(JSON.stringify(top_return_books.slice(0,15)));
