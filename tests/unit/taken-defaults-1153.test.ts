/**
 * Taken, not done (v3#1153): a default taken on an issue, with its action left to someone, must read as not carried
 * out within a day, and stop reading so once a later PR or comment carries it out.
 *
 * The case: v2#8283, triage comment of 2026-11-11 ("default taken: l7a refused-pages reads with Opus only … Action left
 * to: a job editing scripts/batch/refused-pages.mjs"), carried out on 2026-11-26 by v3 PR #1135. Nothing reported it
 * for the 15 days between.
 *
 * Fixtures (tests/fixtures/taken-defaults-1153/), captured with gh on 2026-11-26 before the assertions were written:
 * - v2-8283-triage-comment.json: the triage comment (id 6793447261), five bullets, three with an action left to someone.
 * - v3-pr-1135.json: the PR that carried the refused-pages default out.
 * - v2-8425-triage-comment.json, v2-8425-closing-comment.json, v3-pr-166.json: a default whose issue's closing comment
 *   repeats it but says the fix "is a separate v3 PR" (not evidence), and the PR that then did it, naming the file
 *   without its directory.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { briefOf, formatTakenDefaults } from '../../scripts/maintenance/situation.mjs';
import { parseTakenDefaults, carriedOutBy, judgeTakenDefaults, collectTakenDefaults, LEFT_HOURS } from '../../scripts/lib/taken-defaults.mjs';

const FX = path.join(__dirname, '../fixtures/taken-defaults-1153');
const fx = (f: string) => JSON.parse(fs.readFileSync(path.join(FX, f), 'utf8'));
const comment = (c: any) => ({ id: c.id, at: c.created_at, url: c.html_url, body: c.body });
const prEvidence = (p: any) => ({ kind: 'pr', repo: 'sourcelibrary-v3', at: p.createdAt, url: p.url, text: `${p.title}\n${p.body}`, files: p.files });
const commentEvidence = (c: any, n: number) => ({ kind: 'comment', repo: 'sourcelibrary-v2', issue: n, id: c.id, at: c.created_at, url: c.html_url, text: c.body });

const triage8283 = fx('v2-8283-triage-comment.json');
const pr1135 = fx('v3-pr-1135.json');
const defaults8283 = parseTakenDefaults(comment(triage8283), { repo: 'sourcelibrary-v2', n: 8283 });
const refused = defaults8283.find((d: any) => /refused-pages/.test(d.default))!;

describe('parseTakenDefaults on the real v2#8283 triage comment', () => {
  it('reads the three bullets with an action left to someone, and skips the two "Nothing to run."', () => {
    expect(defaults8283).toHaveLength(3);
    expect(defaults8283.every((d: any) => d.issue === 8283 && d.repo === 'sourcelibrary-v2')).toBe(true);
  });
  it('splits the refused-pages bullet into default, job, date, decisions.txt rows and action', () => {
    expect(refused.default).toBe('l7a refused-pages reads with Opus only (Sonnet dropped), per the four-route rule; reversible by one constant');
    expect(refused.job).toBe('lane-audit-8283');
    expect(refused.decided).toBe('2026-11-08');
    expect(refused.refs).toEqual(['main:421', 'main:426']);
    expect(refused.action).toMatch(/^a job editing scripts\/batch\/refused-pages\.mjs/);
    expect(refused.at).toBe('2026-11-11T10:30:57Z');
  });
});

describe('the v2#8283 refused-pages default: not done for 15 days, then done by PR #1135', () => {
  const evidenceThen = [commentEvidence(triage8283, 8283)];
  const evidenceNow = [...evidenceThen, prEvidence(pr1135)];

  it('is listed as taken, not done, at the first nightly run after it was taken (02:50 next day, 16 hours)', () => {
    const { taken_not_done } = judgeTakenDefaults(defaults8283, evidenceThen, { now: new Date('2026-11-12T02:50:00Z') });
    expect(taken_not_done.map((d: any) => d.default)).toContain(refused.default);
    expect(LEFT_HOURS).toBeLessThanOrEqual(16);
  });

  it('is not listed the same night it was taken (the action has had no time)', () => {
    const { taken_not_done } = judgeTakenDefaults(defaults8283, evidenceThen, { now: new Date('2026-11-11T20:00:00Z') });
    expect(taken_not_done).toHaveLength(0);
  });

  it('is done once PR #1135 exists: it names v2#8283 and touches the file the action named', () => {
    const done = carriedOutBy(refused, evidenceNow);
    expect(done).toMatchObject({ kind: 'pr', url: pr1135.url, why: 'touches scripts/batch/refused-pages.mjs' });
    const { taken_not_done } = judgeTakenDefaults(defaults8283, evidenceNow, { now: new Date('2026-11-26T14:00:00Z') });
    expect(taken_not_done.map((d: any) => d.default)).not.toContain(refused.default);
  });

  it('PR #1135 does not carry out the other two #8283 defaults (it names the issue, not their files or words)', () => {
    const { taken_not_done } = judgeTakenDefaults(defaults8283, evidenceNow, { now: new Date('2026-11-26T14:00:00Z') });
    expect(taken_not_done).toHaveLength(2);
    expect(taken_not_done.map((d: any) => d.default.split(' ').slice(0, 3).join(' '))).toEqual(['park the 46', 'gating the batch']);
  });

  it('a PR that touches the same file but names a different issue is not evidence', () => {
    const other = { ...prEvidence(pr1135), text: 'refused-pages: tidy (#999)' };
    expect(carriedOutBy(refused, [other])).toBeNull();
  });

  it('a PR from before the default was taken is not evidence', () => {
    expect(carriedOutBy(refused, [{ ...prEvidence(pr1135), at: '2026-11-10T00:00:00Z' }])).toBeNull();
  });
});

describe('v2#8425: a comment that repeats a default but puts it off is not evidence; the PR naming the file is', () => {
  const triage = fx('v2-8425-triage-comment.json');
  const closing = fx('v2-8425-closing-comment.json');
  const pr166 = fx('v3-pr-166.json');
  const [d] = parseTakenDefaults(comment(triage), { repo: 'sourcelibrary-v2', n: 8425 });

  it('parses the one default', () => {
    expect(d.default).toMatch(/^fix restore-withheld-translation\.mjs to match by the stored content_hash/);
  });
  it('the closing comment ("is a separate v3 PR") does not carry it out', () => {
    expect(carriedOutBy(d, [commentEvidence(closing, 8425)])).toBeNull();
  });
  it('PR #166 does, matching the file by its name alone', () => {
    expect(carriedOutBy(d, [commentEvidence(closing, 8425), prEvidence(pr166)])).toMatchObject({ url: pr166.url, why: 'touches scripts/maintenance/restore-withheld-translation.mjs' });
  });
});

describe('collectTakenDefaults', () => {
  it('reports gh failure as an error, never as zero defaults', () => {
    const r = collectTakenDefaults({ run: () => { throw new Error('gh: not logged in'); } });
    expect(r.error).toMatch(/not logged in/);
    expect(r).not.toHaveProperty('taken_not_done');
  });
  it('assembles the v2#8283 case from gh answers', () => {
    const run = (args: string[]) => {
      if (args[0] === 'search') return [{ number: 8283, repository: { name: 'sourcelibrary-v2' } }];
      if (args[0] === 'api') return [[triage8283]];
      if (args[0] === 'pr' && args.includes('Embassy-of-the-Free-Mind/sourcelibrary-v3')) return [{ ...pr1135, files: pr1135.files.map((p: string) => ({ path: p })) }];
      return [];
    };
    const r: any = collectTakenDefaults({ run, now: new Date('2026-11-26T14:00:00Z') });
    expect(r.defaults).toBe(3);
    expect(r.done.map((x: any) => x.done.url)).toEqual([pr1135.url]);
    expect(r.taken_not_done).toHaveLength(2);
    expect(r.taken_not_done[0]).toMatchObject({ issue: 8283, days: 15 });
  });
});

describe('the report: situation and the /admin/work Broke list', () => {
  const run = (args: string[]) => {
    if (args[0] === 'search') return [{ number: 8283, repository: { name: 'sourcelibrary-v2' } }];
    if (args[0] === 'api') return [[triage8283]];
    return [];
  };
  // As main's nightly corpus push would have stored it on 2026-11-12, before PR #1135.
  const stored: any = collectTakenDefaults({ run, now: new Date('2026-11-12T02:50:00Z') });
  const now = Date.parse('2026-11-12T09:00:00Z');
  const base = { generated_at: new Date(now).toISOString(), boxes: [], decisions: [], stalls: [], alarms: [], pools: [], accounts: [], dial: null, rate: null, ops: { openDecisionRows: [] } };

  it('situation lists each default not carried out, with its issue, age and who it was left to', () => {
    const L = formatTakenDefaults(stored, now);
    expect(L[0]).toMatch(/^== taken, not done .*: 3 of 3 defaults/);
    const refused = L.find((l) => /refused-pages/.test(l))!;
    expect(refused).toMatch(/^ {3}TAKEN, NOT DONE v2#8283 +0d +l7a refused-pages reads with Opus only.*left to: a job editing scripts\/batch\/refused-pages/);
  });
  it('the brief carries one Broke item naming the count and the oldest', () => {
    const b = briefOf({ ...base, taken_defaults: stored }, {});
    const items = b.broke.filter((x: any) => /^taken, not done/.test(x.what));
    expect(items).toHaveLength(1);
    expect(items[0].what).toMatch(/^taken, not done: 3 defaults left to someone and not carried out; oldest 0d, v2#8283: /);
  });
  it('nothing in Broke once every default is carried out, and a GitHub failure is said, not hidden', () => {
    expect(briefOf({ ...base, taken_defaults: { ...stored, taken_not_done: [] } }, {}).broke.filter((x: any) => /taken/.test(x.what))).toHaveLength(0);
    expect(briefOf({ ...base, taken_defaults: { error: 'gh: HTTP 502' } }, {}).broke.map((x: any) => x.what)).toContain('taken defaults: GitHub could not be read (gh: HTTP 502)');
    expect(formatTakenDefaults(null, now)).toEqual([]);
  });
});

// v3 #2154: main runs Ubuntu's gh 2.45, which has no `--slurp` (gh 2.48+). Every nightly read that used it failed as
// "unknown flag: --slurp", and situation printed "GitHub could not be read" for days. Pages come back one compact
// JSON array per line with `--paginate --jq .` on every gh version.
describe('gh calls run on main', () => {
  it('no script under scripts/ passes --slurp to gh', () => {
    const root = path.resolve(__dirname, '../../scripts');
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f); }
        else if (/\.(mjs|js|ts|sh|py)$/.test(e.name) && /['"\s]--slurp['"\s]/.test(fs.readFileSync(f, 'utf8'))) hits.push(path.relative(root, f));
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});
