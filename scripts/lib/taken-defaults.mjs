/**
 * Taken, not done (v3#1153): a box DECISION whose default was taken on an issue, with its action left to someone else,
 * and that nothing later carried out.
 *
 * PRIOR ART: scripts/maintenance/issue-triage-done-pass.mjs — finds ISSUES whose work shipped (closing keywords,
 * commits) and closes them; it does not read the defaults inside a comment, and one issue holds several of them.
 * scripts/maintenance/decision-answers-drain.mjs — applies Derek's answers to decisions.txt rows; a taken default has
 * no answer to drain. taken.txt (claude-job.sh) — measured 2026-11-26: 1,201 TAKEN lines on cloudlayer, 3 of them
 * mention leaving anything to anyone; a TAKEN line is a decision the job carried out itself, so it cannot say "not done".
 *
 * THE SOURCE. When a default is taken but not run by whoever took it, the record is a bullet on the issue it belongs to:
 *
 *   - default taken: <the default>. (`<job>`, <date>; decisions.txt main:421, main:426) Action left to: <who/what>.
 *
 * (written by the decision triage of #8551 on 2026-11-11, on 11 v2 issues; JOB-HOSTS.md "When a job does not finish").
 * A bullet that ends "Nothing to run." left nothing to do and is skipped.
 *
 * DONE. A default is carried out when a later PR or comment shows it: a PR that names the default's issue and touches
 * a file the default or its action names (by basename), or cites its decisions.txt row (main:421), or repeats most of
 * its words; a later comment on the issue that cites the row or repeats most of its words. Repeating words counts only
 * in a text that does not put work off (DEFERS). A comment that is itself a list of taken defaults (another triage,
 * this report quoted) is not evidence.
 *
 * The real case: v2#8283, 2026-11-11, "l7a refused-pages reads with Opus only … Action left to: a job editing
 * scripts/batch/refused-pages.mjs" — carried out 15 days later by v3 PR #1135, which nothing reported in between.
 */
import { execFileSync } from 'node:child_process';

/**
 * Hours after it was taken that a default with no evidence is reported. The report runs nightly (02:50 UTC on main), so
 * a default is listed by the first night at least this long after it, within 12 to 36 hours (v2#8283's: 16 hours).
 */
export const LEFT_HOURS = 12;
/** Share of a default's words a later text must repeat to count as naming it. */
export const WORD_SHARE = 0.5;

const STOP = new Set(('this that with from into only then than when what which their there these those have been were will ' +
  'would should could does done each every other also more most some such them they your about after before over under ' +
  'still left default taken action nothing job jobs issue line lines next').split(' '));

/** The file names a text names, by basename: `scripts/batch/refused-pages.mjs` and `refused-pages.mjs` both give `refused-pages.mjs`. */
export function filesNamed(text) {
  const re = /(?:^|[\s`'"(/])([\w-][\w.-]*\.(?:mjs|cjs|js|ts|tsx|sh|py|json|md|yml))\b/g;
  return [...new Set([...String(text ?? '').matchAll(re)].map((m) => m[1]))];
}
const base = (f) => String(f).split('/').pop();

/** decisions.txt row refs a text cites: `main:421`, `l7a:148`. */
export function decisionRefs(text) {
  return [...new Set([...String(text ?? '').matchAll(/\b((?:main|l7a|gex45|cloudlayer|hetzner):\d{1,5})\b/g)].map((m) => m[1]))];
}

const words = (t) => [...new Set(String(t ?? '').toLowerCase().match(/[a-z0-9][a-z0-9-]{3,}/g) ?? [])].filter((w) => !STOP.has(w) && !/^\d+$/.test(w));

/** Share (0..1) of the default's own words that `text` repeats. */
export function wordShare(dflt, text) {
  const want = words(dflt);
  if (!want.length) return 0;
  const have = new Set(words(text));
  return want.filter((w) => have.has(w)).length / want.length;
}

/**
 * Pure. Parse the taken defaults with an action left to someone from one issue comment.
 * `comment` = { id, at, url, body }; `issue` = { repo: 'sourcelibrary-v2', n: 8283 }.
 */
export function parseTakenDefaults(comment, issue) {
  const out = [];
  for (const raw of String(comment.body ?? '').split('\n')) {
    const m = raw.match(/^\s*[-*]\s+default taken:\s*(.+?)\s+Action left to:\s*(.+?)\s*$/i);
    if (!m) continue;
    const [, rest, action] = m;
    const meta = rest.match(/\(`([^`]+)`,\s*(\d{4}-\d{2}-\d{2})[^)]*\)\s*$/);
    const dflt = (meta ? rest.slice(0, meta.index) : rest).trim().replace(/[.;]$/, '');
    out.push({
      repo: issue.repo, issue: issue.n, comment_id: comment.id, at: comment.at, url: comment.url,
      default: dflt, action: action.replace(/\.$/, ''), job: meta?.[1] ?? null, decided: meta?.[2] ?? null,
      refs: decisionRefs(rest),
    });
  }
  return out;
}

/** Does `text` name issue n of `repo`? `v2#8283`, `sourcelibrary-v2/issues/8283`, `sourcelibrary-v2#8283`, or a bare `#8283`. */
export function namesIssue(text, { repo, n }) {
  const t = String(text ?? '');
  const short = repo.match(/v(\d+)$/)?.[1];
  const res = [new RegExp(`${repo}(?:/issues/|/pull/|#)${n}\\b`), new RegExp(`(?:^|[^\\w/])#${n}\\b`)];
  if (short) res.push(new RegExp(`\\bv${short} ?#${n}\\b`));
  return res.some((re) => re.test(t));
}

