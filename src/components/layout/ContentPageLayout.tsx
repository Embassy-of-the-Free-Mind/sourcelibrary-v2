import Link from 'next/link';
import { ReactNode } from 'react';
import SiteHeader from './SiteHeader';
import ParallaxImage from './ParallaxImage';
import heroFiles from '@/generated/article-hero-files.json';

const HERO_FILES = heroFiles as Record<string, { srcset: { src: string; w: number }[] }>;

/* ── Hero header: site header + dark gradient hero ── */

interface ContentHeaderProps {
  title: string;
  subtitle?: string;
  children?: ReactNode; // extra hero content (badges, etc.)
  /** The page's main action (a button), shown inside the hero under the subtitle,
   *  with or without an image. Unlike `children`, it never drops below the hero. */
  actions?: ReactNode;
  /** Optional background image URL for the hero section */
  image?: string;
  imageAlt?: string;
  /** How the hero image fills the banner.
   *  'cover' (default): scale to cover, cropping as needed.
   *  'tile': size to the image's own height (so a fixed-row mosaic shows all its
   *  rows, never cropped top/bottom) and repeat horizontally to fill the width. */
  imageFit?: 'cover' | 'tile';
  /** Override the hero min-height classes (default 260px, 340px on md). */
  heightClass?: string;
  /** Match the page's ContentPageLayout maxWidth so the hero aligns with the body. */
  maxWidth?: 'narrow' | 'standard' | 'wide' | 'full';
  /** The site header above the hero: 'light' (default) or the solid 'dark' bar the book pages use. */
  headerVariant?: 'light' | 'dark';
  /** Article hero: 70vh tall from `md` up, picture drifting with a slight parallax. */
  feature?: boolean;
  /** With `feature`: where the back link above the title goes, and its words. */
  backHref?: string;
  backLabel?: string;
  /** Darken the whole picture, not just its foot, so text set high on a busy or light
   *  engraving still reads (WCAG AA). For heroes whose text runs tall on a phone (#1275). */
  scrim?: boolean;
}

export function ContentHeader({ title, subtitle, children, actions, image, imageAlt, imageFit = 'cover', heightClass, maxWidth = 'standard', headerVariant = 'light', feature = false, backHref = '/articles', backLabel = 'All articles', scrim = false }: ContentHeaderProps) {
  if (feature) heightClass = 'min-h-[400px] md:min-h-[70vh]';
  const headerWidthClass =
    maxWidth === 'full'
      ? ''
      : maxWidth === 'narrow'
        ? 'max-w-[var(--container-narrow)]'
        : maxWidth === 'wide'
          ? 'max-w-[var(--container-wide)]'
          : 'max-w-[var(--container-standard)]';
  return (
    <>
      <SiteHeader variant={headerVariant} />

      <div className={`relative overflow-hidden text-white ${image ? `pt-16 pb-10 md:pt-24 md:pb-14 ${heightClass || 'min-h-[260px] md:min-h-[340px]'} flex flex-col justify-end` : 'py-16 md:py-20'}`}>
        {image ? (
          <>
            {imageFit === 'tile' ? (
              <div
                role="img"
                aria-label={imageAlt || ''}
                className="absolute inset-0"
                style={{
                  backgroundImage: `url(${image})`,
                  backgroundSize: 'auto 100%',
                  backgroundRepeat: 'repeat-x',
                  backgroundPosition: 'center',
                }}
              />
            ) : feature ? (
              <ParallaxImage src={image} alt={imageAlt || ''} srcset={HERO_FILES[image]?.srcset} />
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={image}
                alt={imageAlt || ''}
                className="absolute inset-0 w-full h-full object-cover"
              />
            )}
            {scrim && <div className="absolute inset-0" style={{ background: 'rgba(26,22,18,0.72)' }} />}
            <div className="absolute inset-0" style={{ background: 'linear-gradient(to top, rgba(26,22,18,0.94) 0%, rgba(26,22,18,0.75) 35%, rgba(26,22,18,0.35) 65%, rgba(26,22,18,0.15) 100%)' }} />
          </>
        ) : (
          <div className="absolute inset-0 bg-gradient-to-b from-[#2a1f17] to-[#1a1612]" />
        )}
        <div className={`relative w-full ${headerWidthClass} mx-auto px-6 md:px-12 animate-fade-in-up`}>
          {/* Article hero: the way back and the date line sit above the title. */}
          {feature && (
            <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-stone-300 [&_p]:m-0 [&_p]:text-stone-300">
              <Link href={backHref} className="inline-flex items-center gap-2 text-white hover:text-stone-200 transition-colors">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                </svg>
                <span className="underline decoration-accent-gold/70 underline-offset-4">{backLabel}</span>
              </Link>
              {children}
            </div>
          )}
          <h1 className={`font-serif text-4xl md:text-5xl tracking-tight ${subtitle ? 'mb-4' : ''} ${image ? 'drop-shadow-[0_2px_12px_rgba(0,0,0,0.4)]' : ''}`}>{title}</h1>
          {subtitle && (
            <p className={`text-lg md:text-xl text-stone-300 max-w-2xl font-body leading-relaxed ${image ? 'drop-shadow-[0_1px_6px_rgba(0,0,0,0.3)]' : ''}`}>{subtitle}</p>
          )}
          {actions && <div className="mt-6">{actions}</div>}
          {!image && !feature && children}
        </div>
      </div>

      {/* Date/byline below hero when image is present */}
      {image && !feature && children && (
        <div className="bg-cream">
          <div className={`${headerWidthClass} mx-auto px-6 md:px-12 pt-6`}>
            {children}
          </div>
        </div>
      )}
    </>
  );
}

