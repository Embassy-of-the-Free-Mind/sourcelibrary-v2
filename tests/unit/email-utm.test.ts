import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { tagEmailLinks, readUtm, campaignSlug, rememberVisitCampaign, visitCampaign } from '@/lib/email-utm';

// Newsletter clicks arrive with no referrer (mail apps strip it), so without
// utm tags a letter's traffic reads as "direct". These pin which links get
// tagged and what the tracker is willing to store.
describe('tagEmailLinks', () => {
  const tag = (href: string) => tagEmailLinks(`<a href="${href}">x</a>`, 'Solve et Coagula 2026-11');

  it('tags our own links, keeping path and fragment', () => {
    expect(tag('https://sourcelibrary.org/book/abc/page/62#top')).toBe(
      '<a href="https://sourcelibrary.org/book/abc/page/62?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=solve-et-coagula-2026-11#top">x</a>',
    );
  });

  it('appends to an existing query and normalises a bare host', () => {
    expect(tag('https://sourcelibrary.org/search?q=salt')).toContain('?q=salt&amp;utm_source=newsletter');
    expect(tag('https://www.sourcelibrary.org')).toContain('https://www.sourcelibrary.org/?utm_source=');
  });

  it('leaves other hosts, look-alike hosts, merge tags and already-tagged links alone', () => {
    for (const href of [
      'https://www.youtube.com/watch?v=MBSFA2FmOj0',
      'https://sourcelibrary.org.evil.example/x',
      '{{{RESEND_UNSUBSCRIBE_URL}}}',
      'https://sourcelibrary.org/x?utm_source=instagram',
    ]) {
      expect(tag(href)).toBe(`<a href="${href}">x</a>`);
    }
  });

  it('slugs a campaign name', () => {
    expect(campaignSlug('Ça va? New Podcast!')).toBe('ca-va-new-podcast');
  });
});

describe('readUtm', () => {
  it('keeps the four utm keys with plain values', () => {
    expect(readUtm('?utm_source=newsletter&utm_medium=email&utm_campaign=sec-2026-11&gclid=zzz')).toEqual({
      source: 'newsletter',
      medium: 'email',
      campaign: 'sec-2026-11',
    });
  });

  it('returns null when absent and drops odd values', () => {
    expect(readUtm('')).toBeNull();
    expect(readUtm('?page=4')).toBeNull();
    expect(readUtm('?utm_source=<script>')).toBeNull();
  });
});

describe('a version of a letter', () => {
  it('is carried as utm_content, and only when there is one', () => {
    const a = '<a href="https://sourcelibrary.org/give?amount=50">x</a>';
    expect(tagEmailLinks(a, 'year-end', 'Story')).toContain('utm_campaign=year-end&amp;utm_content=story"');
    expect(tagEmailLinks(a, 'year-end')).not.toContain('utm_content');
  });
});

describe('visitCampaign', () => {
  it('is empty until a tagged page is opened, then names the letter on later pages', () => {
    expect(visitCampaign('')).toEqual({});
    rememberVisitCampaign('?utm_campaign=year-end&utm_content=story');
    rememberVisitCampaign(''); // the next page has no tag and must not clear it
    expect(visitCampaign('')).toEqual({ campaign: 'year-end', content: 'story' });
  });
  it('takes the address over what was kept, without mixing the two', () => {
    rememberVisitCampaign('?utm_campaign=old&utm_content=story');
    expect(visitCampaign('?utm_campaign=new')).toEqual({ campaign: 'new' });
  });
  it('stores nothing in the browser: /privacy says our counting does not', () => {
    for (const f of ['src/lib/email-utm.ts', 'src/components/donate/ThanksArrival.tsx', 'src/components/donate/GiveForm.tsx', 'src/components/reader/PageTracker.tsx']) {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/sessionStorage|localStorage|document\.cookie/);
    }
  });
});
