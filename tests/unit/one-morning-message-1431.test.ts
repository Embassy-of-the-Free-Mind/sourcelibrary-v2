/**
 * One morning message (#1431). The brief (situation.mjs --brief) is the one message with sound; the digest posts at min.
 * What only the digest said becomes a Broke line in the brief when it is NOT fine, with its owner; an unowned Broke
 * item is never folded into "and N more"; both messages name the dial from the same function.
 *
 * Each rule is read both ways (fine says nothing, not fine says one line), and the fixtures are copied from the real
 * 2026-12-03 topic and rows: the job notices' message text, the spend check line, the edge-cache verdict line.
 */
import { describe, it, expect } from 'vitest';
import { digestItems, formatBrief, DIGEST_OWNERS } from '../../scripts/maintenance/situation.mjs';
import { formatDigest } from '../../scripts/maintenance/ntfy-morning-digest.mjs';
import { dialText } from '../../scripts/lib/spend-guard.mjs';

const NOW = Date.parse('2026-12-03T06:23:00Z');
const t = (hAgo: number) => Math.round(NOW / 1000 - hAgo * 3600);
// Copied from the topic, 2026-12-02/03 (titles and the start of the message, as main's alarm_log keeps them).
const notice = (id: string, name: string, box: string, issue: number, hAgo = 3) => ({
  id, time: t(hAgo), priority: 2, title: `Job done, report not found: ${name} (${box})`,
  message: `no comment on #${issue} since start; [#${issue} from Lands header; PR: no]`,
});
const rows = [
  notice('n1', 'spare-recheck-20261203-main-1', 'hetzner', 627),
  notice('n2', 'spare-recheck-20261203-gex45-2', 'gex45', 627),
  notice('n3', 'spare-recheck-20261203-main-2', 'hetzner', 627),
  notice('n4', 'glacier-ledger-sum-1613', 'gex45', 1613),
  notice('n1', 'spare-recheck-20261203-main-1', 'hetzner', 627), // the same message from main's log and the live poll
  notice('old', 'disk-367-main', 'hetzner', 367, 30), // outside the 24 h window
  { id: 'g', time: t(2), priority: 4, title: 'Job GAVE UP: pecha-split-304 (hetzner)', message: '' }, // a stuck job: listed elsewhere
  { id: 'l', time: t(2), priority: 1, title: 'Job done + landed: model-ladder-1557 (l7a)', message: '' },
];
const notFine = {
  spendCheck: { day: '2026-12-02', status: 'FAIL', line: 'spend check: FAIL — $12.81 paid yesterday, 0.0% waste · dial/invoice over · Vercel spike $56.01 vs median $32.36' },
  edge: { day: '2026-12-02', state: 'low', line: 'Edge cache 2026-12-02: book pages 0.2% from the cache, against a usual 12.8% (median of 14 days)' },
  feedback: { untriaged: 2, waiting: 6 },
  stops: [{ key: 'a/qg_translate_202610101657_1rqt', issue: 8283 }, { key: 'b/manifest-only', issue: null }],
};
const fine = {
  spendCheck: { day: '2026-12-02', status: 'PASS', line: 'spend check: PASS' },
  edge: { day: '2026-12-02', state: 'ok', line: 'Edge cache 2026-12-02: book pages 12.1% from the cache' },
  feedback: { untriaged: 0, waiting: 0 },
  stops: [],
};

