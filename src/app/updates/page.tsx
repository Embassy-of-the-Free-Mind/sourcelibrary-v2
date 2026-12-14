import type { Metadata } from 'next';
import UpdatesView from './UpdatesView';
import { loadSiteUpdates } from '@/lib/site-updates';

const TITLE = 'What’s New | Source Library';
const DESCRIPTION =
  'New pages, collections and tools on Source Library, and what we changed or fixed, with a link to each.';

// The share card is the newest highlight's picture, so a post of the log shows what is new rather than the site card.
const cover = loadSiteUpdates().find((e) => e.highlight && e.image);
const images = cover?.image ? [{ url: cover.image, width: 1200, height: 630, alt: cover.imageAlt }] : undefined;

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/updates' },
  openGraph: { title: TITLE, description: DESCRIPTION, url: 'https://sourcelibrary.org/updates', type: 'website', ...(images && { images }) },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION, ...(images && { images }) },
};

// No fetch and no request data, so Next prerenders this at build: once per release, from the files in
// src/content/updates/ (src/lib/site-updates.ts). Do not add `revalidate`: a regeneration at runtime would look
// for those files inside the function bundle, where they are not.

export default function UpdatesPage() {
  return <UpdatesView view="highlights" />;
}
