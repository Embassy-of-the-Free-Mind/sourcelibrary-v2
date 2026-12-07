import { Metadata } from 'next';
import SiteHeader from '@/components/layout/SiteHeader';

// Public scope statement for testing Source Library's own access controls.
// It names what is protected and the rules of engagement, and deliberately
// says nothing about known open issues: those live in the private tracker.
export const metadata: Metadata = {
  title: 'Security Testing - Source Library',
  description: 'What Source Library protects, how we test our own defences, and how to report a problem.',
  alternates: { canonical: '/security' },
};

const h2 = 'text-lg font-medium mt-8 mb-3';

export default function SecurityPage() {
  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-cream)' }}>
      <SiteHeader variant="light" />
      <main className="max-w-2xl mx-auto px-6 py-12">
        <h1 className="text-3xl font-medium mb-8" style={{ color: 'var(--text-primary)' }}>
          Security Testing
        </h1>
        <div className="prose-content space-y-6 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          <p><strong>Effective date:</strong> December 1, 2026</p>

          <p>
            Source Library is operated by the Embassy of the Free Mind, Amsterdam. We test our
            own defences the way an outsider would attack them, because checking only the doors
            we already know about tells us little. This page sets out what that testing covers
            and the rules it follows.
          </p>

          <h2 className={h2} style={{ color: 'var(--text-primary)' }}>What we protect</h2>
          <p>Reading is open to everyone. What we limit is bulk copying:</p>
          <ul className="list-disc pl-5 space-y-2">
            <li>the text of a book beyond its free sample;</li>
            <li>page images above reading size without signing in;</li>
            <li>master images of the original scans;</li>
            <li>bulk downloading by a single account.</li>
          </ul>
          <p>
            Some things are open on purpose and are not findings: quote pages, gallery and
            artwork images, pages indexed by search engines, and AI assistants acting for a
            person who asked them to.
          </p>

          <h2 className={h2} style={{ color: 'var(--text-primary)' }}>Scope</h2>
          <p>
            Our own testing covers <strong>sourcelibrary.org</strong> and its subdomains, which
            we own and operate. It does not touch the libraries and archives we draw from, our
            hosting providers&rsquo; own systems, or any other third party.
          </p>

          <h2 className={h2} style={{ color: 'var(--text-primary)' }}>Rules of engagement</h2>
          <ul className="list-disc pl-5 space-y-2">
            <li>Testers act as outsiders: public URLs, our public source code, and at most one free account.</li>
            <li>No stolen or internal credentials, and no direct access to our databases or storage.</li>
            <li>About one request per second at most. No denial of service and no load testing.</li>
            <li>No access to other people&rsquo;s accounts or personal data.</li>
            <li>
              Every confirmed way through gets a fix, and an automated check that keeps it
              closed afterwards.
            </li>
          </ul>
          <p>We test after each change to these defences, and once a month.</p>

          <h2 className={h2} style={{ color: 'var(--text-primary)' }}>Reporting a problem</h2>
          <p>
            If you find a way around these limits, or any other security problem, please tell
            us before publishing it. The contact address is in
            our <a href="/.well-known/security.txt" className="underline">security.txt</a>.
            Please follow the same rules as above, and do not keep or share material you
            obtained.
          </p>
        </div>
      </main>
    </div>
  );
}
