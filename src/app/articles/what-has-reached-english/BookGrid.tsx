// Six books from the #2094 / #2121 random samples for which no other English translation was found (WorldCat,
// Open Library, web search; the five by named authors also went through #2121's third search and stayed "none").
// A grid of pages, each linked to that page in the reader. Pages chosen by eye on 2026-12-10.
import Link from 'next/link';
import ArticleImage from '@/components/articles/ArticleImage';

const IMG = 'https://images.sourcelibrary.org/pages';

export const GRID_BOOKS = [
  {
    slug: 'de-radio-astronomico-et-geometrico-frisius', id: '69b185b8c4be2cdd0edc40fb', page: 104,
    title: 'On the Astronomical and Geometrical Staff', who: 'Gemma Frisius', when: 'Antwerp, 1545',
    alt: 'Woodcut of a man sighting along a cross-staff at the top of a tall tower, with the lines of sight drawn to it.',
  },
  {
    slug: 'theatrum-machinarum-novum-neuvermehrter-schauplatz-der-bockler', id: '69a5f6b11cf742c360413d42', page: 63,
    title: 'New Theater of Machines', who: 'Georg Andreas Böckler', when: 'Nuremberg, 1673',
    alt: 'Engraving of a mill: a man turns a great wheel that drives a horizontal millstone through gears, inside a timber frame.',
  },
  {
    slug: 'henrici-glareani-poetae-laureati-de-geographia-liber-unus-glareanus', id: '69b63a771c1c21a373845702', page: 25,
    title: 'On Geography', who: 'Henricus Glareanus', when: 'Basel, 1528',
    alt: 'Woodcut globe with a grid of meridians and parallels, the equator numbered in degrees and the four directions named in Latin.',
  },
  {
    slug: 'modulata-pallas-sive-septem-discrimina-vocum-ad-harmonicae-puteanus', id: '6a476566e602c9fc4bb2b6ce', page: 1,
    title: 'Modulated Pallas, or The Seven Distinctions of Tones', who: 'Erycius Puteanus', when: 'Milan, 1599',
    alt: 'Title page of Modulata Pallas with an owl printer’s device, library stamps and shelf marks.',
  },
  {
    slug: 'dialectica-breuis-trebizond', id: '69aec79a2bb3df12d9b41eeb', page: 1,
    title: 'Brief Dialectics', who: 'George of Trebizond', when: '1530',
    alt: 'Title page of George of Trebizond’s Dialectica brevis with a printer’s device in a wreath and a library stamp.',
  },
  {
    slug: 'prognosticon-anni-1482-paulus-de-middelburg', id: '69dbcb0c1040d1d5e20b14ec', page: 5,
    title: 'Prognostication for the Year 1482', who: 'Paulus de Middelburgo', when: 'Venice, 1481',
    alt: 'First page of a printed incunable in gothic type, opening with a large decorated initial Q.',
  },
];

export default function BookGrid() {
  return (
    <div className="not-prose my-10 grid grid-cols-2 md:grid-cols-3 items-start gap-x-4 gap-y-6 font-body">
      {GRID_BOOKS.map((b) => (
        <Link key={b.slug} href={`/book/${b.slug}?page=${b.page}`} className="group block no-underline">
          <div className="rounded-sm overflow-hidden">
            <ArticleImage src={`${IMG}/${b.id}/${String(b.page).padStart(4, '0')}.jpg`} alt={b.alt} sizes="(max-width: 768px) 50vw, 240px" />
          </div>
          <div className="mt-2 text-sm text-primary leading-snug group-hover:underline"><em>{b.title}</em></div>
          <div className="text-xs text-muted">{b.who}, {b.when}</div>
        </Link>
      ))}
    </div>
  );
}