/* ── Sub-page header: back-link + gradient bg ── */

interface SubPageHeaderProps {
  title: string;
  subtitle?: string;
  backHref?: string;
  backLabel?: string;
}

export function SubPageHeader({
  title,
  subtitle,
  backHref = '/',
  backLabel = 'Back to Library',
}: SubPageHeaderProps) {
  return (
    <div className="mb-8">
      <Link
        href={backHref}
        className="inline-flex items-center gap-2 text-muted hover:text-secondary mb-4"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
        </svg>
        {backLabel}
      </Link>
      <h1 className="text-3xl font-bold text-primary">{title}</h1>
      {subtitle && <p className="text-secondary mt-2">{subtitle}</p>}
    </div>
  );
}

/* ── Page wrapper ── */

interface ContentPageLayoutProps {
  /** Full-width header (ContentHeader). Omit for sub-pages that use SubPageHeader inside children. */
  header?: ReactNode;
  children: ReactNode;
  /** Additional classes on <main> */
  className?: string;
  /** Max-width variant (see globals.css --container-* vars, issue #232)
   *  narrow: 672px — focused reading, forms
   *  standard: 1024px — most content pages (default)
   *  wide: 1280px — browse, multi-column
   *  full: no max-width, edge-to-edge
   */
  maxWidth?: 'narrow' | 'standard' | 'wide' | 'full';
  /** Background color — defaults to stone-50 */
  bg?: string;
  /** Remove padding from main content area (e.g. for full-bleed maps) */
  noPadding?: boolean;
}

export default function ContentPageLayout({
  header,
  children,
  className = '',
  maxWidth = 'standard',
  bg = 'bg-stone-50',
  noPadding = false,
}: ContentPageLayoutProps) {
  const widthClass =
    maxWidth === 'full'
      ? ''
      : maxWidth === 'narrow'
        ? 'max-w-[var(--container-narrow)]'
        : maxWidth === 'wide'
          ? 'max-w-[var(--container-wide)]'
          : 'max-w-[var(--container-standard)]';

  return (
    <div className={`min-h-screen ${bg}`}>
      {header}
      <main className={`${widthClass} ${widthClass ? 'mx-auto' : ''} ${noPadding ? '' : 'px-6 md:px-12 py-12'} ${className}`}>
        {children}
      </main>
    </div>
  );
}
