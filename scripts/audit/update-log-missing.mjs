#!/usr/bin/env node
/**
 * update-log-missing.mjs — merged pull requests that changed what a reader sees and have no entry in the public
 * update log (/updates, src/content/updates/). Issue #593, part 2.
 *
 * PRIOR ART: scripts/maintenance/work-board-push.mjs and issue-triage-done-pass.mjs call `gh api graphql`, but for
 * issues and boards, not merged PRs with their files. tests/unit/site-updates.test.ts checks each ENTRY is sound; it
 * cannot see a change that has no entry. Nothing else reads the log. The classifier described in #593 was measured on
 * the laptop and never committed; this is that description, rewritten and pinned by a fixture of real PRs.
 *
 *   node scripts/audit/update-log-missing.mjs                     since the newest entry's date, to today
 *   node scripts/audit/update-log-missing.mjs --days 7            the last seven days (the weekly lane)
 *   node scripts/audit/update-log-missing.mjs --since 2026-11-20 [--until 2026-12-09]
 *   ... --all     every merged PR in the window with its verdict and the reason (to audit the classifier)
 *   ... --json    the missing list as JSON: [{ number, date, title, why }]
 *   ... --fixture <file.json>   read the PRs from a file instead of GitHub (tests)
 *
 * Output: one line per missing PR, `#<number>  <merge date>  <title>`; exit 1 when the list is not empty, 0 when it
 * is, 2 when GitHub could not be read. An empty list from a failed read is NOT "nothing missing", so a failed read
 * says so on stderr and never exits 0. Read-only: no model, no spend, files and writes nothing.
 *
 * A PR is ACCOUNTED FOR when (a) an entry in src/content/updates/ carries its number in `pr`, (b) the PR itself added
 * an entry file (an author cannot know the number before opening the PR), or (c) it is in the ledger
 * scripts/audit/update-log-reviewed.json: covered by an entry about several PRs, or read and judged not to be news
 * for readers (a flag-off feature, an access rule, crawler plumbing). The ledger is what lets the list reach empty.
 *
 * READER-FACING is decided by the changed paths and the title, never by a model (#593):
 *   - paths: src/app/** outside admin, platform and the internal API folders (analytics, auth, cron ...);
 *     src/components/** outside admin; public/** outside public/updates/ and crawler files; chatgpt-plugin/**.
 *     Measured on the 925 merges of 20 November to 9 December 2026 (see the fixture test).
 *   - a reader title prefix ("Reader:", "Collection:", "connect:" ...) counts even with no reader path.
 *   - an ops or internal title ("ntfy", "ci:", "eval:", "Admin:" ...) is internal whatever it touches.
 */
import { execFileSync } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';
export const UPDATES_DIR = join(REPO_ROOT, 'src', 'content', 'updates');
export const LEDGER = join(REPO_ROOT, 'scripts', 'audit', 'update-log-reviewed.json');

