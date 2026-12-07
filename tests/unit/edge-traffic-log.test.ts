/**
 * The daily edge traffic log (v3 #763). These pin what a reader of the log relies on: a user agent
 * lands in the class the tracked lists name, an edge stop is never read as the site's refusal, path
 * classes add up to the host's total, and a day the main host reads zero is a failure, never stored.
 */
import { describe, expect, it } from 'vitest';
import {
  MAIN_HOST,
  buildDay,
  clientClass,
  dayProblem,
  outcomeOf,
  shouldReplace,
  // @ts-expect-error — plain .mjs worker, no types
} from '../../scripts/workers/edge-traffic-log.mjs';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';
const APPLEBOT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)';

describe('clientClass', () => {
  it('names a tracked crawler even inside a browser-like user agent', () => {
    expect(clientClass(APPLEBOT)).toBe('agent:Applebot');
    expect(clientClass('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toBe('agent:Googlebot');
    expect(clientClass('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0)')).toBe('agent:PerplexityBot');
    expect(clientClass('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0)')).toBe('agent:Perplexity-User');
  });
  it('prefers the more specific tracked name (YandexBot over Yandex)', () => {
    expect(clientClass('Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)')).toBe('agent:YandexBot');
    expect(clientClass('Mozilla/5.0 (compatible; YandexImages/3.0; +http://yandex.com/bots)')).toBe('agent:Yandex');
  });
  it('matches the any-case invited names whatever their case', () => {
    expect(clientClass('mistralai-user/1.0')).toBe('agent:MistralAI-User');
  });
  it('separates our own jobs, declared tools, other bots, browsers and the empty agent', () => {
    expect(clientClass('SourceLibrary/1.0 (https://sourcelibrary.org)')).toBe('own');
    expect(clientClass('sourcelibrary-paddle-lane/5600 (+https://sourcelibrary.org)')).toBe('own');
    expect(clientClass('Mozilla/5.0 (compatible; Scraper; for sourcelibrary.org)')).not.toBe('own');
    expect(clientClass('curl/8.5.0')).toBe('tool');
    expect(clientClass('python-requests/2.31.0')).toBe('tool');
    expect(clientClass('Go-http-client/1.1')).toBe('tool');
    expect(clientClass('node-fetch/1.0')).toBe('tool');
    expect(clientClass('Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)')).toBe('other_bot');
    expect(clientClass('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2)')).toBe('other_bot');
    expect(clientClass(CHROME)).toBe('browser');
    expect(clientClass('')).toBe('empty');
    expect(clientClass(undefined)).toBe('empty');
    expect(clientClass('-')).toBe('empty');
    expect(clientClass('SomethingElse')).toBe('other');
  });
});

describe('outcomeOf', () => {
  it('reads an edge action as stopped at the edge, whatever the status', () => {
    expect(outcomeOf(403, 'block')).toBe('stopped_block');
    expect(outcomeOf(403, 'managed_challenge')).toBe('stopped_managed_challenge');
    expect(outcomeOf(0, 'connection_close')).toBe('stopped_connection_close');
  });
  it('reads a 403 or 429 the edge let through as refused by the site', () => {
    expect(outcomeOf(403, 'skip')).toBe('refused');
    expect(outcomeOf(429, 'unknown')).toBe('refused');
  });
  it('a challenge that was solved is not a stop', () => {
    expect(outcomeOf(200, 'managed_challenge_non_interactive_solved')).toBe('served');
  });
  it('splits served, origin errors and other 4xx', () => {
    expect(outcomeOf(200, 'unknown')).toBe('served');
    expect(outcomeOf(308, 'skip')).toBe('served');
    expect(outcomeOf(502, 'unknown')).toBe('origin_error');
    expect(outcomeOf(404, 'unknown')).toBe('other_4xx');
    expect(outcomeOf(0, 'unknown')).toBe('other');
  });
});

type Dims = Record<string, string | number>;
const g = (count: number, dimensions: Dims, sampleInterval = 1) => ({ count, avg: { sampleInterval }, dimensions });
const ua = (host: string, userAgent: string, edgeResponseStatus: number, securityAction: string) =>
  ({ clientRequestHTTPHost: host, userAgent, edgeResponseStatus, securityAction });

// One hour on the main host: a browser reading books and the API, Googlebot, a blocked scraper, an _rsc fetch.
const HOUR = {
  hosts: [g(1500, { clientRequestHTTPHost: MAIN_HOST }), g(40, { clientRequestHTTPHost: 'kloss.sourcelibrary.org' })],
  all: [
    g(1000, ua(MAIN_HOST, CHROME, 200, 'unknown'), 10),
    g(200, ua(MAIN_HOST, 'Mozilla/5.0 (compatible; Googlebot/2.1)', 200, 'skip')),
    g(100, ua(MAIN_HOST, 'python-requests/2.31.0', 403, 'block')),
    g(40, ua('kloss.sourcelibrary.org', CHROME, 301, 'unknown')),
  ],
  rsc: [g(200, ua(MAIN_HOST, CHROME, 200, 'unknown'))],
  path_book: [g(600, ua(MAIN_HOST, CHROME, 200, 'unknown'), 10), g(150, ua(MAIN_HOST, 'Mozilla/5.0 (compatible; Googlebot/2.1)', 200, 'skip'))],
  path_api: [g(300, ua(MAIN_HOST, CHROME, 200, 'unknown'), 10)],
  path_static: [],
  path_image: [],
  asn: [g(1200, { clientRequestHTTPHost: MAIN_HOST, clientAsn: '7922', clientASNDescription: 'Comcast', edgeResponseStatus: 200, securityAction: 'unknown' }),
    g(100, { clientRequestHTTPHost: MAIN_HOST, clientAsn: '16276', clientASNDescription: 'OVH', edgeResponseStatus: 403, securityAction: 'block' })],
  country: [g(1300, { clientRequestHTTPHost: MAIN_HOST, clientCountryName: 'US', edgeResponseStatus: 200, securityAction: 'unknown' })],
};

describe('buildDay', () => {
  const doc = buildDay('2026-11-21', [HOUR]);
  const main = doc.hosts.find((h: { host: string }) => h.host === MAIN_HOST);

  it('keeps every host apart and takes its total from the one-dimension query', () => {
    expect(doc.hosts.map((h: { host: string }) => h.host)).toEqual([MAIN_HOST, 'kloss.sourcelibrary.org']);
    expect(main.requests).toBe(1500);
  });
  it('makes path "other" the remainder, so paths add up to the host and _rsc is its own path', () => {
    expect(main.by_path).toEqual({
      book: { requests: 750, logged: 210 },
      api: { requests: 300, logged: 30 },
      rsc: { requests: 200, logged: 200 },
      other: { requests: 250, logged: 160 },
    });
    expect(main.rsc.requests).toBe(200);
    expect(main.kept_share).toBe(1);
    expect(doc.path_overlap).toBe(0);
  });
  it('keeps logged requests beside the estimate', () => {
    expect(main.by_client.browser).toEqual({ requests: 1200, logged: 300 });
    expect(main.by_outcome.stopped_block).toEqual({ requests: 100, logged: 100 });
  });
  it('lists top agents, networks and countries with served, refused and stopped', () => {
    expect(main.top_agents[0]).toMatchObject({ user_agent: CHROME, client: 'browser', requests: 1200, served: 1200 });
    expect(main.top_networks[1]).toMatchObject({ asn: 16276, name: 'OVH', stopped: 100, served: 0 });
    expect(main.top_countries[0]).toMatchObject({ country: 'US', requests: 1300 });
  });
  it('stores no client address', () => {
    // Browser versions look like addresses (Chrome/157.0.0.0), so check the keys, not the values.
    expect(JSON.stringify(doc)).not.toMatch(/clientIP|"ip"|address/i);
  });
});

describe('dayProblem: zero rows for the main host is a failure, never a quiet zero', () => {
  it('passes a day the main host was read', () => {
    expect(dayProblem(buildDay('2026-11-21', [HOUR]))).toBeNull();
  });
  it('fails a day with no rows at all', () => {
    expect(dayProblem(buildDay('2026-11-21', [{ hosts: [], all: [], rsc: [], asn: [], country: [] }]))).toMatch(/read zero/);
  });
  it('fails a day where only other hosts answered', () => {
    const kloss = { ...HOUR, hosts: [HOUR.hosts[1]], all: [HOUR.all[3]], rsc: [], path_book: [], path_api: [], asn: [], country: [] };
    expect(dayProblem(buildDay('2026-11-21', [kloss]))).toMatch(/sourcelibrary\.org read zero/);
  });
  it('fails a day with a main-host total but no rows by client', () => {
    expect(dayProblem(buildDay('2026-11-21', [{ hosts: HOUR.hosts, all: [], rsc: [], asn: [], country: [] }]))).toMatch(/no rows by client/);
  });
  it('fails a day every hour of which has aged out', () => {
    expect(dayProblem(buildDay('2026-10-01', [], { hoursMissing: [...Array(24).keys()] }))).toMatch(/aged out/);
  });
  it('a partly aged-out day is stored, marked partial', () => {
    const doc = buildDay('2026-10-22', [HOUR], { hoursMissing: [0, 1, 2] });
    expect(dayProblem(doc)).toBeNull();
    expect(doc).toMatchObject({ partial: true, hours_read: 21, hours_missing: [0, 1, 2] });
  });
});

describe('shouldReplace', () => {
  it('never replaces a stored day with a read of fewer hours', () => {
    expect(shouldReplace(null, { hours_read: 10 })).toBe(true);
    expect(shouldReplace({ hours_read: 12 }, { hours_read: 10 })).toBe(false);
    expect(shouldReplace({ hours_read: 24 }, { hours_read: 24 })).toBe(true);
  });
});
