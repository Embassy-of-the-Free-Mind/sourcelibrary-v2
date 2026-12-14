import { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getReadDb } from '@/lib/mongodb';
import { Book } from '@/lib/types';
import SiteHeader from '@/components/layout/SiteHeader';
import ArtworkInfo from '@/components/artwork/ArtworkInfo';
import { isHiddenBook, findVisibleDuplicateKeeper, findDeletedDuplicateKeeper } from '@/lib/book-access';
import { pickArtworkRecord } from '@/lib/artwork-slug';
import { resolveTitle, titleProvenanceNote } from '@/lib/title-provenance';
import { jsonLdHtml } from '@/lib/json-ld';
import { citationTags } from '@/lib/citation-tags';
import { libraryRightsUri } from '@/lib/types/image-source';
import { BASE_URL, PUBLIC_DOMAIN_MARK_URL, getLicenseUrl } from '@/components/seo/schema-utils';

// Must be a finite number — `false` would cache a bad-render fallback forever
// (e.g. the noindex metadata below) until the next deploy.
export const revalidate = 21600;
export const dynamicParams = true;

interface PageProps {
  params: Promise<{ slug: string }>;
}

async function getArtwork(slug: string) {
  const db = await getReadDb();

  // Exact slug, the legacy `art-` prefixed twin, or the record id. Fetch ALL
  // and choose deliberately — a single findOne over an $in returns an arbitrary
  // match, so a hidden duplicate twin could shadow the visible canonical and
  // 404 a live artwork (see src/lib/artwork-slug.ts). Id resolution matters
  // because /favorites and saved links address artworks by id, and /book/<id>
  // permanently redirects those here.
  const candidates = await db.collection('books').find(
    // content_type:'book' wins: never render a textual book as artwork even via a direct /artwork/<slug> URL.
    {
      $or: [{ slug: { $in: [slug, `art-${slug}`] } }, { id: slug }],
      resource_type: { $exists: true },
      content_type: { $ne: 'book' },
    },
  ).toArray();
  const artwork = pickArtworkRecord(candidates, slug);
  if (!artwork) return null;
  // Hidden (visible:false) artworks are not public — mirror the /book route's
  // gate. The main lookup above had no visibility filter, so a hidden artwork
  // rendered fully via a direct /artwork/<slug> URL even though it's excluded
  // from search/gallery (hidden-readpath-gate invariant; this is how Julika's
  // "searched toltec → clicked → error" hit a record that should never resolve).
  // The page may still redirect a hidden duplicate to its keeper (#5029).
  if (isHiddenBook(artwork)) return { hiddenId: String(artwork.id ?? '') };

  // Get collections this artwork belongs to
  const collectionSlugs = (artwork.collections as string[]) || [];

  // Scope prev/next navigation to the artwork's collections — so the arrows walk
  // that set in order (e.g. the 49 hashika-e measles prints). One pair is computed
  // per collection the work belongs to: the page is statically rendered, so it
  // can't read the ?from=<collection> param a visitor arrived with — ArtworkHero
  // picks the matching pair client-side, defaulting to the first collection's pair.
  // Falls back to same-artist when the work isn't in any collection — but NOT for
  // generic/placeholder author values ("Various", "Unknown", "Anonymous", …), where
  // same-author scoping would walk through hundreds of unrelated works (e.g. ~160
  // author:"Various" prints). In that case we suppress prev/next entirely: no
  // arrows is better than jumping to something unrelated.
  const GENERIC_AUTHOR = /^\s*(various|unknown|unidentified|unattributed|anonymous|anon|n\.?\s*a\.?)\s*$/i;
  const hasUsableAuthor =
    typeof artwork.author === 'string' && artwork.author.trim() !== '' && !GENERIC_AUTHOR.test(artwork.author);

  // Prev/next within a scope, chronologically by published date, then title.
  // visible: true keeps the arrows off hidden works.
  const navNeighbor = (scope: Record<string, unknown>, dir: 'prev' | 'next') =>
    db.collection('books').findOne(
      {
        ...scope,
        resource_type: { $exists: true },
        content_type: { $ne: 'book' },
        visible: true,
        $or: dir === 'prev'
          ? [
              { published: { $lt: artwork.published || '' } },
              { published: artwork.published || '', title: { $lt: artwork.title } },
            ]
          : [
              { published: { $gt: artwork.published || '' } },
              { published: artwork.published || '', title: { $gt: artwork.title } },
            ],
      },
      {
        projection: { slug: 1, title: 1, display_title: 1 },
        sort: dir === 'prev' ? { published: -1, title: -1 } : { published: 1, title: 1 },
      }
    ).then(doc => (doc ? { slug: doc.slug as string, title: (doc.display_title || doc.title) as string } : null));

  const navCollections = collectionSlugs.slice(0, 4);
  const useAuthorScope = navCollections.length === 0 && hasUsableAuthor;
  const [collections, authorPrev, authorNext, ...collectionPairs] = await Promise.all([
    collectionSlugs.length > 0
      ? db.collection('collections')
          .find({ slug: { $in: collectionSlugs } })
          .project({ _id: 0, slug: 1, name: 1, subtitle: 1, color: 1 })
          .toArray()
      : Promise.resolve([]),
    useAuthorScope ? navNeighbor({ author: artwork.author }, 'prev') : Promise.resolve(null),
    useAuthorScope ? navNeighbor({ author: artwork.author }, 'next') : Promise.resolve(null),
    ...navCollections.flatMap(colSlug => [
      navNeighbor({ collections: colSlug }, 'prev'),
      navNeighbor({ collections: colSlug }, 'next'),
    ]),
  ]);

  const navByCollection: Record<string, { prev: { slug: string; title: string } | null; next: { slug: string; title: string } | null }> = {};
  navCollections.forEach((colSlug, i) => {
    navByCollection[colSlug] = { prev: collectionPairs[i * 2], next: collectionPairs[i * 2 + 1] };
  });

  // Default pair when no ?from= context: first collection, else same-artist.
  const defaultNav = navCollections.length > 0 ? navByCollection[navCollections[0]] : { prev: authorPrev, next: authorNext };

  return {
    artwork: JSON.parse(JSON.stringify(artwork)) as Book,
    collections: collections as { slug: string; name: string; subtitle?: string; color?: string }[],
    prevWork: defaultNav.prev,
    nextWork: defaultNav.next,
    navByCollection,
  };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  // No try/catch: letting a fetch failure throw here keeps ISR serving the
  // last good page instead of permanently caching noindex fallback metadata.
  const data = await getArtwork(slug);
  if (!data || 'hiddenId' in data) return { title: 'Not Found', robots: { index: false, follow: true } };
  const { artwork } = data;
  // The <h1> carries an AI badge and a "title on the source record" line, but a
  // social card carries neither — it travels off-site as a bare claim. So when
  // the heading is a label a vision model wrote from the image (#4288), the
  // description says so and names the real title. The title tag itself stays the
  // page's display label: it is navigation, not a bibliographic assertion.
  const artworkTitle = resolveTitle(artwork);
  const provenanceNote = titleProvenanceNote(artwork);
  const baseDescription =
    (artwork as any).commons_description?.slice(0, 200) || (artwork.author ? `${artwork.title} by ${artwork.author}` : artwork.title);
  const path = `/artwork/${artwork.slug || slug}`;
  // What the share menu's citation says, as tags, so a reference manager saves an
  // artwork under its source record's title and maker (#2252 item 5).
  // Rights are the record's own (Commons) statement, as in this page's JSON-LD, never
  // our text licence: a 1550 painting is not CC BY-NC-SA.
  const { scholar, dublinCore } = citationTags({ book: artwork, editor: artwork.editor, path });
  const statedLicence = (artwork as { commons_license?: string }).commons_license?.trim();
  if (statedLicence) dublinCore['DC.rights'] = statedLicence;
  else delete dublinCore['DC.rights'];
  return {
    title: `${artworkTitle.display}${artwork.author ? `, ${artwork.author}` : ''} | Source Library`,
    description: artworkTitle.isDescriptive && provenanceNote
      ? `${provenanceNote} ${baseDescription}`
      : baseDescription,
    // ?from=<collection> nav-context URLs must not index as duplicates
    alternates: { canonical: path },
    robots: { index: true, follow: true },
    other: { ...scholar, ...dublinCore },
    openGraph: {
      // "<label> by <author>" is a bibliographic claim. When the label is an AI
      // description of the picture, the card names the source record's title
      // instead — the author attribution is true, the title must be too.
      title: !artwork.author
        ? (artworkTitle.isDescriptive ? artworkTitle.citation : artworkTitle.display)
        : artworkTitle.isDescriptive
        ? `${artworkTitle.citation} by ${artwork.author}`
        : `${artworkTitle.display} by ${artwork.author}`,
      // Omit rather than emit an empty url when the record has no image.
      ...((artwork.thumbnail_blob || artwork.thumbnail)
        ? { images: [{ url: (artwork.thumbnail_blob || artwork.thumbnail) as string, alt: artwork.author ? `${artworkTitle.display}, ${artwork.author}` : artworkTitle.display }] }
        : {}),
    },
  };
}