/** A text that is itself a list of taken defaults (a triage, or this report quoted) carries nothing out. */
const isDefaultsList = (t) => /default taken:[\s\S]*Action left to:|taken, not done/i.test(String(t ?? ''));
/**
 * A text that puts work off. Repeating a default's words proves nothing in one: measured 2026-11-26, the closing comment
 * of v2#8425 repeats its default and says the fix "is a separate v3 PR"; a 2026-11-18 triage on v2#7263 repeats one
 * and says "None was carried out". A file touched or a decisions.txt row cited still counts.
 */
export const DEFERS = /\bseparate (?:v[23] )?PR\b|\bleft to\b|\bnot (?:yet )?(?:carried out|done|run)\b|\bnone was carried out\b|\bnext job\b|\bstill open\b|\bfollow-up\b/i;

/**
 * Pure. The evidence that carried a default out, or null.
 * `evidence` = [{ kind: 'pr'|'comment', repo, issue?, id?, at, url, text, files?: [] }]: PRs from either repo, and the
 * comments on the default's own issue (`issue` set).
 */
export function carriedOutBy(d, evidence) {
  const files = filesNamed(`${d.default} ${d.action}`);
  const after = Date.parse(d.at);
  for (const e of evidence) {
    if (!(Date.parse(e.at) > after) || e.id === d.comment_id || isDefaultsList(e.text)) continue;
    const onIssue = e.kind === 'comment' ? e.repo === d.repo && e.issue === d.issue : namesIssue(e.text, { repo: d.repo, n: d.issue });
    if (!onIssue) continue;
    const refs = decisionRefs(e.text);
    const touched = (e.files ?? []).find((f) => files.includes(base(f)));
    const cited = d.refs.find((r) => refs.includes(r));
    const why = touched ? `touches ${touched}`
      : cited ? `cites decisions.txt ${cited}`
      : wordShare(d.default, e.text) >= WORD_SHARE && !DEFERS.test(e.text) ? 'repeats the default' : null;
    if (why) return { kind: e.kind, url: e.url, at: e.at, why };
  }
  return null;
}

/**
 * Pure. Every default: { …d, done: evidence|null, days }. `taken_not_done` is the list a reader acts on: no evidence,
 * and taken at least LEFT_HOURS before `now`.
 */
export function judgeTakenDefaults(defaults, evidence, { now = new Date() } = {}) {
  const all = defaults.map((d) => ({ ...d, done: carriedOutBy(d, evidence), days: Math.floor((+now - Date.parse(d.at)) / 864e5) }));
  return { all, taken_not_done: all.filter((d) => !d.done && +now - Date.parse(d.at) >= LEFT_HOURS * 36e5) };
}

// ───────────────────────────────────────────── collection (gh; main's nightly corpus push)

const OWNER = 'Embassy-of-the-Free-Mind';
export const REPOS = ['sourcelibrary-v3', 'sourcelibrary-v2'];

function gh(args) {
  const out = execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 120_000 });
  // `--paginate --jq .` prints one compact JSON page per line: return the pages as an array, as `--slurp` would.
  // (`--slurp` itself is gh 2.48+; main runs Ubuntu's gh 2.45, where it fails as "unknown flag", v3 #2154.)
  if (args.includes('--paginate')) return out.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  return JSON.parse(out || 'null');
}

/**
 * Read the taken defaults and their evidence from GitHub (needs this box's gh auth) and judge them.
 * Returns the stored shape: { generated_at, defaults, done, taken_not_done: [...] } or { error }.
 */
export function collectTakenDefaults({ now = new Date(), run = gh } = {}) {
  try {
    const hits = run(['search', 'issues', '"Action left to"', ...REPOS.flatMap((r) => ['--repo', `${OWNER}/${r}`]), '--json', 'number,repository', '--limit', '200']);
    const defaults = [], evidence = [], seenPr = new Set();
    for (const h of hits ?? []) {
      const issue = { repo: h.repository.name, n: h.number };
      const comments = run(['api', '--paginate', '--jq', '.', `repos/${OWNER}/${issue.repo}/issues/${issue.n}/comments?per_page=100`]).flat();
      const found = comments.flatMap((c) => parseTakenDefaults({ id: c.id, at: c.created_at, url: c.html_url, body: c.body }, issue));
      if (!found.length) continue;
      defaults.push(...found);
      for (const c of comments) evidence.push({ kind: 'comment', repo: issue.repo, issue: issue.n, id: c.id, at: c.created_at, url: c.html_url, text: c.body });
      for (const repo of REPOS) {
        const prs = run(['pr', 'list', '--repo', `${OWNER}/${repo}`, '--state', 'all', '--search', `${issue.n} in:title,body`, '--json', 'number,title,body,files,createdAt,url', '--limit', '50']);
        for (const p of prs ?? []) {
          if (seenPr.has(p.url)) continue;
          seenPr.add(p.url);
          evidence.push({ kind: 'pr', repo, at: p.createdAt, url: p.url, text: `${p.title}\n${p.body}`, files: (p.files ?? []).map((f) => f.path) });
        }
      }
    }
    const { all, taken_not_done } = judgeTakenDefaults(defaults, evidence, { now });
    const slim = (d) => ({ repo: d.repo, issue: d.issue, url: d.url, at: d.at, days: d.days, job: d.job, default: d.default.slice(0, 300), action: d.action.slice(0, 200), refs: d.refs });
    return { generated_at: now.toISOString(), defaults: all.length, done: all.filter((d) => d.done).map((d) => ({ ...slim(d), done: d.done })), taken_not_done: taken_not_done.map(slim) };
  } catch (e) {
    return { generated_at: now.toISOString(), error: String(e.message || e).slice(0, 300) };
  }
}
