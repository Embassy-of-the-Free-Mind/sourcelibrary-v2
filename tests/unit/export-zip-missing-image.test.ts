import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';
import sharp from 'sharp';

/**
 * #1637: a page whose image cannot be fetched (a master that left R2 and a
 * store that did not answer, or any other failed fetch) must leave a visible
 * placeholder in the images ZIP, never a silent gap between page numbers.
 */
const fetchBuffer = vi.fn();
vi.mock('@/lib/api-client', () => ({ images: { fetchBuffer: (...a: unknown[]) => fetchBuffer(...a) } }));

const { generateImagesZipStream, missingImageNote } = await import('@/lib/export-page-images');

async function zipNames(pages: unknown[]): Promise<{ names: string[]; zip: JSZip }> {
  const archive = generateImagesZipStream(pages as never);
  const chunks: Buffer[] = [];
  for await (const c of archive) chunks.push(c as Buffer);
  const zip = await JSZip.loadAsync(Buffer.concat(chunks));
  return { names: Object.keys(zip.files).sort(), zip };
}

const page = (n: number) => ({ id: `pg${n}`, page_number: n, photo: `https://images.sourcelibrary.org/archived/b1/p${n}.jpg` });

describe('images ZIP export', () => {
  it('writes a named placeholder for a page whose image fetch fails, and the image for the others', async () => {
    const jpeg = await sharp({ create: { width: 20, height: 30, channels: 3, background: '#fff' } }).jpeg().toBuffer();
    fetchBuffer.mockImplementation(async (url: string) => {
      if (url.includes('p12')) throw new Error('404');
      return jpeg;
    });
    const { names, zip } = await zipNames([page(11), page(12), page(13)]);
    expect(names).toEqual(['page-0011.jpg', 'page-0012-image-unavailable.txt', 'page-0013.jpg']);
    const note = await zip.file('page-0012-image-unavailable.txt')!.async('string');
    expect(note).toContain('page 12');
  });

  it('writes only images when every fetch succeeds (no placeholder for a page that was never missing)', async () => {
    const jpeg = await sharp({ create: { width: 20, height: 30, channels: 3, background: '#fff' } }).jpeg().toBuffer();
    fetchBuffer.mockResolvedValue(jpeg);
    const { names } = await zipNames([page(1), page(2)]);
    expect(names).toEqual(['page-0001.jpg', 'page-0002.jpg']);
  });
});

describe('missingImageNote', () => {
  it('names the page and the URL that was tried', () => {
    const n = missingImageNote(7, 'https://example.org/x.jpg');
    expect(n.name).toBe('page-0007-image-unavailable.txt');
    expect(n.body).toContain('page 7');
    expect(n.body).toContain('https://example.org/x.jpg');
  });
});
