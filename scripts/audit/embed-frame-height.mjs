#!/usr/bin/env node
// PRIOR ART: scripts/audit/embed-link-leaks.mjs — fetches embed HTML and checks links; a layout loop only exists in a browser, in a frame that resizes.
//
// Does a partner's book page settle at a sane height inside a frame that fits its
// content? A page sized in viewport units grows the frame that grows it (#8054):
// every book page on the Embassy's site opened on a blown-up crop for six days,
// and no request failed, because everything returned 200.
//
// Fails if the frame ends up far taller than the same page in a normal window, or
// if the hero is far taller than a window.
//
//   node scripts/audit/embed-frame-height.mjs                    fixed book + a random sample, on the Embassy's real page
//   node scripts/audit/embed-frame-height.mjs --harness          the same, in a local stand-in for embed/v1.js
//   node scripts/audit/embed-frame-height.mjs --base http://localhost:3000 --path /embed/bph/book/<slug>
//   --alert       page ntfy on 1 and on 2, never on 0 (the daily cron)
//   --shots DIR   save a screenshot of each failing page
//   --sample N    random books added to the fixed one (default 4)
//
// Browser: CHROME_PATH, else Playwright's own, else a puppeteer chrome-headless-shell.
// Exit: 0 ran clean. 1 ran, found a page that fails. 2 could not run, which is not a pass.
//
// Our own direct loads (the listing, and each book in a plain window) carry the operator pass
// when SL_EDGE_OPERATOR_PASS is set, as scripts/qa/by-eye.mjs sends it, and only to our host.
// The framed load never carries it: that is the visitor's path. Why: since 2026-11-26 an edge
// rule challenges a direct visit to a partner page and lets a frame through (#1215). On
// 2026-11-27 the plain window was Cloudflare's challenge screen, exactly one window tall, so
// the book read as "too tall" and paged high while the framed page was its usual height. A
// direct load that is not the book page (a challenge, a 4xx, a 5xx) is now a SKIP with its
// reason, never a measurement.
//
// Where the pass comes from: the environment, else the one line SL_EDGE_OPERATOR_PASS= of
// .env.production.local in the working directory (as infrastructure/web-box/edge-hostname.sh
// reads it). The daily cron line does not source that file, and no other key is read from it.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';

const args = process.argv.slice(2);
const opt = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const has = (name) => args.includes(name);

const base = opt('--base')[0] ?? 'https://sourcelibrary.org';
const shots = opt('--shots')[0];
const sampleSize = Number(opt('--sample')[0] ?? 4);
const givenPaths = opt('--path');
const isLocal = base.startsWith('http://');
const useHarness = has('--harness') || isLocal;
const EFM_PAGE = 'https://www.embassyofthefreemind.com/digital-collection-search';
const NTFY_TOPIC = process.env.NTFY_TOPIC || ntfyUrl();
const FIXED_BOOK = '/embed/bph/book/the-book-of-the-angel-raziel';
const WINDOWS = [[1440, 1000], [390, 844]];
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const MAX_GROWTH = 1.5; // framed height against windowed height
const MAX_HERO_PX = 1100;
const SETTLE_MS = isLocal ? 20000 : 10000;
/** The operator pass goes only to these hosts, over https (as scripts/qa/by-eye.mjs). */
const OUR_HOSTS = /(^|\.)sourcelibrary\.org$/;
const PASS_SHAPE = /^[0-9a-f]{64}$/;

/** The operator pass to send with a request for `url`, or '' (not set, malformed, or not our host). */
export function passFor(url, env = process.env) {
  const pass = env.SL_EDGE_OPERATOR_PASS || '';
  if (!PASS_SHAPE.test(pass)) return '';
  let u;
  try { u = new URL(url); } catch { return ''; }
  return u.protocol === 'https:' && OUR_HOSTS.test(u.hostname) ? pass : '';
}

/**
 * Why a direct load's answer is not the page we asked for, or null when it is. `passSent` only
 * words the reason, so the log says what to give the cron.
 */
