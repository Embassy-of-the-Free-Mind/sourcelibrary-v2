import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs maintenance script, no type declarations
import { classifyPaths, classifyPR, diffFromFiles, groupedBumps, scannableAddedLines } from '../../scripts/maintenance/pr-tier.mjs';

const DELETION = 'data deletion or migration in the diff';
const reasons = (paths: string[], lines: string[]) =>
  (classifyPaths(paths, lines).reasons as { reason: string }[]).map((r) => r.reason);

const diffOf = (file: string, added: string[]) =>
  [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1,1 +1,9 @@', ...added.map((l) => `+${l}`)].join('\n');

describe('pr-tier: the deletion rule fires on code that can run, not on prose about it', () => {
  it('real deletion code in a script still holds', () => {
    const diff = diffOf('scripts/maintenance/x.mjs', ["await books.updateOne({ id }, { $unset: { stale: '' } });", 'await col.deleteMany({});']);
    expect(reasons(['scripts/maintenance/x.mjs'], scannableAddedLines(diff))).toContain(DELETION);
  });

  it('a comment that mentions a deletion does not hold', () => {
    const diff = diffOf('scripts/maintenance/x.mjs', [' * 3. $unset the stale Gemini-era fields', '// Not `$unset: translation`: the stamp keeps it out', '# deleteMany( is refused here']);
    expect(scannableAddedLines(diff)).toEqual([]);
    expect(reasons(['scripts/maintenance/x.mjs'], scannableAddedLines(diff))).not.toContain(DELETION);
  });

  it('code after a comment on the same line is still code', () => {
    const diff = diffOf('scripts/maintenance/x.mjs', ['await col.deleteOne({ id }); // remove the stale row']);
    expect(reasons(['scripts/maintenance/x.mjs'], scannableAddedLines(diff))).toContain(DELETION);
  });

  it('a write-up, a test or a results file that quotes deletion code does not hold', () => {
    for (const file of ['scripts/eval/experiments/2026-10-08-x.md', 'tests/unit/x.test.ts', 'scripts/eval/results/x/audit.json', '.claude/docs/x.md']) {
      const diff = diffOf(file, ['the script ran `col.deleteMany({})` on 2026-10-01', 'DROP TABLE page_translations']);
      expect(scannableAddedLines(diff), file).toEqual([]);
    }
  });

  it('a migration file holds on its path, whatever its lines say', () => {
    const diff = diffOf('scripts/migrations/2026-10-08-x.mjs', ['// nothing but a comment']);
    expect(reasons(['scripts/migrations/2026-10-08-x.mjs'], scannableAddedLines(diff))).toContain(DELETION);
  });

  it('lines from an ignored file do not hide lines from a scanned one in the same diff', () => {
    const diff = [diffOf('docs/x.md', ['col.deleteMany({})']), diffOf('src/lib/x.ts', ['await col.deleteMany({});'])].join('\n');
    expect(scannableAddedLines(diff)).toEqual(['await col.deleteMany({});']);
  });
});

describe('pr-tier: a grouped dependabot bump is read from the diff', () => {
  const pkg = (lines: string[]) => ['--- a/package.json', '+++ b/package.json', '@@ -10,6 +10,6 @@', ...lines].join('\n');

  it('minor and patch bumps only: nothing breaking', () => {
    const r = groupedBumps(pkg(['-    "sharp": "^0.34.1",', '+    "sharp": "^0.34.5",', '-    "zod": "^4.1.0",', '+    "zod": "^4.3.2",']));
    expect(r.pairs).toBe(2);
    expect(r.breaking).toEqual([]);
  });

  it('a major jump inside a group is named', () => {
    const r = groupedBumps(pkg(['-    "nodemailer": "^9.0.3",', '+    "nodemailer": "^10.0.1",', '-    "zod": "^4.1.0",', '+    "zod": "^4.3.2",']));
    expect(r.breaking.map((b: { name: string }) => b.name)).toEqual(['nodemailer']);
  });

  it('a minor change on a 0.x package counts as breaking', () => {
    expect(groupedBumps(pkg(['-    "sharp": "^0.33.5",', '+    "sharp": "^0.34.0",'])).breaking).toHaveLength(1);
  });

  it('a lockfile is not read: its repeated "version" keys would pair unrelated packages', () => {
    const lock = ['--- a/package-lock.json', '+++ b/package-lock.json', '@@ -1,4 +1,4 @@', '-      "version": "1.2.3",', '+      "version": "7.0.0",'].join('\n');
    expect(groupedBumps(lock).pairs).toBe(0);
    const both = [pkg(['-    "zod": "^4.1.0",', '+    "zod": "^4.3.2",']), lock].join('\n');
    expect(groupedBumps(both)).toEqual({ pairs: 1, breaking: [] });
  });

  it('a newly added dependency is not a pair; a diff with no pairs reads as zero so the caller keeps the hold', () => {
    expect(groupedBumps(pkg(['+    "left-pad": "^1.3.0",'])).pairs).toBe(0);
    expect(groupedBumps('').pairs).toBe(0);
  });
});

describe('pr-tier: a PR whose diff GitHub will not serve holds instead of crashing (#6324)', () => {
  const view = JSON.stringify({ number: 5991, title: 'eval: big results drop', author: { login: 'JDerekLomas' }, labels: [], files: [{ path: 'scripts/eval/results/x.json' }], comments: [] });
  const fakeGh = (diff: () => string) => (cmd: string) => (cmd.startsWith('gh pr view') ? view : diff());

  it('every box crontab snapshot holds, not only hetzner (#7618 auto-merged a new cloudlayer cron)', () => {
    for (const f of ['infrastructure/hetzner-crontab', 'infrastructure/gex45-crontab', 'infrastructure/l7a-crontab', 'infrastructure/cloudlayer-crontab'])
      expect(classifyPaths([f]).reasons.map((r: { reason: string }) => r.reason).join(' ')).toMatch(/crons/);
  });

  it('a crontab snapshot hold carries the "merging does not install this" note; other holds do not (#6323)', () => {
    for (const f of ['scripts/workers/crontab.production', 'infrastructure/gex45-crontab']) {
      const notes = classifyPaths([f]).reasons.map((r: { note?: string }) => r.note).filter(Boolean);
      expect(notes.join(' ')).toMatch(/does not install/);
      expect(notes.join(' ')).toMatch(/crontab -l \| grep "\^\[\^#\]"/);
    }
    expect(classifyPaths(['vercel.json']).reasons.some((r: { note?: string }) => r.note)).toBe(false);
  });

  it('the lane table and the tool that writes it into a crontab hold: a merged row becomes a running cron (#70)', () => {
    for (const f of ['infrastructure/lanes.tsv', 'scripts/workers/lanes-crontab.mjs'])
      expect(classifyPaths([f]).reasons.map((r: { reason: string }) => r.reason).join(' ')).toMatch(/crons/);
  });

  it('the web-box secrets list and the tool that writes secrets hold; the rest of that folder does not (v3#1567 was classed AUTO)', () => {
    for (const f of ['infrastructure/web-box/make-env.mjs', 'infrastructure/web-box/set-setting.mjs']) {
      expect(classifyPaths([f]).reasons.map((r: { reason: string }) => r.reason).join(' ')).toMatch(/secrets/);
    }
    expect(classifyPaths(['infrastructure/web-box/README.md', 'tests/unit/web-box-set-setting.test.ts']).tier).toBe('AUTO');
  });

  it('a readable diff of harmless paths is AUTO', () => {
    expect(classifyPR(5991, fakeGh(() => '')).result.tier).toBe('AUTO');
  });

  it('an HTTP 406 too_large diff is HOLD with the reason, not a throw', () => {
    const tooLarge = () => {
      throw Object.assign(new Error('Command failed: gh pr diff 5991'), {
        stderr: 'could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of files (300).\nPullRequest.diff too_large\n',
      });
    };
    const { result } = classifyPR(5991, fakeGh(tooLarge));
    expect(result.tier).toBe('HOLD');
    expect(result.reasons.map((r: { reason: string }) => r.reason).join('\n')).toMatch(/diff could not be read.*HTTP 406/);
  });
});

describe('pr-tier: a refused diff is rebuilt from per-file patches (#5794)', () => {
  const tooLarge = () => {
    throw Object.assign(new Error('Command failed: gh pr diff 5786'), {
      stderr: 'could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000).\nPullRequest.diff too_large\n',
    });
  };
  type F = { filename: string; status?: string; additions: number; patch?: string; previous_filename?: string };
  const gh = (files: F[], viewPaths = files.map((f) => f.filename)) => (cmd: string) => {
    if (cmd.startsWith('gh pr view')) return JSON.stringify({ number: 5786, title: 'eval results', author: { login: 'JDerekLomas' }, labels: [], files: viewPaths.map((path) => ({ path })), comments: [] });
    if (cmd.startsWith('gh pr diff')) return tooLarge();
    if (cmd.startsWith('gh api repos/{owner}/{repo}/pulls/5786/files')) return files.map((f) => JSON.stringify({ status: 'modified', ...f })).join('\n') + '\n';
    throw new Error(`unexpected ${cmd}`);
  };
  const reasonsOf = (r: { reasons: { reason: string }[] }) => r.reasons.map((x) => x.reason);

  it('harmless patches: a label still comes out, and it is AUTO', () => {
    const { result } = classifyPR(5786, gh([{ filename: 'scripts/eval/foo.mjs', additions: 1, patch: '@@ -0,0 +1 @@\n+console.log(1);' }]));
    expect(result.tier).toBe('AUTO');
  });

  it('deletion code in a per-file patch still holds', () => {
    const { result } = classifyPR(5786, gh([{ filename: 'scripts/maintenance/x.mjs', additions: 1, patch: '@@ -0,0 +1 @@\n+await col.deleteMany({});' }]));
    expect(result.tier).toBe('HOLD');
    expect(reasonsOf(result)).toContain(DELETION);
  });

  it('a scanned file GitHub serves no patch for holds, naming it', () => {
    const { result } = classifyPR(5786, gh([{ filename: 'src/lib/huge.ts', additions: 30000 }]));
    expect(result.tier).toBe('HOLD');
    const r = result.reasons.find((x: { reason: string }) => /no patch/.test(x.reason));
    expect(r.paths).toEqual(['src/lib/huge.ts']);
  });

  it('a missing patch on a file whose lines are never scanned (eval results) does not hold', () => {
    const { result } = classifyPR(5786, gh([{ filename: 'scripts/eval/results/x/big.json', additions: 30000 }, { filename: 'scripts/eval/results/x/run.mjs', additions: 1, patch: '@@ -0,0 +1 @@\n+export {};' }]));
    expect(result.tier).toBe('AUTO');
  });

  it('when the per-file patches fail too, it holds with both errors instead of throwing', () => {
    const run = (cmd: string) => (cmd.startsWith('gh pr view') ? gh([])(cmd) : tooLarge());
    const { result } = classifyPR(5786, run);
    expect(result.tier).toBe('HOLD');
    expect(reasonsOf(result).join('\n')).toMatch(/diff could not be read.*HTTP 406.*per-file patches failed too/);
  });

  it('gh pr view stops at 100 files; a hold path past that comes from the REST list', () => {
    const files: F[] = Array.from({ length: 150 }, (_, i) => ({ filename: `scripts/eval/results/x/${i}.json`, additions: 1, patch: '@@ -0,0 +1 @@\n+{}' }));
    files.push({ filename: 'scripts/migrations/2026-10-10-x.mjs', additions: 1, patch: '@@ -0,0 +1 @@\n+// noop' });
    const { result } = classifyPR(5786, gh(files, files.slice(0, 100).map((f) => f.filename)));
    expect(reasonsOf(result)).toContain(DELETION);
  });
});

describe('pr-tier: diffFromFiles', () => {
  it('rebuilt diff carries file headers that scannableAddedLines reads', () => {
    const { diff, unread } = diffFromFiles([
      { filename: 'docs/a.md', status: 'added', additions: 1, patch: '@@ -0,0 +1 @@\n+col.deleteMany({})' },
      { filename: 'src/lib/b.ts', status: 'renamed', previous_filename: 'src/lib/old.ts', additions: 1, patch: '@@ -1 +1 @@\n-x\n+await col.deleteMany({});' },
      { filename: 'public/logo.png', status: 'added', additions: 0 },
    ]);
    expect(unread).toEqual([]);
    expect(scannableAddedLines(diff)).toEqual(['await col.deleteMany({});']);
  });
});

describe('pr-tier: interface strings in another language are public copy (#6403)', () => {
  const COPY = 'public copy Derek has not seen: interface strings in a language other than English';

  it('a new language block in a dictionary holds', () => {
    const diff = diffOf('src/lib/i18n.ts', ['  nl: {', "    signIn: 'Inloggen',", '  },']);
    expect(reasons(['src/lib/i18n.ts'], scannableAddedLines(diff))).toContain(COPY);
  });

  it("a component's inline per-locale map holds", () => {
    const diff = diffOf('src/components/home/RecentlyRead.tsx', ["  zh: { heading: '最近浏览', subtitle: '从上次停下的地方继续。', seeAll: '查看全部' },"]);
    expect(reasons(['src/components/home/RecentlyRead.tsx'], scannableAddedLines(diff))).toContain(COPY);
  });

  it('an English-only edit to the same dictionary does not', () => {
    const diff = diffOf('src/lib/i18n.ts', ['  en: {', "    signIn: 'Sign in',", '  },']);
    expect(reasons(['src/lib/i18n.ts'], scannableAddedLines(diff))).not.toContain(COPY);
  });

  it('regenerated data keyed by language code does not', () => {
    const diff = diffOf('src/generated/ustc-year-counts.json', ['  "nl": {', '    "1650": 12']);
    expect(scannableAddedLines(diff)).toEqual([]);
  });
});

describe('pr-tier: a very large PR is held for a human read (#8353)', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`);
  const run = (file: string, n: number) => {
    const view = JSON.stringify({ number: 1, title: 'x', author: { login: 'JDerekLomas' }, labels: [], files: [{ path: file }], comments: [] });
    const diff = diffOf(file, lines(n));
    return classifyPR(1, (cmd: string) => (cmd.startsWith('gh pr view') ? view : diff)).result;
  };

  it('over the threshold holds, with the count in the reason', () => {
    const r = run('src/lib/big.ts', 4001);
    expect(r.tier).toBe('HOLD');
    expect(r.reasons.map((x: { reason: string }) => x.reason).join('\n')).toMatch(/very large PR: 4001 added lines/);
  });

  it('under the threshold stays auto', () => {
    expect(run('src/lib/ok.ts', 3999).tier).toBe('AUTO');
  });

  it('a huge PR that is all data, results or lockfile stays auto (negative control)', () => {
    for (const f of ['src/data/big.json', 'scripts/eval/results/x/out.json', 'package-lock.json', 'tests/fixtures/x.json', 'scripts/eval/experiments/x.md']) {
      expect(run(f, 9000).tier, f).toBe('AUTO');
    }
  });

  it('a dated router-table build is generated data; the pointer and the rule code still count (#8283)', () => {
    for (const f of ['scripts/eval/estimator/router-table/2026-11-10-nightly.json', 'scripts/eval/estimator/router-table/2026-11-10-nightly.md']) {
      expect(run(f, 43000).tier, f).toBe('AUTO');
    }
    for (const f of ['scripts/eval/estimator/router-table/current.json', 'scripts/lib/router-binding.mjs']) {
      expect(run(f, 4001).tier, f).toBe('HOLD');
    }
  });
});

describe('pr-tier: a change to who may read or call is held (ops #31)', () => {
  const ACCESS = 'access gates: who may read or call (role wrappers, the cron secret, the hidden-book and anonymous gates, OAuth)';

  it.each([
    ['a route put behind a role wrapper', 'src/app/api/books/[id]/quality-score/route.ts', 'export const POST = withAdminAuth(async (_request, _session, context) => {'],
    ['a route put behind plain withAuth', 'src/app/api/books/status/route.ts', 'export const GET = withAuth(async (request: NextRequest) => {'],
    ['a minRole on its own line', 'src/app/api/books/status/route.ts', "}, { minRole: 'editor' });"],
    ['a route that starts checking the cron secret', 'src/app/api/deploy-warm/route.ts', '  const authError = verifyCronAuth(request);'],
    ['a route that starts asking the hidden-book gate', 'src/app/api/pages/[id]/modernize/route.ts', '    if (!(await isBookIdReadable(db, page.book_id, request))) {'],
    ['a handler that starts reading the cron secret itself', 'src/app/api/x/route.ts', '  if (!hasCronAuth(request)) return refused();'],
    ['a handler that starts requiring a role inline', 'src/app/api/x/route.ts', "  const denied = await requireRole(session, 'admin');"],
    ['a route that starts limiting anonymous callers', 'src/app/api/search/ai-expand/route.ts', '  const gate = await anonActionGate(request, {'],
  ])('%s', (_label, file, line) => {
    expect(reasons([file], scannableAddedLines(diffOf(file, [line])))).toContain(ACCESS);
  });

  it.each([
    'src/lib/book-access.ts', 'src/lib/cron-auth.ts', 'src/lib/anon-gate.ts', 'src/lib/public-submission-guard.ts',
    'src/lib/oauth/mcp-account-token.ts', 'src/lib/oidc/provider.ts', 'src/app/oauth/authorize/route.ts', 'src/lib/passkey-route.ts', 'src/lib/bot-gate.ts', 'src/lib/revalidate-auth.ts',
  ])('%s holds on its path', (file) => {
    expect(reasons([file], [])).toContain(ACCESS);
  });

  it('a comment or a test that names a wrapper does not hold', () => {
    const comment = diffOf('src/app/api/x/route.ts', ['// was withAuth( before #1', ' * verifyCronAuth( is called by the caller']);
    expect(reasons(['src/app/api/x/route.ts'], scannableAddedLines(comment))).not.toContain(ACCESS);
    const test = diffOf('tests/unit/x.test.ts', ["vi.mock('@/lib/auth-helpers', () => ({ withAuth: (h) => h }));", 'export const GET = withAuth(handler);']);
    expect(reasons(['tests/unit/x.test.ts'], scannableAddedLines(test))).not.toContain(ACCESS);
  });

  it('an ordinary route change does not hold', () => {
    const diff = diffOf('src/app/api/books/library/route.ts', ['const limit = Math.min(50, n);', 'const author = book.author;']);
    expect(reasons(['src/app/api/books/library/route.ts'], scannableAddedLines(diff))).not.toContain(ACCESS);
  });
});
