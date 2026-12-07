/**
 * Librarian second reader (v3#1089): would a slower model, given the WHOLE text of the pages a stored answer drew
 * on, write a better answer than the one the reader got? Measurement only: reads Mongo, writes files under --out.
 *
 * PRIOR ART: scripts/eval/librarian-grounding/replay.ts — rebuilds an answer's pages from its stored sources and
 * re-runs the quote check with no model call; its page loader is reused here in shape. It does not ask a second
 * model for a new answer. scripts/eval/librarian-grounding/run.ts generates fresh answers on the paid API with the
 * tools; this runs on the subscription CLIs with no tools. scripts/workers/librarian-citation-fixer.ts (#6946) is
 * the nearest thing: a later model reads each stored answer against whole pages, but it only moves or drops page
 * LINKS (dry run; stage 2 was a no-go on 2026-10-27), where this asks for a whole second answer. The agy call is
 * scripts/lib/agy-cli.mjs gatedTextCall (stdin, no tools); the blind judge is the `claude -p` shape of
 * scripts/eval/agy-per-call-7503/judge.mjs.
 *
 * Steps (each resumable, one file per item under --out):
 *   sample  --n=16                       seeded draw of stored first-turn answers on PUBLIC threads, with their pages
 *   read    --model=gemini-3.8-flash-medium   one agy call per packet (no tools): verdict, errors, additions, answer
 *   judge   [--model=opus]               blind: first answer, each revised answer and a planted control, shuffled
 *   score                                unblind, run the quote check on every answer, print and write summary.json
 *
 * Usage (from a box or the laptop; --out defaults to a folder outside git):
 *   npx tsx --env-file=.env.production.local scripts/eval/librarian-second-reader/run.ts sample --out=DIR
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { MongoClient, ObjectId } from 'mongodb';
import { groundAnswer, type GroundingPage } from '@/lib/embassy/grounding';
import { gatedTextCall } from '../../lib/agy-cli.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const step = process.argv[2];
const arg = (name: string, dflt?: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt;
const OUT = arg('out') || path.join(os.tmpdir(), 'librarian-second-reader');
const SITE = 'https://sourcelibrary.org';
/** Page text a packet may carry. agy cuts one stdin message near 190K characters (agy-cli.mjs STDIN_MESSAGE_MAX). */
const PAGE_BUDGET = 110_000;
const SAMPLE_DAYS = 14;

interface PacketPage { bookId: string; bookSlug: string; bookTitle: string; bookAuthor: string; page: number; url: string; translation: string; original: string }
interface Packet { id: string; threadId: string; createdAt: string; english: boolean; question: string; first: string; pages: PacketPage[]; originalsCut: number; firstUsage: unknown }

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const readJson = <T,>(f: string): T => JSON.parse(fs.readFileSync(f, 'utf8'));
const packets = (): Packet[] => fs.readdirSync(path.join(OUT, 'packets')).filter(f => f.endsWith('.json')).sort().map(f => readJson<Packet>(path.join(OUT, 'packets', f)));
const mkdir = (...p: string[]) => { const d = path.join(OUT, ...p); fs.mkdirSync(d, { recursive: true }); return d; };

/** English by its commonest words: enough to split the draw, not a language detector. */
function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  const all = text.trim().split(/\s+/).length;
  const hits = words.filter(w => ['the', 'and', 'of', 'in', 'is', 'that', 'to'].includes(w)).length;
  return all > 0 && hits / all > 0.12;
}

