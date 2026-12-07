/**
 * Japanese era names (年号) → CE year, for catalogue dates like 「文明１８」 or 「［天文１６］」.
 *
 * PRIOR ART: none — `git grep` for 慶長/天正/nengo/wareki/japaneseEra over scripts/, src/ and tests/
 * found only data files (eval outputs, MARC dumps); the CJK import for #845 took NDL dates, which
 * already carry a bracketed CE year. NIJL's Kokusho Database (#867) gives the era form only.
 *
 * Covers the eras from 正平 (Southern Court, 1346) to 明治 (1868): the #867 importer served the thin
 * squares 1450–1649, and the #1505 bulk pull runs to 1868 (from 正徳 on added then; before, every
 * 文化/文政/天保 date was refused as an unknown era). A date outside the table is refused, never guessed.
 * A Qing reign title that shares a name with a Japanese era (嘉慶) is caught by the era's length. CE = start + n − 1
 * (an era's first year is the CE year it began; the few weeks an era overlaps the next CE year
 * are below the half-century bin the date is used for).
 *
 * Refused on purpose (returns null with a reason): an era with no year number (「長禄年間」, a
 * period, not a date), a range (「慶長・元和」), a period word (「江戸」, 「室町」), a year number
 * beyond the era's length, and anything after a 「頃」 ("about").
 */

// [name, first CE year]. Northern Court and unified eras in order, then Southern Court eras.
const NORTH = [
  ['応安', 1368], ['永和', 1375], ['康暦', 1379], ['永徳', 1381], ['至徳', 1384], ['嘉慶', 1387],
  ['康応', 1389], ['明徳', 1390], ['応永', 1394], ['正長', 1428], ['永享', 1429], ['嘉吉', 1441],
  ['文安', 1444], ['宝徳', 1449], ['享徳', 1452], ['康正', 1455], ['長禄', 1457], ['寛正', 1460],
  ['文正', 1466], ['応仁', 1467], ['文明', 1469], ['長享', 1487], ['延徳', 1489], ['明応', 1492],
  ['文亀', 1501], ['永正', 1504], ['大永', 1521], ['享禄', 1528], ['天文', 1532], ['弘治', 1555],
  ['永禄', 1558], ['元亀', 1570], ['天正', 1573], ['文禄', 1592], ['慶長', 1596], ['元和', 1615],
  ['寛永', 1624], ['正保', 1644], ['慶安', 1648], ['承応', 1652], ['明暦', 1655], ['万治', 1658],
  ['寛文', 1661], ['延宝', 1673], ['天和', 1681], ['貞享', 1684], ['元禄', 1688], ['宝永', 1704],
  ['正徳', 1711], ['享保', 1716], ['元文', 1736], ['寛保', 1741], ['延享', 1744], ['寛延', 1748],
  ['宝暦', 1751], ['明和', 1764], ['安永', 1772], ['天明', 1781], ['寛政', 1789], ['享和', 1801],
  ['文化', 1804], ['文政', 1818], ['天保', 1830], ['弘化', 1844], ['嘉永', 1848], ['安政', 1854],
  ['万延', 1860], ['文久', 1861], ['元治', 1864], ['慶応', 1865], ['明治', 1868],
];
const SOUTH = [
  ['正平', 1346], ['建徳', 1370], ['文中', 1372], ['天授', 1375], ['弘和', 1381], ['元中', 1384],
];
// Length of each era in years (n may run to next.start − start + 1). The last of each list is
// open-ended in the table, so it gets a conservative cap.
function withLengths(list, lastLen) {
  return list.map(([name, start], i) => {
    const next = list[i + 1];
    return { name, start, maxN: next ? next[1] - start + 1 : lastLen };
  });
}
export const JAPANESE_ERAS = [...withLengths(NORTH, 45), ...withLengths(SOUTH, 9)];
// 南朝 元中 ended at the 1392 reunification (元中9).
JAPANESE_ERAS.find(e => e.name === '元中').maxN = 9;
// Variant spellings catalogues use.
const ALIASES = { '應安': '応安', '康應': '康応', '應永': '応永', '應仁': '応仁', '明應': '明応', '萬治': '万治', '承應': '承応', '寶徳': '宝徳', '寶永': '宝永', '貞亨': '貞享',
  '寬政': '寛政', '亨和': '享和', '寶暦': '宝暦', '萬延': '万延', '慶應': '慶応', '正德': '正徳' };
const BY_NAME = new Map(JAPANESE_ERAS.map(e => [e.name, e]));

const KANJI_DIGIT = { '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };

/** Full-width → ASCII digits; strips spaces. */
export function toAsciiDigits(s) {
  return String(s ?? '').replace(/[０-９]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xFF10 + 0x30)).replace(/[\s　]/g, '');
}

/** 元 → 1; 十八 → 18; 二十 → 20; 18 → 18. Null when it is not a number. */
export function parseEraYearNumber(s) {
  if (!s) return null;
  if (s === '元') return 1;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (!/^[〇零一二三四五六七八九十]+$/.test(s)) return null;
  if (!s.includes('十')) return s.length === 1 ? KANJI_DIGIT[s] : null;
  const [tens, ones] = s.split('十');
  const t = tens === '' ? 1 : KANJI_DIGIT[tens];
  const o = ones === '' ? 0 : KANJI_DIGIT[ones];
  if (t == null || o == null) return null;
  return t * 10 + o;
}

/**
 * Parse a catalogue date. Returns { year, era, n, bracketed, raw } or { year: null, reason, raw }.
 * `bracketed` is true for 「［天文１６］」/「〔…〕」: a date the cataloguer supplied from evidence other
 * than the book's own statement — still the catalogue's date, so it is accepted and recorded.
 */
export function parseJapaneseCatalogueDate(raw) {
  const s0 = toAsciiDigits(raw);
  if (!s0) return { year: null, reason: 'empty', raw };
  const bracketed = /[［〔\[（(]/.test(s0);
  const s = s0.replace(/[［］〔〕\[\]（）()]/g, '');
  if (/頃|ころ|か$|\?|？/.test(s)) return { year: null, reason: 'approximate', raw };
  if (/[・〜～\-－]/.test(s)) return { year: null, reason: 'range', raw };
  if (/年間/.test(s)) return { year: null, reason: 'era-without-year', raw };
  // A bare CE year.
  const ce = /^(\d{4})(年)?$/.exec(s);
  if (ce) return { year: parseInt(ce[1], 10), era: null, n: null, bracketed, raw };
  // Every era name is two characters; match the table, not a character class (元亀 and 元和 begin with 元).
  const head = s.slice(0, 2);
  const name = ALIASES[head] || head;
  const era = BY_NAME.get(name);
  if (!era) return { year: null, reason: /^\d|^[〇零一二三四五六七八九十]/.test(s) ? 'no-era-year' : `unknown-era:${head}`, raw };
  const m = /^(元|\d+|[〇零一二三四五六七八九十]+)(年)?/.exec(s.slice(2));
  if (!m) return { year: null, reason: 'no-era-year', raw };
  const n = parseEraYearNumber(m[1]);
  if (!n || n < 1) return { year: null, reason: 'bad-year-number', raw };
  if (n > era.maxN) return { year: null, reason: `year-beyond-era:${name}${n}`, raw };
  return { year: era.start + n - 1, era: name, n, bracketed, raw };
}