/** Paths a reader meets. Each is a prefix; the exclusions below take precedence. */
const READER_PATHS = [/^src\/app\//, /^src\/components\//, /^public\//, /^chatgpt-plugin\//];
/** Inside the reader paths, what only staff, machines or the log itself see. */
const NOT_READER_PATHS = [
  /^src\/app\/admin\//, /^src\/app\/platform\//, /^src\/app\/\(admin\)\//, /^src\/app\/analytics\//,
  // API folders only staff, machines and our own records use. The rest of the API stays in: a page's search, text and
  // downloads come through it (measured: excluding all of it lost three entries, in-book search and downloads).
  /^src\/app\/api\/(\[tenant\]\/)?(admin|cron|internal|analytics|auth|errors|bots|contribute|dataset|pledge|oai|vocabulary|health|ops|platform|webhooks?|workers?|presence|feedback|ingest|import|pipeline|jobs|stats)\//,
  /^src\/app\/(sitemap|robots|manifest)[^/]*\.ts$/, /^public\/(\.well-known\/|llms[^/]*\.txt$|robots\.txt$|api\/)/,
  /^src\/components\/admin\//, /^src\/components\/platform\//, /^src\/components\/analytics\//,
  /^public\/updates\//, /\.test\.tsx?$/, /\/__tests__\//, /(^|\/)README\.md$/,
];
/** Titles that say who reads the change. Matched at the start, before the first colon. */
const READER_TITLE = /^(reader|reading|book page|book|collections?|gallery|search|home|homepage|explore|maps?|picture map|book map|articles?|article|librarian|connect|mcp|chatgpt|assistants?|updates|what's new|quality page|header|footer|nav|navigation|footnotes?|quotes?|share|citations?|cite|downloads?|epub|i18n|translations? page|reading rooms?|rooms?)\s*:/i;
/** Titles that are ops or internal whatever they touch. `ntfy` is from #593's measured classifier. */
const INTERNAL_TITLE = /\bntfy\b|^(ci|ops|eval|evals|docs?|doctrine|chore|tests?|pipeline|admin|platform|infra|box|boxes|cron|audit|deps|build|refactor|lint|alarm|alarms|monitoring|workers?|claude|hooks?|scripts?|mirror|ocr|backfill|migration|db|database page|census paper|router|lane|lanes|seo|analytics|presence|session|api keys?|linked data|master fence|bot access log)\b[^:]{0,30}:/i;

/**
 * One PR's verdict. `files` are the changed paths (all of them; see fetchMerged for >100). Pure: the test calls it.
 * @returns {{ reader: boolean, why: string }}
 */
export function classifyPr({ title = '', files = [] }) {
  if (INTERNAL_TITLE.test(title)) return { reader: false, why: 'internal title' };
  const readerFiles = files.filter((f) => READER_PATHS.some((r) => r.test(f)) && !NOT_READER_PATHS.some((r) => r.test(f)));
  if (readerFiles.length) return { reader: true, why: `reader path ${readerFiles[0]}${readerFiles.length > 1 ? ` (+${readerFiles.length - 1})` : ''}` };
  if (READER_TITLE.test(title)) return { reader: true, why: 'reader title' };
  return { reader: false, why: files.length ? 'no reader path' : 'no files' };
}

/** PR numbers named by an entry's `pr`. */
export function entryPrs(dir = UPDATES_DIR) {
  const out = new Map();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const e = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    if (Number.isInteger(e.pr)) out.set(e.pr, f.replace(/\.json$/, ''));
  }
  return out;
}

/** The newest entry's date: where the default window starts. */
export function newestEntryDate(dir = UPDATES_DIR) {
  return readdirSync(dir).filter((x) => /^\d{4}-\d{2}-\d{2}-.*\.json$/.test(x)).map((x) => x.slice(0, 10)).sort().pop();
}

/** The ledger's PR numbers: { "2050": { "entry": "<id>" } | { "skip": "<why>" } }. */
export function ledgerPrs(file = LEDGER) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const out = new Map();
  for (const [k, v] of Object.entries(raw.prs || {})) {
    if (!v || (typeof v.entry !== 'string' && typeof v.skip !== 'string')) throw new Error(`${file}: PR ${k} needs "entry" or "skip"`);
    out.set(Number(k), v);
  }
  return out;
}

/** Did the PR itself add an entry file? Then it is its own entry, whatever its number. */
export function addsEntry(files) {
  return files.some((f) => /^src\/content\/updates\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.json$/.test(f));
}

/**
 * The missing list: reader-facing, not accounted for. `prs` = [{ number, title, mergedAt, files }].
 * @returns {{ missing: object[], all: object[] }}
 */
