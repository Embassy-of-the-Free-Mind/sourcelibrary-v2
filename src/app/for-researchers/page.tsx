import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import AcademicAccessForm from '@/components/researchers/AcademicAccessForm';
import type { Metadata } from 'next';
import { BOOK_CORPUS_STATS } from '@/lib/public-stats';

export const metadata: Metadata = {
  title: 'For Researchers | Source Library',
  description: `Source Library provides free access to ${BOOK_CORPUS_STATS.books} historical texts with English translations and OCR transcriptions. Apply for API access, bulk data, and corpus downloads.`,
  alternates: {
    canonical: '/for-researchers',
  },
};

export default function ForResearchersPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader
          title="For Researchers"
          subtitle="Source Library is a free, open-access digital library of historical texts with English translations. We make primary sources readable to scholars who don't read the original languages, and machine-readable to those building on them."
          image="https://images.sourcelibrary.org/pages/695591547bd6d2cd1d618a62/0154.jpg"
          imageAlt="Historical manuscript page"
        />
      }
      bg="bg-cream"
    >
      <div className="prose-content max-w-none">

        {/* Application form */}
        <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6" id="apply">
          Apply for Research Access
        </h2>

        <p className="text-secondary mb-8">
          The library is free and open to everyone. If you need API access, bulk data exports,
          or want to discuss a research collaboration, tell us about your work. We respond within
          a few days.
        </p>

        <div className="bg-white rounded-xl border border-border-light p-6 md:p-8 mb-16">
          <AcademicAccessForm />
        </div>

        {/* What's in the collection */}
        <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">
          The Collection
        </h2>

        <p className="text-xl text-secondary leading-relaxed mb-8">
          Source Library holds {BOOK_CORPUS_STATS.books} digitized books spanning the 15th&ndash;19th centuries,
          drawn from 50+ institutional partners including Internet Archive, Gallica,
          the Bavarian State Library, the Embassy of the Free Mind, and others.
          Subjects range from alchemy, natural philosophy, and theology to
          early science, medicine, law, and world literature.
        </p>

        <div className="grid md:grid-cols-3 gap-4 mb-16">
          <StatCard number={BOOK_CORPUS_STATS.books} label="Digitized books" />
          <StatCard number="30+" label="Languages" />
          <StatCard number="4M+" label="Pages translated" />
        </div>

        {/* What researchers get */}
        <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">
          What We Offer Researchers
        </h2>

        <div className="grid md:grid-cols-2 gap-6 mb-16">
          <OfferCard
            title="Parallel Texts"
            description="Every page is available as the original scan, an OCR transcription in the source language, and an English translation. Switch between views freely. The original is never hidden."
          />
          <OfferCard
            title="Full-Text Search"
            description="Semantic search across the entire corpus in English, with results linked to specific pages. Search translations, then verify against the original text."
          />
          <OfferCard
            title="Citable Editions"
            description="Published editions receive DOIs via Zenodo with auto-generated Chicago, MLA, and BibTeX citations. Stable URLs for every page."
          />
          <OfferCard
            title="API & MCP Access"
            description="Programmatic access to book metadata, OCR text, translations, and images. An MCP server lets AI assistants query the library directly."
          />
          <OfferCard
            title="Bulk Data"
            description="Request corpus exports for computational analysis: full OCR and translation text, metadata, and image annotations in structured formats."
          />
          <OfferCard
            title="Transparent Methodology"
            description="Every translation records the model, prompt version, and date. Quality signals include semantic alignment scores and inline OCR warnings. Nothing is a black box."
          />
        </div>

        {/* How to cite */}
        <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">
          How to Cite
        </h2>

        <p className="text-secondary mb-6">
          Open Cite on any book or page and copy the form you need: Chicago note, Chicago
          bibliography, MLA, APA or BibTeX. The note looks like this:
        </p>

        <div className="bg-white rounded-xl border border-border-light p-6 mb-4">
          <p className="text-sm text-muted mb-3">General citation format</p>
          <p className="font-mono text-sm text-primary leading-relaxed">
            [Author], <em>[Title]</em>, trans. Source Library (Source Library, [year of the
            translation]), [page], from the edition [Place]: [Printer], [year of the original].
            Copy: [holding library]. Accessed [date], [link].
          </p>
        </div>

        <div className="bg-white rounded-xl border border-border-light p-6 mb-4">
          <p className="text-sm text-muted mb-3">Example</p>
          <p className="font-mono text-sm text-primary leading-relaxed">
            Valentin Weigel, <em>Know Thyself: Astrology Theologized</em>, trans. Source Library
            (Source Library, 2026), 18 [scan 30], from the edition Neustadt an der Weinstrasse:
            Johan Knuber, 1618. Quarto. Copy: Bibliotheca Philosophica Hermetica, Amsterdam. Accessed December 11, 2026,
            https://sourcelibrary.org/q/BYRPwCZK5DqtCATZ2H0.
          </p>
        </div>

        <p className="text-secondary text-[15px] leading-relaxed mb-16">
          For DOI-backed editions, use the generated citation on the book page. It includes
          a persistent identifier suitable for reference lists. We encourage researchers to
          verify passages against the original text, which is always available alongside the translation.
        </p>

        {/* Transparency */}
        <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">
          Our Translations: What You Should Know
        </h2>

        <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 mb-16">
          <div className="space-y-4 text-stone-800 text-[15px] leading-relaxed">
            <p>
              <strong>How they are made.</strong> They are produced by language models
              reading directly from page scans. They have not been reviewed by human translators
              on a per-book basis. They are designed to make texts <em>accessible</em>, not to replace
              critical editions.
            </p>
            <p>
              <strong>Quality varies by source material.</strong> Well-printed Latin and German texts
              translate reliably. Damaged manuscripts, unusual scripts, and highly technical
              alchemical vocabulary are more challenging. OCR warnings appear inline when the
              model encounters difficulty.
            </p>
            <p>
              <strong>The original is always present.</strong> Every page preserves the source-language
              transcription alongside the translation. Switch to the &ldquo;Original&rdquo; tab to read
              the OCR text, or view the scan directly.
            </p>
            <p>
              For a detailed assessment of translation quality with benchmark comparisons,
              see <Link href="/about/research" className="text-accent-rust hover:underline">How Our Translations Work</Link>.
            </p>
          </div>
        </div>

        {/* Use cases */}
        <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">
          Research Use Cases
        </h2>

        <div className="grid md:grid-cols-2 gap-6 mb-16">
          <OfferCard
            title="History of Science & Ideas"
            description="Trace concepts across centuries of natural philosophy, alchemy, and early science. Full-text search across translations lets you find thematic connections across works that were previously locked behind Latin, German, or Arabic."
          />
          <OfferCard
            title="Digital Humanities"
            description="Build corpora for computational text analysis, topic modeling, or network analysis of intellectual communities. Export structured text with metadata via the API."
          />
          <OfferCard
            title="Religious & Theological Studies"
            description="Access Hermetic, Kabbalistic, Rosicrucian, and theological texts in parallel with their originals. Many are first-ever English translations."
          />
          <OfferCard
            title="Book History & Bibliography"
            description="Explore printing history with scans linked to institutional catalogs. Each book tracks its source library, digitizer, and publication metadata."
          />
        </div>

        {/* Related */}
        <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">Related</h2>

        <div className="grid md:grid-cols-2 gap-4 mb-8">
          <RelatedCard href="/about/research" title="How Our Translations Work" desc="Pipeline details, models, quality signals, and benchmark studies." />
          <RelatedCard href="/connect" title="Connect to Claude or ChatGPT" desc="Search, read and cite the library from inside your AI assistant. One URL, with a video walkthrough." />
          <RelatedCard href="/developers" title="API & MCP Server" desc="Technical documentation for programmatic access." />
          <RelatedCard href="/about/sources" title="Source Libraries" desc="The 50+ institutional partners we draw from." />
          <RelatedCard href="/explore" title="Explore the Collection" desc="Browse by subject, period, language, or collection." />
        </div>
      </div>
    </ContentPageLayout>
  );
}

/* ── Subcomponents ── */

function StatCard({ number, label }: { number: string; label: string }) {
  return (
    <div className="bg-white rounded-xl border border-border-light p-5 text-center">
      <div className="text-2xl font-semibold text-primary mb-1">{number}</div>
      <div className="text-sm text-secondary">{label}</div>
    </div>
  );
}

function OfferCard({ title, description }: { title: string; description: string }) {
  return (
    <div className="bg-white rounded-xl border border-border-light p-5">
      <h3 className="font-semibold text-primary mb-2">{title}</h3>
      <p className="text-secondary text-[15px] leading-relaxed">{description}</p>
    </div>
  );
}

function RelatedCard({ href, title, desc }: { href: string; title: string; desc: string }) {
  return (
    <Link href={href} className="block bg-white rounded-xl p-5 border border-border-light hover:border-accent-rust/30 transition-colors">
      <div className="font-semibold text-primary">{title}</div>
      <div className="text-sm text-muted mt-1">{desc}</div>
    </Link>
  );
}
