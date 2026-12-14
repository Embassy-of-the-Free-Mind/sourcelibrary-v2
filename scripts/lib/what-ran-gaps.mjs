// PRIOR ART: scripts/lib/stage-coverage.mjs buildAlertPushes (the snapshot's push path; this rule's push goes out
// through it) and findStalled (a stage whose queue did not move: counts coverage, not which engine wrote or which
// quality stage fired). scripts/lib/route-stages.mjs routeStageTable (#2175: what each route DECLARES; this compares it
// with what-ran.mjs's count of what FIRED). scripts/maintenance/situation.mjs red lanes (a lane that stamped 0 pages:
// per lane, no engine or stage). infrastructure/critical-activity.json (product age per job, not per route). Searched:
// git grep "waiver", "declared", "undeclared", "promptArmFor"; ls scripts/lib scripts/audit.
/**
 * what-ran gaps (#2182 step 1, part C): the alarm is the gap between what a route declares and what ran.
 *
 *   (a) undeclared  pages read yesterday by an engine + prompt arm no live route declares: the engine is named by no
 *                   routing row, default or router cell, or the prompt arm the page carries is not the one
 *                   promptArmFor gives that engine for that book's language (a PLAIN-prompt engine that wrote with the
 *                   inline-notes prompt, or the reverse). Key `a:<model>:<arm>`.
 *   (b) silent      a stage route-stages.mjs declares `yes` on a route that wrote pages yesterday, and that stage fired
 *                   0 times (what-ran.mjs counted 0 from its product). A stage with no countable product (count null)
 *                   never makes a gap: a missing instrument is not a silent stage. Key `b:<stage>:<route id>`, so a
 *                   second route going silent on a stage already paged for another one pages too.
 *
 * A stage that is off on purpose carries a WAIVER below: dated, with the issue that says why. A waiver silences only
 * (b) for its stage, on days from its `since`. A waiver with no issue number fails tests/unit/what-ran-gaps.test.ts.
 *
 * Paged once per NEW gap: a gap pages only when LOUD (LOUD_PAGES), and a key already PAGED (a push that was actually
 * sent: `what_ran.paged`, written after the push) in the snapshots of the last RENOTIFY_DAYS days plus SLACK_HOURS is
 * stored again but not pushed, so a standing gap rings once, not nightly, and rings again only after a clear week. A run
 * with --no-push, or a push ntfy refused, records nothing as paged, so the next night tries again. Every gap, quiet or
 * loud, is listed in situation.
 *
 * Pure: the caller injects the routing table, the route-stage table and promptArmFor (so the replay can run the rule
 * with another branch's promptArmFor).
 */
import { translateLaneForBook, CLI_TRANSLATE_LANES } from './translation-routing.mjs';

/**
 * Stages that are off today, each with its reason and issue. `route`: a route id or 'all'. `since`: YYYY-MM-DD.
 * Not here on purpose: notes_step. On 2026-12-11 it runs wherever its lane runs (agy by default, a Claude engine since
 * #2173), and the agy lanes it serves are stopped with it; a lane writing PLAIN pages while the step writes nothing is
 * exactly the gap this alarm is for.
 */
export const WAIVERS = Object.freeze([
  { stage: 'lane_judge', route: 'all', reason: 'the nightly lane judge was stopped by Derek on 2026-11-25', issue: 'v3 #604', since: '2026-11-25' },
  { stage: 'boundary_detector', route: 'all', reason: 'never scheduled: translation-page-boundaries.mjs runs by hand only (#2166 gap 3)', issue: '#2166', since: '2026-12-11' },
  { stage: 'quality_score', route: 'all', reason: 'no scheduled writer, and books.quality_score carries no date: not determined (#2166)', issue: '#2166', since: '2026-12-11' },
]);

export const RENOTIFY_DAYS = 7;
/** Run-time jitter: the snapshot of exactly RENOTIFY_DAYS ago must fall inside the window, not by chance. */
export const SLACK_HOURS = 12;

/**
 * How many pages make a gap LOUD (it pages; a quiet gap is listed in situation only). (a) 50: a handful of pages by
 * hand (a five-page Sonnet test) is not a route running wrong; 1,635 Opus pages is. (b) 1,000: the seam pass stores
 * only the turns it rewrote, about 1 to 5 in 100 pages (2026-12-01..05: 483 of 22,042, 219 of 19,006, 135 of 2,766),
 * so 0 firings over 135 pages is chance; over 1,000 it is a stage that did not run. Replayed on #2182.
 */
export const LOUD_PAGES = Object.freeze({ undeclared: 50, silent: 1000 });

/** An engine id or page stamp as one comparable model name: lower case, no "+agy-cli" reader suffix, no "-preview". */
export const normModel = (m) => String(m ?? '').toLowerCase().replace(/\+.*$/, '').replace(/-preview$/, '').trim();

/** The model a translation route writes with, as the page stamps it. */
function routeModel(route) {
  const lane = route.channel === 'cli' ? CLI_TRANSLATE_LANES[route.engine] : null;
  // claude-translate.mjs stamps the engine id (claude-opus-5-5), not the CLI's alias ("opus").
  if (lane && !/^claude-/.test(route.engine)) return normModel(lane.model);
  return normModel(route.engine);
}

/** The waiver for a stage on a route and day, or null. */
export function waiverFor(stage, routeId, day, waivers = WAIVERS) {
  return waivers.find((w) => w.stage === stage && (w.route === 'all' || w.route === routeId) && day >= w.since) ?? null;
}

