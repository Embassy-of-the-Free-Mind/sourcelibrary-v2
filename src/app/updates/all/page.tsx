import type { Metadata } from 'next';
import UpdatesView from '../UpdatesView';

const TITLE = 'All Updates | Source Library';
const DESCRIPTION =
  'Every change to Source Library that a reader would notice: new pages and tools, improvements and fixes, by day.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/updates/all' },
  openGraph: { title: TITLE, description: DESCRIPTION, url: 'https://sourcelibrary.org/updates/all', type: 'website' },
};

// Prerendered at build, like /updates (see the note there).

export default function AllUpdatesPage() {
  return <UpdatesView view="all" />;
}
