'use client';

import { createElement, useRef, useState } from 'react';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import { VISION_HERO_IMAGE, type EditComment, type VisionContent } from './content';

// ── markdown-lite: **bold**, *italic*, [label](url) ──
function formatInline(text: string): React.ReactNode {
  const nodes: React.ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      const label = m[1];
      const url = m[2];
      nodes.push(
        url.startsWith('/') ? (
          <Link key={key++} href={url}>
            {label}
          </Link>
        ) : (
          <a
            key={key++}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {label}
          </a>
        )
      );
    } else if (m[3] !== undefined) {
      nodes.push(
        <strong key={key++} className="text-primary">
          {m[3]}
        </strong>
      );
    } else if (m[4] !== undefined) {
      nodes.push(<em key={key++}>{m[4]}</em>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function clone<T>(o: T): T {
  return JSON.parse(JSON.stringify(o)) as T;
}

function getByPath(obj: unknown, path: string): string {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return '';
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' ? cur : '';
}

/** The JSON the toolbar copies: the content plus reviewer comments (never rendered). */
type VisionExport = VisionContent & { _comments?: EditComment[] };

function setByPath(obj: unknown, path: string, value: string) {
  const parts = path.split('.');
  let cur: Record<string, unknown> = obj as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur[parts[i]] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

export default function VisionView({
  content: initial,
  editable,
}: {
  content: VisionContent;
  editable: boolean;
}) {
  const [content, setContent] = useState<VisionContent>(initial);
  const [version, setVersion] = useState(0);
  const draftRef = useRef<VisionContent>(clone(initial));
  const [copied, setCopied] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteError, setPasteError] = useState('');
  // Reviewer comments (edit mode only). `activePath` is the last field the reviewer clicked into.
  const [comments, setComments] = useState<EditComment[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [showComment, setShowComment] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');

  const editClass = editable
    ? ' outline-none rounded-sm transition-colors cursor-text hover:bg-accent-gold/10 focus:bg-white focus:ring-2 focus:ring-accent-rust/40'
    : '';
  const editClassDark = editable
    ? ' outline-none rounded-sm transition-colors cursor-text hover:bg-white/10 focus:ring-2 focus:ring-white/60'
    : '';

  // Render one text node — read-only (formatted) or editable (raw, contentEditable).
  // Called as a function (NOT <F/>) so it returns host elements directly; a
  // version-based key lets a JSON paste remount fields while leaving in-progress
  // typing untouched on unrelated re-renders.
  const F = ({
    path,
    value,
    as = 'span',
    className = '',
    lang,
    dark = false,
  }: {
    path: string;
    value: string;
    as?: string;
    className?: string;
    lang?: string;
    dark?: boolean;
  }) => {
    if (!editable) {
      return createElement(as, { key: path, className, lang }, formatInline(value));
    }
    return createElement(
      as,
      {
        key: `${version}:${path}`,
        className:
          className +
          (dark ? editClassDark : editClass) +
          (comments.some((c) => c.path === path) ? ' ring-1 ring-accent-gold/70' : ''),
        lang,
        onFocus: () => setActivePath(path),
        contentEditable: true,
        suppressContentEditableWarning: true,
        'data-path': path,
        onInput: (e: React.FormEvent<HTMLElement>) =>
          setByPath(draftRef.current, path, e.currentTarget.innerText),
      },
      value
    );
  };

  const doCopy = async () => {
    try {
      const out: VisionExport = { ...draftRef.current };
      if (comments.length) out._comments = comments;
      await navigator.clipboard.writeText(JSON.stringify(out, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const doLoad = () => {
    try {
      const { _comments, ...parsed } = JSON.parse(pasteText) as VisionExport;
      if (!parsed || typeof parsed !== 'object' || !parsed.hero || !parsed.plan) {
        throw new Error('That JSON does not look like vision content (missing hero/plan).');
      }
      setContent(parsed);
      draftRef.current = clone(parsed);
      setComments(Array.isArray(_comments) ? _comments : []);
      setVersion((v) => v + 1);
      setShowPaste(false);
      setPasteText('');
      setPasteError('');
    } catch (err) {
      setPasteError(err instanceof Error ? err.message : 'Invalid JSON.');
    }
  };

  const doReset = () => {
    setContent(initial);
    draftRef.current = clone(initial);
    setComments([]);
    setVersion((v) => v + 1);
  };

  const activeExcerpt = activePath ? getByPath(draftRef.current, activePath).slice(0, 80) : '';

  const doSaveComment = () => {
    const text = commentDraft.trim();
    if (!activePath || !text) return;
    setComments((cs) => [...cs, { path: activePath, excerpt: activeExcerpt, text }]);
    setCommentDraft('');
    setShowComment(false);
  };

  const quote = content.quote;

  return (
    <ContentPageLayout
      header={
        <ContentHeader feature headerVariant="dark"
          title={content.hero.title}
          subtitle={content.hero.subtitle}
          image={VISION_HERO_IMAGE}
          imageAlt={content.hero.imageAlt}
        />
      }
      bg="bg-cream"
      className={editable ? 'pb-28' : ''}
    >
      {editable && (
        <div className="bg-accent-rust text-white text-sm text-center px-4 py-2 mb-8">
          Edit mode: change any text below, or click into a paragraph and press <strong>Add comment</strong>.
          Then <strong>Copy JSON</strong> and send it back. Nothing is saved automatically.
        </div>
      )}

        {/* ── The letter ── */}
        <article className="font-body text-[1.0625rem] md:text-lg text-secondary leading-[1.8]">
          {F({ as: 'p', path: 'dateline', value: content.dateline, className: 'font-serif italic text-muted mb-8' })}
          {F({ as: 'p', path: 'salutation', value: content.salutation, className: 'mb-6' })}

          <p className="mb-6">
            {F({
              as: 'span',
              path: 'lead',
              value: content.lead,
              className: 'font-serif text-primary text-xl md:text-2xl leading-snug',
            })}
          </p>

          {content.bodyBeforeQuote.map((p, i) =>
            F({ as: 'p', path: `bodyBeforeQuote.${i}`, value: p, className: 'mb-6' })
          )}

          {/* Optional pull-quote */}
          {quote && (
          <figure className="my-12 pl-8 border-l-2 border-accent-gold/60">
            {F({
              as: 'blockquote',
              path: 'quote.en',
              value: quote.en,
              className: 'font-serif text-2xl md:text-[1.75rem] text-primary leading-snug',
            })}
            {F({
              as: 'p',
              path: 'quote.la',
              value: quote.la,
              lang: 'la',
              className: 'font-serif italic text-lg md:text-xl text-muted leading-snug mt-3',
            })}
            <figcaption className="mt-4 text-sm tracking-wide uppercase text-muted">
              {editable ? (
                <span>
                  {F({ as: 'span', path: 'quote.source', value: quote.source })} &middot;{' '}
                  {F({ as: 'span', path: 'quote.linkLabel', value: quote.linkLabel })}
                </span>
              ) : (
                <a
                  href={quote.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  {formatInline(quote.source)} &middot; {quote.linkLabel}
                </a>
              )}
            </figcaption>
          </figure>
          )}

          {content.bodyBeforeImage1.map((p, i) =>
            F({ as: 'p', path: `bodyBeforeImage1.${i}`, value: p, className: 'mb-6' })
          )}

          {/* Image 1 — links to the source page when it has one */}
          <figure className="my-12 -mx-2 md:-mx-8">
            {content.image1.href ? (
              <Link
                href={content.image1.href}
                className="block group"
                aria-label="Read this page on Source Library"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={content.image1.src}
                  alt={content.image1.alt}
                  className="w-full h-auto rounded-lg border border-primary/10 shadow-sm transition group-hover:opacity-95"
                  loading="lazy"
                />
              </Link>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={content.image1.src}
                alt={content.image1.alt}
                className="w-full max-w-md mx-auto h-auto rounded-lg border border-primary/10 shadow-sm"
                loading="lazy"
              />
            )}
            {F({
              as: 'figcaption',
              path: 'image1.caption',
              value: content.image1.caption,
              className: 'mt-3 text-sm text-muted italic text-center block',
            })}
            {content.image1.href && (
              <div className="text-center mt-1">
                <Link href={content.image1.href} className="text-sm">
                  Read this page &rarr;
                </Link>
              </div>
            )}
          </figure>

          {content.bodyAfterImage1.map((p, i) =>
            F({ as: 'p', path: `bodyAfterImage1.${i}`, value: p, className: 'mb-6' })
          )}

          {F({
            as: 'h2',
            path: 'buildHeading',
            value: content.buildHeading,
            className: 'font-serif text-2xl md:text-3xl text-primary leading-snug mb-5 mt-12',
          })}

          {content.bodyBuild.map((p, i) => F({ as: 'p', path: `bodyBuild.${i}`, value: p, className: 'mb-6' }))}

          {/* ── Where we will be in 2031 ── */}
          <section aria-labelledby="vision-2031" className="mt-12">
            {F({
              as: 'h2',
              path: 'vision.heading',
              value: content.vision.heading,
              className: 'font-serif text-2xl md:text-3xl text-primary leading-snug mb-3',
            })}
            {F({ as: 'p', path: 'vision.intro', value: content.vision.intro, className: 'mb-5' })}
            <ul className="space-y-3 mb-2 pl-0 list-none">
              {content.vision.items.map((item, i) => (
                <li key={i} className="flex gap-3">
                  <span aria-hidden="true" className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-accent-gold" />
                  {F({ as: 'span', path: `vision.items.${i}`, value: item, className: 'block' })}
                </li>
              ))}
            </ul>
          </section>

          {/* ── The plan, year by year ── */}
          <section aria-labelledby="plan-phases" className="mt-12">
            {F({
              as: 'h2',
              path: 'phases.heading',
              value: content.phases.heading,
              className: 'font-serif text-2xl md:text-3xl text-primary leading-snug mb-3',
            })}
            {F({ as: 'p', path: 'phases.intro', value: content.phases.intro, className: 'mb-6' })}
            <ol className="list-none pl-0 space-y-8">
              {content.phases.items.map((ph, i) => (
                <li key={i} className="border-t border-primary/10 pt-6">
                  <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 mb-3">
                    {F({
                      as: 'span',
                      path: `phases.items.${i}.years`,
                      value: ph.years,
                      className: 'text-xs uppercase tracking-widest text-muted',
                    })}
                    {F({
                      as: 'h3',
                      path: `phases.items.${i}.title`,
                      value: ph.title,
                      className: 'font-serif text-xl md:text-2xl text-primary leading-snug',
                    })}
                    {F({
                      as: 'span',
                      path: `phases.items.${i}.cost`,
                      value: ph.cost,
                      className: 'ml-auto font-serif text-muted whitespace-nowrap',
                    })}
                  </div>
                  {ph.body.map((para, j) =>
                    F({ as: 'p', path: `phases.items.${i}.body.${j}`, value: para, className: 'mb-4' })
                  )}
                  {F({
                    as: 'p',
                    path: `phases.items.${i}.promise`,
                    value: ph.promise,
                    className: 'font-serif italic text-primary border-l-2 border-accent-gold/60 pl-4',
                  })}
                </li>
              ))}
            </ol>
            {F({
              as: 'p',
              path: 'phases.footnote',
              value: content.phases.footnote,
              className: 'mt-8 text-muted text-sm leading-relaxed',
            })}
          </section>

          {/* Photo collage — flush with the text column, so its edges line up with the paragraphs */}
          <figure className="my-12">
            <div
              className={`grid gap-2 md:gap-3 ${
                content.montage.images.length === 3 ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2'
              }`}
            >
              {content.montage.images.map((im, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={i}
                  src={im.src}
                  alt={im.alt}
                  className="w-full aspect-[4/3] object-cover rounded-lg border border-primary/10 shadow-sm"
                  loading="lazy"
                />
              ))}
            </div>
            {F({
              as: 'figcaption',
              path: 'montage.caption',
              value: content.montage.caption,
              className: 'mt-3 text-sm text-muted italic text-center block',
            })}
          </figure>

          {content.bodyConvener.map((p, i) =>
            F({ as: 'p', path: `bodyConvener.${i}`, value: p, className: 'mb-6' })
          )}

          {F({ as: 'p', path: 'signoff', value: content.signoff, className: 'mb-4' })}

          {/* Signature */}
          <div className="flex items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={content.signature.photo}
              alt={content.signature.name}
              width={72}
              height={72}
              loading="lazy"
              className="w-[72px] h-[72px] rounded-full object-cover border border-primary/15 shadow-sm shrink-0"
            />
            <div>
              {F({
                as: 'div',
                path: 'signature.name',
                value: content.signature.name,
                className: 'text-primary font-serif text-lg font-semibold leading-tight',
              })}
              {F({
                as: 'div',
                path: 'signature.role',
                value: content.signature.role,
                className: 'text-muted text-sm tracking-wide mt-1',
              })}
              {editable ? (
                F({
                  as: 'div',
                  path: 'signature.email',
                  value: content.signature.email,
                  className: 'text-sm',
                })
              ) : (
                <a href={`mailto:${content.signature.email}`} className="text-sm">
                  {content.signature.email}
                </a>
              )}
            </div>
          </div>

          {/* ── Founders ── */}
          <section className="mt-16 border-t border-primary/10 pt-10">
            {F({
              as: 'h2',
              path: 'founders.heading',
              value: content.founders.heading,
              className: 'font-serif text-2xl md:text-3xl text-primary leading-snug mb-3',
            })}
            {F({
              as: 'p',
              path: 'founders.intro',
              value: content.founders.intro,
              className: 'text-secondary leading-relaxed mb-8',
            })}
            {content.founders.groups.map((group, g) => (
              <div key={`${version}:fg:${g}`} className="mb-8">
                {F({
                  as: 'h3',
                  path: `founders.groups.${g}.label`,
                  value: group.label,
                  className: 'text-muted text-sm uppercase tracking-wide mb-3',
                })}
                <ul className="divide-y divide-primary/10 border-y border-primary/10">
                  {group.people.map((person, i) => (
                    <li
                      key={`${version}:fg:${g}:${i}`}
                      className="grid grid-cols-1 sm:grid-cols-[minmax(0,14rem)_1fr] gap-1 sm:gap-8 py-3 items-baseline"
                    >
                      {F({
                        as: 'span',
                        path: `founders.groups.${g}.people.${i}.name`,
                        value: person.name,
                        className: 'font-serif text-primary text-lg',
                      })}
                      {person.note !== undefined &&
                        F({
                          as: 'span',
                          path: `founders.groups.${g}.people.${i}.note`,
                          value: person.note,
                          className: 'text-secondary leading-relaxed',
                        })}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        </article>

        {/* ── The plan ── */}
        <section className="mt-24 font-body text-[1.0625rem] md:text-lg">
          {F({
            as: 'h2',
            path: 'plan.heading',
            value: content.plan.heading,
            className: 'font-serif text-2xl md:text-3xl text-primary leading-snug mb-3',
          })}
          {F({ as: 'p', path: 'plan.intro', value: content.plan.intro, className: 'text-secondary leading-relaxed mb-8' })}

          <dl className="divide-y divide-primary/10 border-y border-primary/10">
            {content.plan.items.map((item, i) => (
              <div
                key={`${version}:item:${i}`}
                className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-1 sm:gap-8 py-4 items-baseline"
              >
                {F({
                  as: 'dt',
                  path: `plan.items.${i}.work`,
                  value: item.work,
                  className: 'text-secondary leading-relaxed',
                })}
                {F({
                  as: 'dd',
                  path: `plan.items.${i}.resource`,
                  value: item.resource,
                  className: 'font-serif text-primary text-lg sm:text-right whitespace-nowrap',
                })}
              </div>
            ))}
          </dl>

          {F({
            as: 'p',
            path: 'plan.footnote',
            value: content.plan.footnote,
            className: 'text-muted text-sm leading-relaxed mt-6',
          })}
        </section>

        {/* ── Ways to take part ── */}
        {content.ways && (
          <section className="mt-20 font-body text-[1.0625rem] md:text-lg">
            {F({
              as: 'h2',
              path: 'ways.heading',
              value: content.ways.heading,
              className: 'font-serif text-2xl md:text-3xl text-primary leading-snug mb-3',
            })}
            {F({
              as: 'p',
              path: 'ways.intro',
              value: content.ways.intro,
              className: 'text-secondary leading-relaxed mb-8',
            })}

            <dl className="divide-y divide-primary/10 border-y border-primary/10">
              {content.ways.tiers.map((tier, i) => (
                <div
                  key={`${version}:tier:${i}`}
                  className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-1 sm:gap-8 py-4 items-baseline"
                >
                  {F({
                    as: 'dt',
                    path: `ways.tiers.${i}.gift`,
                    value: tier.gift,
                    className: 'font-serif text-primary text-lg whitespace-nowrap',
                  })}
                  {F({
                    as: 'dd',
                    path: `ways.tiers.${i}.label`,
                    value: tier.label,
                    className: 'text-secondary leading-relaxed',
                  })}
                </div>
              ))}
            </dl>

            {F({
              as: 'p',
              path: 'ways.footnote',
              value: content.ways.footnote,
              className: 'text-muted text-sm leading-relaxed mt-6',
            })}
          </section>
        )}

        {/* ── CTA ── */}
        <section className="mt-20 font-body text-[1.0625rem] md:text-lg border-t border-primary/10 pt-12">
          {F({
            as: 'h2',
            path: 'cta.heading',
            value: content.cta.heading,
            className: 'font-serif text-2xl md:text-3xl text-primary leading-snug mb-4',
          })}
          {F({ as: 'p', path: 'cta.body', value: content.cta.body, className: 'text-secondary leading-relaxed mb-8' })}
          <div className="flex flex-col sm:flex-row gap-4">
            {editable ? (
              <>
                {F({
                  as: 'span',
                  path: 'cta.primaryLabel',
                  value: content.cta.primaryLabel,
                  className:
                    'inline-block bg-accent-rust text-white py-3 px-8 rounded-full text-base font-medium text-center',
                })}
                {F({
                  as: 'span',
                  path: 'cta.secondaryLabel',
                  value: content.cta.secondaryLabel,
                  className:
                    'inline-block bg-white border border-primary/20 text-primary py-3 px-8 rounded-full text-base font-medium text-center',
                })}
              </>
            ) : (
              <>
                <a
                  href={content.cta.primaryHref}
                  className="inline-block bg-accent-rust text-white py-3 px-8 rounded-full hover:bg-accent-rust/90 transition-colors text-base font-medium text-center"
                >
                  {content.cta.primaryLabel}
                </a>
                <Link
                  href={content.cta.secondaryHref}
                  className="inline-block bg-white border border-primary/20 text-primary py-3 px-8 rounded-full hover:border-primary/40 transition-colors text-base font-medium text-center"
                >
                  {content.cta.secondaryLabel}
                </Link>
              </>
            )}
          </div>
          {F({ as: 'p', path: 'cta.footer', value: content.cta.footer, className: 'mt-6 text-sm text-muted' })}
        </section>

      {/* ── Edit toolbar ── */}
      {editable && (
        <div className="fixed bottom-0 inset-x-0 z-50 bg-[#2a1f17] text-white border-t border-white/10 shadow-[0_-4px_20px_rgba(0,0,0,0.25)]">
          {showPaste && (
            <div className="max-w-[var(--container-wide)] mx-auto px-6 py-4">
              <label className="block text-xs uppercase tracking-widest text-white/60 mb-2">
                Paste someone&rsquo;s JSON to preview their edits
              </label>
              <textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                rows={6}
                className="w-full rounded bg-black/30 border border-white/15 p-3 font-mono text-xs text-white/90 focus:outline-none focus:ring-2 focus:ring-accent-rust/50"
                placeholder='{ "hero": { ... }, ... }'
              />
              {pasteError && <p className="text-red-300 text-sm mt-2">{pasteError}</p>}
              <div className="flex gap-3 mt-3">
                <button
                  onClick={doLoad}
                  className="px-4 py-2 rounded bg-accent-rust hover:bg-accent-rust/90 text-sm font-medium"
                >
                  Load &amp; preview
                </button>
                <button
                  onClick={() => {
                    setShowPaste(false);
                    setPasteError('');
                  }}
                  className="px-4 py-2 rounded bg-white/10 hover:bg-white/20 text-sm"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {showComment && (
            <div className="max-w-[var(--container-wide)] mx-auto px-6 py-4 border-b border-white/10">
              <label className="block text-xs uppercase tracking-widest text-white/60 mb-2">
                {activePath ? (
                  <>
                    Comment on{' '}
                    <span className="text-white/90 normal-case tracking-normal">“{activeExcerpt}…”</span>
                  </>
                ) : (
                  'Click into a paragraph first, then add a comment'
                )}
              </label>
              <textarea
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                rows={3}
                autoFocus
                className="w-full rounded bg-black/30 border border-white/15 p-3 text-sm text-white/90 focus:outline-none focus:ring-2 focus:ring-accent-rust/50"
                placeholder="e.g. this number feels high, check it against the spend page"
              />
              <div className="flex gap-3 mt-3">
                <button
                  onClick={doSaveComment}
                  disabled={!activePath || !commentDraft.trim()}
                  className="px-4 py-2 rounded bg-accent-rust hover:bg-accent-rust/90 disabled:opacity-40 text-sm font-medium"
                >
                  Save comment
                </button>
                <button
                  onClick={() => {
                    setShowComment(false);
                    setCommentDraft('');
                  }}
                  className="px-4 py-2 rounded bg-white/10 hover:bg-white/20 text-sm"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {comments.length > 0 && (
            <ul className="max-w-[var(--container-wide)] mx-auto px-6 py-3 border-b border-white/10 space-y-1 text-sm">
              {comments.map((c, i) => (
                <li key={`${c.path}:${i}`} className="flex items-baseline gap-3">
                  <span className="text-white/50 truncate max-w-[24ch]" title={c.path}>“{c.excerpt}…”</span>
                  <span className="text-white/90 flex-1">{c.text}</span>
                  <button
                    onClick={() => setComments((cs) => cs.filter((_, j) => j !== i))}
                    className="text-white/50 hover:text-white"
                    aria-label="Remove comment"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="max-w-[var(--container-wide)] mx-auto px-6 py-3 flex items-center gap-3 flex-wrap">
            <span className="text-sm text-white/70">
              Editing locally. Copy the JSON (edits + comments) and send it back.
            </span>
            <div className="flex-1" />
            <button
              onClick={doCopy}
              className="px-4 py-2 rounded bg-accent-rust hover:bg-accent-rust/90 text-sm font-semibold"
            >
              {copied ? 'Copied ✓' : 'Copy JSON'}
            </button>
            <button
              onClick={() => setShowComment((v) => !v)}
              className="px-4 py-2 rounded bg-white/10 hover:bg-white/20 text-sm"
              title={activePath ? `Comment on ${activePath}` : 'Click into a paragraph first'}
            >
              Add comment{comments.length ? ` (${comments.length})` : ''}
            </button>
            <button
              onClick={() => setShowPaste((s) => !s)}
              className="px-4 py-2 rounded bg-white/10 hover:bg-white/20 text-sm"
            >
              Paste JSON
            </button>
            <button onClick={doReset} className="px-4 py-2 rounded bg-white/10 hover:bg-white/20 text-sm">
              Reset
            </button>
          </div>
        </div>
      )}
    </ContentPageLayout>
  );
}
