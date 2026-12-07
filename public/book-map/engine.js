// Book Map engine (/explore/book-map). Adapted from the Picture Map engine (public/picture-map/engine.js):
// same WebGL point layer, grid and camera; points are books, coloured by the language of the original,
// with region names at the wide view, sub-region names as you zoom, and covers once zoomed in. Data is built
// weekly by scripts/maps/book-map-weekly.sh (scripts/maps/build-book-map.py) into a new
// https://images.sourcelibrary.org/book-map/vN/; book-map/latest.json names the current one, so a rebuild
// needs no deploy.
(() => {

const ROOT = 'https://images.sourcelibrary.org/book-map/';
let DATA = window.BOOK_MAP_DATA || '';   // set it for a local test of new data
const FALLBACK = ROOT + 'v3/';          // the last hand-built version, if latest.json cannot be read
const $ = id => document.getElementById(id);
const canvas = $('c');
if (!canvas || canvas.dataset.started) return;
canvas.dataset.started = '1';
const gl = canvas.getContext('webgl2', {antialias: true, alpha: false});
if (!gl) { $('msg').textContent = 'This map needs WebGL 2, which this browser does not offer.'; return; }

const VS = `#version 300 es
in vec2 xy; in vec4 rgba; uniform vec3 uCam; uniform float uAsp, uSize, uGain, uDim; out vec3 c;
void main(){ vec2 p = (xy - uCam.xy)/(uCam.z*0.5); gl_Position = vec4(p.x, -p.y/uAsp, 0.0, 1.0); gl_PointSize = uSize;
  c = rgba.rgb*uGain*uDim; }`;
const FS = `#version 300 es
precision highp float; in vec3 c; uniform float uRing; out vec4 o;
void main(){ float r = length(gl_PointCoord - 0.5)*2.0; if (r > 1.0) discard;
  float a = uRing > 1.5 ? exp(-r*r*5.0) : uRing > 0.5 ? smoothstep(0.62, 0.74, r)*(1.0 - smoothstep(0.9, 1.0, r)) : 1.0 - r*r;
  o = vec4(c*a, a); }`;
function shader(t, s){ const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw gl.getShaderInfoLog(x); return x; }
const prog = gl.createProgram(); gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
gl.bindAttribLocation(prog, 0, 'xy'); gl.bindAttribLocation(prog, 1, 'rgba'); gl.linkProgram(prog); gl.useProgram(prog);
const U = {}; for (const n of ['uCam', 'uAsp', 'uSize', 'uGain', 'uDim', 'uRing']) U[n] = gl.getUniformLocation(prog, n);
const allBuf = gl.createBuffer(), hitBuf = gl.createBuffer(), selBuf = gl.createBuffer();

const smooth = x => { x = Math.min(1, Math.max(0, x)); return x*x*(3 - 2*x); };
const iw = () => innerWidth, ih = () => innerHeight;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
let sugg = {}, regions = [], legend = [], names = new Map();
let N = 0, XY = null, RGB = null, grid = null, box = [-1, 1, -1, 1];
let cam = {x: 0, y: 0, w: 2}, anim = null, hits = [], hitSet = new Set(), sel = null, drag = null, pinch = null;
const toMap = (sx, sy) => ({x: cam.x + (sx/iw() - 0.5)*cam.w, y: cam.y + (sy/ih() - 0.5)*cam.w*ih()/iw()});
const toScreen = (x, y) => ({x: (0.5 + (x - cam.x)/cam.w)*iw(), y: (0.5 + (y - cam.y)/(cam.w*ih()/iw()))*ih()});
// The home view fits the whole map (0.3rd to 99.7th percentile) into the space the title, search and legend leave free.
function home(){
  const phone = iw() <= 900, padL = phone ? 0 : 430, padT = phone ? 300 : 40, padB = phone ? 120 : 50;
  const aw = Math.max(200, iw() - padL - 40), ah = Math.max(200, ih() - padT - padB);
  const w = 1.04*Math.max((box[1] - box[0])*iw()/aw, (box[3] - box[2])*iw()/ah);
  const cx = padL + 20 + aw/2, cy = padT + ah/2;
  return {x: (box[0] + box[1])/2 - (cx/iw() - 0.5)*w, y: (box[2] + box[3])/2 - (cy/ih() - 0.5)*w*ih()/iw(), w};
}
const wideW = () => home().w;

function flyTo(to, dur){ anim = {from: {...cam}, to, t: 0, dur}; }
function stepAnim(dt){
  if (!anim) return;
  anim.t = Math.min(1, anim.t + dt/anim.dur);
  const e = smooth(anim.t), a = anim.from, b = anim.to;
  const w = Math.exp(Math.log(a.w) + (Math.log(b.w) - Math.log(a.w))*e);
  const k = Math.abs(Math.log(b.w/a.w)) > 0.15 ? (w - a.w)/(b.w - a.w) : e;
  cam = {x: a.x + (b.x - a.x)*k, y: a.y + (b.y - a.y)*k, w};
  if (anim.t >= 1) anim = null;
}
function zoomAt(sx, sy, k){
  const m = toMap(sx, sy), w = Math.min(wideW()*1.5, Math.max(0.0015, cam.w*k));
  cam = {x: m.x - (sx/iw() - 0.5)*w, y: m.y - (sy/ih() - 0.5)*w*ih()/iw(), w};
  $('hint').style.opacity = 0;
}

function points(buf, list, color){
  const a = new Uint8Array(list.length*12), dv = new DataView(a.buffer);
  list.forEach((i, k) => { dv.setFloat32(k*12, XY[i*2], true); dv.setFloat32(k*12 + 4, XY[i*2 + 1], true);
    a.set(color || RGB.subarray(i*4, i*4 + 4), k*12 + 8); });
  gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, a, gl.DYNAMIC_DRAW);
}
function bind(buf){ gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 12, 8); }

