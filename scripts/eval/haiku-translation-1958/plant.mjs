// PRIOR ART: scripts/eval/haiku-translation-1958/packet.mjs (this function, moved here unchanged so scripts/eval/latin-opus-633
//   can plant the same errors; importing packet.mjs runs it). scripts/eval/lib/plant-ocr-errors plants in transcriptions.
// A copy of an English output with ONE change a reader would be misled by: a negation flipped, a number changed, a
// sentence dropped, a sentence invented. plant(text, kind) -> { text, kind, planted|dropped, orig? } or null.
const INVENTED = 'This was first observed by the physicians of Antioch, who wrote of it at length.';
const NUM_WORDS = { two: 'nine', three: 'eleven', four: 'twelve', five: 'eight', six: 'fifteen', seven: 'three', ten: 'forty', twelve: 'five' };
export function plant(text, kind) {
  const body = text.replace(/<(summary|keywords|notes?)>[\s\S]*?<\/\1>/g, (m) => '\u0000'.repeat(m.length));   // never plant in the notes
  const sentences = [...body.matchAll(/[^.!?\n\u0000]{40,}?[.!?]/g)].filter((m) => !/[<>]/.test(m[0]));
  if (!sentences.length) return null;
  const mid = sentences[Math.floor(sentences.length / 2)];
  if (kind === 'negate') {
    for (const m of sentences.slice(Math.floor(sentences.length / 3))) {
      const v = m[0].match(/\b(is|was|are|were|can|will|should|must)\b(?! not)/);
      if (v) { const at = m.index + v.index + v[0].length; return { text: text.slice(0, at) + ' not' + text.slice(at), planted: `${v[0]} not`, kind }; }
    }
    return null;
  }
  if (kind === 'number') {
    const d = [...body.matchAll(/\b\d{1,4}\b/g)].filter((m) => !/<[^>]*$/.test(body.slice(0, m.index)));
    if (d.length) { const m = d[Math.floor(d.length / 2)]; const nv = String(Number(m[0]) + 7); return { text: text.slice(0, m.index) + nv + text.slice(m.index + m[0].length), planted: nv, orig: m[0], kind }; }
    const w = [...body.matchAll(new RegExp(`\\b(${Object.keys(NUM_WORDS).join('|')})\\b`, 'gi'))];
    if (w.length) { const m = w[0]; const nv = NUM_WORDS[m[0].toLowerCase()]; return { text: text.slice(0, m.index) + nv + text.slice(m.index + m[0].length), planted: nv, orig: m[0], kind }; }
    return null;
  }
  if (kind === 'drop') {
    const long = sentences.filter((m) => m[0].split(/\s+/).length >= 12);
    const m = long[Math.floor(long.length / 2)];
    return m ? { text: text.slice(0, m.index) + text.slice(m.index + m[0].length), dropped: m[0].trim(), kind } : null;
  }
  if (kind === 'invent') { const at = mid.index + mid[0].length; return { text: text.slice(0, at) + ' ' + INVENTED + text.slice(at), planted: INVENTED, kind }; }
  return null;
}