const list = (a, n = 5) => (a.length > n ? `${a.slice(0, n).join(', ')} and ${a.length - n} more` : a.join(', '));
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * Pure: the day's gaps.
 * @param {object} p
 * @param {object} p.whatRan      a what-ran.mjs measureWhatRan() result (day, translation[], stages[])
 * @param {object} p.tr           translation-routing-table.json
 * @param {object} p.table        route-stages.mjs routeStageTable()
 * @param {Function} p.promptArmFor  plain-translation.mjs promptArmFor
 * @returns {Array<{ key, kind: 'undeclared'|'silent', text, pages, ... }>}
 */
export function findGaps({ whatRan, tr, table, promptArmFor, waivers = WAIVERS }) {
  if (!whatRan || whatRan.error || !Array.isArray(whatRan.translation)) return [];
  const day = whatRan.day;
  const routes = table.routes.filter((r) => r.task === 'translation');
  const modelOf = new Map(routes.map((r) => [r.id, routeModel(r)]));
  const declaredModels = new Set(modelOf.values());
  const gaps = new Map();
  const wrote = new Map(); // route id -> pages

  for (const r of whatRan.translation) {
    if (r.kind !== 'read' || (r.arm !== 'plain' && r.arm !== 'inline')) continue; // edits, corrections, unstamped: not a read by a route
    const model = normModel(r.model);
    const book = { language: capital(r.language === 'unknown' ? '' : r.language) };
    const expected = promptArmFor({ model: r.model, book, env: {} }).arm === 'plain' ? 'plain' : 'inline';
    if (!declaredModels.has(model) || expected !== r.arm) {
      const key = `a:${model}:${r.arm}`;
      const g = gaps.get(key) ?? { key, kind: 'undeclared', model, arm: r.arm, expected_arm: declaredModels.has(model) ? expected : null, prompts: new Set(), languages: new Set(), pages: 0, books: 0 };
      g.pages += r.pages; g.books += r.books; g.prompts.add(r.prompt); g.languages.add(r.language);
      gaps.set(key, g);
      continue;
    }
    // Which route wrote it: the route the book's language takes, if it writes with this model; else the default or a
    // router cell for that language that does.
    const lane = translateLaneForBook(tr, book);
    const laneId = lane.row?.id ?? 'default';
    const id = modelOf.get(laneId) === model ? laneId
      : routes.find((x) => modelOf.get(x.id) === model && (x.kind === 'default' || (x.kind === 'router cell' && x.languages.includes(r.language))))?.id;
    if (id) wrote.set(id, (wrote.get(id) ?? 0) + r.pages);
  }

  const fired = new Map((whatRan.stages ?? []).map((s) => [s.stage, s.count]));
  for (const [id, pages] of wrote) {
    const route = routes.find((x) => x.id === id);
    for (const [stage, c] of Object.entries(route?.stages ?? {})) {
      if (c.runs !== 'yes' || fired.get(stage) !== 0 || waiverFor(stage, id, day, waivers)) continue;
      const key = `b:${stage}:${id}`;
      const g = gaps.get(key) ?? { key, kind: 'silent', stage, routes: [], pages: 0 };
      g.routes.push(id); g.pages += pages;
      gaps.set(key, g);
    }
  }

  return [...gaps.values()].map((g) => {
    const n = (x) => x.toLocaleString('en-US');
    if (g.kind === 'undeclared') {
      const prompts = [...g.prompts].join(', ');
      const text = g.expected_arm
        ? `${g.model} wrote ${n(g.pages)} pages (${g.books} books) with the ${g.arm === 'plain' ? 'PLAIN' : 'inline-notes'} prompt (${prompts}); its routes declare the ${g.expected_arm === 'plain' ? 'PLAIN' : 'inline-notes'} prompt for those languages (${list([...g.languages])})`
        : `${g.model} wrote ${n(g.pages)} pages (${g.books} books, ${prompts}); no live route names this engine`;
      return { key: g.key, kind: g.kind, loud: g.pages >= LOUD_PAGES.undeclared, model: g.model, arm: g.arm, expected_arm: g.expected_arm, prompts: [...g.prompts], languages: [...g.languages], pages: g.pages, books: g.books, text };
    }
    return { key: g.key, kind: g.kind, loud: g.pages >= LOUD_PAGES.silent, stage: g.stage, routes: g.routes, pages: g.pages, text: `${g.stage} fired 0 times; route ${g.routes.join(', ')} declares it and wrote ${n(g.pages)} pages` };
  }).sort((a, b) => b.pages - a.pages);
}

/**
 * Pure: the LOUD gaps not already paged in the previous snapshots (each a stored `what_ran`; its `paged` lists the keys
 * whose push was sent). A gap that was quiet (too few pages) and grows loud pages once.
 */
export function newGaps(gaps, previous = []) {
  const seen = new Set(previous.flatMap((w) => (Array.isArray(w?.paged) ? w.paged : [])));
  return gaps.filter((g) => g.loud && !seen.has(g.key));
}

/** Pure: the one push for the day's new gaps, or null. */
export function gapPush(fresh, day) {
  if (!fresh?.length) return null;
  return {
    title: `What ran ${day}: ${fresh.length} route gap(s)`,
    body: fresh.map((g) => `- ${g.text}`).join('\n') +
      '\n\nA gap pages once; it is listed nightly in `situation`. Off on purpose? add a dated waiver with its issue in scripts/lib/what-ran-gaps.mjs WAIVERS (#2182).',
    priority: 'high',
  };
}
