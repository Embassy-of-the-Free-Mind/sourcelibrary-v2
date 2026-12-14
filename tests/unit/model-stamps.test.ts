// PRIOR ART: tests/unit/claude-cli-calls.test.ts — same shape (scan scripts/, grandfathered list), a different rule.
//
// A record names the model that ANSWERED, not one typed into the script (#1965). `judge_model: 'claude-opus-5-5'` is
// true on the day it is written and turns false, with nothing failing, when `opus` moves to a new version.
//
// A line under scripts/ that puts a literal claude-… or gemini-… id into a model, judge_model, reader or grader field
// fails, unless
//   - the id comes from the reply (use scripts/lib/model-ids.mjs: versionFields / cliReply), or
//   - the line says how the name is known: `model_source: 'typed by the session'`, or
//   - it is a request or a routing constant, not a record: end the line with `// model-literal: request`.
// Files written before this check are counted in model-stamps-grandfathered.json. The counts may only shrink.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const GRANDFATHERED: Record<string, number> = JSON.parse(fs.readFileSync(path.join(__dirname, 'model-stamps-grandfathered.json'), 'utf8'));

// The key, then (before the next comma) a quoted id with a version number in it. `claude-cli` is not a model.
const STAMP = /\b(model|judge_model|judgeModel|reader|grader)['"]?\s*:[^,]*?['"`](claude|gemini)-([a-z]+-)?\d/;
const stamps = (line: string) => STAMP.test(line) && !/model_source|model-literal: request/.test(line);

// Dated results folders and the archive are history: they are not run again.
const HISTORY = /^scripts\/(_archived\/|.*\/results\/)/;

function counts(): Record<string, number> {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').filter((f) => /\.(mjs|cjs|js|ts|mts|py|sh)$/.test(f) && !HISTORY.test(f) && fs.existsSync(path.join(ROOT, f)));
  const found: Record<string, number> = {};
  for (const f of files) {
    const n = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter(stamps).length;
    if (n) found[f] = n;
  }
  return found;
}

describe('model ids in records', () => {
  it('catches a typed-in stamp (negative control)', () => {
    expect(stamps(`  rows.push({ page_id, judge_model: 'claude-opus-5-5' });`)).toBe(true);
    expect(stamps(`  reader: { model: 'claude-opus-5-5' },`)).toBe(true);
    expect(stamps(`  model: r.model || "gemini-3.8-flash",`)).toBe(true);
  });

  it('passes a request, a typed record that says so, and an id from the reply', () => {
    expect(stamps(`  await ai.generateContent({ model: 'gemini-3.8-flash' }); // model-literal: request`)).toBe(false);
    expect(stamps(`  reader: { model: 'claude-opus-5-5', model_source: 'typed by the session' },`)).toBe(false);
    expect(stamps(`  model: r.model, model_requested: MODEL,`)).toBe(false);
    expect(stamps(`const MODEL = 'claude-opus-5-5';`)).toBe(false);
    expect(stamps(`  via: { model: 'claude-cli' },`)).toBe(false);
  });

  const found = counts();

  it('no new script stamps a typed-in model id', () => {
    const grown = Object.entries(found).filter(([f, n]) => n > (GRANDFATHERED[f] ?? 0)).map(([f, n]) => `${f}: ${n} (allowed ${GRANDFATHERED[f] ?? 0})`);
    expect(grown, 'take the id from the reply, or mark the line (see the top of this test)').toEqual([]);
  });

  it('the grandfathered list only shrinks', () => {
    const stale = Object.entries(GRANDFATHERED).filter(([f, n]) => (found[f] ?? 0) < n).map(([f, n]) => `${f}: listed ${n}, now ${found[f] ?? 0}`);
    expect(stale, 'lower or remove these entries in model-stamps-grandfathered.json').toEqual([]);
  });
});
