/**
 * An article that links a historical text on another site must have looked for it here first (#2328).
 *
 * The Household Book was published with 223 such links, many to passages we already serve. This test cannot search
 * (CI is offline), so it asks for the record of a search: run scripts/articles/find-our-page.mjs on the quotation,
 * use our page if it has the passage, and otherwise add the link to src/app/articles/outside-texts.json as
 *   "looked": { "<article file>": { "<url>": "<date looked, and why the link stays>" } }
 * `baseline` lists the links that stood when the check arrived. Add nothing to it; a removed link may stay listed.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import record from '@/app/articles/outside-texts.json';

const ROOT = join(__dirname, '../..');
const DIR = 'src/app/articles';
const TEXT_SITE = new RegExp(
  String.raw`^https?://(?:[\w-]+\.)*(?:wikisource\.org|thelatinlibrary\.com|gutenberg\.org|sefaria\.org|perseus\.tufts\.edu|scaife\.perseus\.org|newadvent\.org|classics\.mit\.edu|suttacentral\.net|gretil\.[\w.-]+|ctext\.org|quran\.com|sunnah\.com|sacred-texts\.com|84000\.co|lotsawahouse\.org|cbeta\.org|cbetaonline\.\w[\w.]*|deutschestextarchiv\.de|dbnl\.org|etcsl\.orinst\.ox\.ac\.uk|encyclopedie\.uchicago\.edu|justus\.anglican\.org|milton\.host\.dartmouth\.edu|rilke\.de|glaubensstimme\.de|penelope\.uchicago\.edu|corpusthomisticum\.org|zeno\.org|ccel\.org|aozora\.gr\.jp|archive\.org/(?:details|stream)|raw\.githubusercontent\.com|github\.com/textcreationpartnership)(?:/|$)`,
);

export function outsideTexts(source: string): string[] {
  return [...new Set(source.match(/https?:\/\/[^\s"'`<>\\]+/g) ?? [])].filter((u) => TEXT_SITE.test(u));
}

const baseline: Record<string, string[]> = record.baseline;
const looked: Record<string, Record<string, string>> = record.looked;
const files = readdirSync(join(ROOT, DIR), { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
const open = new Map(files.map((f) => [f, outsideTexts(readFileSync(join(ROOT, DIR, f), 'utf8')).filter((u) => !looked[f]?.[u]?.trim() && !baseline[f]?.includes(u))]));

describe('articles link our page before another site', () => {
  it('sees an outside text link, and leaves our pages and ordinary links alone', () => {
    expect(outsideTexts(`<a href="https://zh.wikisource.org/wiki/女誡">x</a> https://www.thelatinlibrary.com/sen/sen.ira2.shtml`)).toHaveLength(2);
    expect(outsideTexts(`https://sourcelibrary.org/q/BhFF https://doi.org/10.1/x https://en.wikipedia.org/wiki/Seneca`)).toEqual([]);
    expect(files.length).toBeGreaterThan(100);
  });

  it('has no outside text link without a recorded search', () => {
    const unsearched = [...open].filter(([, urls]) => urls.length).map(([f, urls]) => `${f}\n  ${urls.join('\n  ')}`);
    expect(unsearched, 'Run scripts/articles/find-our-page.mjs on each quotation; see the header of this test.').toEqual([]);
  });
});
