#!/usr/bin/env node
/**
 * front-page-crawler-read — what a search or AI crawler can read on a book's front page (#1329 step 3).
 *
 * PRIOR ART: scripts/audit/web-origin-bot-parity.mjs (PR #1318, not yet on main) compares the <head> of a
 * box page with Vercel's for Googlebot only; it asks "are the two origins the same", not "is what an answer
 * engine needs there", and reads no quotes, contents or provenance. The 20-book inventory on #1109 (Part C)
 * was a one-off with no script in the repo. This reads one origin (whatever the Worker serves), four
 * crawler names, and the fields an answer engine needs to quote and cite a book.
 *
 * How: each path is fetched once per User-Agent (Googlebot, PerplexityBot, OAI-SearchBot, ChatGPT-User),
 * 2 s apart, no cookie. From a box the edge challenges a crawler name from a non-crawler address, so the
 * operator pass (SL_EDGE_OPERATOR_PASS, only sent to sourcelibrary.org, never printed) goes with each
 * request when it is set. Only the server HTML is read, scripts removed: what a crawler that runs no
 * JavaScript sees. Nothing is written anywhere but stdout (and --json / --save-dir).
 *
 * Usage (main box: it holds the operator pass):
 *   node --env-file=.env.production.local scripts/audit/front-page-crawler-read.mjs [--json out.json] [--save-dir d] <path>…
 * Prints a markdown table per User-Agent and one "same for all four?" line per path.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

export const ORIGIN = 'https://sourcelibrary.org';
export const AGENTS = {
  Googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  PerplexityBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
  'OAI-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot',
  'ChatGPT-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
};
const GAP_MS = 2000;
const PASS_SHAPE = /^[0-9a-f]{64}$/;

const decode = (s) =>
  String(s ?? '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
  return out;
}

/** Every JSON-LD node in the page, flattened out of @graph and arrays. */
export function jsonLdNodes(html) {
  const nodes = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      if (v['@graph']) walk(v['@graph']);
      if (v['@type']) nodes.push(v);
    }
  };
  for (const m of html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1])); } catch { nodes.push({ '@type': 'UNPARSABLE' }); }
  }
  return nodes;
}

const has = (v) => v != null && v !== '' && !(Array.isArray(v) && v.length === 0);
const typeOf = (n) => [].concat(n['@type']).join('/');

/** What an answer engine needs from one front page. Pure. */
export function readFrontPage(html, bookPath) {
  const cut = html.search(/<\/head>/i);
  const head = cut >= 0 ? html.slice(0, cut) : '';
  const tags = [...head.matchAll(/<(meta|link)\b[^>]*>/gi)].map((m) => ({ name: m[1].toLowerCase(), a: attrs(m[0]) }));
  const meta = (k) => tags.find((t) => t.name === 'meta' && (t.a.name ?? t.a.property ?? '').toLowerCase() === k)?.a.content ?? '';
  const canonical = tags.find((t) => t.name === 'link' && (t.a.rel ?? '').toLowerCase().split(/\s+/).includes('canonical'))?.a.href ?? '';
  const title = decode((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head) ?? [])[1] ?? '');
  const anyTitle = decode((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html) ?? [])[1] ?? '');

  const nodes = jsonLdNodes(html);
  const book = nodes.find((n) => typeOf(n) === 'Book') ?? {};
  const tr = nodes.find((n) => n.translationOfWork) ?? null;
  const web = nodes.find((n) => typeOf(n) === 'WebPage') ?? {};

  const body = (/<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html) ?? [])[1] ?? '';
  const visible = body.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ');
  const text = decode(visible.replace(/<[^>]+>/g, ' '));
  const hrefs = [...visible.matchAll(/<a\b[^>]*href="([^"]+)"/gi)].map((m) => decode(m[1]));
  const own = bookPath.replace(/\/+$/, '');
  const pageLinks = hrefs.filter((h) => h.startsWith(`${own}/page/`) || h.startsWith(`${ORIGIN}${own}/page/`));
  const chapterLinks = hrefs.filter((h) => h.startsWith(`${own}/chapter`) || h.startsWith(`${ORIGIN}${own}/chapter`));
  const quoteLinks = hrefs.filter((h) => /^(https:\/\/sourcelibrary\.org)?\/q\//.test(h));
  const blockquotes = (visible.match(/<blockquote\b/gi) ?? []).length;
  return {
    head_title: title || (anyTitle ? `(in body) ${anyTitle}` : ''),
    head_canonical: canonical,
    head_description: meta('description').length,
    head_robots: meta('robots'),
    jsonld_types: [...new Set(nodes.map(typeOf))].join(', '),
    book_author: has(book.author),
    book_date: has(book.datePublished) || has(book.dateCreated),
    book_language: has(book.inLanguage),
    book_pages: has(book.numberOfPages),
    book_abstract: has(book.abstract) || has(book.description),
    book_contents: has(book.hasPart) || has(book.tableOfContents),
    book_quotes: has(book.citation) || has(book.quotation) || nodes.some((n) => typeOf(n) === 'Quotation'),
    translation_node: !!tr,
    translator: tr ? [].concat(tr.translator ?? []).map((t) => `${t['@type']}:${t.name}`).join('; ') : '',
    webpage_description: (web.description ?? '').length,
    h1: decode(((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(body) ?? [])[1] ?? '').replace(/<[^>]+>/g, ' ')).slice(0, 80),
    text_chars: text.length,
    page_links: new Set(pageLinks).size,
    chapter_links: new Set(chapterLinks).size,
    quote_links: new Set(quoteLinks).size,
    blockquotes,
    // Provenance as prose: does the visible text say a model made the English, and does it carry a quality note?
    says_ai_translation: /\b(AI[- ]translat|machine[- ]translat|translated by (an )?AI|AI draft|draft translation|translated by (Gemini|a model))/i.test(text),
    says_quality_check: /check by an AI reviewer|compare it with the scan/i.test(text),
    body_sha: createHash('sha256').update(text).digest('hex').slice(0, 12),
  };
}

