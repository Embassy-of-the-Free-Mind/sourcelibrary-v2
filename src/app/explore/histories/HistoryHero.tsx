import Image from 'next/image';
import Link from 'next/link';
import SiteHeader from '@/components/layout/SiteHeader';
import { readerHref, type Pick } from './histories';

// The top of a history: its word, its question, and a plate from one of its books, side by side on the site's dark
// ground. Same width as the chart below it, so the two line up. The plate links to its page in the reader.
// A page that is not a history (the progress sourcebook, /progress) passes its own `crumbs` and no word.
type Crumb = { href: string; label: string };
const HISTORY_CRUMBS: Crumb[] = [{ href: '/explore', label: 'Explore' }, { href: '/explore/histories', label: 'Histories' }];
export default function HistoryHero({ title, question, pick, crumbs = HISTORY_CRUMBS }: {
  title: string; question: string; pick: Pick | { word?: undefined; translit?: undefined; image: Pick['image'] }; crumbs?: Crumb[];
}) {
  const { image } = pick;
  return (
    <>
      <SiteHeader variant="dark" />
      <div className="text-white bg-gradient-to-b from-[#2a1f17] to-[#1a1612]">
        <div className="mx-auto w-[min(calc(100%-2rem),980px)] py-10 md:py-16 grid gap-10 md:grid-cols-[minmax(0,1fr)_360px] md:items-end">
          <div>
            <p className="text-sm text-stone-300 mb-8 md:mb-10">
              {crumbs.map((c, i) => (
                <span key={c.href}>
                  {i > 0 && ' / '}
                  <Link href={c.href} className="text-stone-300 hover:text-white">{c.label}</Link>
                </span>
              ))}
            </p>
            <h1 className={`font-serif text-6xl md:text-7xl tracking-tight ${pick.word ? 'mb-3' : 'mb-6'}`}>{title}</h1>
            {pick.word && (
              <p className="font-serif text-2xl text-stone-300 mb-8">
                {pick.word} <span className="italic">{pick.translit}</span>
              </p>
            )}
            <p className="font-body text-xl leading-relaxed text-stone-200 max-w-[34rem]">{question}</p>
          </div>
          <figure className="m-0">
            <Link href={readerHref(image.book, image.page)} className="block relative h-72 md:h-[22rem]">
              <Image src={image.src} alt={image.alt} fill priority sizes="(max-width: 768px) 100vw, 360px" className="object-contain object-left md:object-right-bottom" />
            </Link>
            <figcaption className="mt-3 text-sm leading-snug text-stone-400 md:text-right">{image.caption}</figcaption>
          </figure>
        </div>
      </div>
    </>
  );
}
