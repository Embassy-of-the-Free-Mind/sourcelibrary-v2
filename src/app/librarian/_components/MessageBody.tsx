'use client';

import { useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { canonicalPageLinks, ensureParagraphBreaks, linkifySourceUrls } from '@/lib/markdown-prep';
import { toGalleryCardUrl, toGalleryFullUrl } from '@/lib/utils';
import { isAllowedImageSrc, isAllowedLinkHref, linkHost } from '@/lib/embassy/allowed-urls';

const PLACEHOLDER_CLASS =
  'my-5 flex items-center gap-2 rounded-lg border border-dashed border-[#d8cfbe] bg-[#faf7f1] px-3 py-2 text-[13px] text-[#8a8276] no-underline';

function Unavailable({ alt }: { alt?: string }) {
  return (
    <>
      <span aria-hidden>🖼️</span>
      <span>{alt ? `Image unavailable: ${alt}` : 'Image unavailable'}</span>
    </>
  );
}

// A link the renderer refuses: the words stay, the host is shown as text. A
// bare address (autolinked, so its words ARE the address) shows the host alone.
function OffsiteLinkText({ href, children }: { href?: string; children?: ReactNode }) {
  const host = linkHost(href);
  const words = Array.isArray(children) && children.length === 1 ? children[0] : children;
  if (typeof words === 'string' && /^\s*(?:https?:\/\/|www\.)/i.test(words)) {
    return <span>{host ?? 'link removed'}</span>;
  }
  return (
    <span>
      {children}
      {host && <span className="text-[#8a8276]"> ({host})</span>}
    </span>
  );
}

// Image that degrades to a labelled placeholder instead of vanishing when the
// source 404s — so the reader knows a figure was meant to appear here (and can
// still follow the link), rather than silently losing it.
//
// A gallery crop arrives as its 300 px `-thumb.jpg` (search_images, v3#250).
// It is shown at up to 400 px, so the 600 px `-card.jpg` sibling is tried
// first and the thumb is the fallback (about a third of crops have a card
// today; the thumb exists for all). A click opens the full-size crop.
//
// Only an address on our image host, or exactly one a tool returned this turn
// (`allowed`), is ever requested (v3#636). Anything else renders nothing while
// the answer streams and, once it has finished, the same placeholder without
// a link.
function MarkdownImage({ src, alt, allowed, streaming }: { src?: string; alt?: string; allowed?: ReadonlySet<string>; streaming?: boolean }) {
  const [cardFailed, setCardFailed] = useState(false);
  const [broken, setBroken] = useState(false);
  if (!src) return null;
  if (!isAllowedImageSrc(src, allowed)) {
    if (streaming) return null;
    return (
      <span className={PLACEHOLDER_CLASS}>
        <Unavailable alt={alt} />
      </span>
    );
  }
  const card = cardFailed ? null : toGalleryCardUrl(src);
  if (broken) {
    return (
      <a href={src} target="_blank" rel="noopener noreferrer" className={PLACEHOLDER_CLASS}>
        <Unavailable alt={alt} />
      </a>
    );
  }
  return (
    <a href={toGalleryFullUrl(src) ?? src} target="_blank" rel="noopener noreferrer">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={card ?? src}
        alt={alt || ''}
        className="rounded-lg shadow-md max-h-[400px] w-auto cursor-pointer hover:shadow-lg transition-shadow my-5"
        loading="lazy"
        onError={() => (card ? setCardFailed(true) : setBroken(true))}
      />
    </a>
  );
}

// ── Shared Librarian message body ─────────────────────────────────────
// Single source of truth for assistant-message typography across:
//   /librarian (live chat)            — variant="chat-bubble"
//   /librarian/thread/[id] (persisted) — variant="thread"
//   /[tenant]/reading-room and equivalents
//
// Why this exists: the live-chat and thread-page renderers were using two
// different markdown styling systems (inline component overrides vs
// Tailwind Typography prose-*: modifiers). The prose-*: modifiers were not
// winning the cascade against the prose plugin's defaults, so paragraphs
// collapsed (margin: 0) and h2/h3 rendered at body size. This component
// owns the typography in one place. See PR conventions in CLAUDE.md.
// ──────────────────────────────────────────────────────────────────────

export type MessageBodyVariant = 'chat-bubble' | 'thread';

interface LibrarianMessageBodyProps {
  content: string;
  variant?: MessageBodyVariant;
  /**
   * Addresses the tools returned for this answer (the `allowed_urls` event, or
   * the saved message's `allowedUrls`). Images and off-site links not on it,
   * are not rendered as images or anchors, except images on our image host
   * and links to pages of the site (v3#636). Absent means those only.
   */
  allowedUrls?: readonly string[];
  /** True while the answer is still arriving: a refused image renders nothing. */
  streaming?: boolean;
}

export default function LibrarianMessageBody({ content, variant = 'thread', allowedUrls, streaming = false }: LibrarianMessageBodyProps) {
  const allowed = new Set(allowedUrls ?? []);
  const wrapperClass =
    variant === 'chat-bubble'
      ? 'bg-[#f5f0e8] text-[#1a1612] rounded-2xl rounded-bl-sm px-4 py-3'
      : '';

  return (
    <div className={wrapperClass}>
      <div className="max-w-none font-body text-[15px] text-[#1a1612]" style={{ lineHeight: 1.7 }}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            p: ({ children }) => (
              <p className="my-4 first:mt-0 last:mb-0">{children}</p>
            ),
            h2: ({ children }) => (
              <h2 className="font-serif text-[22px] mt-8 mb-3 text-[#1a1612] leading-tight" style={{ fontWeight: 400 }}>{children}</h2>
            ),
            h3: ({ children }) => (
              <h3 className="font-serif text-[18px] mt-6 mb-2 text-[#1a1612] leading-snug" style={{ fontWeight: 500 }}>{children}</h3>
            ),
            h4: ({ children }) => (
              <h4 className="font-serif text-[16px] mt-5 mb-2 text-[#1a1612] leading-snug" style={{ fontWeight: 500 }}>{children}</h4>
            ),
            a: ({ href, children }) => !isAllowedLinkHref(href, allowed) ? (
              // An off-site address no tool returned: its words, and its host
              // as text, never an anchor (v3#636).
              <OffsiteLinkText href={href}>{children}</OffsiteLinkText>
            ) : (
              <a
                href={href}
                target="_blank"
                // Links into the library keep their referrer, so not_found_reports
                // can tell a dead link in an answer from any other 404 (#8216).
                rel={href?.startsWith('https://sourcelibrary.org/') ? 'noopener' : 'noopener noreferrer'}
                className="text-[#9e4a3a] font-medium underline underline-offset-2 decoration-[#9e4a3a]/80 hover:decoration-[#9e4a3a]"
              >{children}</a>
            ),
            blockquote: ({ children }) => (
              <blockquote className="border-l-2 border-[#c9a86c] pl-4 my-5 italic text-[#444]">{children}</blockquote>
            ),
            ul: ({ children }) => (
              <ul className="my-4 ml-5 list-disc space-y-1">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="my-4 ml-5 list-decimal space-y-1">{children}</ol>
            ),
            li: ({ children }) => (
              <li className="leading-[1.7]">{children}</li>
            ),
            hr: () => <hr className="my-6 border-[#e8e4dc]" />,
            strong: ({ children }) => (
              <strong className="font-semibold text-[#1a1612]">{children}</strong>
            ),
            table: ({ children }) => (
              <div className="my-5 overflow-x-auto">
                <table className="border-collapse text-[14px] w-full">{children}</table>
              </div>
            ),
            thead: ({ children }) => <thead>{children}</thead>,
            tbody: ({ children }) => <tbody>{children}</tbody>,
            tr: ({ children }) => <tr>{children}</tr>,
            th: ({ children }) => (
              <th className="border-b-2 border-[#1a1612] px-3 py-2 text-left font-serif align-bottom text-[#1a1612]" style={{ fontWeight: 500 }}>{children}</th>
            ),
            td: ({ children }) => (
              <td className="border-b border-[#e8e4dc] px-3 py-2 align-top">{children}</td>
            ),
            img: ({ src, alt }) => (
              <MarkdownImage src={src as string} alt={alt as string} allowed={allowed} streaming={streaming} />
            ),
          }}
        >{ensureParagraphBreaks(linkifySourceUrls(canonicalPageLinks(content)))}</ReactMarkdown>
      </div>
    </div>
  );
}
