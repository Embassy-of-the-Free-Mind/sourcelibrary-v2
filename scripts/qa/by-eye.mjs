#!/usr/bin/env node
/**
 * by-eye: open production pages the way a reader's phone (or desktop) does, and save what
 * the screen shows after each step.
 *
 * PRIOR ART: e2e/ is the Playwright suite: it asserts, runs in CI as a desktop browser, and
 * saves no pictures of a flow. scripts/audit/bph-reader-walk.mjs walks one fixed route (a
 * partner reading room). Neither answers "what does this page look like on a phone right
 * now", which until 2026-11-21 was done with devtools emulation: that strips the browser's
 * client hints, so the reader gates refused it, and from a VPN Cloudflare challenged it
 * (v3#658, where the year-end banner went a day unseen on a real page).
 *
 * WHAT IT DOES
 *   - A real Chromium with a phone profile (Pixel 7: touch, 412 px wide, a phone user agent
 *     and matching client hints). `--desktop` for a 1440 px desktop Chrome on a Mac.
 *   - Steps run in the order given, in one tab, so a visit builds up as a reader's does
 *     (the second book page, the cookie bar, a banner): a URL opens it, `--click "Text"`
 *     presses the first visible button or link with that name, `--wait 2000` pauses.
 *     A screenshot of the visible screen is saved after every step.
 *   - THE OPERATOR PASS. If SL_EDGE_OPERATOR_PASS is set, requests to sourcelibrary.org carry
 *     it in X-SL-Operator-Pass, and Cloudflare lets them past the bot rules (rate limits
 *     still apply). It is added per request and only for our own hosts; a context-wide
 *     header would also go to every image host a page loads from. `--no-pass` leaves it off,
 *     which is the way to see what a new reader really gets (the terms page on a deep link,
 *     a challenge from a hosting network).
 *   - OUR VISITS DO NOT COUNT AS READERS. Analytics calls are stopped before they leave and
 *     printed instead, so a check also shows which events the page fired. `--send-analytics`
 *     lets them through.
 *
 * Usage (one line; the Keychain holds the pass, nothing prints it):
 *   secret-lover run --project sourcelibrary --secret SL_EDGE_OPERATOR_PASS -- \
 *     node scripts/qa/by-eye.mjs https://sourcelibrary.org/book/<id> https://sourcelibrary.org/book/<id>/page/<n> \
 *     --click Decline --click "Not now"
 *
 *   --desktop            desktop profile instead of the phone
 *   --no-pass            do not send the operator pass
 *   --send-analytics     let analytics calls through
 *   --full               screenshot the whole page, not just the visible screen. The page is
 *                        scrolled to the bottom first and asked for reduced motion: sections
 *                        that fade in as they scroll into view (.reveal-in on the book page)
 *                        and lazy images are otherwise blank in a whole-page picture, which
 *                        on 2026-11-22 made a full book page look two-thirds empty.
 *   --out DIR            where screenshots go (default scripts/output/by-eye/<time>/)
 *
 * Exit 1 if a step fails or a page is a Cloudflare challenge or a block page.
 * From a worktree: run it from there; it reads nothing but the pass.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium, devices } from 'playwright';

const OUR_HOSTS = /(^|\.)sourcelibrary\.org$/;
const ANALYTICS = [
  // First-party: the pageview beacon, the event log, the view counter.
  (u) => OUR_HOSTS.test(u.hostname) && /^\/api\/(track|analytics|views)(\/|$)/.test(u.pathname),
];

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const out = (() => {
  const i = argv.indexOf('--out');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return i >= 0 ? argv[i + 1] : path.join('scripts', 'output', 'by-eye', stamp);
})();

// Steps, in the order given.
const steps = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--click') steps.push({ kind: 'click', text: argv[++i] });
  else if (a === '--wait') steps.push({ kind: 'wait', ms: Number(argv[++i]) });
  else if (a === '--out') i++;
  else if (/^https?:\/\//.test(a)) steps.push({ kind: 'open', url: a });
  else if (!a.startsWith('--')) { console.error(`Not a URL or an option: ${a}`); process.exit(2); }
}
if (!steps.some((s) => s.kind === 'open')) {
  console.error('Give at least one URL. See the header of scripts/qa/by-eye.mjs.');
  process.exit(2);
}

const pass = flag('no-pass') ? '' : process.env.SL_EDGE_OPERATOR_PASS || '';
if (!flag('no-pass') && !/^[0-9a-f]{64}$/.test(pass)) {
  // secret-lover runs the command even when it cannot read the secret, so say so loudly.
  console.error('No operator pass in SL_EDGE_OPERATOR_PASS: run under secret-lover (see the header), or pass --no-pass.');
  process.exit(2);
}

// Real Chrome sends the reduced version (158.0.0.0); Playwright's profiles carry the full one.
const reduced = (ua) => ua.replace(/Chrome\/(\d+)\.[\d.]+/, 'Chrome/$1.0.0.0');
const profile = flag('desktop')
  ? {
      ...devices['Desktop Chrome'],
      userAgent: reduced(devices['Desktop Chrome'].userAgent).replace(/\([^)]*\)/, '(Macintosh; Intel Mac OS X 10_15_7)'),
      viewport: { width: 1440, height: 900 },
    }
  : { ...devices['Pixel 7'], userAgent: reduced(devices['Pixel 7'].userAgent) };

mkdirSync(out, { recursive: true });
// The installed Google Chrome when there is one (it is what readers run, and it needs no
// download); Playwright's own Chromium otherwise, as on the job boxes.
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()).catch((error) => {
  console.error(`No browser to run: ${String(error.message).split('\n')[0]}\nInstall one with: npx playwright install chromium`);
  process.exit(2);
});
const context = await browser.newContext({
  ...profile,
  locale: 'en-US',
  reducedMotion: flag('full') ? 'reduce' : 'no-preference',
});
const page = await context.newPage();

let events = [];
await context.route('**/*', async (route) => {
  const request = route.request();
  let url;
  try { url = new URL(request.url()); } catch { return route.continue(); }
  // Only what a page SENDS is held back; a GET under /api/analytics is a page reading a figure.
  const sends = request.method() !== 'GET' || !OUR_HOSTS.test(url.hostname);
  if (!flag('send-analytics') && sends && ANALYTICS.some((match) => match(url))) {
    let label = url.pathname;
    try {
      const { event, name, ...rest } = JSON.parse(request.postData() || '');
      const props = rest.props || rest.properties || rest;
      delete props.userAgent; // printed once already
      label = `${event || name || url.pathname} ${JSON.stringify(props).slice(0, 200)}`;
    } catch { /* not JSON: the path is the label */ }
    events.push(OUR_HOSTS.test(url.hostname) ? label : `${url.hostname} (third party)`);
    return route.abort();
  }
  if (pass && url.protocol === 'https:' && OUR_HOSTS.test(url.hostname)) {
    return route.continue({ headers: { ...request.headers(), 'x-sl-operator-pass': pass } });
  }
  return route.continue();
});