export default async function ArtworkPage({ params }: PageProps) {
  const { slug } = await params;
  const data = await getArtwork(slug);
  if (!data) {
    // A deleted dedup twin (#2209): send the old URL to the copy the dedup kept.
    const keeper = await findDeletedDuplicateKeeper(await getReadDb(), [slug, `art-${slug}`]);
    if (keeper) permanentRedirect(keeper.artworkSlug ? `/artwork/${keeper.artworkSlug}` : `/book/${keeper.slug}`);
    notFound();
  }
  if ('hiddenId' in data) {
    const keeper = data.hiddenId ? await findVisibleDuplicateKeeper(await getReadDb(), data.hiddenId) : null;
    if (keeper) permanentRedirect(keeper.artworkSlug ? `/artwork/${keeper.artworkSlug}` : `/book/${keeper.slug}`);
    notFound();
  }

  const art = data.artwork;
  const artTitle = resolveTitle(art);
  const artImage = (art as any).archived_full_url || (art as any).commons_full_url || art.thumbnail_blob || art.thumbnail;
  const artUrl = `${BASE_URL}/artwork/${art.slug || slug}`;
  // The source's stated rights URI wins (#1344); `null` means it stated terms with no standard URI,
  // which must not fall back to a public-domain claim.
  const statedUri = libraryRightsUri((art as any).image_source);
  const artLicense = (art as any).commons_license as string | undefined;
  const artLicenseMapped = statedUri
    // Stated, but no standard URI (a licence name as text): map the words, never to public domain.
    ?? (statedUri === null
      ? (artLicense && !/public domain/i.test(artLicense) ? getLicenseUrl(artLicense) : undefined)
      : artLicense && (/public domain/i.test(artLicense) ? PUBLIC_DOMAIN_MARK_URL : getLicenseUrl(artLicense)));
  const artLicenseUrl = artLicenseMapped && /^https?:/.test(artLicenseMapped) ? artLicenseMapped : undefined;
  const hasAuthor = art.author && !/^\s*(various|unknown|anonymous)\s*$/i.test(art.author);
  const imageObject = {
    '@context': 'https://schema.org',
    '@type': 'ImageObject',
    '@id': `${artUrl}#image`,
    url: artUrl,
    name: artTitle.display,
    caption: `${artTitle.display}${hasAuthor ? `, by ${art.author}` : ''}${art.published && !/^\d{4}-\d{2}-\d{2}/.test(art.published) ? ` (${art.published})` : ''}`,
    ...(artImage ? { contentUrl: artImage, thumbnailUrl: art.thumbnail_blob || art.thumbnail } : {}),
    ...(hasAuthor ? { creator: { '@type': 'Person', name: art.author } } : {}),
    // Only a real license URL is valid here; free-text values ("CC BY-SA 4.0") are omitted,
    // and a record with no stated licence claims none.
    ...(artLicenseUrl ? { license: artLicenseUrl, acquireLicensePage: artUrl } : {}),
  };

  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-cream)' }}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(imageObject) }} />
      <SiteHeader variant="light" />
      <ArtworkInfo book={data.artwork} collections={data.collections} prevWork={data.prevWork} nextWork={data.nextWork} navByCollection={data.navByCollection} />
    </div>
  );
}
