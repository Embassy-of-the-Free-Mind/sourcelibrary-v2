import { Metadata } from 'next';
import SiteHeader from '@/components/layout/SiteHeader';

export const metadata: Metadata = {
  title: 'Privacy Policy - Source Library',
  description: 'Privacy policy for Source Library.',
  alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-cream)' }}>
      <SiteHeader variant="light" />
      <main className="max-w-2xl mx-auto px-6 py-12">
        <h1 className="text-3xl font-medium mb-8" style={{ color: 'var(--text-primary)' }}>
          Privacy Policy
        </h1>
        <div className="prose-content space-y-6 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          <p><strong>Effective date:</strong> December 13, 2026 (replaces the November 24, 2026 version)</p>

          <p>
            Source Library is operated by the Embassy of the Free Mind, Amsterdam.
            We are committed to protecting your privacy, and to describing what we
            actually do. This page is checked against our codebase, not aspirations.
          </p>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>Cookies and tracking</h2>
          <p>
            Source Library uses <strong>no third-party trackers</strong>. No page loads
            an analytics or advertising script from another company, we set no analytics
            or advertising cookies, and we do not record sessions. That is why the site
            does not show a cookie question.
          </p>
          <p>
            One exception is worth naming. Our podcast read-along article embeds a
            YouTube player, so opening that page connects your browser to YouTube,
            which is run by Google and may set its own cookies.
          </p>
          <p>
            We count visits ourselves, on our own servers. The count uses no cookie and
            nothing stored in your browser. What we record is listed under &ldquo;What we
            collect&rdquo; below.
          </p>
          <p>
            The cookies and browser storage we do use are for features of the site:
            they keep you signed in and remember choices you make, such as your language,
            your reading settings, your likes and favorites, and a notice you have closed.
            One more item is a random ID behind the line that says how many people are
            reading right now. It is not linked to your account or to the visit counts,
            and our servers drop it a few minutes after you leave.
          </p>
          <p>
            If you read on a computer for a couple of minutes, we also set a reader pass:
            a signed cookie that lets you skip the &ldquo;security verification&rdquo; check
            on book pages for 90 days. It carries a random ID and your network provider&rsquo;s
            number, not your address or account. To spot copied passes used by scrapers, we
            record each book page opened with a pass: the pass ID, the network, country and
            book, kept for three months. Delete the cookie and the link is gone.
          </p>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>What we collect</h2>
          <ul className="list-disc pl-5 space-y-2">
            <li><strong>Account information:</strong> Email address (required for registration). Name and profile image if you sign in with Google.</li>
            <li><strong>First-party analytics</strong> (always active, on our own servers): Pages visited, country (from IP), referrer domain, user agent, the first language your browser asks for, and whether the window is phone, tablet or desktop width. We use your IP address to count visits and to filter out automated traffic; it is anonymized (last octet removed) before storage. To follow one visit without a cookie we also store a visit code for the day. It is made from your IP address and browser with a random key that we delete at the end of each day, so it cannot be turned back into an address and it cannot link one day&rsquo;s visit to another.</li>
            <li><strong>Page measurements:</strong> How fast a page loaded, how much it shifted while loading, how far down it was scrolled, and clicks on a few buttons such as &ldquo;Read this book.&rdquo; The loading and scrolling measurements are stored with the kind of page, the kind of device (phone, tablet or desktop) and the country, and with no IP address and no user agent. We also record how long a page was open on screen, stored with the page, the kind of device and the day&rsquo;s visit code, again with no IP address and no user agent.</li>
            <li><strong>Reading activity:</strong> Which books and pages you view. Used to personalize your experience; you can clear your reading history from your account.</li>
            <li><strong>Search queries:</strong> What you search for, with a truncated one-way hash of your IP and, if you are signed in, your account ID. Used to improve search.</li>
            <li><strong>Feedback and volunteering:</strong> If you use the feedback form, we store your message, the page it was sent from, your user agent, a truncated hash of your IP, and (only if you provide them) your name and email.</li>
            <li><strong>Letters to members:</strong> When we email you a letter, we store with your account whether it arrived, whether it was opened and whether a link in it was clicked. We use this to see which letters are worth sending and to stop writing to addresses that do not work. Every letter has an unsubscribe link.</li>
            <li><strong>Pledges:</strong> If you make a pledge, we store the amount, your name, your email, your note if you leave one, your country and a truncated hash of your IP. We use them only to write to you about the pledge, and we publish your name only if you tick the box that allows it.</li>
            <li><strong>AI chat and &ldquo;ask&rdquo; features:</strong> The messages you type are processed to generate a response (see AI processing below); conversation threads in the Embassy chat are stored.</li>
            <li><strong>Anonymous visitor ID:</strong> A random ID stored in your browser identifies your likes and favorites while you are not signed in. It is sent with those actions, and if you later sign in it is used once to attach your existing favorites to your account.</li>
            <li><strong>Developer / dataset API:</strong> Requests made with an API key are logged (key, endpoint, records returned, anonymized IP) for rate limiting and EU AI Act compliance.</li>
          </ul>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>What we don&rsquo;t do</h2>
          <ul className="list-disc pl-5 space-y-2">
            <li>We do not sell your data to third parties.</li>
            <li>We do not use your data for advertising.</li>
            <li>We do not send data about your visit to Google Analytics or any other analytics company.</li>
            <li>We do not store full IP addresses. Analytics store an anonymized form (last octet removed); feedback and usage logs store a truncated one-way hash.</li>
            <li>We do not send your identity (name, email, account) to AI model providers.</li>
          </ul>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>AI processing</h2>
          <p>
            Text you type into AI features (search expansion, book chat, page
            &ldquo;ask,&rdquo; and the Embassy chat) is sent to Google&rsquo;s Gemini API together
            with the relevant book text to generate the response. Under Google&rsquo;s
            paid API terms this data is not used to train their models. Avoid
            putting personal information in these boxes; the text you type is the
            only thing about you these requests carry.
          </p>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>How we use your data</h2>
          <ul className="list-disc pl-5 space-y-2">
            <li>To provide and improve the Service.</li>
            <li>To send important updates about your account or the Service (rare; we don&rsquo;t spam).</li>
            <li>To generate aggregate statistics about library usage.</li>
            <li>To prevent abuse of our public forms and APIs.</li>
          </ul>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>Third-party services</h2>
          <p>These are part of serving the site. None of them is an analytics or advertising service.</p>
          <ul className="list-disc pl-5 space-y-2">
            <li><strong>Cloudflare:</strong> Content delivery and security in front of the whole site. Cloudflare processes your IP address to serve requests and block abuse; we do not store it. <a href="https://www.cloudflare.com/privacypolicy/" className="underline" target="_blank" rel="noopener noreferrer">Cloudflare&rsquo;s privacy policy</a>.</li>
            <li><strong>Vercel:</strong> Hosting provider. <a href="https://vercel.com/legal/privacy-policy" className="underline" target="_blank" rel="noopener noreferrer">Vercel&rsquo;s privacy policy</a>.</li>
            <li><strong>Google OAuth:</strong> If you sign in with Google, we receive your name, email, and profile image. We do not access any other Google data.</li>
            <li><strong>Google Gemini:</strong> AI processing of text you submit to AI features (see above).</li>
            <li><strong>Resend:</strong> Delivers our emails; processes recipient addresses on our behalf. <a href="https://resend.com/legal/privacy-policy" className="underline" target="_blank" rel="noopener noreferrer">Resend&rsquo;s privacy policy</a>.</li>
            <li><strong>MongoDB Atlas:</strong> Database hosting. Data stored in the EU (Frankfurt).</li>
            <li><strong>Supabase and Cloudflare R2:</strong> Store library content (texts, translations, search indexes, page images), not personal data.</li>
          </ul>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>Data retention</h2>
          <ul className="list-disc pl-5 space-y-2">
            <li>Analytics, page measurements and usage logs (already anonymized or hashed as described above): retained until periodically reviewed and pruned by a person. We deliberately do not run automated deletion jobs against our archives.</li>
            <li>Performance metrics: automatically deleted after 30 days.</li>
            <li>Feedback: retained until addressed, then periodically pruned.</li>
            <li>Pledges: retained while we are in touch with you about the pledge; write to us and we will delete yours.</li>
            <li>Account data: retained as long as your account is active.</li>
          </ul>
          <p>
            You can request deletion of your account and associated data at any time
            by contacting us.
          </p>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>Your rights</h2>
          <p>
            Under GDPR and similar regulations, you have the right to access, correct, or
            delete your personal data. Contact us to exercise these rights.
          </p>

          <h2 className="text-lg font-medium mt-8 mb-3" style={{ color: 'var(--text-primary)' }}>Contact</h2>
          <p>
            Privacy questions? Contact us at{' '}
            <a href="mailto:team@sourcelibrary.org" className="underline">team@sourcelibrary.org</a>.
          </p>
        </div>
      </main>
    </div>
  );
}