let last = performance.now();
function frame(now){
  const dt = Math.min(0.2, (now - last)/1000); last = now; stepAnim(dt);
  const W = Math.round(iw()*Math.min(2, devicePixelRatio)), H = Math.round(ih()*Math.min(2, devicePixelRatio));
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  gl.viewport(0, 0, W, H); gl.clearColor(0.102, 0.086, 0.071, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.uniform3f(U.uCam, cam.x, cam.y, cam.w); gl.uniform1f(U.uAsp, H/W); gl.uniform1f(U.uRing, 0);
  const px = W/iw(), zoom = wideW()/cam.w;
  bind(allBuf);
  const fit = Math.max(0.4, Math.min(1, Math.min(iw(), ih())/900))   // small screens pack the points tighter: smaller and dimmer
    *Math.min(1, Math.sqrt(16000/N));                                 // and so do many books: 44,000 added up to white (v4)
  gl.uniform1f(U.uDim, hits.length ? 0.28 : 1);
  const halo = Math.max(0, 1 - zoom/12);                  // a wide dim halo turns density into glow; it fades as covers approach
  if (halo > 0) {
    gl.uniform1f(U.uRing, 2); gl.uniform1f(U.uSize, px*26*fit); gl.uniform1f(U.uGain, 0.05*halo);
    gl.drawArrays(gl.POINTS, 0, N); gl.uniform1f(U.uRing, 0);
  }
  gl.uniform1f(U.uSize, px*Math.min(14, 2.6*fit*Math.pow(zoom, 0.55)));
  gl.uniform1f(U.uGain, Math.min(1, 0.55*fit*Math.pow(zoom, 0.3)));
  gl.drawArrays(gl.POINTS, 0, N);
  if (hits.length) {
    bind(hitBuf); gl.uniform1f(U.uDim, 1); gl.uniform1f(U.uGain, 1.1 + 0.25*Math.sin(now/600));
    gl.uniform1f(U.uSize, px*Math.min(18, 6*Math.pow(zoom, 0.4))); gl.drawArrays(gl.POINTS, 0, hits.length);
  }
  if (sel != null) { bind(selBuf); gl.uniform1f(U.uDim, 1); gl.uniform1f(U.uGain, 1); gl.uniform1f(U.uRing, 1);
    gl.uniform1f(U.uSize, px*(28 + 6*Math.sin(now/450))); gl.drawArrays(gl.POINTS, 0, 1); }
  gl.disableVertexAttribArray(1);
  covers(); places(zoom);
  requestAnimationFrame(frame);
}

// Names: the regions (level 1) at the wide view; as you zoom in they give way to the sub-regions (level 2),
// which fade out in turn as the covers arrive. Names are placed level by level, largest first; a name that
// would overlap one already placed waits until zooming in has pulled them apart.
const levelFade = (lv, zoom) => lv === 1 ? Math.max(0, Math.min(1, (4.5 - zoom)/2)) : Math.max(0, Math.min(1, (zoom - 1.6)/1.4));
function places(zoom){
  const box = $('regions'), fade = Math.max(0, Math.min(1, (14 - zoom)/5));
  box.style.opacity = hits.length ? fade*0.45 : fade;
  if (fade <= 0) return;
  const most = Math.round(7 + 9*Math.log2(1 + zoom));   // a few names at the wide view, more as you zoom
  const placed = ['title', 'search', 'chips', 'legend', 'hint'].map(id => {      // names never sit under the page's own text
    const r = $(id).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
  const hud = placed.length;
  for (const k of regionOrder) {
    const lf = regions[k].length > 4 ? levelFade(regions[k][4], zoom) : 1;
    if (lf <= 0.05 || placed.length - hud >= most) { box.children[k].style.visibility = 'hidden'; continue; }
    const r = regions[k], el = box.children[k], s = toScreen(r[0], r[1]);
    el.style.opacity = lf*(el.classList.contains('major') ? 0.78 : 0.7);
    const w = el.offsetWidth + 16, h = el.offsetHeight + 6;
    const rect = [s.x - w/2, s.y - h/2, s.x + w/2, s.y + h/2];
    const clash = rect[0] < 4 || rect[2] > iw() - 4 || rect[1] < 4 || rect[3] > ih() - 4 ||   // whole name on screen, or none
      placed.some(p => rect[0] < p[2] && rect[2] > p[0] && rect[1] < p[3] && rect[3] > p[1]);
    el.style.visibility = clash ? 'hidden' : 'visible';
    if (clash) continue;
    placed.push(rect);
    el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -50%)`;
  }
}
let regionOrder = [];

// Zoomed in far enough, the points become the books' covers.
const pool = new Map();
function visible(limit){
  const a = toMap(0, 0), b = toMap(iw(), ih()), {G, x0, y0, cs, cells} = grid, out = [];
  const gx0 = Math.max(0, Math.floor((a.x - x0)/cs)), gx1 = Math.min(G, Math.floor((b.x - x0)/cs));
  const gy0 = Math.max(0, Math.floor((a.y - y0)/cs)), gy1 = Math.min(G, Math.floor((b.y - y0)/cs));
  if ((gx1 - gx0 + 1)*(gy1 - gy0 + 1) > 2500) return null;
  for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) for (const i of cells.get(gx + gy*(G + 1)) || []) {
    const x = XY[i*2], y = XY[i*2 + 1];
    if (x >= a.x && x <= b.x && y >= a.y && y <= b.y) { out.push(i); if (out.length > limit) return null; } }
  return out;
}
const coverSize = n => Math.max(30, Math.min(200, 1000/Math.sqrt(n + 1)));
function covers(){
  const box = $('thumbs');
  const vis = grid ? visible(420) : null;
  const want = new Set(vis || []);
  for (const [i, im] of pool) if (!want.has(i)) { im.remove(); pool.delete(i); }
  if (!vis) return;
  const h = coverSize(vis.length), w = h*0.72;
  for (const i of vis) {
    let im = pool.get(i);
    if (!im) { im = new Image(); im.alt = ''; im.onload = () => im.classList.add('on');
      info(i).then(nf => { if (nf.thumb) im.src = nf.thumb; }); box.appendChild(im); pool.set(i, im); }
    const s = toScreen(XY[i*2], XY[i*2 + 1]);
    im.style.left = s.x + 'px'; im.style.top = s.y + 'px'; im.style.width = w + 'px'; im.style.height = h + 'px';
    im.style.borderColor = `rgb(${RGB[i*4]},${RGB[i*4 + 1]},${RGB[i*4 + 2]})`;
    im.classList.toggle('hit', hitSet.has(i)); im.style.zIndex = hitSet.has(i) ? 2 : 1;
  }
}

// ---- input: mouse wheel, drag, and two-finger pinch on phones ----
canvas.addEventListener('wheel', ev => {
  ev.preventDefault(); anim = null;
  zoomAt(ev.clientX, ev.clientY, Math.exp(Math.max(-0.5, Math.min(0.5, ev.deltaY*(ev.ctrlKey ? 0.01 : 0.0018)))));
}, {passive: false});
const touches = new Map();
canvas.addEventListener('pointerdown', ev => {
  touches.set(ev.pointerId, {x: ev.clientX, y: ev.clientY}); canvas.setPointerCapture(ev.pointerId);
  if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch = {d: Math.hypot(a.x - b.x, a.y - b.y)}; drag = null; return; }
  drag = {x: ev.clientX, y: ev.clientY, cam: {...cam}, moved: false};
});
canvas.addEventListener('pointermove', ev => {
  if (touches.has(ev.pointerId)) touches.set(ev.pointerId, {x: ev.clientX, y: ev.clientY});
  if (pinch && touches.size === 2) {
    const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    anim = null; zoomAt((a.x + b.x)/2, (a.y + b.y)/2, pinch.d/d); pinch.d = d; return;
  }
  if (drag && (drag.moved || Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) > 5)) {
    drag.moved = true; anim = null; canvas.classList.add('drag');
    cam = {...cam, x: drag.cam.x - (ev.clientX - drag.x)/iw()*cam.w, y: drag.cam.y - (ev.clientY - drag.y)/iw()*cam.w};
  }
  if (ev.pointerType === 'mouse') tip(ev);
});
canvas.addEventListener('pointerup', ev => {
  touches.delete(ev.pointerId); if (touches.size < 2) pinch = null;
  const d = drag; drag = null; canvas.classList.remove('drag');
  if (d && !d.moved) { const i = nearest(ev.clientX, ev.clientY, ev.pointerType === 'mouse' ? 10 : 22); if (i != null) open(i); else closePanel(); }
});
canvas.addEventListener('pointercancel', ev => { touches.delete(ev.pointerId); pinch = null; drag = null; });
canvas.addEventListener('pointerleave', () => { $('tip').style.opacity = 0; });

function nearest(sx, sy, radius){
  if (!grid) return null;
  const vis = visible(420);
  if (vis) {
    const h = coverSize(vis.length), w = h*0.72;
    let best = null, bd = Infinity;
    for (const i of vis) { const s = toScreen(XY[i*2], XY[i*2 + 1]);
      if (Math.abs(s.x - sx) < w/2 && Math.abs(s.y - sy) < h/2) { const d = Math.hypot(s.x - sx, s.y - sy); if (d < bd) { bd = d; best = i; } } }
    return best;
  }
  const m = toMap(sx, sy), r = radius/iw()*cam.w, {G, x0, y0, cs, cells} = grid;
  let best = null, bd = r*r;
  const gx0 = Math.floor((m.x - r - x0)/cs), gx1 = Math.floor((m.x + r - x0)/cs), gy0 = Math.floor((m.y - r - y0)/cs), gy1 = Math.floor((m.y + r - y0)/cs);
  if ((gx1 - gx0 + 1)*(gy1 - gy0 + 1) > 400) return null;
  for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) for (const i of cells.get(gx + gy*(G + 1)) || []) {
    const dx = XY[i*2] - m.x, dy = XY[i*2 + 1] - m.y, d = dx*dx + dy*dy; if (d < bd) { bd = d; best = i; } }
  return best;
}
const shards = new Map(), SHARD = 3000;
async function info(i){
  const k = Math.floor(i/SHARD);
  if (!shards.has(k)) shards.set(k, fetch(`${DATA}labels/${k}.json`).then(r => r.json()));
  const [title, year, link, thumb, author, lang, region, sub] = (await shards.get(k))[i - k*SHARD] || [];
  return {title: title || 'Untitled', year, link: link ? 'https://sourcelibrary.org' + link : '', thumb, author, lang, region, sub};
}
const byline = nf => [nf.author, nf.year, nf.lang].filter(Boolean).join(' · ');
let tipFor = null;
async function tip(ev){
  const t = $('tip');
  if (drag && drag.moved) { t.style.opacity = 0; return; }
  const i = nearest(ev.clientX, ev.clientY, 10);
  if (i == null) { t.style.opacity = 0; tipFor = null; return; }
  Object.assign(t.style, {left: Math.min(iw() - 250, ev.clientX + 18) + 'px', top: Math.min(ih() - 120, ev.clientY + 18) + 'px'});
  if (tipFor === i) return; tipFor = i;
  const nf = await info(i); if (tipFor !== i) return;
  t.innerHTML = `<b>${esc(nf.title)}</b><span>${esc(byline(nf))}</span>`; t.style.opacity = 1;
}

async function open(i){
  sel = i; points(selBuf, [i], [201, 168, 108, 255]);
  const nf = await info(i);
  $('pimg').src = nf.thumb || ''; $('pimg').style.display = nf.thumb ? '' : 'none';
  $('ptitle').textContent = nf.title; $('pdesc').textContent = byline(nf); $('plink').href = nf.link || '#';
  const place = [names.get('s' + nf.sub), names.get('r' + nf.region)].filter(Boolean);
  $('pplace').textContent = place.length ? 'On the map: ' + place.join(', in ') : '';
  $('pnear').onclick = ev => { ev.preventDefault(); similar(i); };
  $('panel').classList.add('open'); $('tip').style.opacity = 0;
  const s = toScreen(XY[i*2], XY[i*2 + 1]);
  if (iw() > 700 && s.x > iw() - 420) flyTo({x: XY[i*2] + 0.18*cam.w, y: cam.y, w: cam.w}, 0.6);
}
function closePanel(){ sel = null; $('panel').classList.remove('open'); }
$('close').onclick = closePanel;

// ---- search: a word lights up the books whose pages speak most of it ----
function showHits(list, label, fly = true){
  hits = list; hitSet = new Set(list); points(hitBuf, list, null);
  $('count').textContent = list.length ? label : '';
  if (!list.length || !fly) return;
  const top = list.slice(0, 60), xs = top.map(i => XY[i*2]).sort((a, b) => a - b), ys = top.map(i => XY[i*2 + 1]).sort((a, b) => a - b);
  const cx = xs[xs.length >> 1], cy = ys[ys.length >> 1];
  const spread = Math.max(0.04, (xs[Math.floor(xs.length*0.85)] - xs[Math.floor(xs.length*0.15)])*2.5);
  flyTo({x: cx, y: cy, w: Math.min(wideW(), spread)}, 2.2);
}
function chips(){
  const w = Object.keys(sugg).sort(() => Math.random() - 0.5).slice(0, 8);
  $('chips').innerHTML = w.map(x => `<button>${esc(x)}</button>`).join('');
  $('chips').querySelectorAll('button').forEach(b => b.onclick = () => { $('q').value = b.textContent; search(); });
}
let qTimer = null;
$('q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(search, 450); });
$('q').addEventListener('keydown', ev => { if (ev.key === 'Enter') { clearTimeout(qTimer); search(); } if (ev.key === 'Escape') { $('q').value = ''; search(); } });
function search(){
  const q = $('q').value.trim().toLowerCase();
  activeLang(null);
  if (!q) { showHits([], ''); flyTo(home(), 1.8); return; }
  const words = Object.keys(sugg);
  const w = words.find(x => x === q) || words.find(x => x.startsWith(q)) || words.find(x => x.includes(q)) || words.find(x => q.includes(x));
  if (!w) { showHits([], ''); $('count').textContent = 'not among the ready-made searches yet: try one below'; return; }
  if (w !== q) $('q').value = w;
  showHits(sugg[w], `the ${sugg[w].length} books closest to “${w}”`);
}
function similar(i){
  const x = XY[i*2], y = XY[i*2 + 1], d = [];
  for (let k = 0; k < N; k++) { const dx = XY[k*2] - x, dy = XY[k*2 + 1] - y; d.push([dx*dx + dy*dy, k]); }
  d.sort((a, b) => a[0] - b[0]); $('q').value = ''; activeLang(null);
  showHits(d.slice(0, 80).map(e => e[1]), 'the 80 books nearest this one');
}

// ---- legend: tap a language to light up its books ----
let langOn = null;
function activeLang(k){
  langOn = k;
  [...$('legend').children].forEach((el, j) => el.classList.toggle('on', j === k));
}
function drawLegend(){
  $('legend').innerHTML = legend.map(([name, c, n]) =>
    `<button><i style="background:rgb(${c.join(',')})"></i>${esc(name)} <small>${n.toLocaleString('en')}</small></button>`).join('');
  [...$('legend').children].forEach((el, k) => el.onclick = () => {
    if (langOn === k) { activeLang(null); showHits([], ''); return; }
    const [r, g, b] = legend[k][1], list = [];
    for (let i = 0; i < N; i++) if (RGB[i*4] === r && RGB[i*4 + 1] === g && RGB[i*4 + 2] === b) list.push(i);
    $('q').value = ''; showHits(list, `${list.length.toLocaleString('en')} books first written in ${legend[k][0]}`, false); activeLang(k);
  });
}

// ---- start ----
(async () => {
  try {
    if (!DATA) {
      try {   // the pointer is short-lived in caches; each version's files never change
        const p = await fetch(ROOT + 'latest.json', {cache: 'no-cache'}).then(r => r.ok ? r.json() : null);
        DATA = p && /^v\d+$/.test(p.version) ? ROOT + p.version + '/' : FALLBACK;
      } catch { DATA = FALLBACK; }
    }
    const [buf, sg, rg, lg, meta] = await Promise.all(['map.bin', 'suggestions.json', 'regions.json', 'legend.json', 'meta.json']
      .map(f => fetch(DATA + f).then(r => { if (!r.ok) throw new Error(f); return f.endsWith('.bin') ? r.arrayBuffer() : r.json(); })));
    sugg = sg; regions = rg; legend = lg; chips(); drawLegend();
    N = buf.byteLength/12; const dv = new DataView(buf); XY = new Float32Array(N*2); RGB = new Uint8Array(N*4);
    for (let i = 0; i < N; i++) { XY[i*2] = dv.getFloat32(i*12, true); XY[i*2 + 1] = dv.getFloat32(i*12 + 4, true);
      for (let c = 0; c < 4; c++) RGB[i*4 + c] = dv.getUint8(i*12 + 8 + c); }
    const xs = [], ys = []; for (let i = 0; i < N; i += 3) { xs.push(XY[i*2]); ys.push(XY[i*2 + 1]); }
    xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
    const pct = (v, f) => v[Math.floor(v.length*f)];
    box = [pct(xs, 0.003), pct(xs, 0.997), pct(ys, 0.003), pct(ys, 0.997)];
    gl.bindBuffer(gl.ARRAY_BUFFER, allBuf); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
    const G = 160, cells = new Map(); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < N; i++) { x0 = Math.min(x0, XY[i*2]); y0 = Math.min(y0, XY[i*2 + 1]); x1 = Math.max(x1, XY[i*2]); y1 = Math.max(y1, XY[i*2 + 1]); }
    const cs = Math.max(x1 - x0, y1 - y0)/G;
    for (let i = 0; i < N; i++) { const k = Math.floor((XY[i*2] - x0)/cs) + Math.floor((XY[i*2 + 1] - y0)/cs)*(G + 1);
      let a = cells.get(k); if (!a) cells.set(k, a = []); a.push(i); }
    grid = {G, x0, y0, cs, cells};
    // Regions are lettered like a map's regions, sub-regions like its towns. A file without levels (v1-v3) letters its ten biggest as regions.
    const lv = r => r[4] || 1;
    regionOrder = regions.map((r, k) => k).sort((a, b) => lv(regions[a]) - lv(regions[b]) || regions[b][3] - regions[a][3]);
    const rank = new Map(regionOrder.map((k, j) => [k, j]));
    const major = k => regions[k].length > 4 ? lv(regions[k]) === 1 : rank.get(k) < 10;
    $('regions').innerHTML = regions.map((r, k) => `<span class="${major(k) ? 'major' : 'minor'}">${esc(r[2])}</span>`).join('');
    for (const r of regions) if (r[5]) names.set(r[5], r[2]);
    $('sub').textContent = `${N.toLocaleString('en')} books, placed near the books about similar things, coloured by the language each was first written in.`;
    const h0 = home(); cam = {...h0, w: h0.w*1.6}; flyTo(h0, 3);
    $('msg').style.display = 'none';
    const q = new URLSearchParams(location.search).get('q'); if (q) { $('q').value = q; setTimeout(search, 1200); }
    requestAnimationFrame(frame);
  } catch (e) {
    $('msg').textContent = 'The map could not load. Try again in a moment.';
  }
})();

})();