export function findMissing(prs, { entries, ledger }) {
  const all = prs.map((p) => {
    const c = classifyPr(p);
    let status = c.reader ? 'missing' : 'internal';
    if (c.reader && entries.has(p.number)) status = `entry ${entries.get(p.number)}`;
    else if (c.reader && addsEntry(p.files)) status = 'adds its own entry';
    else if (c.reader && ledger.has(p.number)) {
      const l = ledger.get(p.number);
      status = l.entry ? `in entry ${l.entry}` : `reviewed: ${l.skip}`;
    }
    return { number: p.number, date: String(p.mergedAt).slice(0, 10), title: p.title, why: c.why, status };
  }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.number - b.number));
  return { missing: all.filter((r) => r.status === 'missing'), all };
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

const QUERY = `query($q:String!,$c:String){search(query:$q,type:ISSUE,first:50,after:$c){issueCount pageInfo{hasNextPage endCursor}
  nodes{... on PullRequest{number title mergedAt changedFiles files(first:100){nodes{path}}}}}}`;

/** Every PR merged into main from `since` to `until` (inclusive, UTC days). One search per day: a search stops at 1,000. */
export function fetchMerged(since, until) {
  const prs = [];
  for (let d = new Date(`${since}T00:00:00Z`); d.toISOString().slice(0, 10) <= until; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    let cursor = null;
    let seen = 0;
    let count = 0;
    do {
      const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=repo:${REPO} is:pr is:merged base:main merged:${day}`];
      if (cursor) args.push('-f', `c=${cursor}`);
      const r = JSON.parse(gh(args));
      if (r.errors?.length) throw new Error(`GitHub search for ${day}: ${r.errors.map((e) => e.message).join('; ')}`);
      const s = r.data.search;
      count = s.issueCount;
      for (const n of s.nodes) {
        if (!n || !n.number) continue;
        let files = n.files.nodes.map((f) => f.path);
        if (n.changedFiles > files.length) {
          // One compact JSON page per line (`--slurp` is gh 2.48+, main has 2.45: v3 #2154).
          files = gh(['api', '--paginate', '--jq', '.', `repos/${REPO}/pulls/${n.number}/files?per_page=100`])
            .split('\n').filter((l) => l.trim()).flatMap((l) => JSON.parse(l)).map((f) => f.filename);
        }
        prs.push({ number: n.number, title: n.title, mergedAt: n.mergedAt, files });
        seen++;
      }
      cursor = s.pageInfo.hasNextPage ? s.pageInfo.endCursor : null;
    } while (cursor);
    // A short page is a failed read, not a quiet day.
    if (seen < count) throw new Error(`GitHub search for ${day}: read ${seen} of ${count} merged PRs`);
  }
  return prs;
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const today = new Date().toISOString().slice(0, 10);
  const days = arg('days');
  const since = arg('since') || (days ? new Date(Date.now() - Number(days) * 86_400_000).toISOString().slice(0, 10) : newestEntryDate());
  const until = arg('until') || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since || '') || !/^\d{4}-\d{2}-\d{2}$/.test(until)) {
    console.error('update-log-missing: --since/--until must be YYYY-MM-DD');
    process.exit(2);
  }
  let prs;
  try {
    const fixture = arg('fixture');
    prs = fixture ? JSON.parse(readFileSync(fixture, 'utf8')) : fetchMerged(since, until);
  } catch (e) {
    console.error(`update-log-missing: COULD NOT READ GITHUB, so nothing is known about what is missing: ${e.message.split('\n')[0]}`);
    process.exit(2);
  }
  const { missing, all } = findMissing(prs, { entries: entryPrs(), ledger: ledgerPrs() });
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(missing.map(({ number, date, title, why }) => ({ number, date, title, why })), null, 1));
  } else if (process.argv.includes('--all')) {
    for (const r of all) console.log(`#${r.number}\t${r.date}\t${r.status}\t${r.why}\t${r.title}`);
  } else {
    for (const r of missing) console.log(`#${r.number}  ${r.date}  ${r.title}`);
  }
  console.error(`update-log-missing: ${since} to ${until}: ${prs.length} merged PRs, ${all.filter((r) => r.status !== 'internal').length} reader-facing, ${missing.length} without an entry`);
  process.exit(missing.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