let failed = false;
let n = 0;
let hintsShown = false;

// A screen at a time to the bottom and back, so lazy images and sections that stream in
// have loaded before a whole-page picture. The page can grow while it loads: capped at 60 screens.
async function scrollThrough() {
  for (let i = 0; i < 60; i++) {
    const atBottom = await page.evaluate(() => {
      window.scrollBy(0, window.innerHeight);
      return window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    });
    await page.waitForTimeout(250);
    if (atBottom) break;
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
}

async function report(label, response) {
  n += 1;
  await page.waitForTimeout(1500); // hydration, then the effects that decide what shows
  const file = path.join(out, `${String(n).padStart(2, '0')}-${label.replace(/[^a-z0-9]+/gi, '-').slice(0, 50)}.png`);
  if (flag('full')) await scrollThrough();
  await page.screenshot({ path: file, fullPage: flag('full') });
  const title = await page.title();
  const status = response ? response.status() : '';
  const mitigated = response ? response.headers()['cf-mitigated'] || '' : '';
  const blocked = mitigated || /Just a moment|could not be opened|Please update your browser/i.test(title);
  if (blocked || (response && status >= 400)) failed = true;
  console.log(`\n${n}. ${label}`);
  if (response) console.log(`   ${status}${mitigated ? ` cf-mitigated: ${mitigated}` : ''}  ${page.url()}`);
  console.log(`   title: ${title}`);
  if (response && !hintsShown) {
    hintsShown = true;
    const sent = await response.request().allHeaders();
    console.log(`   browser said: ${sent['user-agent']}`);
    console.log(`   client hints: ${sent['sec-ch-ua'] || '(none)'} | mobile ${sent['sec-ch-ua-mobile'] || '(none)'} | platform ${sent['sec-ch-ua-platform'] || '(none)'}`);
  }
  for (const e of events) console.log(`   event (${flag('send-analytics') ? 'sent' : 'held back'}): ${e}`);
  events = [];
  console.log(`   ${file}`);
}

try {
  for (const step of steps) {
    if (step.kind === 'open') {
      const response = await page.goto(step.url, { waitUntil: 'load', timeout: 60_000 });
      await report(`open ${new URL(step.url).pathname}`, response);
    } else if (step.kind === 'click') {
      const target = page.getByRole('button', { name: step.text, exact: true })
        .or(page.getByRole('link', { name: step.text, exact: true }))
        .filter({ visible: true })
        .first();
      await target.click({ timeout: 10_000 });
      await report(`click ${step.text}`, null);
    } else {
      await page.waitForTimeout(step.ms);
      await report(`wait ${step.ms}`, null);
    }
  }
} catch (error) {
  failed = true;
  console.error(`\nStopped: ${String(error.message || error).split('\n')[0]}`);
  await page.screenshot({ path: path.join(out, 'stopped.png') }).catch(() => {});
} finally {
  await browser.close();
}

console.log(`\n${failed ? 'FAILED' : 'ok'}: ${n} screenshots in ${out}${pass ? ', operator pass sent' : ', no pass'}`);
process.exit(failed ? 1 : 0);
