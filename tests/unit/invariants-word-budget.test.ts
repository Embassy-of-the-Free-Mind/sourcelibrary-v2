import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import path from 'path';

/**
 * Every `.claude/docs/invariants/*.md` has a word ceiling and opens with a "Read this when" line (#1132).
 *
 * CLAUDE.md has a word budget and a test (`claudemd-word-budget.test.ts`), and the budget
 * held. The weight went one tier down, where nothing counted it: on 2026-11-26 the 43
 * invariant docs totalled 87,291 words, and `measurement-instruments.md` alone was 11,897.
 * The reader of these docs is a session sent there by one routing line in CLAUDE.md. It
 * has seconds, not minutes: it must find the RULE and the TELL at the top and bail if the
 * doc is not for it. A doc that is read less the longer it grows gets its rule broken by a
 * session that "read" it.
 *
 * The ceiling is the same shape as CLAUDE.md's: a number with slack, not a target. On the
 * day this landed the counts were 11,897 / 7,342 / 4,198 / 3,764 / 3,722 / 3,366 / 3,289 /
 * 3,138, then 2,941, 2,900, 2,639 and everything else under 2,200. 3,000 bites the eight
 * at the top and leaves the rest room to land a lesson. Incident history that pushes a doc
 * over goes to `.claude/docs/invariants/history/<name>.md`, linked from the doc — moved,
 * never deleted (`knowledge-layer.md`).
 *
 * PRIOR ART: tests/unit/claudemd-word-budget.test.ts — the same ceiling for CLAUDE.md
 * itself; it does not count the invariants tier, which is the point of this file.
 */

const REPO_ROOT = path.resolve(__dirname, '../..');
const INVARIANTS_DIR = path.join(REPO_ROOT, '.claude/docs/invariants');

/** Hard ceiling per invariant doc, in words (`wc -w`). */
const HARD_CEILING = 3000;

/** The "Read this when" line must fall inside this many words from the top of the file. */
const READ_THIS_WHEN_WITHIN_WORDS = 150;

/**
 * Docs over the ceiling on the day the test landed, with their count then. This list may
 * only SHRINK: an entry may not grow past its recorded count, and an entry that has come
 * under the ceiling fails until it is removed. Do not add to it — move history out instead.
 * Emptied on 2026-11-26 (#1132): the eight docs on it were split by trigger or had their
 * incident history moved to `history/`.
 */
const OVER_CEILING_ALLOWLIST: Record<string, { words: number; issue: string }> = {};

function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

const docs = readdirSync(INVARIANTS_DIR, { withFileTypes: true })
  .filter((d) => d.isFile() && d.name.endsWith('.md'))
  .map((d) => d.name)
  .sort();

describe('invariant docs word ceiling', () => {
  it('finds the invariant docs', () => {
    expect(docs.length).toBeGreaterThan(20);
  });

  for (const name of docs) {
    it(`${name} is under the ceiling (or within its allowlisted count)`, () => {
      const count = words(readFileSync(path.join(INVARIANTS_DIR, name), 'utf8')).length;
      const allowed = OVER_CEILING_ALLOWLIST[name];
      const limit = allowed ? allowed.words : HARD_CEILING;
      expect(
        count,
        `${name} is ${count} words; the limit is ${limit}` +
          (allowed ? ` (allowlisted on ${allowed.issue}; the allowlist may only shrink)` : '') +
          '.\nKeep the RULE and the TELL; move incident history to ' +
          `.claude/docs/invariants/history/${name} and link it. See .claude/docs/knowledge-layer.md.`,
      ).toBeLessThanOrEqual(limit);
    });
  }

  it('the allowlist names only docs that exist and are still over the ceiling', () => {
    const stale = Object.keys(OVER_CEILING_ALLOWLIST).filter((name) => {
      if (!docs.includes(name)) return true;
      const count = words(readFileSync(path.join(INVARIANTS_DIR, name), 'utf8')).length;
      return count <= HARD_CEILING;
    });
    expect(
      stale,
      `Remove these from OVER_CEILING_ALLOWLIST — they are gone or now under ${HARD_CEILING} words:\n  ` +
        stale.join('\n  '),
    ).toEqual([]);
  });
});

describe('invariant docs open with "Read this when"', () => {
  for (const name of docs) {
    it(`${name} says who it is for near the top`, () => {
      const top = words(readFileSync(path.join(INVARIANTS_DIR, name), 'utf8'))
        .slice(0, READ_THIS_WHEN_WITHIN_WORDS)
        .join(' ');
      expect(
        /read this when/i.test(top),
        `${name} must carry a "Read this when" line within its first ` +
          `${READ_THIS_WHEN_WITHIN_WORDS} words, so a session can bail in two seconds.`,
      ).toBe(true);
    });
  }
});
