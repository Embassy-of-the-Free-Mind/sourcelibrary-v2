// Finds the words an essay quotes on the source page it cites, and underlines them there, so a reader who
// follows a citation lands on the passage instead of hunting a full page for it (build.ts; README.md).
//
// Only words the essay quotes are underlined, and only where they stand on the page letter for letter (case,
// punctuation, spacing and markup aside). A quotation is seldom the page's text unbroken: the essay cuts it
// ("…"), adds a word in brackets, steps over a heading, and the page carries note marks and glosses the essay
// leaves out ("carry d from Basra", "the coasts (地理);"). So the quotation is matched as runs of its words, in
// order down the page. Measured on the first two articles (2026-11-12): 36 and 61 quotations; matching whole
// pieces only found 30 and 49 of them.

export type Mark = { html: string; found: number; total: number };

const LETTER = /[\p{L}\p{N}]/u;
const ENTITY = /&[#\w]+;/g;
// A run of fewer letters than this ("of the", "and so") stands in many places on a page: it counts only when
// it follows the run before it closely, as "is Siraf" does after a note mark, and is a word of some length
// (a lone "the" forty letters on was underlined on Solinus p. 79) or follows at once.
const MIN_RUN = 12;
const NEAR = 40;
const MIN_NEAR_RUN = 5;
// A gap this small between two runs is a note mark or a two-character gloss: the underline runs across it.
const BRIDGE = 3;
// Below this share of the quotation's letters, what was found is more likely a chance phrase than the passage
// (the quotation is on another page, or is the essay's own wording): nothing is underlined. Words the essay sets
// in quotation marks pass at QUOTED: half their letters, in order, in runs. On the first two articles the lowest
// share that was the right passage was 63% (Pindar p. 347, where the reading holds only part of the page), and
// a quotation that crosses a page break falls just short (Caesar p. 190, 49%) and is left alone.
// A link's plain wording ("nineteen stones in the inner oval") is usually a paraphrase that shares a phrase
// with the page by chance (three such at 52 to 68% on Hyperborea), so it must stand on the page whole.
export const QUOTED = 0.5, UNQUOTED = 0.95;

const fold = (ch: string) => { const l = ch.toLowerCase(); return l.length === ch.length ? l : ch; };

/** Letters and digits of a string, lower-cased; tags and entities (&amp; &#x27;) count as punctuation. */
export function letters(s: string): string {
  let out = '';
  for (const ch of s.replace(/<[^>]+>/g, ' ').replace(ENTITY, ' ')) if (LETTER.test(ch)) out += fold(ch);
  return out;
}

/** The words of a link's text that are quotation: what stands inside “ ” when it has any, else all of it. */
export function quotedWords(text: string): string {
  const inside = [...text.matchAll(/“([^”]+)”/g)].map((m) => m[1]);
  return inside.length ? inside.join(' … ') : text;
}

/** Where the quotation's words stand in `page` (its letters): runs [from, to), in order. */
function runsOf(page: string, quote: string): { runs: [number, number][]; found: number; total: number } {
  const words = quote.replace(/\[[^\]]*\]/g, ' ').split(/\s+/).map(letters).filter(Boolean);
  const total = words.reduce((n, w) => n + w.length, 0);
  const runs: [number, number][] = [];
  let pos = 0, found = 0, i = 0;
  while (i < words.length) {
    // The place at or after `pos` where the most words from word i onward stand together; the earliest such.
    let best = { at: -1, len: 0, upTo: i };
    for (let at = page.indexOf(words[i], pos); at >= 0; at = page.indexOf(words[i], at + 1)) {
      let len = words[i].length, k = i + 1;
      while (k < words.length && page.startsWith(words[k], at + len)) len += words[k++].length;
      if (len > best.len) best = { at, len, upTo: k };
    }
    const last = runs[runs.length - 1];
    const gap = last ? best.at - last[1] : Infinity;
    if (best.at >= 0 && (best.len >= MIN_RUN || gap <= BRIDGE || (best.len >= MIN_NEAR_RUN && gap <= NEAR))) {
      if (last && best.at - last[1] <= BRIDGE) last[1] = best.at + best.len;
      else runs.push([best.at, best.at + best.len]);
      found += best.len;
      pos = best.at + best.len;
      i = best.upTo;
    } else i++;
  }
  return { runs, found, total };
}

/**
 * Returns the page's HTML with the quoted words wrapped in <span class="quoted">, the first span carrying `id`,
 * and how many of the quotation's letters were found. `html` comes back unchanged, and found is 0, when less
 * than `minShare` of them were.
 * A run that crosses tags or paragraphs gets one span per stretch of text, so the markup stays well formed.
 */
export function markQuote(html: string, quote: string, id: string, minShare = QUOTED): Mark {
  // The page as tags (odd indexes) and text (even), and for every letter of the text where it sits.
  const parts = html.split(/(<[^>]+>)/);
  let page = '';
  const at: { part: number; from: number; to: number }[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i];
    const skip = new Set<number>();
    for (const m of text.matchAll(ENTITY)) for (let k = m.index; k < m.index + m[0].length; k++) skip.add(k);
    let k = 0;
    for (const ch of text) {
      if (!skip.has(k) && LETTER.test(ch)) { page += fold(ch); for (let u = 0; u < ch.length; u++) at.push({ part: i, from: k, to: k + ch.length }); }
      k += ch.length;
    }
  }

  const { runs, found, total } = runsOf(page, quote);
  if (!total || found / total < minShare) return { html, found: 0, total };

  // The stretches of each text part to wrap; applied right to left so earlier offsets stay true.
  const cuts = new Map<number, [number, number][]>();
  for (const [a, b] of runs) {
    for (let part = at[a].part; part <= at[b - 1].part; part += 2) {
      const start = part === at[a].part ? at[a].from : 0;
      const end = part === at[b - 1].part ? at[b - 1].to : parts[part].length;
      if (parts[part].slice(start, end).trim()) cuts.set(part, [...(cuts.get(part) ?? []), [start, end]]);
    }
  }
  const firstPart = Math.min(...cuts.keys());
  for (const [part, list] of cuts) {
    list.sort((x, y) => y[0] - x[0]);
    list.forEach(([start, end], n) => {
      const open = part === firstPart && n === list.length - 1 ? `<span class="quoted" id="${id}">` : '<span class="quoted">';
      parts[part] = `${parts[part].slice(0, start)}${open}${parts[part].slice(start, end)}</span>${parts[part].slice(end)}`;
    });
  }
  return { html: parts.join(''), found, total };
}