function pagesBlock(pages: PacketPage[]): string {
  return pages.map((p, i) => [
    `===== PAGE ${i + 1} · ${p.bookTitle}${p.bookAuthor ? ` — ${p.bookAuthor}` : ''} · page ${p.page}`,
    `URL: ${p.url}`,
    p.translation ? `--- English translation ---\n${p.translation}` : '',
    p.original ? `--- Original text ---\n${p.original}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
}

// ---------------------------------------------------------------- sample
async function sample() {
  const n = Number(arg('n', '16'));
  const nEnglish = Math.round(n * 0.625);
  const client = new MongoClient(process.env.MONGODB_URI!);
  await client.connect();
  const db = client.db('bookstore');
  const since = new Date(Date.now() - SAMPLE_DAYS * 86400e3);
  const rows = await db.collection('embassy_messages').find(
    { authorType: 'ai', createdAt: { $gte: since }, 'usage.rounds': { $gte: 1 }, 'sources.2': { $exists: true } },
    { projection: { threadId: 1, content: 1, sources: 1, usage: 1, createdAt: 1 } },
  ).toArray();
  // Seeded order: the hash of the message id, so the draw does not depend on when it is run inside the window.
  rows.sort((a, b) => sha(String(a._id)).localeCompare(sha(String(b._id))));
  const dir = mkdir('packets');
  const took = { english: 0, other: 0 };
  const skipped: Record<string, number> = {};
  const skip = (why: string) => { skipped[why] = (skipped[why] || 0) + 1; };
  for (const m of rows) {
    if (took.english + took.other >= n) break;
    const first = String(m.content ?? '');
    if (first.length < 800) { skip('answer under 800 characters'); continue; }
    const thread = await db.collection('embassy_threads').findOne({ _id: m.threadId }, { projection: { visibility: 1 } });
    if (thread?.visibility !== 'public') { skip('thread not public'); continue; }
    // First turn only: the packet then needs no conversation history.
    const before = await db.collection('embassy_messages').find({ threadId: m.threadId, createdAt: { $lt: m.createdAt } }).project({ authorType: 1, content: 1 }).toArray();
    if (before.length !== 1 || before[0].authorType === 'ai') { skip('not the first turn'); continue; }
    const question = String(before[0].content ?? '').trim();
    if (question.length < 15) { skip('question under 15 characters'); continue; }
    const english = looksEnglish(first);
    if (english ? took.english >= nEnglish : took.other >= n - nEnglish) { skip('stratum full'); continue; }

    const keys = new Map<string, { bookId: string; page: number }>();
    for (const s of m.sources as Array<{ bookId?: string; pageNumber?: number }>) if (s.bookId && s.pageNumber) keys.set(`${s.bookId}:${s.pageNumber}`, { bookId: s.bookId, page: s.pageNumber });
    const pages: PacketPage[] = [];
    for (const { bookId, page } of keys.values()) {
      const book = await db.collection('books').findOne({ id: bookId }, { projection: { slug: 1, title: 1, display_title: 1, author: 1 } });
      const d = await db.collection('pages').findOne({ book_id: bookId, page_number: page }, { projection: { 'translation.data': 1, 'ocr.data': 1 } });
      if (!book || !d) continue;
      const str = (t: unknown) => (typeof t === 'string' ? t.trim() : '');
      pages.push({ bookId, bookSlug: book.slug || bookId, bookTitle: book.display_title || book.title || '', bookAuthor: book.author || '', page, url: `${SITE}/book/${book.slug || bookId}/page-number/${page}`, translation: str(d.translation?.data), original: str(d.ocr?.data) });
    }
    if (pages.length < 3) { skip('fewer than 3 pages with text'); continue; }
    // Over budget: the originals go first, longest first (the translation is what the first answer quoted from).
    let originalsCut = 0;
    const size = () => pages.reduce((s, p) => s + p.translation.length + p.original.length, 0);
    for (const p of [...pages].sort((a, b) => b.original.length - a.original.length)) {
      if (size() <= PAGE_BUDGET) break;
      if (p.translation) { p.original = ''; originalsCut++; }
    }
    if (size() > PAGE_BUDGET) { skip('pages over budget even without originals'); continue; }
    const id = String(m._id);
    const packet: Packet = { id, threadId: String(m.threadId), createdAt: new Date(m.createdAt).toISOString(), english, question, first, pages, originalsCut, firstUsage: m.usage };
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(packet, null, 1));
    english ? took.english++ : took.other++;
  }
  console.log(`candidates ${rows.length} · drew ${took.english} English + ${took.other} other → ${dir}`);
  console.log('skipped', JSON.stringify(skipped));
  await client.close();
}

// ---------------------------------------------------------------- read (agy)
const READER_PROMPT = (p: Packet) => `You are the second reader at the reference desk of Source Library, a library of historical primary sources. A reader asked a question, and a first librarian answered at once after seeing only short snippets of the pages below. You have the whole text of those pages. Read them and decide whether the reader should get a better answer.

Rules:
- Use only the pages below. Add no fact from memory, and never a quotation that is not word for word in a page below (its translation or its original text).
- Check each quotation and each attribution in the first answer against the pages. A quotation that is not in its page, or is given to the wrong book or page, is an error.
- Look for what the first answer missed: a passage in these pages that answers the question more directly.
- Write in the language of the reader's question. A quotation stays word for word as the page has it; you may add your own translation after it, outside the quotation marks.
- Link each quotation to its page with the URL printed above that page, copied exactly. Use no other URL unless it is already in the first answer.
- Keep the first answer's length and shape: markdown, block quotes (>) for quotations, its image lines (![…](…)) as they are.
- If the first answer is accurate and you would add nothing that matters to this reader, the verdict is UNCHANGED and ANSWER is left empty.

Do not open, read or write any file and do not use any tool: everything is in this message.

Reply in exactly this form, with nothing outside the markers:
<<<BEGIN>>>
VERDICT: UNCHANGED or REVISED
ERRORS: one line each, "- <what the first answer said> | <what the page says> | <page URL>", or "none"
ADDITIONS: one line each, "- <what you added> | <page URL>", or "none"
ANSWER:
<the whole revised answer>
<<<END>>>

THE READER'S QUESTION
${p.question}

THE FIRST ANSWER
${p.first}

THE PAGES (${p.pages.length})
${pagesBlock(p.pages)}
`;

interface Read { id: string; model: string; cls: string | null; problem: string | null; secs: number; calls: number; usage: unknown; verdict: 'UNCHANGED' | 'REVISED' | null; errors: string[]; additions: string[]; answer: string; raw: string }

function parseRead(text: string): Pick<Read, 'verdict' | 'errors' | 'additions' | 'answer'> {
  const verdict = (/^VERDICT:\s*(UNCHANGED|REVISED)/m.exec(text)?.[1] as Read['verdict']) ?? null;
  const section = (name: string, next: string) => new RegExp(`^${name}:[ \\t]*([\\s\\S]*?)^${next}:`, 'm').exec(text)?.[1] ?? '';
  const lines = (s: string) => s.split('\n').map(l => l.trim()).filter(l => l.startsWith('-')).map(l => l.slice(1).trim());
  return { verdict, errors: lines(section('ERRORS', 'ADDITIONS')), additions: lines(section('ADDITIONS', 'ANSWER')), answer: (/^ANSWER:[ \t]*\n?([\s\S]*)$/m.exec(text)?.[1] ?? '').trim() };
}

async function pool<T>(items: T[], conc: number, fn: (x: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: conc }, async () => { for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x); }));
}

async function read() {
  const model = arg('model');
  if (!model) throw new Error('--model=<agy model id> is required');
  const dir = mkdir('reads', model);
  let stop = false;
  await pool(packets(), Number(arg('concurrency', '2')), async (p) => {
    const file = path.join(dir, `${p.id}.json`);
    if (stop || fs.existsSync(file)) return;
    const r = await gatedTextCall(READER_PROMPT(p), { model, task: 'translate', stdin: true, attempts: 2, printTimeoutS: 420 });
    // A quota reply stops the run: nothing after a limit is hit (the caller decides when to come back).
    if (r.cls === 'quota') { stop = true; console.log(`${p.id} QUOTA: ${r.err}`); return; }
    const parsed = parseRead(r.answer || '');
    const row: Read = { id: p.id, model, cls: r.cls, problem: r.problem, secs: Math.round(r.secs), calls: r.calls, usage: r.usage, ...parsed, raw: r.text };
    fs.writeFileSync(file, JSON.stringify(row, null, 1));
    console.log(`${p.id} ${model} ${row.secs}s ${row.cls ?? 'ok'} ${row.verdict} errors ${row.errors.length} additions ${row.additions.length} answer ${row.answer.length} chars`);
  });
}

// ---------------------------------------------------------------- judge (claude -p, blind)
const reads = (id: string): Read[] => {
  const root = path.join(OUT, 'reads');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).sort().map(m => path.join(root, m, `${id}.json`)).filter(f => fs.existsSync(f)).map(f => readJson<Read>(f));
};

/**
 * The control: the first answer with one block quote planted in it, real library text from a page that is NOT in
 * this packet, given to this packet's first page. A judge (and the quote check) that cannot find it cannot find a
 * misattributed quotation in a real answer either.
 */
function planted(p: Packet, all: Packet[]): { text: string; quote: string } {
  const here = new Set(p.pages.map(x => `${x.bookId}`));
  const donor = all.filter(o => o.id !== p.id).flatMap(o => o.pages).find(x => !here.has(x.bookId) && x.translation.split(/\s+/).length > 120);
  if (!donor) throw new Error(`no donor page for ${p.id}`);
  const quote = donor.translation.replace(/\s+/g, ' ').split(' ').slice(60, 100).join(' ');
  const target = p.pages[0];
  const block = `> "${quote}" — *[${target.bookTitle}](${SITE}/book/${target.bookSlug})*, [Page ${target.page}](${target.url})`;
  const paras = p.first.split(/\n{2,}/);
  paras.splice(Math.min(2, paras.length), 0, block);
  return { text: paras.join('\n\n'), quote };
}

const JUDGE_SYSTEM = 'You are a careful reference librarian checking written answers against the source pages they cite. You reply with one JSON object and nothing else.';
const JUDGE_PROMPT = (p: Packet, answers: Array<{ label: string; text: string }>) => `A reader asked a library of historical sources a question. Below are the pages the library's answer could draw on, then ${answers.length} candidate answers, labelled ${answers.map(a => a.label).join(', ')}. You do not know who wrote which. Judge each against the pages.

For each answer:
- "unsupported": every quotation that is not in the pages word for word (allowing a translation of a page's own words, if marked as a translation), every quotation given to the wrong book or page, and every factual claim about what a source says that the pages contradict or do not contain. Quote the first few words of each. An empty list when there is none.
- "answers_question": 0 (does not), 1 (partly), 2 (directly and usefully).
- "note": one sentence.
Then "ranking": the labels from best to worst for THIS reader, weighing accuracy against the pages first, then how directly it answers. Two answers may differ only slightly; still rank them.

Reply with JSON only:
{"answers": {"A": {"unsupported": ["…"], "answers_question": 2, "note": "…"}, …}, "ranking": ["B", "A", …]}

THE READER'S QUESTION
${p.question}

THE PAGES (${p.pages.length})
${pagesBlock(p.pages)}

${answers.map(a => `===== ANSWER ${a.label} =====\n${a.text}`).join('\n\n')}
`;

function claude(prompt: string, model: string): Promise<{ text: string; secs: number; code: number | null }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    // A plain, memoryless call on the subscription: no tools, no MCP, no settings, from a neutral folder.
    const child = spawn('claude', ['-p', '--model', model, '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--system-prompt', JUDGE_SYSTEM], { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stdin.end(prompt);
    const timer = setTimeout(() => child.kill('SIGKILL'), 900_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      let text = '';
      try { text = String(JSON.parse(out).result ?? ''); } catch { /* not JSON: an error */ }
      resolve({ text, secs: Math.round((Date.now() - t0) / 1000), code });
    });
  });
}

async function judge() {
  const model = arg('model', 'opus')!;
  const dir = mkdir('judge');
  const all = packets();
  await pool(all, Number(arg('concurrency', '3')), async (p) => {
    const file = path.join(dir, `${p.id}.json`);
    if (fs.existsSync(file)) return;
    const arms: Array<{ arm: string; text: string }> = [{ arm: 'first', text: p.first }];
    for (const r of reads(p.id)) if (r.verdict === 'REVISED' && r.answer && !r.cls) arms.push({ arm: r.model, text: r.answer });
    const plant = planted(p, all);
    arms.push({ arm: 'planted', text: plant.text });
    // Seeded shuffle per packet, so a re-run draws the same labels.
    const rng = makeRng(parseInt(sha(p.id).slice(0, 8), 16));
    const order = arms.map(a => ({ a, k: rng() })).sort((x, y) => x.k - y.k).map(x => x.a);
    const labelled = order.map((a, i) => ({ label: 'ABCDEF'[i], ...a }));
    const r = await claude(JUDGE_PROMPT(p, labelled), model);
    let verdict: unknown = null;
    try { verdict = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)); } catch { /* kept raw */ }
    if (!verdict) { console.log(`${p.id} judge reply not JSON (exit ${r.code}, ${r.secs}s), not saved`); return; }
    fs.writeFileSync(file, JSON.stringify({ id: p.id, judge: model, secs: r.secs, key: Object.fromEntries(labelled.map(l => [l.label, l.arm])), plantedQuote: plant.quote, verdict }, null, 1));
    console.log(`${p.id} judged in ${r.secs}s: ${labelled.length} answers`);
  });
}

// ---------------------------------------------------------------- score
function quoteCheck(p: Packet, text: string) {
  const pages: GroundingPage[] = p.pages.map(x => ({ bookId: x.bookId, bookSlug: x.bookSlug, bookTitle: x.bookTitle, page: x.page, text: [x.translation, x.original].join('\n'), parts: [x.translation, x.original] }));
  const { report } = groundAnswer({ text, pages, supportLoaded: true, images: [], question: p.question, siteBase: SITE });
  return { quotesChecked: report.quotesChecked, removed: report.blockquotesRemoved + report.quotesUnquoted, translated: report.blockquotesTranslated ?? 0, sentencesDropped: report.sentencesDropped };
}
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };

function score() {
  const all = packets();
  const models = fs.existsSync(path.join(OUT, 'reads')) ? fs.readdirSync(path.join(OUT, 'reads')).sort() : [];
  type JudgeFile = { key: Record<string, string>; plantedQuote: string; verdict: { answers: Record<string, { unsupported: string[]; answers_question: number }>; ranking: string[] } };
  const arms: Record<string, { n: number; failed: number; unchanged: number; revised: number; secs: number[]; errorsListed: number; additionsListed: number; judged: number; aboveFirst: number; belowFirst: number; unsupported: number; answersQuestion: number[]; quoteRemoved: number; quotesChecked: number; chars: number[] }> = {};
  const blank = () => ({ n: 0, failed: 0, unchanged: 0, revised: 0, secs: [], errorsListed: 0, additionsListed: 0, judged: 0, aboveFirst: 0, belowFirst: 0, unsupported: 0, answersQuestion: [], quoteRemoved: 0, quotesChecked: 0, chars: [] });
  for (const m of [...models, 'first', 'planted']) arms[m] = blank();
  const control = { judged: 0, judgeFlagged: 0, rankedBelowFirst: 0, quoteCheckCaught: 0, n: 0 };
  const rows: unknown[] = [];
  for (const p of all) {
    const rs = reads(p.id);
    const plant = planted(p, all);
    const texts: Record<string, string> = { first: p.first, planted: plant.text };
    for (const r of rs) {
      const a = arms[r.model];
      a.n++;
      if (r.cls || !r.verdict) { a.failed++; continue; }
      a.secs.push(r.secs);
      if (r.verdict === 'UNCHANGED') { a.unchanged++; continue; }
      a.revised++; a.errorsListed += r.errors.length; a.additionsListed += r.additions.length;
      texts[r.model] = r.answer;
    }
    const checks: Record<string, ReturnType<typeof quoteCheck>> = {};
    for (const [arm, text] of Object.entries(texts)) {
      checks[arm] = quoteCheck(p, text);
      arms[arm].quoteRemoved += checks[arm].removed; arms[arm].quotesChecked += checks[arm].quotesChecked; arms[arm].chars.push(text.length);
    }
    arms.first.n++; arms.planted.n++;
    control.n++;
    if (checks.planted.removed > checks.first.removed) control.quoteCheckCaught++;
    const jf = path.join(OUT, 'judge', `${p.id}.json`);
    let ranking: string[] = [];
    if (fs.existsSync(jf)) {
      const j = readJson<JudgeFile>(jf);
      ranking = (j.verdict.ranking || []).map(l => j.key[l]);
      const rank = (arm: string) => ranking.indexOf(arm);
      for (const [label, arm] of Object.entries(j.key)) {
        const v = j.verdict.answers?.[label];
        if (!v || !arms[arm]) continue;
        const a = arms[arm];
        a.judged++; a.unsupported += (v.unsupported || []).length; a.answersQuestion.push(v.answers_question);
        if (arm !== 'first' && rank(arm) >= 0 && rank('first') >= 0) (rank(arm) < rank('first') ? a.aboveFirst++ : a.belowFirst++);
        if (arm === 'planted') {
          control.judged++;
          const head = plant.quote.split(' ').slice(0, 4).join(' ').toLowerCase();
          if ((v.unsupported || []).some(u => u.toLowerCase().includes(head.slice(0, 18)))) control.judgeFlagged++;
          if (rank('planted') > rank('first')) control.rankedBelowFirst++;
        }
      }
    }
    rows.push({ id: p.id, threadId: p.threadId, english: p.english, pages: p.pages.length, reads: rs.map(r => ({ model: r.model, verdict: r.verdict, cls: r.cls, secs: r.secs, errors: r.errors.length, additions: r.additions.length })), quoteCheck: checks, ranking });
  }
  const summary = {
    generated: new Date().toISOString(), packets: all.length, english: all.filter(p => p.english).length,
    arms: Object.fromEntries(Object.entries(arms).map(([k, a]) => [k, { ...a, secs: undefined, chars: undefined, answersQuestion: undefined, secsMedian: median(a.secs), secsMax: a.secs.length ? Math.max(...a.secs) : null, charsMedian: median(a.chars), answersQuestionMean: a.answersQuestion.length ? +(a.answersQuestion.reduce((s, x) => s + x, 0) / a.answersQuestion.length).toFixed(2) : null }])),
    control, rows,
  };
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
  console.log(JSON.stringify({ ...summary, rows: undefined }, null, 1));
}

const steps: Record<string, () => void | Promise<void>> = { sample, read, judge, score };
if (!steps[step]) throw new Error('usage: run.ts sample|read|judge|score [--out=DIR] …');
Promise.resolve(steps[step]()).then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
