import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import ApiKeyRequestForm from '@/components/developers/ApiKeyRequestForm';
import { API_LIMITS } from '@/lib/api-limits';
import toolManifest from '../../../scripts/audit/mcp-directory-contract.tools.json';
import { BOOK_CORPUS_STATS, IMAGE_CORPUS_STATS } from '@/lib/public-stats';

// One row per MCP tool, in the order the table shows them. The blurbs are
// human one-liners — the agent-facing descriptions live in
// src/app/api/mcp/route.ts and are much longer.
const MCP_TOOLS: Array<{ name: string; blurb: string }> = [
  { name: 'search_library', blurb: 'Find books on a topic: full-text search across the catalog' },
  { name: 'search_translations', blurb: 'Find quotable passages by keyword across the whole library' },
  { name: 'search_concept', blurb: 'Semantic passage search that matches paraphrases and adjacent ideas, not just keywords' },
  { name: 'search_within_book', blurb: 'Search inside a specific book’s pages' },
  { name: 'list_books', blurb: 'Browse with filters: language, year, category, translation status' },
  { name: 'list_editions', blurb: 'Every edition of a work the library holds, across languages and centuries' },
  { name: 'get_book', blurb: 'Book metadata: summary, chapters, edition info, DOI' },
  { name: 'get_book_text', blurb: 'Read 50+ pages in one call: OCR, translation, or both' },
  { name: 'get_quote', blurb: 'Exact text of a single page with a stable citation URL' },
  { name: 'get_quotes', blurb: 'Verbatim text + citation links for up to 25 pages in one call' },
  { name: 'get_locus', blurb: 'Resolve canonical references, Bekker (Aristotle) and Stephanus (Plato), to the leaves that carry them' },
  { name: 'search_images', blurb: 'Search historical illustrations and artworks by subject, symbol, figure, type' },
  { name: 'submit_feedback', blurb: 'Send bug reports and requests to the team' },
  { name: 'share_findings', blurb: 'Contribute a cited research dossier back to the library (human-reviewed)' },
  { name: 'propose_collection', blurb: 'Propose a themed grouping of books (human-reviewed)' },
];

// Build-time tripwire: the manifest is CI-audited against the live server
// (scripts/audit/mcp-directory-contract.mjs), so if this table and the manifest
// disagree, the page is documenting tools that don't exist — fail the build
// instead of publishing the drift. This page said "9 research tools" for months
// while the server had 15.
{
  const manifestNames = new Set(toolManifest.tools.map((t) => t.name));
  const tableNames = new Set(MCP_TOOLS.map((t) => t.name));
  const missing = [...manifestNames].filter((n) => !tableNames.has(n));
  const extra = [...tableNames].filter((n) => !manifestNames.has(n));
  if (missing.length || extra.length) {
    throw new Error(`developers page tool table out of sync with MCP manifest — missing: [${missing}], extra: [${extra}]`);
  }
}

export const metadata: Metadata = {
  title: 'Developers - Source Library',
  description: `Open API over ${BOOK_CORPUS_STATS.readableInEnglish} rare pre-modern texts translated to English: theology, philosophy, history, science, mysticism, literature. No auth required; call /api/mcp from curl, the browser, or any MCP client. ${MCP_TOOLS.length} research tools, REST endpoints, CLI.`,
  alternates: {
    canonical: '/developers',
  },
};

