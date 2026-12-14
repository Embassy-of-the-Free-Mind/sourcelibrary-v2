import { Metadata } from 'next';
import Link from 'next/link';
import SiteHeader from '@/components/layout/SiteHeader';
import ThanksArrival from '@/components/donate/ThanksArrival';
import { thanksChannel } from '@/lib/give-routes';

/**
 * Where a donor lands after paying (#658). Payment happens on the Embassy's Stripe page or
 * the Netherland-America Foundation's form; each is asked to send the donor back here with
 * its own address: /give/thanks?via=embassy and /give/thanks?via=naf.
 *
 * It says thank you and counts the arrival. It must not say how much was given, or that a
 * payment went through: we cannot see either, and anyone can open this address.
 */

export const metadata: Metadata = {
  title: 'Thank you | Source Library',
  robots: { index: false, follow: false },
};

const link = 'text-accent-rust hover:text-accent-gold-dark underline underline-offset-2';

const RECEIPT = {
  naf_donorperfect: 'Your receipt comes from the Netherland-America Foundation, the US charity that receives your gift for Source Library.',
  efm_stripe: 'Your receipt comes by email from Stripe, for Stichting Het Wereldhart, the Dutch foundation that receives your gift for Source Library.',
  unknown: 'Your receipt comes from the foundation that received your gift.',
};

export default async function GiveThanksPage({
  searchParams,
}: {
  searchParams: Promise<{ via?: string | string[] }>;
}) {
  const channel = thanksChannel((await searchParams).via);

  return (
    <div className="min-h-screen bg-[#f6f3ee] flex flex-col">
      <SiteHeader variant="light" />
      <ThanksArrival channel={channel} />
      <main className="flex-1 px-6 py-12 md:py-20">
        <div className="max-w-xl mx-auto">
          <h1 className="text-3xl md:text-4xl font-serif text-stone-900 mb-5 leading-tight">Thank you</h1>
          <p className="text-lg text-stone-700 leading-relaxed mb-4">
            Your gift helps put old books into English, where anyone can read them for free. We budget
            about $5 a book, so $25 covers five.
          </p>
          <p className="text-stone-700 leading-relaxed mb-8">{RECEIPT[channel ?? 'unknown']}</p>
          <p className="text-stone-700 leading-relaxed mb-8">
            If something went wrong, or you would like to tell us which books you care about, write to{' '}
            <a href="mailto:derek@sourcelibrary.org?subject=My%20gift%20to%20Source%20Library" className={link}>
              derek@sourcelibrary.org
            </a>
            .
          </p>
          <Link
            href="/collections"
            className="inline-block bg-accent-rust hover:bg-accent-gold-dark text-white font-semibold px-6 py-3 rounded-xl transition-colors"
          >
            Find something to read
          </Link>
        </div>
      </main>
    </div>
  );
}
