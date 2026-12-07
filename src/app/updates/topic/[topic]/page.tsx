import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import UpdatesView from '../../UpdatesView';
import { UPDATE_TOPICS, isUpdateTopic } from '@/lib/site-updates';

type Props = { params: Promise<{ topic: string }> };

// The four topics are known at build, so each page is prerendered like /updates (see the note there) and any
// other word is a real 404. No loading.tsx in this segment, for the same reason (rendering-and-seo.md).
export const dynamicParams = false;

export function generateStaticParams() {
  return UPDATE_TOPICS.map((t) => ({ topic: t.id }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { topic } = await params;
  const label = UPDATE_TOPICS.find((t) => t.id === topic)?.label;
  if (!label) return {};
  const title = `What’s New: ${label} | Source Library`;
  const description = `Changes to Source Library on one topic, ${label.toLowerCase()}: new pages and tools, improvements and fixes, by day.`;
  return {
    title,
    description,
    alternates: { canonical: `/updates/topic/${topic}` },
    openGraph: { title, description, url: `https://sourcelibrary.org/updates/topic/${topic}`, type: 'website' },
  };
}

export default async function TopicUpdatesPage({ params }: Props) {
  const { topic } = await params;
  if (!isUpdateTopic(topic)) notFound();
  return <UpdatesView view="all" topic={topic} />;
}
