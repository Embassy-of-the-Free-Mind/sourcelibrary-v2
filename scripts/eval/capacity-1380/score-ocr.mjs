#!/usr/bin/env node
// v3#1380: CER of each engine's page read against the test-set-264 reference, and usable = CER under the router floor
// (quality-bars.json: 0.15 print, 0.25 manuscript). No model call.
//
// PRIOR ART: scripts/eval/benchmark-score.mjs: normAlpha, normCJK and the Greek-letters rule are copied from it
//   unchanged (it is a script over a bench tree, not a library, and its tree layout is per engine per stratum);
//   scripts/eval/cli-ocr-fix-6523/score-round.mjs (a failed or empty read counts, CER 1).
//
//   node scripts/eval/capacity-1380/score-ocr.mjs --out=DIR   -> DIR/ocr-scores.jsonl, prints the summary
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { levenshtein } from '../lib/metrics.mjs';
import { stripMarkupTags } from '../../lib/strip-markup-tags.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
export const ENGINES = ['agy', 'haiku', 'sonnet', 'opus'];
export const FLOOR = { print: 0.15, manuscript: 0.25 };
const CAP = 6000;

function normAlpha(s) {
  return stripMarkupTags(String(s || '')
    .replace(/<(warning|meta|image-desc|figure|note|scan-quality|language|page-type|columns|detected-images|vocab)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '))
    .replace(/```[a-z]*/g, ' ')
    .normalize('NFC').toLowerCase().replace(/ſ/g, 's').replace(/[’‘ʼ`´]/g, "'").replace(/[“”„]/g, '"')
    .replace(/[‐‑‒–—―¬]/g, '-').replace(/(\p{L})-\s*\n\s*/gu, '$1')
    .replace(/\s+/g, ' ').trim();
}
const lettersOnly = (s) => s.replace(/[^\p{L}\p{N}]+/gu, '');
const greekOnly = (s) => s.replace(/[^\p{Script=Greek}]+/gu, '');
const KYU_SHIN = '氣気觸触發発傳伝禮礼醫医體体國国學学會会當当對対經経藥薬寶宝齊斉齋斎變変邊辺圓円廣広應応惡悪榮栄營営藝芸壓圧鹽塩澤沢擇択譯訳驛駅釋釈澁渋濕湿實実寫写收収從従縱縦讀読續続賣売讓譲亂乱亞亜圍囲爲為僞偽衞衛舊旧兒児條条處処與与齒歯齡齢壽寿圖図團団晝昼點点黨党燈灯獨独樂楽靈霊勞労勵励歷歴曆暦龍竜隸隷兩両獵猟錄録麥麦滿満萬万默黙彌弥譽誉餘余豫予嚴厳髓髄隨随數数樞枢聲声靜静濟済劑剤攝摂淺浅錢銭賤賎踐践纖繊專専戰戦禪禅單単彈弾斷断遲遅廳庁徵徴聽聴鎭鎮鐵鉄轉転屆届縣県驗験險険檢検劍剣顯顕權権勸勧觀観歡歓鑛鉱鑄鋳絲糸獸獣敍叙將将奬奨狀状乘乗剩剰淨浄燒焼稱称證証囑嘱眞真盡尽竊窃說説拜拝廢廃佛仏拂払辯弁辨弁步歩豐豊每毎黑黒龜亀假仮價価繪絵壞壊懷懐覺覚舉挙歸帰據拠徑径輕軽莖茎繼継惠恵鷄鶏缺欠儉倹圈圏獻献效効號号碎砕櫻桜參参慘惨產産蠶蚕贊賛殘残辭辞肅粛緖緒涉渉疊畳醉酔雙双壯壮莊荘裝装藏蔵臟臓總総騷騒增増屬属帶帯滯滞臺台擔担膽胆蟲虫貳弐惱悩腦脳霸覇髮髪拔抜晚晩蠻蛮濱浜搖揺樣様謠謡來来賴頼覽覧樓楼灣湾淚涙沒没稻稲廐厩冨富鬪闘關関陷陥隱隠靑青淸清敎教卽即槪概旣既溉漑硏研卷巻內内册冊咒呪曾曽溫温縕緼醬醤獎奨妝粧姊姉曉暁迴回廻回瀧滝籠篭鬭闘';
const KYU = new Map(); for (let i = 0; i + 1 < KYU_SHIN.length; i += 2) KYU.set(KYU_SHIN[i], KYU_SHIN[i + 1]);
function normCJK(s) {
  let o = ''; for (const ch of String(s || '')) o += KYU.get(ch) || ch;
  return [...stripMarkupTags(o).normalize('NFC')].filter((c) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}〇]/u.test(c)).join('');
}
export function prep(text, language) {
  if (language === 'Chinese') return normCJK(text).slice(0, CAP);
  const n = normAlpha(text).slice(0, CAP);
  return language === 'Greek' ? greekOnly(n) : lettersOnly(n);
}
export function cerOf(read, ref, language) {
  const h = prep(read, language), r = prep(ref, language);
  if (!r.length) return null;
  return Math.min(1, levenshtein([...h], [...r]) / r.length);
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
if (OUT && process.argv[1]?.endsWith('score-ocr.mjs')) {
  const set = JSON.parse(fs.readFileSync(path.join(OUT, 'ocr-set.json'), 'utf8'));
  const rows = [];
  for (const it of set) {
    const ref = fs.readFileSync(path.join(ROOT, it.ref.path), 'utf8');
    for (const eng of ENGINES) {
      const dir = path.join(OUT, 'ocr', eng);
      const meta = readJson(path.join(dir, `${it.page_id}.meta.json`));
      const txt = fs.existsSync(path.join(dir, `${it.page_id}.txt`)) ? fs.readFileSync(path.join(dir, `${it.page_id}.txt`), 'utf8') : '';
      const read = Boolean(meta && meta.exit === 0 && txt.trim() && !meta.chatter);
      const cer = read ? cerOf(txt, ref, it.language) : 1;
      const floor = FLOOR[it.kind === 'manuscript' ? 'manuscript' : 'print'];
      rows.push({ row: it.row, page_id: it.page_id, book_id: it.book_id, language: it.language, kind: it.kind, engine: eng, called: Boolean(meta), read, cer: cer == null ? null : +cer.toFixed(4), usable: cer != null && cer <= floor,
        image_sha_ok: meta?.image_sha256 ? meta.image_sha256 === it.image_sha256 : null, usage: meta?.call_usage ?? meta?.usage ?? null, error: meta?.error_class ?? meta?.chatter ?? null });
    }
  }
  fs.writeFileSync(path.join(OUT, 'ocr-scores.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  for (const eng of ENGINES) {
    const rs = rows.filter((r) => r.engine === eng && r.called);
    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
    console.log(eng, `called ${rs.length}, read ${rs.filter((r) => r.read).length}, usable ${rs.filter((r) => r.usable).length}, median CER ${med(rs.map((r) => r.cer ?? 1))}, image sha mismatches ${rs.filter((r) => r.image_sha_ok === false).length}`);
    for (const lang of ['Latin', 'Chinese', 'other']) {
      const ls = rs.filter((r) => (lang === 'other' ? !['Latin', 'Chinese'].includes(r.language) : r.language === lang));
      console.log(`   ${lang}: usable ${ls.filter((r) => r.usable).length}/${ls.length}, median CER ${med(ls.map((r) => r.cer ?? 1))}`);
    }
  }
}