export default function DevelopersPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader
          title="For Developers & AI"
          subtitle={`Open API over ${BOOK_CORPUS_STATS.readableInEnglish} rare pre-modern texts translated to English. No auth needed to start. Sign in for a free key to lift rate limits and help us see what you're building.`}
        />
      }
    >
      {/* Easiest path — just ask Claude */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-2">The easiest path: just ask Claude</h2>
        <p className="text-secondary mb-6 max-w-2xl">
          You don&apos;t need to install anything to use this collection with an AI. Open Claude (or any
          assistant with web access) and ask it to look something up on sourcelibrary.org. It will
          search, read pages, and quote with citation links. No SDK, no key, no setup.
        </p>

        <div className="bg-white rounded-xl border border-border-light p-5 space-y-3">
          <p className="text-stone-700 text-sm italic border-l-2 border-accent-rust/30 pl-4">
            &ldquo;Use sourcelibrary.org to find what Paracelsus says about the spagyric process. Quote a few passages with citation URLs.&rdquo;
          </p>
          <p className="text-stone-700 text-sm italic border-l-2 border-accent-rust/30 pl-4">
            &ldquo;Search sourcelibrary.org for early modern texts on the harmony of the spheres and give me three with page links.&rdquo;
          </p>
          <p className="text-stone-700 text-sm italic border-l-2 border-accent-rust/30 pl-4">
            &ldquo;On sourcelibrary.org, read the first 20 pages of Fludd&apos;s Utriusque Cosmi Historia and summarize the cosmological model.&rdquo;
          </p>
        </div>

        <p className="text-muted text-sm mt-4 max-w-2xl">
          For richer, structured access (semantic search, 50-page bulk reads, image search,
          DOI-backed citations), install the MCP server below or call the API directly.
        </p>
      </section>

      {/* 30-second start */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-2">30-second start (API)</h2>
        <p className="text-secondary mb-6 max-w-2xl">
          One endpoint, no key required to begin. It speaks JSON-RPC over HTTP, so anything that can POST JSON can talk to it.
        </p>

        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-100 px-4 py-2 border-b border-border-light">
              <span className="text-sm font-medium text-stone-700">curl</span>
            </div>
            <pre className="p-4 text-sm overflow-x-auto bg-stone-900 text-stone-100">
{`curl -X POST https://sourcelibrary.org/api/mcp \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0", "id": 1,
    "method": "tools/call",
    "params": {
      "name": "search_concept",
      "arguments": { "query": "prima materia", "limit": 5 }
    }
  }'`}
            </pre>
          </div>

          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-100 px-4 py-2 border-b border-border-light">
              <span className="text-sm font-medium text-stone-700">Browser (fetch)</span>
            </div>
            <pre className="p-4 text-sm overflow-x-auto bg-stone-900 text-stone-100">
{`fetch('https://sourcelibrary.org/api/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1,
    method: 'tools/call',
    params: {
      name: 'search_concept',
      arguments: { query: 'prima materia', limit: 5 }
    }
  })
}).then(r => r.json()).then(console.log)`}
            </pre>
          </div>
        </div>

        <p className="text-muted text-sm mt-4 max-w-2xl">
          CORS is open (<code className="text-accent-rust">Access-Control-Allow-Origin: *</code>), so you can paste the snippet above into any browser console and it works.
        </p>
      </section>

      {/* Free API key — soft CTA */}
      <section className="mb-16">
        <div id="get-key" className="bg-white rounded-xl border border-border-light p-6 md:p-8 scroll-mt-24">
          <h2 className="text-lg font-semibold text-primary mb-2">Building something? Grab a free key.</h2>
          <p className="text-secondary mb-6">
            The endpoints work without one. Keys lift rate limits, give your traffic attribution, and help us learn what
            people are building so we can keep this open and free. Takes a minute. Bulk page-image downloads need one:
            send it as <code className="text-sm">Authorization: Bearer sl_data_…</code> on <code className="text-sm">/api/image</code> requests
            (anonymous scripts are capped per day and paid tiers are uncapped; see the rate card on the licensing page).
          </p>
          <ApiKeyRequestForm />
        </div>
      </section>

      {/* Published limits — rendered from src/lib/api-limits.ts, the single
          source of truth the enforcement code also reads (#4366). */}
      <section className="mb-16">
        <div className="bg-white rounded-xl border border-border-light p-6 md:p-8">
          <h2 className="text-lg font-semibold text-primary mb-3">Rate limits &amp; daily budgets</h2>
          <p className="text-secondary text-sm mb-4">
            Budgets are rolling 24-hour windows across the text and quote tools; images have their own
            equal pool. Identity is always an upgrade: a free key out-ranks staying anonymous.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="text-secondary border-b border-border-light">
                  <th className="py-2 pr-4 font-medium">Caller</th>
                  <th className="py-2 pr-4 font-medium">Pages / day</th>
                  <th className="py-2 pr-4 font-medium">Images / day</th>
                  <th className="py-2 font-medium">Requests</th>
                </tr>
              </thead>
              <tbody className="text-primary">
                <tr className="border-b border-border-light">
                  <td className="py-2 pr-4">Anonymous</td>
                  <td className="py-2 pr-4">{API_LIMITS.anon.pagesPerDay.toLocaleString()}</td>
                  <td className="py-2 pr-4">{API_LIMITS.anon.imagesPerDay.toLocaleString()}</td>
                  <td className="py-2">{API_LIMITS.anon.requestsPerHour}/hour</td>
                </tr>
                <tr className="border-b border-border-light">
                  <td className="py-2 pr-4">Assistant reading for a person (Claude, ChatGPT, Perplexity), per shared address</td>
                  <td className="py-2 pr-4">{API_LIMITS.assistantFetcher.pagesPerDay.toLocaleString()}</td>
                  <td className="py-2 pr-4">{API_LIMITS.anon.imagesPerDay.toLocaleString()}</td>
                  <td className="py-2">{API_LIMITS.assistantFetcher.requestsPerHour.toLocaleString()}/hour</td>
                </tr>
                <tr className="border-b border-border-light">
                  <td className="py-2 pr-4">Signed in (free)</td>
                  <td className="py-2 pr-4">{API_LIMITS.session.pagesPerDay.toLocaleString()}</td>
                  <td className="py-2 pr-4">{API_LIMITS.session.imagesPerDay.toLocaleString()}</td>
                  <td className="py-2">{API_LIMITS.session.requestsPerHour.toLocaleString()}/hour</td>
                </tr>
                <tr className="border-b border-border-light">
                  <td className="py-2 pr-4">Free API key</td>
                  <td className="py-2 pr-4">{API_LIMITS.explorerKey.pagesPerDay.toLocaleString()}</td>
                  <td className="py-2 pr-4">{API_LIMITS.explorerKey.imagesPerDay.toLocaleString()}</td>
                  <td className="py-2">{API_LIMITS.explorerKey.requestsPerMinute}/minute</td>
                </tr>
                <tr>
                  <td className="py-2 pr-4">Paid tiers</td>
                  <td className="py-2 pr-4">Uncapped</td>
                  <td className="py-2 pr-4">Uncapped</td>
                  <td className="py-2">60–1,000/minute by tier</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-secondary text-xs mt-3">
            Your own meter: <code>GET /api/dataset/v1/usage</code> with your key. Verified search crawlers
            and user-directed assistant fetches are never limited. Full-tier keys can request images without
            the visible provenance marks (<code>&amp;clean=1</code> on <code>/api/image</code>).
            Text served to a key carries an invisible provenance colophon that includes your key&apos;s
            reference. This is attribution, not tracking: it names the edition and the puller, decodes to a
            readable note, and strips with any Unicode normalization pass.
          </p>
        </div>
      </section>

      {/* Use case */}
      <section className="mb-16">
        <div className="bg-white rounded-xl border border-border-light p-6 md:p-8">
          <h2 className="text-lg font-semibold text-primary mb-3">What you can build</h2>
          <p className="text-secondary mb-4">
            A researcher studying Renaissance natural philosophy wants to trace how the concept of
            &ldquo;spiritus mundi&rdquo; evolves from Ficino through Agrippa to Fludd. With the MCP server
            connected to Claude, they search across all three authors&apos; translated works in a single
            conversation, pull exact passages with page citations, and compile a comparative analysis
            with DOI-backed references: work that would take days in a physical archive.
          </p>
          <p className="text-secondary">
            The same tools work for building research apps, enriching datasets with primary source
            references, or giving AI systems grounded access to pre-modern texts that aren&apos;t in
            their training data.
          </p>
        </div>
      </section>

      {/* MCP Server */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-2">MCP Server</h2>
        <p className="text-secondary mb-6 max-w-2xl">
          Gives Claude (and any MCP client) direct access to the full collection:
          search, read, quote, and browse {IMAGE_CORPUS_STATS.illustrations} illustrations. The endpoint is plain JSON-RPC
          over HTTP, so you can also call it from any HTTP client without an MCP library
          (see the snippets above). Pick whichever path fits.
        </p>

        <div className="bg-white border border-border-light rounded-xl p-5 mb-6 flex flex-col md:flex-row md:items-center gap-3">
          <p className="text-sm text-secondary flex-1">
            Not a developer? The <Link href="/connect" className="text-accent-rust hover:underline font-medium">step-by-step setup guide</Link> covers
            Claude, ChatGPT, Claude Code and Cursor, with a video.
          </p>
          <Link href="/connect" className="inline-block px-4 py-2 bg-accent-rust text-white rounded-full text-sm font-medium hover:opacity-90 transition-opacity whitespace-nowrap">
            Open the guide &rarr;
          </Link>
        </div>

        {/* Remote MCP URL */}
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 mb-8">
          <h3 className="text-sm font-semibold text-amber-900 mb-1">Remote MCP Server (Streamable HTTP)</h3>
          <p className="text-amber-800 text-sm mb-3">
            No install needed. Connect any MCP client directly.
          </p>
          <div className="bg-white border border-amber-200 rounded-lg px-4 py-2.5 font-mono text-sm text-primary select-all">
            https://sourcelibrary.org/api/mcp
          </div>
        </div>

        <div className="space-y-4 mb-8">
          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-100 px-4 py-2 border-b border-border-light flex items-center justify-between">
              <span className="text-sm font-medium text-stone-700">Claude.ai &amp; Claude Desktop (Connectors)</span>
              <span className="text-xs text-muted">No code; works in the chat you already use</span>
            </div>
            <div className="p-4">
              <ol className="list-decimal list-inside space-y-2 text-sm text-secondary">
                <li>
                  Open <span className="font-medium text-stone-700">claude.ai &rarr; Settings &rarr; Connectors</span>{' '}
                  (Claude Desktop uses the same Connectors settings).
                </li>
                <li>
                  Click <span className="font-medium text-stone-700">Add custom connector</span>.
                </li>
                <li>
                  Name it{' '}
                  <code className="text-accent-rust bg-stone-100 px-1.5 py-0.5 rounded">Source Library</code>{' '}
                  and keep this exact name: shared pages and artifacts that call the library look your connector up by it.
                </li>
                <li>
                  URL:{' '}
                  <code className="text-accent-rust bg-stone-100 px-1.5 py-0.5 rounded select-all">https://sourcelibrary.org/api/mcp</code>.
                  Leave the OAuth fields empty (no authentication), then save.
                </li>
                <li>
                  In any chat, open the tools menu, switch the connector on, and ask away. Try the prompts below.
                </li>
              </ol>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-100 px-4 py-2 border-b border-border-light flex items-center justify-between">
              <span className="text-sm font-medium text-stone-700">Claude Code (one command)</span>
              <span className="text-xs text-muted">
                Add <code className="text-stone-700">-H &quot;Authorization: Bearer YOUR_KEY&quot;</code> for higher limits
              </span>
            </div>
            <pre className="p-4 text-sm overflow-x-auto bg-stone-900 text-stone-100">
{`claude mcp add --transport http source-library https://sourcelibrary.org/api/mcp`}
            </pre>
          </div>

          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-100 px-4 py-2 border-b border-border-light flex items-center justify-between">
              <span className="text-sm font-medium text-stone-700">Other MCP clients (Cursor, Windsurf, custom)</span>
              <span className="text-xs text-muted">Any client that speaks Streamable HTTP</span>
            </div>
            <pre className="p-4 text-sm overflow-x-auto bg-stone-900 text-stone-100">
{`{
  "mcpServers": {
    "source-library": {
      "url": "https://sourcelibrary.org/api/mcp"
    }
  }
}`}
            </pre>
          </div>

          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-100 px-4 py-2 border-b border-border-light flex items-center justify-between">
              <span className="text-sm font-medium text-stone-700">Local via npm (stdio-only clients)</span>
              <span className="text-xs text-muted">Legacy; prefer the remote URL above</span>
            </div>
            <pre className="p-4 text-sm overflow-x-auto bg-stone-900 text-stone-100">
{`claude mcp add source-library -- npx -y @source-library/mcp-server`}
            </pre>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 mb-10">
          <a
            href="https://www.npmjs.com/package/@source-library/mcp-server"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-stone-900 text-white rounded-full hover:bg-stone-800 transition-colors text-sm"
          >
            npm package
          </a>
          <a
            href="https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/tree/main/mcp-server"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-white border border-stone-300 text-stone-700 rounded-full hover:bg-stone-50 transition-colors text-sm"
          >
            View source
          </a>
        </div>

        {/* Tools */}
        <h3 className="text-lg font-semibold text-primary mb-4">Tools</h3>
        <div className="overflow-x-auto mb-10">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-stone-100">
              {MCP_TOOLS.map((tool) => (
                <tr key={tool.name}>
                  <td className="py-2.5 pr-4 font-mono text-accent-rust whitespace-nowrap">{tool.name}</td>
                  <td className="py-2.5 text-secondary">{tool.blurb}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Try it */}
        <h3 className="text-lg font-semibold text-primary mb-4">Try asking Claude</h3>
        <div className="space-y-2 mb-8">
          <p className="text-stone-700 text-sm italic border-l-2 border-accent-rust/30 pl-4">
            &ldquo;Search for references to &lsquo;prima materia&rsquo; across the collection. Which authors discuss it, and how do their treatments differ?&rdquo;
          </p>
          <p className="text-stone-700 text-sm italic border-l-2 border-accent-rust/30 pl-4">
            &ldquo;Read the full translation of Fludd&apos;s History of Both Worlds, pages 1&ndash;50. Summarize the cosmological framework.&rdquo;
          </p>
          <p className="text-stone-700 text-sm italic border-l-2 border-accent-rust/30 pl-4">
            &ldquo;What does Copernicus say about the Sun&apos;s centrality in De Revolutionibus? Find the key passages with citation URLs.&rdquo;
          </p>
          <p className="text-stone-700 text-sm italic border-l-2 border-accent-rust/30 pl-4">
            &ldquo;Find all alchemical emblems depicting the ouroboros. What texts are they from?&rdquo;
          </p>
        </div>
      </section>

      {/* CLI */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-2">Command Line</h2>
        <p className="text-secondary mb-6 max-w-2xl">
          Same tools as the MCP server, but standalone with colored terminal output.
          Add <code className="text-accent-rust">--json</code> for scripts.
        </p>

        <div className="bg-white rounded-xl border border-border-light overflow-hidden mb-8">
          <pre className="p-4 text-sm overflow-x-auto bg-stone-900 text-stone-100">
{`# Install
npm install -g @source-library/mcp-server

# Search the collection
source-library search "Paracelsus" --language=German

# Search inside translations
source-library translations "harmony of the spheres"

# Read a book
source-library text history-of-both-worlds-macrocosm-fludd --from=1 --to=50

# Get exact text for quoting
source-library quote history-of-both-worlds-macrocosm-fludd 57

# Browse illustrations
source-library images --subject=alchemy --type=emblem

# JSON output for piping
source-library search "alchemy" --json | jq .results`}
          </pre>
        </div>
      </section>

      {/* REST API */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-2">REST API</h2>
        <p className="text-secondary mb-4 max-w-2xl">
          Direct HTTP access, no authentication. The MCP server and CLI use these same endpoints.
        </p>

        <div className="bg-stone-100 rounded-lg px-4 py-2 mb-6 inline-block">
          <code className="text-stone-700">Base URL: <span className="text-accent-rust">https://sourcelibrary.org/api</span></code>
          <span className="text-stone-500 text-sm ml-3">·</span>
          <a href="/api/openapi" className="text-accent-rust text-sm ml-3 hover:underline">OpenAPI spec (JSON)</a>
        </div>

        <div className="space-y-6">
          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-50 px-4 py-3 border-b border-border-light">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span>
                <code className="text-primary">/search</code>
              </div>
              <p className="text-secondary text-sm mt-1">Full-text search across books and page content</p>
            </div>
            <div className="p-4">
              <table className="w-full text-sm">
                <tbody>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">q</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">Search query (required)</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">language</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">Filter by language</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">year_from / year_to</td>
                    <td className="py-2 text-muted">number</td>
                    <td className="py-2 text-secondary">Publication year range</td>
                  </tr>
                  <tr>
                    <td className="py-2 font-mono text-accent-rust">sort</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">relevance, date_asc, date_desc, title</td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-4 bg-stone-900 rounded-lg p-3">
                <code className="text-stone-300 text-sm">GET /search?q=philosopher&apos;s stone&amp;language=Latin</code>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-50 px-4 py-3 border-b border-border-light">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span>
                <code className="text-primary">/books/:id/text</code>
              </div>
              <p className="text-secondary text-sm mt-1">Get full book text (OCR, translation, or both) in a single call</p>
            </div>
            <div className="p-4">
              <table className="w-full text-sm">
                <tbody>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">content</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">ocr, translation, or both (default)</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">from / to</td>
                    <td className="py-2 text-muted">number</td>
                    <td className="py-2 text-secondary">Page range (inclusive)</td>
                  </tr>
                  <tr>
                    <td className="py-2 font-mono text-accent-rust">format</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">json (structured) or plain (concatenated text)</td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-4 bg-stone-900 rounded-lg p-3">
                <code className="text-stone-300 text-sm">GET /books/history-of-both-worlds-macrocosm-fludd/text?content=translation&amp;from=1&amp;to=50</code>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-border-light overflow-hidden">
            <div className="bg-stone-50 px-4 py-3 border-b border-border-light">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span>
                <code className="text-primary">/books/library</code>
              </div>
              <p className="text-secondary text-sm mt-1">Browse and filter the catalogue. Every row carries id, slug, title, author, author_id, language, year, and translation progress.</p>
            </div>
            <div className="p-4">
              <table className="w-full text-sm">
                <tbody>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">author_id</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">Canonical author slug: exactly that person&apos;s books. Discover slugs via /catalog/author-search; the response echoes the canonicalized author.</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">year_from / year_to</td>
                    <td className="py-2 text-muted">number</td>
                    <td className="py-2 text-secondary">Edition-year range (numeric year only; books without a known year never match)</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">language / category / collection / library</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">Edition language, category, collection slug, contributing library</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">search</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">Free-text over titles and authors (relevance-ranked)</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">edition_key</td>
                    <td className="py-2 text-muted">string</td>
                    <td className="py-2 text-secondary">Other digitizations of one printing. Take the value from a result row; only full-quality keys match, so different printings of a title are never merged.</td>
                  </tr>
                  <tr className="border-b border-stone-100">
                    <td className="py-2 font-mono text-accent-rust">work_id / has_translation / first_translation / has_edition</td>
                    <td className="py-2 text-muted">mixed</td>
                    <td className="py-2 text-secondary">Editions of one work; only translated books; only first translations; only books readable in an ISO language (e.g. es)</td>
                  </tr>
                  <tr>
                    <td className="py-2 font-mono text-accent-rust">sort / limit / skip</td>
                    <td className="py-2 text-muted">mixed</td>
                    <td className="py-2 text-secondary">recent-translation (default), recent, title-asc, title-desc, date_asc, date_desc; pagination via limit (≤200) + skip, total in every response</td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-4 bg-stone-900 rounded-lg p-3">
                <code className="text-stone-300 text-sm">GET /books/library?author_id=jakob-bohme&amp;sort=date_asc</code>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <tbody className="divide-y divide-stone-100">
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/books/:id</td>
                  <td className="py-2.5 text-secondary">Book metadata, summary, DOI</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/catalog/author-search?q=</td>
                  <td className="py-2.5 text-secondary">Find canonical authors by name. Returns author_id slugs (for /books/library) plus VIAF/Wikidata anchors</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/vectors/:store</td>
                  <td className="py-2.5 text-secondary">Embedding vectors: books, gallery, clip (visual), artworks. For your own UMAP, clustering, or nearest-neighbour work.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/works</td>
                  <td className="py-2.5 text-secondary">Works held in many editions across centuries, with witness counts and year spans. Feed work_id back to /books/library.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/libraries</td>
                  <td className="py-2.5 text-secondary">Contributing institutions with book counts; resolves the library= filter values into named libraries</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/books/facets</td>
                  <td className="py-2.5 text-secondary">Topic vocabulary (tradition, domain, form, sphere, era, mode) and books by facet; ?counts=true for the vocabulary with counts</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/books/distributions</td>
                  <td className="py-2.5 text-secondary">Counts by language, category, collection, library, and decade, with the same filters as /books/library (no free-text search). Built for charts and timelines.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/gallery/collections</td>
                  <td className="py-2.5 text-secondary">List curated image collections (visual + thematic) with cover images and counts</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/gallery/collections/:slug</td>
                  <td className="py-2.5 text-secondary">One image collection with resolved items; imageCount always equals items delivered</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/books/:id/search</td>
                  <td className="py-2.5 text-secondary">Search within a book&apos;s pages</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/books/:id/quote</td>
                  <td className="py-2.5 text-secondary">Single-page text for verbatim quoting</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/verify?book_id=&amp;page=</td>
                  <td className="py-2.5 text-secondary">Flat alias of /books/:id/quote: verbatim page text + citation block, for web agents with URL allow-lists</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/gallery</td>
                  <td className="py-2.5 text-secondary">Search {IMAGE_CORPUS_STATS.illustrations} historical illustrations. Enumerating the corpus? Pass <code className="text-xs">maxPerBook=1000</code>; it defaults to 3 per book so no single volume dominates the browse.</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3"><span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-mono rounded">GET</span></td>
                  <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">/catalog/csv</td>
                  <td className="py-2.5 text-secondary">Download the full catalogue as CSV</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Entity layer */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-2">Entities: people, places and concepts</h2>
        <p className="text-secondary mb-6 max-w-2xl">
          Over a million named entities extracted from the AI-generated indexes of the books
          themselves, browsable at{' '}
          <a href="/explore" className="underline">/explore</a>, with the subset that carries
          coordinates plotted at <a href="/explore/map" className="underline">/explore/map</a>.
          A growing share is aligned to Wikidata, which brings QIDs, birth and death years,
          and coordinates with it.
        </p>

        <div className="bg-white rounded-xl border border-border-light p-6 max-w-2xl">
          <h3 className="text-base font-semibold text-primary mb-2">Two limits worth knowing before you build on it</h3>
          <ul className="text-secondary text-sm space-y-3">
            <li>
              <strong className="text-primary">Most entities are extracted, not identified.</strong>{' '}
              Alignment is by Wikipedia-URL match or exact name string. An unaligned entity means
              &ldquo;we found this name&rdquo;, not &ldquo;we know what this is&rdquo;.
            </li>
            <li>
              <strong className="text-primary">The source is the index, not the body.</strong>{' '}
              A place discussed in a book but missing from that book&apos;s index is invisible here.
            </li>
          </ul>
          <p className="text-secondary text-sm mt-4">
            Ancient toponyms are the known weak spot. The same place is written differently in
            every tradition that names it (Magan / Makkan / Majan / Ṣuḥār / 甕蠻 / Oman), and
            string matching cannot join those. Chasing a place across languages works better if
            you search co-occurring names: a lone toponym also collects homographs in unrelated
            languages, while a pair like <code>Dilmun Meluhha</code> returns near-pure signal.
          </p>
        </div>
      </section>

      {/* Bulk dataset access */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-2">Bulk dataset access</h2>
        <p className="text-secondary mb-6 max-w-2xl">
          Pulling OCR text, translations, or page-level data in bulk? That tier is keyed. Use the
          form above to request one, or email us with what you&apos;re building. Reviewed within 24 hours.
        </p>

        <div className="bg-white rounded-xl border border-border-light p-6 max-w-2xl">
          <h3 className="text-base font-semibold text-primary mb-2">Page images: every URL we return is ours</h3>
          <p className="text-secondary text-sm mb-3">
            Each page in an API response carries three image URLs, all on{' '}
            <code>images.sourcelibrary.org</code>:
          </p>
          <ul className="text-secondary text-sm space-y-2 mb-3">
            <li>
              <code className="text-accent-rust">image_full</code>: the full-resolution master.
              Use this for archival work. It <strong>equals or exceeds</strong> what the originating
              library serves: measured page-for-page, Göttingen is 3651×4652 on both sides, and our
              Morgan master is 8308×10576 against 2000×2546 at the source.
            </li>
            <li>
              <code className="text-accent-rust">image_display</code>: a ~2000px variant for viewers.
            </li>
            <li>
              <code className="text-accent-rust">image_thumb</code>: thumbnail.
            </li>
          </ul>
          <p className="text-secondary text-sm mb-3">
            We deliberately do <strong>not</strong> hand back the originating institution&apos;s own
            image URLs. Roughly three quarters of the corpus was digitized by other libraries
            (archive.org, the Bavarian State Library, the British Library, e-rara, Gallica, Harvard
            and around fifteen more), and passing their per-page endpoints to every API consumer
            would turn this API into a fan-out onto institutions that gave us access. You would get
            blocked there; so would we.
          </p>
          <p className="text-secondary text-sm">
            Provenance is not lost: the book carries an <code>attribution</code> object naming the
            institution and linking to the item on their site. Credit the library, don&apos;t hammer
            it. The rare page we hold no copy of is marked <code>image_unavailable</code> rather
            than filled in with someone else&apos;s URL.
          </p>
        </div>
      </section>

      {/* Citations */}
      <section className="mb-16">
        <h2 className="text-2xl font-semibold text-primary mb-4">Citation URLs</h2>
        <p className="text-secondary mb-6">
          Every page includes a citation URL linking directly to the source. Published editions have DOIs via Zenodo.
        </p>
        <div className="bg-white rounded-xl border border-border-light p-6 space-y-4">
          <div>
            <span className="text-sm font-medium text-muted">Page</span>
            <p className="font-mono text-stone-700 text-sm">https://sourcelibrary.org/book/history-of-both-worlds-macrocosm-fludd?page=57</p>
          </div>
          <div>
            <span className="text-sm font-medium text-muted">Book</span>
            <p className="font-mono text-stone-700 text-sm">https://sourcelibrary.org/book/history-of-both-worlds-macrocosm-fludd</p>
          </div>
          <div>
            <span className="text-sm font-medium text-muted">With DOI</span>
            <p className="font-mono text-stone-700 text-sm">Author, Title, trans. Source Library, version 1.0.0 (Source Library, Year), N, from the edition Place: Printer, Year. https://doi.org/10.5281/zenodo.xxxxx</p>
          </div>
        </div>
      </section>

      {/* LLMs.txt + Pipeline */}
      <section className="mb-16 space-y-4">
        <a
          href="/llms.txt"
          className="block bg-white rounded-xl border border-border-light p-6 hover:border-accent-rust/30 hover:shadow-sm transition-all"
        >
          <h3 className="text-lg font-semibold text-primary mb-1">/llms.txt</h3>
          <p className="text-secondary text-sm">
            Complete API documentation formatted for LLM consumption.
          </p>
        </a>

        <Link
          href="/developers/pipeline"
          className="block bg-white rounded-xl border border-border-light p-6 hover:border-accent-rust/30 hover:shadow-sm transition-all"
        >
          <h3 className="text-lg font-semibold text-primary mb-1">Pipeline Architecture</h3>
          <p className="text-secondary text-sm">
            How books flow through 10 processing stages: Lambda workers, SQS queues, Gemini AI,
            backpressure controls. Live counts, diagrams, cost breakdowns.
          </p>
        </Link>
      </section>

      {/* Links */}
      <section className="border-t border-border-light pt-8">
        <div className="flex flex-wrap gap-4">
          <Link
            href="/"
            className="px-5 py-2.5 bg-white border border-stone-300 text-stone-700 rounded-full hover:bg-stone-50 transition-colors"
          >
            Browse the Library
          </Link>
          <Link
            href="/articles/mcp-server"
            className="px-5 py-2.5 bg-white border border-stone-300 text-stone-700 rounded-full hover:bg-stone-50 transition-colors"
          >
            Read the announcement
          </Link>
          <a
            href="https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2"
            target="_blank"
            rel="noopener noreferrer"
            className="px-5 py-2.5 bg-white border border-stone-300 text-stone-700 rounded-full hover:bg-stone-50 transition-colors"
          >
            GitHub
          </a>
        </div>
      </section>
    </ContentPageLayout>
  );
}
