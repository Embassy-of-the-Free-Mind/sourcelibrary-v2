/**
 * The shelf: Source Library's offline books (an essay with every page it quotes, as an EPUB).
 *
 * The books are built outside this repository. The builder uploads each EPUB to R2 under a content-hashed key and
 * then writes one manifest, `article-epubs/shelf.json`, listing every book with its latest colour and e-ink file.
 * This module is the only reader of that manifest: the share pages (`/shelf/<slug>`), and any listing or catalogue
 * feed, call `getShelf()` so a rebuilt book needs no commit here.
 *
 * Read through the R2 API, not through images.sourcelibrary.org: the CDN challenges requests that are not from a
 * browser, and would cache the manifest at its fixed key.
 *
 * A failed read THROWS on purpose (rendering-and-seo.md, "a frozen page"): on an ISR page a thrown error keeps the
 * last good render, where a caught one would cache an empty shelf.
 */
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

export const SHELF_MANIFEST_KEY = 'article-epubs/shelf.json';

export interface ShelfEdition {
  url: string;
  /** File size in megabytes, one decimal. */
  mb: number;
  /** ISO time of the build. */
  built?: string;
}

export interface ShelfBook {
  /** The address of the book on the shelf, and of its essay under /articles when the essay is published. */
  slug: string;
  title: string;
  subtitle?: string;
  /** One or two sentences for a listing or a link preview. */
  summary?: string;
  /** The cover, upright (1600×2560). */
  cover?: string;
  /** The cover cut to a 1200×630 card. */
  wide?: string;
  colour?: ShelfEdition;
  eink?: ShelfEdition;
}

export interface ShelfManifest {
  version: 1;
  updated: string;
  books: ShelfBook[];
}

const isEdition = (e: unknown): e is ShelfEdition =>
  !!e && typeof e === 'object' && typeof (e as ShelfEdition).url === 'string' && /^https:\/\//.test((e as ShelfEdition).url);

/** Keep only well-formed books; a malformed manifest is an error, a malformed entry is dropped. */
export function parseShelf(json: unknown): ShelfManifest {
  const m = json as Partial<ShelfManifest> | null;
  if (!m || m.version !== 1 || !Array.isArray(m.books)) throw new Error('[shelf] manifest is not version 1');
  const books = m.books
    .filter((b): b is ShelfBook => !!b && typeof b.slug === 'string' && /^[a-z0-9-]+$/.test(b.slug) && typeof b.title === 'string')
    .map((b) => ({ ...b, colour: isEdition(b.colour) ? b.colour : undefined, eink: isEdition(b.eink) ? b.eink : undefined }))
    .filter((b) => b.colour || b.eink);
  return { version: 1, updated: String(m.updated ?? ''), books };
}

export async function getShelf(): Promise<ShelfManifest> {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) throw new Error('[shelf] R2 is not configured');
  const s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  });
  const res = await s3.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME || 'sourcelibrary-images', Key: SHELF_MANIFEST_KEY }));
  if (!res.Body) throw new Error('[shelf] manifest is empty');
  return parseShelf(JSON.parse(await res.Body.transformToString('utf-8')));
}

export async function getShelfBook(slug: string): Promise<ShelfBook | null> {
  return (await getShelf()).books.find((b) => b.slug === slug) ?? null;
}
