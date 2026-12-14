// Main cells of the gap table (#2110): subject × source-language set, centuries pooled. A set is one language or a
// pooled list; "OTHERS" expands to the century's other languages from counts.jsonl (not the named six, eng, und, zxx, mul).
const V = ['ger', 'fre', 'ita', 'dut', 'spa', 'OTHERS'];
const std = { lat: ['lat'], ger: ['ger'], fre: ['fre'], ita: ['ita'], rest: ['dut', 'spa', 'OTHERS'] };
export const CELLS = {
  alchemy: std,
  hermetism: { lat: ['lat'], vern: V },
  cabala: { lat: ['lat'], heb: ['heb'], vern: ['ger', 'fre', 'ita', 'dut', 'spa'] },
  rosicrucians: { lat: ['lat'], ger: ['ger'], rest: ['fre', 'ita', 'dut', 'spa', 'OTHERS'] },
  astrology: { lat: ['lat'], ger: ['ger'], fre: ['fre'], ita: ['ita'], spa: ['spa'], rest: ['dut', 'OTHERS'] },
  magic: std, natural_philosophy: std, medicine: std, math_astronomy: std, mysticism: std, botany_natural_history: std,
};
export function langList(set, countsRow) {
  return [...new Set(set.flatMap((l) => (l === 'OTHERS' ? countsRow.others.filter((o) => o !== 'heb' || true) : [l])))];
}
