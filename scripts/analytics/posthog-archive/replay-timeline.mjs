#!/usr/bin/env node
// PRIOR ART: none. Nothing in the repo reads rrweb session recordings (looked in scripts/analytics and scripts/audit).
//
// Replays a recording's rrweb event stream into a short timeline: navigations, scroll runs, taps with the
// control they hit (or "not a control"), typing as a length only, pauses. No typed text is ever printed.
import fs from 'node:fs'; import zlib from 'node:zlib';
// The recordings are PRIVATE and not in this repo: <export>/recordings/<id>.json.gz on the main box (#822).
// Run: POSTHOG_EXPORT=<export dir> node scripts/analytics/posthog-archive/replay-timeline.mjs <recording id> ...
// The timeline shows control labels and page addresses, so read it on the box and do not paste it anywhere public.
const D=`${process.env.POSTHOG_EXPORT}/recordings`;
const unz=(v)=>{ if(typeof v!=='string') return v; try{ return JSON.parse(zlib.gunzipSync(Buffer.from(v,'latin1')).toString('utf8')) }catch{ try{return JSON.parse(v)}catch{return null} } };
const clean=(s)=>(s||'').replace(/\s+/g,' ').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g,'[email]').trim().slice(0,48);
export function timeline(id,maxLines=70){
  const j=JSON.parse(zlib.gunzipSync(fs.readFileSync(`${D}/${id}.json.gz`))); const evs=j.snapshots.map(s=>Array.isArray(s)?s[1]:s).filter(Boolean).sort((a,b)=>a.timestamp-b.timestamp);
  const nodes=new Map(); const add=(n,parent)=>{ if(!n||typeof n!=='object')return; nodes.set(n.id,{tag:n.tagName,attrs:n.attributes||{},text:n.type===3?n.textContent:null,parent,kids:[]}); if(parent!=null&&nodes.get(parent)) nodes.get(parent).kids.push(n.id); for(const c of n.childNodes||[]) add(c,n.id) };
  const textOf=(id,d=0)=>{const n=nodes.get(id); if(!n||d>6)return ''; if(n.text!=null) return n.text; let s=''; for(const k of n.kids){ s+=' '+textOf(k,d+1); if(s.length>80)break } return s};
  const describe=(id)=>{ let n=nodes.get(id), cur=id, hops=0; if(!n) return {label:'(unknown element)',control:false};
    while(n&&hops<8){ const t=n.tag; if(t==='button'||t==='a'||t==='input'||t==='select'||t==='textarea'||t==='summary'||t==='label'||n.attrs.role==='button'||n.attrs.role==='tab'||n.attrs.role==='link'){ const lab=n.attrs['aria-label']||clean(textOf(cur))||n.attrs.title||n.attrs.placeholder||(t==='a'?('link '+String(n.attrs.href||'').replace(/[0-9a-f]{24}/g,':id').slice(0,40)):''); return {label:`${t}${t==='input'?'['+(n.attrs.type||'text')+']':''} "${clean(lab)}"`,control:true} } cur=n.parent; n=nodes.get(cur); hops++ }
    n=nodes.get(id); return {label:`${n.tag||'text'}${n.attrs?.class?'.'+String(n.attrs.class).split(' ')[0].slice(0,24):''}${n.tag==='img'?' (image)':''} ${clean(textOf(id)).slice(0,30)?'"'+clean(textOf(id)).slice(0,30)+'"':''}`,control:false} };
  const out=[]; const t0=evs[0]?.timestamp||0; const ts=(t)=>{const s=Math.round((t-t0)/1000); return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`};
  let lastAct=t0, scroll=null, lastClick=null, w=0,h=0, rootId=null; const stats={taps:0,nonControlTaps:0,scrollUps:0,inputs:0,navs:0,repeatTaps:0,pauses:0};
  const flushScroll=()=>{ if(scroll&&Math.abs(scroll.y1-scroll.y0)>=250){ const up=scroll.y1<scroll.y0; if(up)stats.scrollUps++; out.push(`${ts(scroll.t0)} scroll ${up?'UP':'down'} ${Math.round(scroll.y0)} -> ${Math.round(scroll.y1)} px${scroll.inner?' (inside a panel)':''} over ${Math.max(1,Math.round((scroll.t1-scroll.t0)/1000))} s`) } scroll=null };
  const act=(t)=>{ if(t-lastAct>15000){ flushScroll(); out.push(`${ts(lastAct)} ... nothing for ${Math.round((t-lastAct)/1000)} s`); stats.pauses++ } lastAct=t };
  for(const e of evs){
    if(e.type===4){ flushScroll(); const u=String(e.data?.href||'').replace(/^https?:\/\/[^/]+/,'').replace(/[0-9a-f]{24}/g,':id').replace(/([?&](q|query|email|token|callbackUrl)=)[^&]*/g,'$1…').slice(0,90); if(e.data?.width){w=e.data.width;h=e.data.height} out.push(`${ts(e.timestamp)} PAGE ${u} (${w}x${h})`); stats.navs++ }
    else if(e.type===2){ const d=unz(e.data); nodes.clear(); if(d?.node){ add(d.node,null); rootId=d.node.id } }
    else if(e.type===3){ const d=e.data||{}; const src=d.source;
      if(src===0){ const adds=unz(d.adds)||[]; for(const a of adds){ if(a?.node) add(a.node,a.parentId) } const texts=unz(d.texts)||[]; for(const t of texts){const n=nodes.get(t.id); if(n) n.text=t.value} const attrs=unz(d.attributes)||[]; for(const a of attrs){const n=nodes.get(a.id); if(n&&a.attributes) Object.assign(n.attrs,a.attributes)} }
      else if(src===3){ act(e.timestamp); const inner=d.id!==rootId&&nodes.get(d.id)?.tag!=='html'; if(scroll&&scroll.inner===inner&&e.timestamp-scroll.t1<2500&&((d.y>=scroll.y1)===(scroll.y1>=scroll.y0)||Math.abs(scroll.y1-scroll.y0)<60)){ scroll.y1=d.y; scroll.t1=e.timestamp } else { flushScroll(); scroll={t0:e.timestamp,t1:e.timestamp,y0:scroll&&scroll.inner===inner?scroll.y1:d.y,y1:d.y,inner} } }
      else if(src===2&&d.type===2){ act(e.timestamp); flushScroll(); const ds=describe(d.id); stats.taps++; if(!ds.control)stats.nonControlTaps++;
        if(lastClick&&lastClick.label===ds.label&&e.timestamp-lastClick.t<1500){ lastClick.n++; lastClick.t=e.timestamp; out[lastClick.i]=`${lastClick.head} x${lastClick.n}`; if(lastClick.n===3)stats.repeatTaps++ }
        else { const head=`${ts(e.timestamp)} TAP ${ds.label}${ds.control?'':'  [not a control]'}${!ds.control&&w&&d.x!=null?' at '+Math.round(100*d.x/w)+'% across':''}`; out.push(head); lastClick={label:ds.label,t:e.timestamp,n:1,i:out.length-1,head} } }
      else if(src===5){ if(!String(d.text||'').length) continue; act(e.timestamp); const ds=describe(d.id); const last=out[out.length-1]||''; const line=`TYPE in ${ds.label.replace(/"[^"]*"$/,'')} (${String(d.text||'').length} chars)`; if(last.includes('TYPE in')) out[out.length-1]=`${last.slice(0,5)} ${line}`; else {out.push(`${ts(e.timestamp)} ${line}`); stats.inputs++} }
      else if(src===4){ if(d.width&&(Math.abs(d.width-w)>40||Math.abs(d.height-h)>120)){ out.push(`${ts(e.timestamp)} window now ${d.width}x${d.height}`); w=d.width;h=d.height } }
    }
  }
  flushScroll(); const dur=evs.length?Math.round((evs[evs.length-1].timestamp-t0)/1000):0;
  let lines=out; if(lines.length>maxLines){ const head=lines.slice(0,Math.floor(maxLines*0.6)), tail=lines.slice(-Math.floor(maxLines*0.35)); lines=[...head,`      ... ${out.length-head.length-tail.length} lines left out ...`,...tail] }
  const m=j.metadata; return {id,head:`REC ${m.start_time.slice(0,10)} dur ${dur}s active ${m.active_seconds}s clicks ${m.click_count} keys ${m.keypress_count} first ${w}x${h} | taps ${stats.taps} not-a-control ${stats.nonControlTaps} scroll-ups ${stats.scrollUps} pauses ${stats.pauses} triple-taps ${stats.repeatTaps}`,lines,stats,dur,w};
}
if(process.argv[1].endsWith('replay-timeline.mjs')){ for(const id of process.argv.slice(2)){ const t=timeline(id); console.log(t.head); console.log(t.lines.join('\n')); console.log() } }
