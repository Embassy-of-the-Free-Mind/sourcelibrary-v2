import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  UPDATES_DIR, UPDATE_TOPICS, FULL_LOG_SINCE, checkEntry, formatUpdateDay, formatUpdateLong, formatUpdateMonth, formatUpdateShort,
  groupUpdatesByDay, groupUpdatesByMonth, groupUpdatesByWeek, loadSiteUpdates, sortUpdates, weekStart, type SiteUpdate,
  formatWeekGrowth, formatWeekStats, loadUpdateStats, weeksBetween,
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

  it('before the day the full log began, there are only highlights, as the All updates footer says', () => {
    // Weeks before FULL_LOG_SINCE were written later, highlights only (#2073). A smaller entry there would make the
    // footer's two dates untrue in the other direction.
    expect(entries.filter((e) => e.date < FULL_LOG_SINCE && !e.highlight).map((e) => e.id)).toEqual([]);
  });

  it('every picture is a file in public/updates/, and every file there is used', () => {
    // A missing file is a broken share card on every post of that entry, and nothing else would notice.
    const named = entries.flatMap((e) => (e.image ? [e.image] : []));
    expect(named.filter((img) => !existsSync(join('public', img)))).toEqual([]);
    const onDisk = readdirSync(join('public', 'updates')).map((f) => `/updates/${f}`);
    expect(onDisk.filter((f) => !named.includes(f))).toEqual([]);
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

  it('a picture is a file in public/updates/ and says what it shows', () => {
    const img = { image: '/updates/2026-11-19-book-map.jpg', imageAlt: 'The Book Map, coloured by language' };
    expect(problems(img)).toEqual([]);
    expect(problems({ ...img, image: 'https://example.org/x.jpg' }).join()).toMatch(/public\/updates/);
    expect(problems({ ...img, image: '/images/x.jpg' }).join()).toMatch(/public\/updates/);
    expect(problems({ ...img, imageAlt: undefined }).join()).toMatch(/needs an imageAlt/);
    expect(problems({ imageAlt: 'A picture of the map' }).join()).toMatch(/imageAlt without an image/);
    expect(problems({ ...img, imageAlt: 'The map — coloured' }).join()).toMatch(/imageAlt uses an em dash/);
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

  it('older highlights read by calendar month, across a year boundary', () => {
    const months = groupUpdatesByMonth(sortUpdates([
      e('nov', '2026-11-02', 'new'), e('oct-b', '2026-10-31', 'new'), e('oct-a', '2026-10-01', 'new'), e('dec', '2025-12-29', 'new'),
    ]));
    expect(months.map((m) => [m.date, m.entries.map((x) => x.id)])).toEqual([
      ['2026-11', ['nov']], ['2026-10', ['oct-b', 'oct-a']], ['2025-12', ['dec']],
    ]);
    expect(formatUpdateMonth('2025-12')).toBe('December 2025');
    expect(formatUpdateLong('2025-12-22')).toBe('22 December 2025');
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

describe('the numbers under each week', () => {
  it('the stored file has one row per Monday, with whole numbers, and commits for every week', () => {
    const stats = loadUpdateStats();
    const weeks = Object.keys(stats);
    expect(weeks.length).toBeGreaterThan(40);
    for (const w of weeks) {
      expect(weekStart(w), w).toBe(w);
      const s = stats[w];
      expect(Number.isInteger(s.commits) && s.commits >= 0, w).toBe(true);
      for (const v of [s.sessions, s.prompts, s.hours]) if (v !== undefined) expect(Number.isInteger(v) && v >= 0, w).toBe(true);
    }
  });

  it('lists every Monday between two dates, newest first', () => {
    expect(weeksBetween('2025-12-12', '2025-12-30')).toEqual(['2025-12-29', '2025-12-22', '2025-12-15', '2025-12-08']);
  });

  it('says only what was measured', () => {
    expect(formatWeekStats({ commits: 1 })).toBe('1 commit');
    expect(formatWeekStats({ commits: 1384, sessions: 82, prompts: 613, hours: 36 })).toBe('1,384 commits · 82 sessions · 613 prompts · 36 hours');
    expect(formatWeekStats(undefined)).toBe('');
  });

  it('says what the library gained, and nothing when it gained nothing', () => {
    expect(formatWeekGrowth({ commits: 3, books_added: 152, books_total: 71684, collections_added: 1 }, 2))
      .toBe('152 books added (71,684 in all) · 1 new collection · 2 new articles');
    expect(formatWeekGrowth({ commits: 3 })).toBe('');
  });

  it('says how many more books became readable in English, including a week that gained none', () => {
    expect(formatWeekGrowth({ commits: 1, readable_total: 29725, readable_added: 1030, books_added: 59, books_total: 71743 }))
      .toBe('1,030 more books readable in English (29,725 in all) · 59 books added (71,743 in all)');
    expect(formatWeekGrowth({ commits: 1, readable_total: 29725, readable_added: 0 })).toBe('29,725 books readable in English (no change)');
    expect(formatWeekGrowth({ commits: 1, readable_total: 29722, readable_added: -3 })).toBe('29,722 books readable in English (3 fewer)');
    expect(formatWeekGrowth({ commits: 1, readable_total: 22537 })).toBe('22,537 books readable in English');
  });

  it('readable totals in the stats file follow from their weekly changes', () => {
    const weeks = Object.entries(loadUpdateStats()).filter(([, s]) => s.readable_total !== undefined).sort();
    const broken = weeks.slice(1).filter(([, s], i) => s.readable_added !== undefined && weeks[i][1].readable_total! + s.readable_added !== s.readable_total);
    expect(broken.map(([k]) => k)).toEqual([]);
  });

  it('every running book total grows week on week', () => {
    let last = 0;
    for (const [w, s] of Object.entries(loadUpdateStats()).sort()) {
      if (s.books_total === undefined) continue;
      expect(s.books_total, w).toBe(last + (s.books_added ?? 0));
      last = s.books_total;
    }
  });
});
