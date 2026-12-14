/**
 * One decision queue (#6258): the I/O half — reads the three sources and the
 * recorded answers. Card rules live in decision-queue.ts.
 *
 * PRIOR ART: src/app/shared/[slug]/route.ts — the existing private-ops-repo
 * reader (same GITHUB_TOKEN, same contents API); this adds a GraphQL read of
 * tier:hold PRs beside it. Neither writes to GitHub: PR actions are queued in
 * Mongo for the Hetzner drainer (scripts/maintenance/decision-answers-drain.mjs).
 * Pending API key requests are read from Mongo (`api_key_requests`), the same
 * rows /admin/api-keys lists.
 */
import type { Db } from 'mongodb';
import {
  ANSWERS_COLLECTION, CODE_REPO, OPS_FILE, OPS_REPO,
  applyAnswers, failingChecksOf, keyRequestCard, parseOpsDecisions, prCard, sortCards,
  type CheckNode, type DecisionAnswer, type DecisionCard, type HoldPr, type PendingKeyRequest,
} from './decision-queue';
import {
  BRIEFS_COLLECTION, attachBriefs, groupCards,
  type BriefedCard, type CardGroup, type DecisionBrief,
} from './decision-briefs';

const UA = 'sourcelibrary-decision-queue';

const HOLD_PRS_QUERY = `query($q: String!) {
  search(query: $q, type: ISSUE, first: 100) {
    issueCount
    nodes { ... on PullRequest {
      number title url createdAt isDraft baseRefName headRefOid mergeable mergeStateStatus
      additions deletions changedFiles body
      author { login }
      labels(first: 20) { nodes { name } }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 60) { nodes {
        ... on CheckRun { name conclusion }
        ... on StatusContext { context state }
      } } } } } }
    } }
  }
}`;

/** At most 100 (one search page); `total` says when there are more. */
export async function fetchHoldPrs(token: string): Promise<{ prs: HoldPr[]; total: number }> {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ query: HOLD_PRS_QUERY, variables: { q: `repo:${CODE_REPO} is:pr is:open label:tier:hold` } }),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`GitHub GraphQL ${res.status}`);
  const json = await res.json();
  if (json.errors?.length) throw new Error(`GitHub GraphQL: ${json.errors[0].message}`);
  type Node = Omit<HoldPr, 'labels' | 'author' | 'failingChecks'> & {
    labels: { nodes: { name: string }[] };
    author: { login: string } | null;
    commits?: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: CheckNode[] } } | null } }[] };
  };
  const prs = (json.data.search.nodes as Node[])
    .filter((n) => typeof n?.number === 'number')
    .map(({ commits, ...n }) => ({
      ...n,
      labels: n.labels.nodes.map((l) => l.name),
      author: n.author?.login ?? null,
      failingChecks: failingChecksOf(commits?.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []),
    }));
  return { prs, total: json.data.search.issueCount as number };
}

export async function fetchOpsMarkdown(token: string): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${OPS_REPO}/contents/${OPS_FILE}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw', 'User-Agent': UA },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`ops file: GitHub ${res.status}`);
  return res.text();
}

/**
 * Titles of the issues that name a group ("13 PRs on #6215: …"), in one
 * request. A failure here only costs the group its name, so it returns {}.
 */
export async function fetchIssueTitles(token: string, numbers: number[]): Promise<Record<number, string>> {
  if (!numbers.length) return {};
  const [owner, name] = CODE_REPO.split('/');
  const fields = numbers.map((n) => `i${n}: issueOrPullRequest(number: ${n}) { ... on Issue { title } ... on PullRequest { title } }`);
  try {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ query: `query { repository(owner: "${owner}", name: "${name}") { ${fields.join(' ')} } }` }),
      cache: 'no-store',
    });
    const json = await res.json();
    const repo = (json.data?.repository ?? {}) as Record<string, { title?: string } | null>;
    return Object.fromEntries(numbers.flatMap((n) => (repo[`i${n}`]?.title ? [[n, repo[`i${n}`]!.title!]] : [])));
  } catch {
    return {};
  }
}

