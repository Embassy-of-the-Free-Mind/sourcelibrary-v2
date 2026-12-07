/**
 * Crawlers get a page's metadata in <head> (#1314): next.config.ts's htmlLimitedBots must contain
 * Next's own list (setting the option replaces it), name Googlebot and the AI crawlers, and leave
 * readers' browsers streaming.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HTML_LIMITED_BOT_UA_RE } from 'next/dist/shared/lib/router/utils/html-bots';
import { shouldServeStreamingMetadata } from 'next/dist/server/lib/streaming-metadata';
import { HTML_LIMITED_BOTS, NEXT_HTML_LIMITED_BOTS } from '../../src/lib/html-limited-bots';

const CRAWLERS = [
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.122 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot',
  'Mozilla/5.0 (compatible; Applebot/0.1; +http://www.apple.com/go/applebot)',
  'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
  'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)',
  'CCBot/2.0 (https://commoncrawl.org/faq/)',
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
];
const READERS = [
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:156.0) Gecko/20100101 Firefox/156.0',
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36',
];

describe('htmlLimitedBots (#1314)', () => {
  it("contains Next's own list, verbatim from the installed version", () => {
    expect(NEXT_HTML_LIMITED_BOTS).toBe(HTML_LIMITED_BOT_UA_RE.source);
  });

  it('crawlers get blocking metadata; readers keep streaming', () => {
    for (const ua of CRAWLERS) {
      expect(HTML_LIMITED_BOTS.test(ua), ua).toBe(true);
      expect(shouldServeStreamingMetadata(ua, HTML_LIMITED_BOTS.source), ua).toBe(false);
    }
    for (const ua of READERS) {
      expect(HTML_LIMITED_BOTS.test(ua), ua).toBe(false);
      expect(shouldServeStreamingMetadata(ua, HTML_LIMITED_BOTS.source), ua).toBe(true);
    }
    // Googlebot is the case Next leaves out on purpose (it runs JavaScript), and the reason for this list.
    expect(shouldServeStreamingMetadata(CRAWLERS[0], HTML_LIMITED_BOT_UA_RE.source)).toBe(true);
  });

  it('next.config.ts sets it, and the site does not use PPR (the one mode where it bypasses a cached copy)', () => {
    const cfg = readFileSync(join(process.cwd(), 'next.config.ts'), 'utf8');
    expect(cfg).toMatch(/^\s*htmlLimitedBots: HTML_LIMITED_BOTS,/m);
    expect(cfg).not.toMatch(/^\s*(?:ppr|cacheComponents)\s*:/m);
  });
});
