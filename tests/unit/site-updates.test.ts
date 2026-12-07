import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  UPDATES_DIR, UPDATE_TOPICS, checkEntry, formatUpdateDay, formatUpdateShort, groupUpdatesByDay, groupUpdatesByWeek,
  loadSiteUpdates, sortUpdates, weekStart, type SiteUpdate,
} from '@/lib/site-updates';
import { FOOTER_NAV_COLUMNS, visibleFooterNavColumns } from '@/lib/footer-nav';

/**
 * The public update log (#568). The entries are public copy that many pull requests add to, so the contract is
 * checked over every file: a bad entry fails here, in the pull request, and never as a hole on the page.
 */

/** Every page route under src/app as a matcher: `[param]` is one segment, `(group)` is not in the URL. */
function pageRoutes(): RegExp[] {
  const out: RegExp[] = [];
  const walk = (dir: string, url: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        // `[tenant]` is a partner's reading room, not a page of this site; walking it would match any one-word path.
        if (name.startsWith('_') || name.startsWith('@') || name === 'api' || (url === '' && name === '[tenant]')) continue;
        if (/^\(.*\)$/.test(name)) walk(full, url);
        else if (/^\[\[?\.\.\./.test(name)) walk(full, `${url}/.+`);
        else if (/^\[.*\]$/.test(name)) walk(full, `${url}/[^/]+`);
        else walk(full, `${url}/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
      } else if (name === 'page.tsx') {
        out.push(new RegExp(`^${url || '/'}$`));
      }
    }
  };
  walk(join('src', 'app'), '');
  return out;
}

const good = {
  date: '2026-11-19', kind: 'new', topic: 'explore', highlight: true, title: 'Book Map',
  text: 'More than 17,000 readable books on one map, each placed near the books whose pages say similar things.',
  href: '/explore/book-map', linkLabel: 'Open the Book Map', pr: 560,
};

describe('update log entries on disk', () => {
  const entries = loadSiteUpdates();

  it('every file passes the contract, and there is something to show on both views', () => {
    // loadSiteUpdates throws on the first bad file; this names all of them at once.
    const bad = readdirSync(UPDATES_DIR).filter((f) => f.endsWith('.json')).flatMap((f) => {
      const problems = checkEntry(f.replace(/\.json$/, ''), JSON.parse(readFileSync(join(UPDATES_DIR, f), 'utf8')));
      return problems.length ? [`${f}: ${problems.join('; ')}`] : [];
    });
    expect(bad).toEqual([]);
    expect(readdirSync(UPDATES_DIR).filter((f) => !f.endsWith('.json'))).toEqual([]);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((e) => e.highlight)).toBe(true);
  });

  it('the first view stays short: no week carries more than five highlights', () => {
    // The budget that keeps Highlights worth opening. A sixth in one week means one of them is not a highlight.
    const crowded = groupUpdatesByWeek(entries.filter((e) => e.highlight)).filter((w) => w.entries.length > 5);
    expect(crowded.map((w) => `week of ${w.date}: ${w.entries.length}`)).toEqual([]);
  });

  it('every link opens a page route that exists', () => {
    const routes = pageRoutes();
    // The matcher itself can fail open: prove it accepts a real route and refuses a made-up one.
    expect(routes.some((r) => r.test('/connect'))).toBe(true);
    expect(routes.some((r) => r.test('/no-such-page-here'))).toBe(false);
    const dead = entries
      .filter((e) => e.href)
      .filter((e) => !routes.some((r) => r.test(e.href!.replace(/[#?].*$/, ''))))
      .map((e) => `${e.id} -> ${e.href}`);
    expect(dead).toEqual([]);
  });

  it('no pull request is entered twice, and no entry is dated in the future', () => {
    const prs = entries.map((e) => e.pr).filter((n): n is number => n != null);
    expect(prs.filter((n, i) => prs.indexOf(n) !== i)).toEqual([]);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expect(entries.filter((e) => e.date > tomorrow).map((e) => e.id)).toEqual([]);
  });
});

describe('checkEntry', () => {
  const problems = (over: Record<string, unknown>, id = '2026-11-19-book-map') => checkEntry(id, { ...good, ...over });

  it('accepts a sound entry', () => {
    expect(problems({})).toEqual([]);
    expect(checkEntry('2026-11-19-fix', { date: '2026-11-19', kind: 'fixed', topic: 'reading', highlight: false, title: 'A fix', text: good.text })).toEqual([]);
  });

  it('keeps the first view short: one of four topics, and a fix is never a highlight', () => {
    expect(problems({ topic: 'books' }).join()).toMatch(/topic must be one of explore, reading, collections, assistants/);
    expect(problems({ topic: undefined }).join()).toMatch(/topic must be one of/);
    expect(problems({ kind: 'fixed' }).join()).toMatch(/a fix cannot be a highlight/);
    expect(UPDATE_TOPICS).toHaveLength(4);
  });

  it('ties the file name to the date', () => {
    expect(problems({}, '2026-11-18-book-map').join()).toMatch(/file name must start with its date/);
    expect(problems({}, '2026-11-19-Book_Map').join()).toMatch(/lowercase-words/);
    expect(problems({ date: '19 November' }).join()).toMatch(/YYYY-MM-DD/);
  });

  it('refuses what is not for readers: issue numbers, file names, code formatting, em dashes', () => {
    expect(problems({ text: `${good.text} See #560.` }).join()).toMatch(/issue reference/);
    expect(problems({ text: `${good.text} Changed in src/app/explore.` }).join()).toMatch(/names a file/);
    expect(problems({ title: 'The `map` page' }).join()).toMatch(/code formatting/);
    expect(problems({ text: `${good.text} A map — of books.` }).join()).toMatch(/em dash/);
  });

  it('a highlight needs somewhere to open, and a link needs a label and a site path', () => {
    expect(problems({ href: undefined, linkLabel: undefined }).join()).toMatch(/highlight needs a href/);
    expect(problems({ linkLabel: undefined }).join()).toMatch(/needs a linkLabel/);
    expect(problems({ href: 'https://example.org/x' }).join()).toMatch(/path on this site/);
    expect(problems({ href: undefined }).join()).toMatch(/linkLabel without a href/);
  });

  it('bounds the copy and the fields', () => {
    expect(problems({ text: 'Too short.' }).join()).toMatch(/under 40/);
    expect(problems({ text: 'x'.repeat(321) }).join()).toMatch(/over 320/);
    expect(problems({ title: 'x'.repeat(71) }).join()).toMatch(/over 70/);
    expect(problems({ kind: 'feature' }).join()).toMatch(/kind must be/);
    expect(problems({ highlight: 'yes' }).join()).toMatch(/true or false/);
    expect(problems({ author: 'someone' }).join()).toMatch(/unknown field "author"/);
    expect(checkEntry('x', [])).toEqual(['is not a JSON object']);
  });
});

describe('order and grouping', () => {
  const e = (id: string, date: string, kind: SiteUpdate['kind'], highlight = false): SiteUpdate =>
    ({ id, date, kind, topic: 'reading', highlight, title: id, text: good.text });

  it('highlights read by week, Monday to Sunday', () => {
    expect(weekStart('2026-11-19')).toBe('2026-11-16'); // a Thursday
    expect(weekStart('2026-11-16')).toBe('2026-11-16'); // a Monday is its own week
    expect(weekStart('2026-11-15')).toBe('2026-11-09'); // a Sunday closes the week before
    const weeks = groupUpdatesByWeek(sortUpdates([
      e('thu', '2026-11-19', 'new'), e('mon', '2026-11-16', 'new'), e('sun', '2026-11-15', 'new'), e('fri', '2026-11-13', 'new'),
    ]));
    expect(weeks.map((w) => [w.date, w.entries.map((x) => x.id)])).toEqual([
      ['2026-11-16', ['thu', 'mon']], ['2026-11-09', ['sun', 'fri']],
    ]);
    expect(formatUpdateShort('2026-11-16')).toBe('16 November');
  });

  it('newest day first; within a day a highlight, then new, improved, fixed', () => {
    const sorted = sortUpdates([
      e('a-fix', '2026-11-19', 'fixed'), e('b-new', '2026-11-19', 'new'), e('c-old', '2026-11-13', 'new', true),
      e('d-improved', '2026-11-19', 'improved'), e('e-highlight', '2026-11-19', 'improved', true),
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['e-highlight', 'b-new', 'd-improved', 'a-fix', 'c-old']);
    expect(groupUpdatesByDay(sorted).map((d) => [d.date, d.entries.length])).toEqual([['2026-11-19', 4], ['2026-11-13', 1]]);
  });

  it('a date is a calendar day and does not shift with the server zone', () => {
    expect(formatUpdateDay('2026-11-19')).toBe('Thursday 19 November 2026');
    expect(formatUpdateDay('2026-01-01')).toBe('Thursday 1 January 2026');
  });
});

describe('where the log is linked', () => {
  const hrefs = (cols: ReadonlyArray<{ links: ReadonlyArray<{ href: string }> }>) => cols.flatMap((c) => c.links.map((l) => l.href));

  it('the footer links it on the global site and not on a partner host, where the proxy refuses it', () => {
    expect(hrefs(FOOTER_NAV_COLUMNS)).toContain('/updates');
    expect(hrefs(visibleFooterNavColumns(true))).not.toContain('/updates');
  });
});