export function notThePage(status, headers, passSent) {
  const sent = passSent ? 'operator pass sent' : 'operator pass not sent: SL_EDGE_OPERATOR_PASS is not set and not in .env.production.local';
  if (String(headers?.['cf-mitigated'] ?? '').toLowerCase() === 'challenge') {
    return `Cloudflare answered with a challenge, not the page (HTTP ${status}; ${sent}; #1215)`;
  }
  if (status >= 400) return `HTTP ${status}, not the page (${sent})`;
  return null;
}

/** The operator pass from an env file's own line, or '' (no file, no line, malformed). Reads no other key. */
export function passFromEnvFile(file = '.env.production.local') {
  try {
    const m = readFileSync(file, 'utf8').match(/^SL_EDGE_OPERATOR_PASS=["']?([0-9a-f]{64})["']?[ \t]*$/m);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

/** One of our own pages in a plain window. Throws when the answer is not that page. */
async function openDirect(ctx, url) {
  const page = await ctx.newPage();
  const pass = passFor(url);
  if (pass) {
    await page.route('**/*', (route) => {
      const p = passFor(route.request().url());
      return p ? route.continue({ headers: { ...route.request().headers(), 'x-sl-operator-pass': p } }) : route.continue();
    });
  }
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const why = res ? notThePage(res.status(), res.headers(), Boolean(pass)) : 'no response';
  if (why) {
    await page.close();
    throw new Error(`${new URL(url).pathname}: ${why}`);
  }
  return page;
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = join(homedir(), '.cache/puppeteer/chrome-headless-shell');
  if (existsSync(join(homedir(), '.cache/ms-playwright')) || !existsSync(root)) return undefined;
  for (const version of readdirSync(root)) {
    for (const dir of readdirSync(join(root, version))) {
      const candidate = join(root, version, dir, 'chrome-headless-shell');
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

async function alert(title, priority, body) {
  if (!has('--alert')) return;
  try {
    await ntfyPost(NTFY_TOPIC, { method: 'POST', headers: { Title: title, Priority: priority, Tags: 'warning' }, body });
  } catch (e) {
    console.log(`ntfy failed: ${e.message}`);
  }
}

// Books on the partner's own listing, so the sample follows what visitors can reach.
async function sampleBooks(ctx) {
  if (sampleSize <= 0) return [];
  // The listing renders client-side, so read its links from a loaded page, not the HTML.
  let page;
  try {
    page = await openDirect(ctx, `${base}/embed/bph`);
  } catch (e) {
    console.log(`note: the listing could not be read (${e.message.slice(0, 160)}); fixed book only`);
    return [];
  }
  await page.waitForTimeout(SETTLE_MS);
  const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href*="/book/"]')].map((a) => new URL(a.href).pathname));
  await page.close();
  const found = [...new Set(hrefs)]
    .filter((p) => /^\/embed\/bph\/book\/[^/]+$/.test(p) && p !== FIXED_BOOK);
  if (!found.length) console.log(`note: no books listed at ${base}/embed/bph; fixed book only`);
  return found.sort(() => Math.random() - 0.5).slice(0, sampleSize);
}

// The frame under test: the partner's real page with the real embed script, or a stand-in.
async function openFramed(page, path, height) {
  if (!useHarness) {
    const slug = path.split('/book/')[1];
    await page.goto(`${EFM_PAGE}?book=${encodeURIComponent(slug)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(SETTLE_MS);
    const framed = await page.evaluate(() => document.getElementById('sl-embed-iframe')?.offsetHeight ?? 0);
    return { framed, frame: page.frames().find((f) => f.url().includes('/embed/bph')) };
  }
  // A local server is framed from its own origin: Chrome blocks a public origin framing localhost.
  const hostUrl = isLocal ? `${base}/__frame-host` : 'https://host.test/';
  await page.route(`${hostUrl}**`, (route) => route.fulfill({
    contentType: 'text/html',
    body:
      `<!doctype html><body style="margin:0"><iframe id="f" style="display:block;width:100%;height:${height}px;border:0" src="${base}${path}"></iframe>` +
      `<script>addEventListener('message',function(e){if(e.source===f.contentWindow&&e.data&&e.data.type==='sl-resize')f.style.height=Math.max(${height},parseInt(e.data.height,10))+'px'})</script>`,
  }));
  await page.goto(hostUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(SETTLE_MS);
  const framed = await page.evaluate(() => document.getElementById('f').offsetHeight);
  return { framed, frame: page.frames().find((f) => f !== page.mainFrame()) };
}

async function measure(browser, path, width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, userAgent: UA });
  try {
    const plain = await openDirect(ctx, base + path);
    await plain.waitForTimeout(5000);
    const windowed = await plain.evaluate(
      () => document.getElementById('main-content')?.scrollHeight ?? document.documentElement.scrollHeight,
    );

    const page = await ctx.newPage();
    const { framed, frame } = await openFramed(page, path, height);
    if (!frame) throw new Error('no Source Library frame on the page');
    const hero = await frame.evaluate(() => document.querySelector('section')?.clientHeight ?? 0);
    if (!hero || framed <= height) throw new Error(`frame never reported a height (hero ${hero}, frame ${framed})`);

    const bad = framed > windowed * MAX_GROWTH || hero > MAX_HERO_PX;
    const line = `${width}x${height} ${path} frame=${framed} window=${windowed} hero=${hero}`;
    console.log(`${bad ? 'FAIL' : 'ok  '} ${line}`);
    if (bad && shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${path.split('/').pop()}-${width}.png`) });
    }
    return { bad, line };
  } finally {
    await ctx.close();
  }
}

async function main() {
  const browser = await chromium.launch({ executablePath: chromePath() });
  const fails = [];
  const skips = [];
  let firstSkipWhy;
  let measured = 0;
  try {
    const ctx = await browser.newContext({ userAgent: UA });
    const targets = givenPaths.length ? givenPaths : [FIXED_BOOK, ...(await sampleBooks(ctx))];
    await ctx.close();
    for (const path of targets) {
      for (const [width, height] of WINDOWS) {
        try {
          const { bad, line } = await measure(browser, path, width, height);
          measured += 1;
          if (bad) fails.push(line);
        } catch (e) {
          skips.push(`${width}x${height} ${path}`);
          firstSkipWhy ??= e.message;
          console.log(`SKIP ${width}x${height} ${path}: ${e.message.slice(0, 160)}`);
        }
      }
    }
  } finally {
    await browser.close();
  }

  console.log(`${new Date().toISOString()} ${measured} measured, ${fails.length} failed, ${skips.length} skipped`);
  if (fails.length) {
    await alert('Partner frame: book page too tall', 'high',
      `${fails.length} of ${measured} frame checks failed. A partner book page is not fitting its frame, so visitors may see a blown-up crop (#8054).\n${fails.slice(0, 4).join('\n')}\nCheck: node scripts/audit/embed-frame-height.mjs`);
    return 1;
  }
  // The first reason goes into the page, so the morning line says what to fix.
  if (!measured) throw new Error(`nothing measured (${skips.length} skipped). First: ${firstSkipWhy ?? 'no reason'}`);
  return 0;
}

// Run only as a script: the unit test imports passFor() and notThePage().
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.SL_EDGE_OPERATOR_PASS) {
    const fromFile = passFromEnvFile();
    if (fromFile) process.env.SL_EDGE_OPERATOR_PASS = fromFile;
  }
  main().then((code) => process.exit(code)).catch(async (e) => {
    // A crash is the instrument failing, never a finding.
    console.log(`NOT RUN: ${e.message.slice(0, 300)}`);
    await alert('Partner frame check could not run', 'default',
      `embed-frame-height could not measure anything, so a broken partner page would go unseen: ${e.message.slice(0, 200)}`);
    process.exit(2);
  });
}
