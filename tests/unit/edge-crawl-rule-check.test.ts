/**
 * The crawl detector's invited lists are a hand copy of Cloudflare skip rule
 * 8b83150b, which lives outside this repo. The copy drifted twice (Sogou,
 * 2026-10-26; nine crawlers added to the rule 2026-11-12, after which the
 * detector paged about Exa ten times, v3 #576). The weekly canary now reads the
 * rule and compares (v3 #587). These pin the parser and the comparison.
 *
 * Every crawler name here is INVENTED, written in the rule's real grammar: the
 * live expression stays out of this repo, which is mirrored publicly.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs worker, no types
import { alertLine, compareWithRule, isInvited, parseSkipRule, ruleCheckFromResponse, INVITED_NAMES, INVITED_NAMES_ANY_CASE, INVITED_IF_VERIFIED_NAMES, DETECTOR_ONLY } from '../../scripts/workers/edge-crawl-alert.mjs';

const byName = (n: string) => `(http.user_agent contains "${n}")`;
const anyCase = (n: string) => `(lower(http.user_agent) contains "${n.toLowerCase()}")`;
const verified = (n: string) => `((http.user_agent contains "${n}") and cf.client.bot)`;
const verifiedOrAsn = (n: string) => `((http.user_agent contains "${n}") and (cf.client.bot or ip.src.asnum eq 64496))`;
const rule = (...clauses: string[]) => clauses.join(' or ');

const DETECTOR = {
  names: ['Quillcard', 'Postlark-Preview'],
  anyCase: ['inkwell-fetch'],
  verified: ['Fernbot', 'Fernbot-Inspector', 'Lanternspider'],
  detectorOnly: { 'Moss web spider': 'invented: verified by DNS' },
};
const IN_SYNC = [byName('Quillcard'), byName('Postlark-Preview'), anyCase('inkwell-fetch'), verifiedOrAsn('Fern'), verified('Lanternspider')];
const diffs = (...clauses: string[]) => compareWithRule(parseSkipRule(rule(...clauses)), DETECTOR);

describe('parseSkipRule', () => {
  it('reads the four clause shapes into the two sets', () => {
    expect(parseSkipRule(rule(...IN_SYNC))).toEqual({
      byName: ['Quillcard', 'Postlark-Preview', 'inkwell-fetch'],
      anyCase: ['inkwell-fetch'],
      verified: ['Fern', 'Lanternspider'],
      unread: [],
    });
  });

  it('reads a name proven by its published addresses as verified', () => {
    // Addresses from the documentation ranges (RFC 5737, RFC 3849).
    const byAddress = (n: string) => `((http.user_agent contains "${n}") and (ip.src in {192.0.2.10 198.51.100.0/24 2001:db8::/32}))`;
    expect(parseSkipRule(rule(byName('Quillcard'), byAddress('Lanternspider')))).toEqual({
      byName: ['Quillcard'], anyCase: [], verified: ['Lanternspider'], unread: [],
    });
    // A list is not a wildcard: an empty one, or one that is not addresses, is not read.
    const empty = '((http.user_agent contains "Lanternspider") and (ip.src in {}))';
    const named = '((http.user_agent contains "Lanternspider") and (ip.src in $somelist))';
    expect(parseSkipRule(rule(empty, named)).unread).toEqual([empty, named]);
  });

  it('splits only at the top level and tolerates line breaks', () => {
    const r = parseSkipRule(`${verifiedOrAsn('Fern')}\n or ${byName('Quill or Card')}`);
    expect(r).toMatchObject({ byName: ['Quill or Card'], verified: ['Fern'], unread: [] });
  });
});

describe('compareWithRule', () => {
  it('is in sync, reading "Fern" in the rule as the detector\'s Fernbot and Fernbot-Inspector', () => {
    expect(diffs(...IN_SYNC)).toEqual([]);
  });

  it('reports a name added to the rule', () => {
    const d = diffs(...IN_SYNC, byName('Wrenreader'), verified('Heronbot'));
    expect(d).toHaveLength(2);
    expect(d[0]).toMatch(/^"Wrenreader": in the rule \(passed on the user agent alone\), missing from the detector/);
    expect(d[1]).toMatch(/^"Heronbot": in the rule \(passed only when verified\), missing from the detector/);
  });

  it('reports a name moved from the user agent alone to verified', () => {
    const d = diffs(verified('Quillcard'), byName('Postlark-Preview'), anyCase('inkwell-fetch'), verifiedOrAsn('Fern'), verified('Lanternspider'));
    expect(d).toEqual([expect.stringMatching(/^"Quillcard": the rule now passes it only when the edge verified it; the detector honours it on the name alone/)]);
  });

  it('reports a name moved the other way', () => {
    const d = diffs(byName('Quillcard'), byName('Postlark-Preview'), anyCase('inkwell-fetch'), verifiedOrAsn('Fern'), byName('Lanternspider'));
    expect(d).toEqual([expect.stringMatching(/^"Lanternspider": the rule passes it on the user agent alone; the detector honours it only when the edge verified it/)]);
  });

  it('reports a name gone from the rule, but not one in the detector-only allowance', () => {
    const d = diffs(byName('Quillcard'), anyCase('inkwell-fetch'), verifiedOrAsn('Fern'), verified('Lanternspider'));
    expect(d).toEqual([expect.stringMatching(/^"Postlark-Preview": the detector still honours it, but it is gone from the rule/)]);
  });

  it('reports a change of case matching', () => {
    const d = diffs(anyCase('Quillcard'), byName('Postlark-Preview'), byName('inkwell-fetch'), verifiedOrAsn('Fern'), verified('Lanternspider'));
    expect(d).toEqual([
      expect.stringMatching(/^"quillcard": the rule matches it in any case; the detector only as spelled/),
      expect.stringMatching(/^"inkwell-fetch": the rule matches it only as spelled; the detector in any case/),
    ]);
  });

  it('reports a clause it cannot read instead of dropping it', () => {
    const odd = '(http.user_agent matches "^Owl.*")';
    const d = diffs(...IN_SYNC, odd);
    expect(d).toEqual([`Could not read clause in skip rule 8b83150b: ${odd}`]);
  });

  it('fails on an empty expression, never "in sync"', () => {
    for (const expr of ['', '   ']) {
      const d = compareWithRule(parseSkipRule(expr), DETECTOR);
      expect(d).toEqual([expect.stringMatching(/parsed to zero crawler names/)]);
    }
  });
});

describe('ruleCheckFromResponse', () => {
  const ok = (rules: unknown[]) => ({ success: true, result: { rules } });
  const skip = (expression: string, enabled = true) => ({ id: '8b83150b0000feed', enabled, expression });

  it('passes when the rule is there, enabled and in sync', () => {
    expect(ruleCheckFromResponse(200, ok([{ id: 'other', expression: byName('x') }, skip(rule(...IN_SYNC))]), DETECTOR)).toEqual([]);
  });

  it('fails, each with its own sentence, when the rule cannot be read', () => {
    expect(ruleCheckFromResponse(403, null, DETECTOR)[0]).toMatch(/HTTP 403/);
    expect(ruleCheckFromResponse(200, { success: false, errors: [{ code: 10000 }] }, DETECTOR)[0]).toMatch(/refused/);
    expect(ruleCheckFromResponse(200, ok([{ id: 'other', expression: byName('x') }]), DETECTOR)[0]).toMatch(/not in the custom rules/);
    expect(ruleCheckFromResponse(200, ok([skip(rule(...IN_SYNC), false)]), DETECTOR)[0]).toMatch(/disabled/);
    expect(ruleCheckFromResponse(200, ok([skip('')]), DETECTOR)[0]).toMatch(/zero crawler names/);
  });
});

describe('the detector reads the same lists the check compares', () => {
  it('honours every listed name the way its list says', () => {
    for (const n of [...INVITED_NAMES, ...Object.keys(DETECTOR_ONLY)]) expect(isInvited({ userAgent: `x ${n}/1.0`, securityAction: 'unknown' }), n).toBe(true);
    for (const n of INVITED_NAMES_ANY_CASE) expect(isInvited({ userAgent: `x ${n.toLowerCase()}/1.0`, securityAction: 'unknown' }), n).toBe(true);
    for (const n of INVITED_IF_VERIFIED_NAMES) {
      expect(isInvited({ userAgent: `x ${n}/1.0`, securityAction: 'skip' }), n).toBe(true);
      expect(isInvited({ userAgent: `x ${n}/1.0`, securityAction: 'unknown' }), n).toBe(false);
    }
  });

  it('escapes the dots in a name rather than matching any character', () => {
    const dotted = INVITED_IF_VERIFIED_NAMES.find((n: string) => n.includes('.'));
    expect(dotted).toBeTruthy();
    expect(isInvited({ userAgent: dotted.replace(/\./g, 'x'), securityAction: 'skip' })).toBe(false);
  });
});

describe('alertLine', () => {
  const a = { kind: 'address', key: '203.0.113.9', count: 3035, sampled: 284, network: 'AS64500 net-64500', country: 'XX', userAgent: 'SomeSearchBot/1.0' };

  it('says how many logged requests stand behind the estimate', () => {
    expect(alertLine(a, 1)).toBe('• 3,035 book pages in 1h (284 logged requests) from 203.0.113.9 on AS64500 net-64500 (XX), UA "SomeSearchBot/1.0"');
    expect(alertLine({ ...a, count: 10000, sampled: 1 }, 1)).toContain('10,000 book pages in 1h (1 logged request) from');
  });
});