async function fetchOne(path, ua, pass) {
  const headers = { 'User-Agent': ua, Accept: 'text/html' };
  if (pass) headers['X-SL-Operator-Pass'] = pass;
  let url = `${ORIGIN}${path}`;
  const hops = [];
  for (let i = 0; i < 3; i++) {
    const res = await fetch(url, { headers, redirect: 'manual' });
    const h = (k) => res.headers.get(k) ?? '-';
    hops.push(`${res.status}`);
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      const next = new URL(loc, url);
      if (next.host !== 'sourcelibrary.org') return { status: hops.join('>'), location: next.href, headers: {} };
      url = next.href;
      continue;
    }
    const html = await res.text();
    return {
      status: hops.join('>'), final: new URL(url).pathname, html, bytes: html.length,
      headers: { cf: h('cf-cache-status'), vercel: h('x-vercel-cache'), age: h('age'), origin: h('x-sl-origin'), cdn: h('cache-control') },
    };
  }
  return { status: hops.join('>'), headers: {} };
}

const yes = (b) => (b ? 'yes' : '—');

async function main() {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
  const jsonOut = opt('--json');
  const saveDir = opt('--save-dir');
  const paths = args.filter((a) => a.startsWith('/book/'));
  if (!paths.length) { console.error('give /book/<slug> paths'); return 2; }
  const raw = process.env.SL_EDGE_OPERATOR_PASS ?? '';
  const pass = PASS_SHAPE.test(raw) ? raw : '';
  console.log(`Read ${new Date().toISOString()}, ${paths.length} paths x ${Object.keys(AGENTS).length} agents, operator pass ${pass ? 'sent' : 'not sent'}.\n`);
  const results = [];
  for (const path of paths) {
    for (const [name, ua] of Object.entries(AGENTS)) {
      const r = await fetchOne(path, ua, pass);
      const fields = r.html ? readFrontPage(r.html, r.final ?? path) : null;
      if (saveDir && r.html) {
        mkdirSync(saveDir, { recursive: true });
        writeFileSync(join(saveDir, `${path.replace(/[^a-z0-9]+/gi, '_').slice(0, 80)}.${name}.html.gz`), gzipSync(r.html));
      }
      results.push({ path, agent: name, status: r.status, location: r.location, bytes: r.bytes, headers: r.headers, fields });
      await new Promise((res) => setTimeout(res, GAP_MS));
    }
  }
  const cols = ['status', 'cf/vercel', 'title in head', 'canonical', 'descr', 'JSON-LD', 'author', 'date', 'lang', 'abstract', 'contents (LD)', 'quotes (LD)', 'translator', 'text', 'page links', 'chapter links', '/q/ links', 'blockquotes', 'says AI transl.', 'quality note'];
  for (const name of Object.keys(AGENTS)) {
    console.log(`### ${name}\n\n| Path | ${cols.join(' | ')} |\n|---|${cols.map(() => '---').join('|')}|`);
    for (const r of results.filter((x) => x.agent === name)) {
      const f = r.fields;
      if (!f) { console.log(`| \`${r.path}\` | ${r.status} ${r.location ?? ''} |${' |'.repeat(cols.length - 1)}`); continue; }
      console.log(`| \`${r.path.slice(0, 60)}\` | ${r.status} | ${r.headers.cf}/${r.headers.vercel} | ${f.head_title.startsWith('(in body)') ? '**body only**' : yes(f.head_title)} | ${yes(f.head_canonical)} | ${f.head_description || '—'} | ${f.jsonld_types} | ${yes(f.book_author)} | ${yes(f.book_date)} | ${yes(f.book_language)} | ${yes(f.book_abstract)} | ${yes(f.book_contents)} | ${yes(f.book_quotes)} | ${f.translator || '—'} | ${f.text_chars} | ${f.page_links} | ${f.chapter_links} | ${f.quote_links} | ${f.blockquotes} | ${yes(f.says_ai_translation)} | ${yes(f.says_quality_check)} |`);
    }
    console.log('');
  }
  console.log('### Same visible text for all four agents?\n');
  for (const path of paths) {
    const shas = results.filter((r) => r.path === path).map((r) => `${r.agent}=${r.fields?.body_sha ?? r.status}`);
    console.log(`- \`${path}\`: ${new Set(shas.map((s) => s.split('=')[1])).size === 1 ? 'same' : 'differs'} (${shas.join(', ')})`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results.map(({ path, agent, status, location, bytes, headers, fields }) => ({ path, agent, status, location, bytes, headers, fields })), null, 1));
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