/** Every API key request still waiting for review, oldest first. */
export async function fetchPendingKeyRequests(db: Db): Promise<PendingKeyRequest[]> {
  // The collection api-key-review.ts writes; named here rather than imported so
  // this reader does not pull the key minter and the mailer into scripts.
  const rows = await db.collection('api_key_requests')
    .find({ status: 'pending' })
    .project({ name: 1, email: 1, organization: 1, use_case: 1, requested_tier: 1, created_at: 1 })
    .sort({ created_at: 1 })
    .limit(100)
    .toArray();
  return rows.map((r) => ({
    id: String(r._id),
    name: String(r.name ?? ''),
    email: String(r.email ?? ''),
    organization: r.organization ? String(r.organization) : null,
    use_case: String(r.use_case ?? ''),
    requested_tier: String(r.requested_tier ?? 'explorer'),
    created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
  }));
}

export interface QueueSnapshot {
  /** Every open card, in priority order, each with Claude's brief when one is current. */
  cards: BriefedCard[];
  /** The cards Derek can decide, as groups (a card on its own is a group of one). */
  groups: CardGroup[];
  /** Ids of PR cards that cannot be merged yet: back with their author, off the main list. */
  waiting: string[];
  /** One line per source that could not be read; shown on the page, never swallowed. */
  errors: string[];
  counts: { pr: number; ops: number; apikey: number; answeredToday: number; briefed: number };
}

/** Every pending card from every readable source, answered ones removed, in priority order. */
export async function loadQueue(db: Db, now = new Date()): Promise<QueueSnapshot> {
  const errors: string[] = [];
  const token = process.env.GITHUB_TOKEN;
  let prCards: DecisionCard[] = [];
  let opsCards: DecisionCard[] = [];
  if (!token) {
    errors.push('GITHUB_TOKEN is not set here: no PRs and no ops rows can be read.');
  } else {
    const [prs, ops] = await Promise.allSettled([fetchHoldPrs(token), fetchOpsMarkdown(token)]);
    if (prs.status === 'fulfilled') {
      prCards = prs.value.prs.map(prCard);
      if (prs.value.total > prs.value.prs.length) {
        errors.push(`Showing ${prs.value.prs.length} of ${prs.value.total} tier:hold PRs (one search page).`);
      }
    }
    else errors.push(`tier:hold PRs could not be read: ${(prs.reason as Error).message}`);
    if (ops.status === 'fulfilled') opsCards = parseOpsDecisions(ops.value);
    else errors.push(`${OPS_FILE} could not be read: ${(ops.reason as Error).message}`);
  }

  let keyCards: DecisionCard[] = [];
  try {
    keyCards = (await fetchPendingKeyRequests(db)).map(keyRequestCard);
  } catch (e) {
    errors.push(`API key requests could not be read: ${(e as Error).message}`);
  }

  const all = [...prCards, ...opsCards, ...keyCards];
  const answers = await db.collection<DecisionAnswer>(ANSWERS_COLLECTION)
    .find({ card_id: { $in: all.map((c) => c.id) } })
    .project<Pick<DecisionAnswer, 'card_id' | 'choice' | 'status' | 'answered_at' | 'skip_until' | 'result'>>(
      { _id: 0, card_id: 1, choice: 1, status: 1, answered_at: 1, skip_until: 1, result: 1 })
    .toArray();
  const startOfDay = new Date(now);
  startOfDay.setUTCHours(0, 0, 0, 0);
  const answeredToday = await db.collection(ANSWERS_COLLECTION).countDocuments({ answered_at: { $gte: startOfDay } });

  const open = sortCards(applyAnswers(all, answers, now), now);
  // Briefs are keyed to the card id, which changes with the PR head or the ops
  // row, so a brief found here was written for exactly this version of the card.
  const briefs = await db.collection<DecisionBrief>(BRIEFS_COLLECTION)
    .find({ card_id: { $in: open.map((c) => c.id) } }).project<DecisionBrief>({ _id: 0 }).toArray();
  const cards = attachBriefs(open, briefs);

  const first = groupCards(open, now);
  const issues = first.groups.flatMap((g) => (g.key.startsWith('issue:') ? [Number(g.key.slice(6))] : []));
  const titles = token ? await fetchIssueTitles(token, issues) : {};
  const { groups, waiting } = issues.length ? groupCards(open, now, titles) : first;
  return {
    cards,
    groups,
    waiting,
    errors,
    counts: {
      pr: open.filter((c) => c.source === 'pr').length,
      ops: open.filter((c) => c.source === 'ops').length,
      apikey: open.filter((c) => c.source === 'apikey').length,
      answeredToday,
      briefed: cards.filter((c) => c.brief).length,
    },
  };
}
