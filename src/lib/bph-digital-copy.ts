/**
 * A digital copy of a BPH-held work that lives at another library's site
 * (Google Books, Gallica, MDZ, e-rara, a university repository…).
 *
 * `bph_works.digital_copy_url` is a plain link a cataloguer pastes in the
 * editor (José Bouman, 2026-11-19: "A digital copy exists. Can we add this
 * ourselves?"). It is not `sl_external_book_id`, which names a scan we have
 * imported into Source Library and is set by scripts. Internet Archive copies
 * already have their own field, `ia_identifier`.
 *
 * Client-safe (no server imports): the edit form, the revision helper and the
 * entry page all use it.
 */

const MAX_LENGTH = 2000;

/**
 * The URL to store, or null to clear the field. Throws a message meant for the
 * cataloguer when the text is not a web link: anything else rendered as a link
 * on a public page (javascript:, data:, a bare word) is unsafe or broken.
 */
export function normalizeDigitalCopyUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  let text = String(value).trim();
  if (text === '') return null;
  // A pasted "www.example.org/…" is a web address with the scheme left off.
  if (/^www\./i.test(text)) text = `https://${text}`;
  if (text.length > MAX_LENGTH) {
    throw new Error(`Digital copy link is too long (${MAX_LENGTH.toLocaleString('en')} characters at most)`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('Digital copy link must be a web address starting with https://');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Digital copy link must be a web address starting with https://');
  }
  if (!url.hostname.includes('.') || url.username || url.password) {
    throw new Error('Digital copy link must be a web address starting with https://');
  }
  return url.toString();
}

/** The site name a reader sees on the link: "books.google.com", "gallica.bnf.fr". */
export function digitalCopyHost(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.hostname.replace(/^www\./i, '');
  } catch {
    return null;
  }
}