describe('one morning message (#1431): what the digest said, in the brief only when not fine', () => {
  it('not fine: one line each, each with its owner', () => {
    const items = digestItems(notFine, [], NOW, 24);
    expect(items.map((x) => x.owner)).toEqual([DIGEST_OWNERS.spend, DIGEST_OWNERS.edge, DIGEST_OWNERS.feedback, DIGEST_OWNERS.stops]);
    expect(items[0].what).toMatch(/^spend check 12-02: FAIL — \$12\.81 paid yesterday/);
    expect(items[1].what).toMatch(/^edge cache 12-02: book pages 0\.2% from the cache/);
    expect(items[2].what).toContain('2 untriaged >48h, 6 replies waiting for you');
    expect(items[3].what).toContain('stops: 2 past review or unowned (1 name no issue)');
  });

  it('fine: nothing at all (the negative control: the same sources, all well, add no line)', () => {
    expect(digestItems(fine, [], NOW, 24)).toEqual([]);
    // A source that was not read (a fixture without it) says nothing either.
    expect(digestItems({}, [], NOW, 24)).toEqual([]);
  });

  it('a source that could not be read is a line, never silence', () => {
    const items = digestItems({ spendCheck: { error: 'no spend_daily row' }, edge: { error: 'boom' }, feedback: { error: 'x' }, stops: { error: 'y' } }, [], NOW, 24);
    expect(items.map((x) => x.what.split(':')[0])).toEqual(['spend check', 'edge cache', 'feedback', 'stops']);
    expect(items.every((x) => x.what.includes('could not be read') && x.owner)).toBe(true);
    // UNKNOWN is not PASS: a check that could not decide is listed.
    expect(digestItems({ spendCheck: { day: '2026-12-02', status: 'UNKNOWN', line: 'spend check: UNKNOWN' } }, [], NOW, 24)).toHaveLength(1);
  });

  it('jobs that finished without landing: grouped by the issue their Lands header named, once per message, last 24 h only', () => {
    const items = digestItems({}, rows, NOW, 24);
    expect(items).toEqual([
      { what: '3 jobs finished without landing (spare-recheck-20261203-main-1, spare-recheck-20261203-gex45-2, …)', owner: 'v3#627' },
      { what: '1 job finished without landing (glacier-ledger-sum-1613)', owner: 'v3#1613' },
    ]);
  });
});

describe('one morning message (#1431): an unowned Broke item is always listed', () => {
  const brief = (broke: { what: string; owner: string | null }[]) => ({
    needs: [], needs_more: 0, broke, policy_flags: 0, watch: [], job_questions: 0,
    fine: { day: '2026-12-02', pools: [], accounts: [], spend: null, dial: { daily_budget_usd: 0 } },
  });
  it('six unowned and five owned with room for four: all six unowned shown, the five owned counted', () => {
    const broke = [
      ...Array.from({ length: 6 }, (_, i) => ({ what: `unowned ${i}`, owner: null })),
      ...Array.from({ length: 5 }, (_, i) => ({ what: `owned ${i}`, owner: `v3#${i + 1}` })),
    ];
    const text = formatBrief(brief(broke));
    for (let i = 0; i < 6; i++) expect(text).toContain(`- unowned ${i} · NO OWNER`);
    expect(text).not.toContain('owned 0 · owner');
    expect(text).toContain('- and 5 more, each with an owner');
  });
  it('fewer unowned than the room: owned items fill it, as before', () => {
    const text = formatBrief(brief([{ what: 'u', owner: null }, ...['a', 'b', 'c', 'd'].map((w) => ({ what: w, owner: '#1' }))]));
    expect(text).toContain('- u · NO OWNER');
    expect(text).toContain('- c · owner #1');
    expect(text).toContain('- and 1 more, each with an owner');
  });
});

describe('one morning message (#1431): the dial reads from one place', () => {
  it('$0 is closed, in both messages, in the same words', () => {
    const closed = dialText({ daily_budget_usd: 0 });
    expect(closed).toBe('dial closed ($0/day: paid calls only inside envelopes)');
    expect(dialText({})).toBe(closed); // unset is the same closed dial
    expect(dialText({ daily_budget_usd: 5 })).toBe('dial $5/day outside envelopes');
    expect(dialText(null)).toBe('dial unread');
    const digest = formatDigest({ yesterday: '2026-12-02', ntfy: { error: 'x' }, spend: { usd: 12.81, dial: dialText({ daily_budget_usd: 0 }) }, spendDaily: { error: 'x' }, decisions: { error: 'x' }, untriaged: { error: 'x' }, stuck: { error: 'x' }, waiters: [], holds: { error: 'x' } });
    const b = formatBrief({ needs: [], needs_more: 0, broke: [], policy_flags: 0, watch: [], job_questions: 0, fine: { day: '2026-12-02', pools: [], accounts: [], spend: null, dial: { paused: false, daily_budget_usd: 0 } } });
    expect(digest).toContain(closed);
    expect(b).toContain(closed);
    expect(`${digest}\n${b}`).not.toMatch(/UNSET|dial \$0\/day\./);
  });
});
