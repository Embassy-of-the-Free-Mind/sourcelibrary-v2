import { Metadata } from 'next';
import { ReactNode } from 'react';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import { withArticleMeta } from '@/lib/article-metadata';
import SourceQuote from '@/components/articles/SourceQuote';
import PageFigure from '@/components/articles/PageFigure';
import ArticleImage from '@/components/articles/ArticleImage';
import { Spelt, SpellingSwitch } from '@/components/articles/Spelling';

// Written on Thanksgiving Day 2026. Every quotation was checked against the stored page text on 2026-11-26
// (production get_quote for the Plymouth books; a needle check against `pages` for the rest). English books are
// quoted as printed, with long s set as s; the other languages are the library's translations as they stand.
// Mourt's Relation is quoted and shown from the John Carter Brown Library copy on the Internet Archive
// (relationoriourna00unse). The library's own copy was a microfilm scan too poor to show readers and was
// withdrawn on 2026-11-26, so nothing here links to it.
// Opened by eye on 2026-11-26: printed pp. 32, 37 and 61 of Mourt's Relation in the John Carter Brown Library copy
// (the three passages quoted, each read against the leaf); Ripa's Abondanza (p. 29); the Summer
// and Autumn woodcuts in the 1499 Hypnerotomachia (p. 199); the leaf of painted gods in the Florentine Codex
// (p. 33); the August engraving used as the hero; the two Goltzius prints of Ceres.
// Early English quotations carry a modern-spelling twin (Spelt / the `modern` prop), written by hand on
// 2026-11-26 under the rule stated in the Sources note: spelling, capitals and abbreviations only. When a
// printed quotation is changed, change its twin with it.
// The reader's own modernized-spelling view was opened by eye on 2026-11-26 on the linked Romeo and Juliet page.
// The counts of thanksgiving-day prints are from catalogue titles, classed by the occasion each title names.
// The name and the national day (#1205). Read against the page image on 2026-11-26: Young 1841 p. 231
// (running head and footnote 3); Northwood 1827 vol. 1 pp. 109 and 117; Godey's September 1863 pp. 276 and 277;
// Love 1895 pp. 71, 403, 404 and 409. Against the stored text only: Young p. 229 (the Prince note), Love pp. 400
// and 408, Love's contents page. The 1827 Northwood does not carry the "national festival" wish of the 1852
// revision, so nothing here gives it to 1827. Northwood's Thanksgiving sermon does mention the pilgrims (p. 100),
// so the article does not say the novel leaves them out.
//
// Reworked for general readers on 2026-11-27 (#1205): a larger type size, a new opening, the nine questions with
// their pictures as a contents block, and about half the length. Nothing new is quoted: every quotation here is
// one of those checked above, or a shorter cut of one, and its twin was cut to match. The nine pictures in the
// contents block are details cut from pages and prints the article shows or links whole.
// Added the same day, at Derek's ask for an early picture of the holiday and a check of the title:
// - "One paragraph": on the 1622 leaf (p. 61, opened by eye again on 2026-11-27) the feast begins after a
//   semicolon inside a longer paragraph and runs 115 words to "and others." (counted by script). Young's 1841
//   page gives it a paragraph of its own (seen on p. 231). The title follows the editions since Young; the body
//   states the 1622 layout.
// - Homer's "Thanksgiving Day: The Dinner", Harper's Weekly, 27 November 1858, p. 761: the Met's open-access
//   image (object 392256, isPublicDomain true), opened by eye; the header, caption and scene are as described.
// - Gleason's Pictorial, "A New England Thanksgiving Dinner": NOT seen. Date (1851) and scene are from the
//   Historic New England record as carried by Digital Commonwealth. The article does not call either picture
//   the first: the search did not establish a first.

const SLUG = 'first-thanksgiving-ceres-horn-of-plenty';
const TITLE = 'The First Thanksgiving Is One Paragraph Long';
const SUBTITLE =
  'It names no turkey and never says thanksgiving. Where the rest of the holiday comes from, page by page: the name, the bird, the Thursday, the harvest supper and the horn of plenty.';
const DESCRIPTION =
  'The 1621 Plymouth feast is one paragraph by Edward Winslow. Where the name, the turkey, the Thursday and the horn of plenty come from, page by page.';
const HERO = 'https://images.sourcelibrary.org/artwork/art-goltzius-avgvstvs.jpg';
const HERO_ALT =
  'Engraving headed AVGVSTVS from a Netherlandish series of the months: reapers rest and eat beside a field of standing grain, with a stone bridge, trees and a farmhouse.';

export const metadata: Metadata = withArticleMeta(SLUG, {
  title: `${TITLE} - Articles - Source Library`,
  description: DESCRIPTION,
  openGraph: { images: [{ url: HERO, alt: HERO_ALT }], title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', images: [{ url: HERO, alt: HERO_ALT }] },
  alternates: { canonical: `/articles/${SLUG}` },
});

const BOOK = {
  winslow: '/book/good-newes-from-new-england',
  morton: '/book/new-english-canaan-or-new-canaan-containing-an-abstract-of-new-england',
  bradford: '/book/history-of-plymouth-plantation-william-bradford',
  brand: '/book/observations-on-popular-antiquities-including-the-whole-of-ed',
  tusser: '/book/five-hundreth-points-of-good-husbandry-tusser',
  virgil: '/book/opera-elzevir-pocket-virgil',
  erasmus: '/book/adages-erasmus',
  ovid: '/book/metamorphoseon-libri-xv-ovid',
  colonna: '/book/hypnerotomachia-poliphili-ubi-humana-omnia-non-nisi-somnium--2',
  ripa: '/book/ripa-iconologia-1603-ripa',
  sahagun: '/book/florentine-codex-vol-1-books-1-5',
  dapper: '/book/historische-beschryving-der-stadt-amsterdam-waer-in-de-dapper',
  wolf1723: '/book/dienst-freundliche-einladungs-schrifft-zu-dem-jahrl-dankfeste-vor-gott',
  tobler1771: '/book/erndte-predigt-uber-psalm-cxxvi-v-5-die-mit-thranen-saen-werden-mit-fr',
  hymn1800: '/book/lob-und-danklied-zu-gott-dem-allmachtigen-fur-den-segen-des-gegenwarti',
  plague1714: '/book/verordnunge-wie-es-bey-anzustellendem-danck-feste-wegen-der-befreyunge',
  young: '/book/chronicles-of-the-pilgrim-fathers-of-the-colony-of-plymouth-from-1602',
  northwood: '/book/northwood-a-tale-of-new-england-vol-1-sarah-josepha-hale',
  godeys: '/book/godeys-ladys-book-september-1863-vol-67-sarah-josepha-hale-editor',
  love: '/book/the-fast-and-thanksgiving-days-of-new-england-william-deloss-love',
};

const IMG = (book: string, page: number) => `https://images.sourcelibrary.org/pages/${book}/${String(page).padStart(4, '0')}.jpg`;
// Winslow's book is a microfilm scan served from the Internet Archive; the frame is the reader page minus one.
const FILM = (item: string, page: number) => {
  const frame = String(page - 1).padStart(4, '0');
  return `https://iiif.archive.org/image/iiif/3/${item}%2F${item}_jp2.zip%2F${item}_jp2%2F${item}_${frame}.jp2/full/1200,/0/default.jpg`;
};
// Mourt's Relation, John Carter Brown Library copy: the leaf is the printed page plus 19 (checked on pp. 32, 37, 61).
const MOURT = 'https://archive.org/details/relationoriourna00unse';
const MOURT_PAGE = (printedPage: number) => `${MOURT}/page/n${printedPage + 19}/mode/1up`;
const WINSLOW_FILM = 'bim_early-english-books-1475-1640_good-newes-from-new-engl_winslow-edward_1624';
// Two prints from the library's artwork collection. Inscriptions read on the prints, 2026-11-26: the first is
// lettered "Anno 1596. HGoltzius Inuent. Saenredam sculptor" and signed C. Schonaeus; the second is numbered 3 and
// signed C. Schonaeus, and the Rijksmuseum record (RP-P-OB-10.581) gives Goltzius as engraver after his own design.
const CULT_OF_CERES = 'https://images.sourcelibrary.org/artwork/art-goltzius-the-cult-of-ceres.jpg';
const CERES_OVAL = 'https://images.sourcelibrary.org/artwork/art-goltzius-ceres-bacchus-venus-en-ceres-serietitel.jpg';
// Pictures stored with the article (public/articles/<slug>/): the pages of Mourt, Young, Hale and Love, cut down
// from the Internet Archive scans (fetched live through the image optimizer they timed out, 504, in the local
// render of 2026-11-26), and the nine `q-` details for the contents block.
const LOCAL = (name: string) => `/articles/${SLUG}/${name}.jpg`;

const p = 'text-secondary leading-relaxed mb-6 font-body';
// scroll-mt: the contents block links to these headings, and the site header is fixed.
const h2 = 'text-2xl md:text-3xl text-primary mt-16 mb-6 scroll-mt-24';

/**
 * The article's questions, in order. Each is a section heading (its `id`) and a card in the contents block at
 * the top, whose picture is a detail of the page or print that answers it.
 */
const QUESTIONS: { id: string; q: string; alt: string }[] = [
  {
    id: 'feast',
    q: 'What do we really know about 1621?',
    alt: 'Detail of printed page 61 of Mourt’s Relation (1622), headed NEW-ENGLAND, &c.: the lines beginning ‘our harvest being gotten in’.',
  },
  {
    id: 'guests',
    q: 'Who came to the feast?',
    alt: 'Detail of printed page 37 of Mourt’s Relation: the numbered articles of the peace, with the side note ‘The agreements of peace betweene vs and Massasoyt’.',
  },
  {
    id: 'wampanoag',
    q: 'Did the Wampanoag give thanks?',
    alt: 'Detail of printed page 53 of Winslow’s Good Newes from New-England (1624), a microfilm frame: the lines ‘sing, daunce, feast, giue thankes, and hang vp Garlandes’.',
  },
  {
    id: 'thanksgiving-day',
    q: 'Was it a thanksgiving?',
    alt: 'Detail of page 71 of Love’s Fast and Thanksgiving Days of New England (1895): the paragraph beginning ‘That this was a harvest festival cannot be disputed’.',
  },
  {
    id: 'harvest',
    q: 'Where does the harvest feast come from?',
    alt: 'Detail of an engraving of 1596: farm workers kneel with clasped hands before Ceres, who is crowned with wheat and holds a sickle and a horn of plenty.',
  },
  {
    id: 'horn',
    q: 'Why a horn of plenty?',
    alt: 'Detail of an engraving by Goltzius: Ceres, crowned with ears of wheat, holds a horn spilling fruit and grain, and a child looks up at her.',
  },
  {
    id: 'name',
    q: 'Who called it the first Thanksgiving?',
    alt: 'Detail of page 231 of Young’s Chronicles of the Pilgrim Fathers (1841), with the running head THE FIRST THANKSGIVING.',
  },
  {
    id: 'turkey',
    q: 'When did the turkey take the head of the table?',
    alt: 'Detail of page 109 of Hale’s novel Northwood (1827): the lines beginning ‘The roasted turkey took precedence on this occasion’.',
  },
  {
    id: 'national',
    q: 'How did it become a national holiday?',
    alt: 'Detail of page 276 of Godey’s Lady’s Book for September 1863, a microfilm frame: the heading OUR NATIONAL THANKSGIVING and the verse from Nehemiah under it.',
  },
];
const Q = Object.fromEntries(QUESTIONS.map((x) => [x.id, x.q]));

/** The contents block: the nine questions, each with its picture, linked to its section. Rows on a phone, cards from tablet width. */
function Questions() {
  return (
    <nav aria-label="In this article" data-no-lightbox className="not-prose mt-10 mb-4">
      <ol className="grid gap-4 md:grid-cols-3 md:gap-x-6 md:gap-y-8">
        {QUESTIONS.map((x, i) => (
          <li key={x.id} data-card>
            <a href={`#${x.id}`} className="group flex items-center gap-4 md:block">
              <div className="w-28 shrink-0 overflow-hidden border border-stone-200 md:w-auto">
                <ArticleImage src={LOCAL(`q-${x.id}`)} alt={x.alt} sizes="(max-width: 768px) 112px, 300px" />
              </div>
              <p className="font-body text-base leading-snug text-primary md:mt-3 md:text-lg">
                <span className="mr-2 tabular-nums text-muted">{i + 1}</span>
                <span className="decoration-accent-gold/70 decoration-1 underline-offset-4 group-hover:underline">
                  {x.q}
                </span>
              </p>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/**
 * A quotation from Mourt's Relation with its page beside it, laid out as SourceQuote lays out a library quote.
 * SourceQuote links into the reader; this book is read from another library's copy, so the links go there.
 */
function MourtQuote({
  printedPage,
  alt,
  modern,
  children,
}: {
  printedPage: number;
  alt: string;
  /** The same words in modern spelling (see Spelling.tsx). */
  modern: string;
  children: ReactNode;
}) {
  const href = MOURT_PAGE(printedPage);
  return (
    <figure className="not-prose my-10 grid gap-6 md:grid-cols-[1fr_minmax(0,16rem)] items-center">
      <blockquote className="border-l-2 border-accent-gold/60 pl-5 font-body text-lg leading-relaxed text-primary">
        <div>
          <Spelt modern={modern}>{children}</Spelt>
        </div>
        <figcaption className="mt-3 text-sm text-muted not-italic">
          <em>A Relation or Journall</em> (London, 1622), <a href={href}>p. {printedPage}</a>. John Carter Brown
          Library copy
          <SpellingSwitch />
        </figcaption>
      </blockquote>
      <div
        className="w-full max-w-[12rem] mx-auto md:max-w-none"
        data-lightbox-href={href}
        data-lightbox-caption={`A Relation or Journall (London, 1622), p. ${printedPage}. John Carter Brown Library copy, Internet Archive`}
      >
        <ArticleImage
          src={LOCAL(`mourt-1622-p${printedPage}-jcb`)}
          alt={alt}
          sizes="(max-width: 768px) 192px, 256px"
        />
      </div>
    </figure>
  );
}

export default function FirstThanksgivingPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader feature headerVariant="dark"
          title={TITLE}
          subtitle={SUBTITLE}
          image={HERO}
          imageAlt={HERO_ALT}
        >
          <p className="text-stone-400 text-sm mt-4">26 November 2026</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <article className="prose-content prose-roomy max-w-none">
        <p className="text-[1.2em] text-primary leading-relaxed mb-6 font-body">
          Thanksgiving is one of America’s favourite holidays. For hundreds of years, Americans have feasted
          with their families, giving thanks and eating turkey.
        </p>

        <p className={p}>
          The legend is that the early Pilgrims settled in America, almost died, and thanks to Native
          Americans were able to feast on turkey and enjoy a cornucopia (whatever that is!?).
        </p>

        <p className={p}>
          In this article we investigate the real sources of this story, to explore how it became the holiday
          of today. What is legend and what is true? We’ve found the original sources for Thanksgiving in the
          Source Library, and were happy to discover the esoteric roots of the cornucopia and the “Cult of
          Ceres”. Thanks for reading through these gems of Americana!
        </p>

        <p className={p}>
          Here is the short version. All that was written down at the time is one paragraph, in a letter that
          Edward Winslow sent home from Plymouth. It has no turkey in it, and it never says thanksgiving. The
          turkey, the name and the Thursday were each added later, and we can show you the page each one comes
          from. The horn of plenty is far older than any of them, and goes back to the Roman goddess Ceres.
        </p>

        <p className={p}>
          This is the holiday as Winslow Homer drew it for <em>Harper’s Weekly</em> in 1858, five years
          before it became a national day: an old man carving, a second table for the children, and not a
          Pilgrim in the room. The earliest picture we found is{' '}
          <a href="https://www.digitalcommonwealth.org/search/commonwealth-oai:nv936665t">
            an engraving of 1851
          </a>{' '}
          in <em>Gleason’s Pictorial</em>, and it shows the same thing, a man carving a bird at a family
          table.
        </p>

        <div className="max-w-2xl mx-auto">
          <PageFigure
            src={LOCAL('harpers-1858-thanksgiving-dinner')}
            alt="Wood engraving from Harper’s Weekly, 27 November 1858, page 761, captioned THANKSGIVING DAY: THE DINNER. A large family sits at a long table while an old man with spectacles pushed up on his forehead carves a bird; a servant stands behind him, a woman carries in a covered dish, and children eat at a smaller table at the right."
            href="https://www.metmuseum.org/art/collection/search/392256"
            source={<>Winslow Homer, <em>Thanksgiving Day: The Dinner</em>, <em>Harper’s Weekly</em>, 27 November 1858</>}
            credit="The Metropolitan Museum of Art, New York, Harris Brisbane Dick Fund, 1936. Public domain"
          >
            Thanksgiving as a national weekly drew it in 1858.
          </PageFigure>
        </div>

        <p className={p}>We take it as nine questions. Pick one, or read straight through.</p>

        <Questions />

        <h2 id="feast" className={h2}>{Q.feast}</h2>

        <p className={p}>
          The paragraph is in <a href={MOURT}><em>A Relation or Journall of the beginning and proceedings of
          the English Plantation setled at Plimoth in New England</em></a> (London, 1622), known as Mourt’s
          Relation after the “G. Mourt” who signed its preface. Near the end is “A letter sent from New-England
          to a friend in these parts”, which Edward Winslow later acknowledged in print. This is everything it
          says about the feast.
        </p>

        <MourtQuote
          printedPage={61}
          alt="Printed page 61 of Mourt’s Relation, headed NEW-ENGLAND, &c., a full page of roman type beginning ‘them in the blossome; our harvest being gotten in’."
          modern="our harvest being gotten in, our governor sent four men on fowling, that so we might after a more special manner rejoice together, after we had gathered the fruit of our labours; they four in one day killed as much fowl, as with a little help beside, served the company almost a week, at which time amongst other recreations, we exercised our arms, many of the Indians coming amongst us, and amongst the rest their greatest king Massasoit, with some ninety men, whom for three days we entertained and feasted, and they went out and killed five deer, which they brought to the plantation and bestowed on our governor, and upon the captain, and others. And although it be not always so plentiful, as it was at this time with us, yet by the goodness of God, we are so far from want, that we often wish you partakers of our plenty."
        >
          our harvest being gotten in, our Governour sent foure men on fowling, that so we might after a more
          speciall manner reioyce together, after we had gathered the fruit of our labours; they foure in one
          day killed as much fowle, as with a little helpe beside, served the Company almost a weeke, at which
          time amongst other Recreations, we exercised our Armes, many of the Indians coming amongst vs, and
          amongst the rest their greatest King Massasoyt, with some nintie men, whom for three dayes we
          entertained and feasted, and they went out and killed fiue Deere, which they brought to the
          Plantation and bestowed on our Governour, and vpon the Captaine, and others. And although it be not
          alwayes so plentifull, as it was at this time with vs, yet by the goodnesse of God, we are so farre
          from want, that we often wish you partakers of our plentie.
        </MourtQuote>

        <p className={p}>
          That is the spelling of 1622, when a printer set “us” as “vs” and “five” as “fiue”. The switch under
          the quotation puts every early quotation in this article into modern spelling. Only spelling, capitals
          and abbreviations change, and the page beside each quotation shows the print.
        </p>

        <p className={p}>
          In the 1622 printing the passage is not even a paragraph of its own. It starts after a semicolon,
          part-way through a paragraph that has been about the year’s crops and goes on to the peace. The
          feast itself, down to “and others”, takes 115 words.
        </p>

        <p className={p}>
          Three things are plain on the page. The verb is rejoice, and the word thanksgiving does not appear.
          The birds are “<Spelt modern="fowl">fowle</Spelt>”, and no turkey is named. And much of the meat came
          from the guests: Massasoit arrived with some ninety men, stayed three days, and his hunters brought
          five deer.
        </p>

        <p className={p}>
          The colony’s governor that year was William Bradford. His history of the colony, first printed in
          Boston in 1856, mentions no feast and no guests. It does give the harvest, and adds that “
          <Spelt modern="besides water fowl, there was great store of wild turkeys, of which they took many">
            besides water foule, ther was great store of wild Turkies, of which they tooke many
          </Spelt>
          ” (<Link href={`${BOOK.bradford}?page=136`}>p. 105</Link>). The turkey of the modern table comes from
          that sentence. The three days, the ninety guests and the deer come from Winslow’s.
        </p>

        <h2 id="guests" className={h2}>{Q.guests}</h2>

        <p className={p}>
          Mourt’s Relation also describes the guests. The colonists had been at Plymouth about three months
          before they spoke with any of them. On Friday 16 March 1621 a man walked alone into the settlement
          and “
          <Spelt modern="saluted us in English, and bade us welcome">saluted vs in English, and bad vs well-come</Spelt>
          ” (<a href={MOURT_PAGE(32)}>p. 32</a>).
        </p>

        <p className={p}>
          This was Samoset. What he told them accounts for the cleared and empty land they had settled on. The
          place was called Patuxet, and “
          <Spelt modern="about four years ago, all the inhabitants died of an extraordinary plague">
            about foure yeares agoe, all the Inhabitants dyed of an extraordinary plague
          </Spelt>
          ” (<a href={MOURT_PAGE(33)}>p. 33</a>). He also said why the neighbouring people were hostile. An
          English shipmaster named Hunt had lured men aboard to trade, twenty of them from Patuxet, “carried
          them away, and sold them for slaves”. One of the twenty walked into Plymouth six days later: Squanto,
          “<Spelt modern="the only native of Patuxet">the onely native of Patuxat</Spelt>”, who had lived in
          London (<a href={MOURT_PAGE(35)}>p. 35</a>).
        </p>

        <p className={p}>
          Thomas Morton, who came to Massachusetts Bay a few years later, saw what the plague had left. The
          bones and skulls were still lying where people had lived, and the forest, he wrote, “
          <Spelt modern="seemed to me a new found Golgotha">seemed to mee a new found Golgatha</Spelt>” (
          <Link href="/book/new-english-canaan-or-new-canaan-containing-an-abstract-of-new-england?page=23">
            <em>New English Canaan</em>, 1637, p. 23
          </Link>
          ).
        </p>

        <p className={p}>
          On 22 March, the day Squanto came, Massasoit arrived with sixty men (
          <a href={MOURT_PAGE(36)}>p. 36</a>). The two sides agreed a peace of six articles. Each would help the
          other if attacked, and each would leave its weapons behind when visiting. The description of
          Massasoit follows the articles.
        </p>

        <MourtQuote
          printedPage={37}
          alt="Printed page 37 of Mourt’s Relation, headed IN AMERICA, with the six numbered articles of the peace, a side note ‘The agreements of peace betweene vs and Massasoyt’, and the description of Massasoit."
          modern="In his person he is a very lusty man, in his best years, an able body, grave of countenance, and spare of speech: in his attire little or nothing differing from the rest of his followers, only in a great chain of white bone beads about his neck"
        >
          In his person he is a very lustie man, in his best yeares, an able body, graue of countenance, and
          spare of speech: In his Attyre little or nothing differing from the rest of his followers, only in a
          great Chaine of white bone Beades about his necke
        </MourtQuote>

        <p className={p}>
          That peace is what the feast letter reports on straight after the deer: “
          <Spelt modern="We have found the Indians very faithful in their covenant of peace with us; very loving and ready to pleasure us">
            Wee haue found the Indians very faithfull in their Covenant of Peace with vs; very louing and
            readie to pleasure vs
          </Spelt>
          ”. The same page ends with a judgement: “
          <Spelt modern="They are a people without any religion, or knowledge of any God, yet very trusty">
            They are a people without any Religion, or knowledge of any God, yet very trustie
          </Spelt>
          ”.
        </p>

        <h2 id="wampanoag" className={h2}>{Q.wampanoag}</h2>

        <p className={p}>
          Winslow took that judgement back. He sailed for England in September 1623 and published a second
          book, <Link href={BOOK.winslow}><em>Good Newes from New-England</em></Link> (London, 1624). Its
          account of the religion of the people around Plymouth opens by correcting the feast letter.
        </p>

        <SourceQuote
          book="good-newes-from-new-england"
          page={60}
          printedPage={52}
          src={FILM(WINSLOW_FILM, 60)}
          source={<>Winslow, <em>Good Newes from New-England</em> (London, 1624)</>}
          pageAlt="Printed page 52 of Good Newes from New-England, a microfilm frame, where the account of Wampanoag religion begins."
          modern="whereas myself and others, in former letters (which came to the press against my will and knowledge) wrote, that the Indians about us are a people without any religion, or knowledge of any God, therein I erred, though we could then gather no better: for as they conceive of many divine powers, so of one whom they call Kiehtan, to be the principal and maker of all the rest, and to be made by none"
        >
          whereas my selfe and others, in former Letters (which came to the Presse against my will and
          knowledge) wrote, that the Indians about us are a people without any Religion, or knowledge of any
          God, therein I erred, though we could then gather no better: For as they conceive of many divine
          powers, so of one whom they call Kiehtan, to be the principall and maker of all the rest, and to be
          made by none
        </SourceQuote>

        <p className={p}>
          On the next page he says what people did when they wanted something of Kiehtan, or had been given it.
        </p>

        <SourceQuote
          book="good-newes-from-new-england"
          page={61}
          printedPage={53}
          src={FILM(WINSLOW_FILM, 61)}
          source={<>Winslow, <em>Good Newes from New-England</em> (London, 1624)</>}
          pageAlt="Printed page 53 of Good Newes from New-England."
          modern="This power they acknowledge to be good, and when they would obtain any great matter, meet together, and cry unto him, and so likewise for plenty, victory, etc. sing, dance, feast, give thanks, and hang up garlands and other things in memory of the same."
        >
          This power they acknowledge to be good, and when they would obtaine any great matter, meete together,
          and cry vnto him, and so likewise for plentie, victorie, &amp;c. sing, daunce, feast, giue thankes,
          and hang vp Garlandes and other thinges in memorie of the same.
        </SourceQuote>

        <p className={p}>
          So in Winslow’s own pages the people who “<Spelt modern="feast, give thanks">feast, giue thankes</Spelt>”
          for plenty are the Wampanoag, and he does not connect them with the three days of 1621. The rest he
          describes through what he already knew. Spirits tied to particular places remind him of antiquity:
          “as in former ages Apollo had his temple at Delphos, and Diana at Ephesus” (
          <Link href={`${BOOK.winslow}?page=62`}>p. 54</Link>).
        </p>

        <h2 id="thanksgiving-day" className={h2}>{Q['thanksgiving-day']}</h2>

        <p className={p}>
          Not as the colonists used the word. They did keep days of thanksgiving, and Winslow and Bradford
          both describe one. It was in the summer of 1623 and it was about rain. A drought from the third week
          of May to the middle of July was killing the corn, and “
          <Spelt modern="A day was appointed by public authority">A day was appoynted by publique authoritie</Spelt>
          ” for fasting and prayer (<Link href={`${BOOK.winslow}?page=57`}>Winslow, p. 49</Link>). The next
          morning it began to rain, and it rained for some fourteen days. So “
          <Spelt modern="another solemn day was set apart and appointed for that end">
            another solemne day was set a-part and appoynted for that end
          </Spelt>
          ” (<Link href={`${BOOK.winslow}?page=58`}>p. 50</Link>). Bradford tells it the same way: a day of
          humiliation, the rain, and then “
          <Spelt modern="they also set apart a day of thanksgiving">they also sett aparte a day of thanksgiveing</Spelt>
          ” (<Link href={`${BOOK.bradford}?page=173`}>p. 142</Link>).
        </p>

        <p className={p}>
          That is the pattern. A day of thanksgiving was appointed by authority, for a named mercy, as the
          counterpart of a fast. It was a day of worship and could fall in any month. The 1621 feast has none
          of these marks, and Winslow, who wrote about both, used “<Spelt modern="rejoice">reioyce</Spelt>” for
          the one and “thanksgiving” for the other.
        </p>

        <p className={p}>
          Printed thanksgivings in Europe look the same. The library’s catalogue lists 100 German sermons,
          prayers and orders for days of thanksgiving, printed between 1646 and 1800. Going by the occasion
          each title names, 28 mark an anniversary of the Reformation, of a religious peace or of a church’s
          foundation, 13 a military victory, and seven the end of a plague, like the <Link href={BOOK.plague1714}>order of 1714</Link>. Three are for the harvest (
          <Link href={BOOK.wolf1723}>1723</Link>, <Link href={BOOK.tobler1771}>1771</Link> and{' '}
          <Link href={BOOK.hymn1800}>about 1800</Link>).
        </p>

        <p className={p}>
          William DeLoss Love wrote the history of these days,{' '}
          <Link href={BOOK.love}><em>The Fast and Thanksgiving Days of New England</em></Link> (Boston and New
          York, 1895). He read Winslow’s paragraph the same way.
        </p>

        <SourceQuote
          book="the-fast-and-thanksgiving-days-of-new-england-william-deloss-love"
          page={85}
          printedPage={71}
          src={LOCAL('love-1895-p71')}
          source={<>Love, <em>The Fast and Thanksgiving Days of New England</em> (Boston and New York, 1895)</>}
          pageAlt="Page 71 of Love’s The Fast and Thanksgiving Days of New England, with the running head HARVEST FESTIVAL AT PLYMOUTH: the end of Winslow’s letter in its 1622 spelling, Love’s comment, and two footnotes."
        >
          That this was a harvest festival cannot be disputed. But it has generally been termed the first
          autumnal thanksgiving in New England, and some have supposed that it was the inauguration of a
          continuous series of thanksgiving occasions. Such is not the fact. … It was not a day set apart for
          religious worship, but a whole week of festivity.
        </SourceQuote>

        <h2 id="harvest" className={h2}>{Q.harvest}</h2>

        <p className={p}>
          What the colonists did in 1621 already had an English name. Thomas Tusser’s{' '}
          <Link href={BOOK.tusser}><em>Five Hundreth Points of Good Husbandry</em></Link> (1573) lists the
          feasts a farmer owed his workers through the year. The one in August is harvest home, when the
          ploughman is owed “
          <Spelt modern="his harvest home goose">his haruest home goose</Spelt>” (
          <Link href={`${BOOK.tusser}?page=159`}>fol. 77r</Link>).
        </p>

        <p className={p}>
          John Brand’s <Link href={BOOK.brand}><em>Observations on Popular Antiquities</em></Link>, in Henry
          Ellis’s edition of 1813, collects two centuries of reports of the custom: a supper when the crops
          were in, where “master and servant sit at the same table” (
          <Link href={`${BOOK.brand}?page=473`}>p. 439</Link>). The reports keep naming one goddess. Paul
          Hentzner, a German travelling in England in 1598, met country people bringing in their last load of
          corn with “an image richly dressed, by which perhaps they would signify Ceres”. Two centuries on,
          William Hutchinson reported the same in his <em>History of Northumberland</em>.
        </p>

        <SourceQuote
          book="observations-on-popular-antiquities-including-the-whole-of-ed"
          page={476}
          printedPage={442}
          src={IMG('69ee475f6dd925d126f421de', 476)}
          source={<>Brand, <em>Observations on Popular Antiquities</em>, ed. Ellis (London, 1813)</>}
          pageAlt="Page 442 of Brand’s Popular Antiquities, with footnotes in Latin and English."
        >
          an Image apparelled in great finery, crowned with flowers, a sheaf of corn placed under her arm, and
          a scycle in her hand … This they call the Harvest Queen, and it represents the Roman Ceres.
        </SourceQuote>

        <p className={p}>
          Ceres was the Roman goddess of the crops, and the antiquaries were pointing at real texts. In
          Virgil’s <em>Georgics</em> no one is to put the sickle to the ripe ears until he “gives untutored
          motions and speaks songs to Ceres” (
          <Link href={`${BOOK.virgil}?page=43`}>1.347–350, in the Elzevir edition of 1670</Link>). Hendrick
          Goltzius designed a print of that thanks in 1596, and Jan Saenredam engraved it. Three farm workers,
          the nearest on his knees with his hat in his hand, face a Ceres crowned with wheat, who carries a
          sickle and a horn of roots and grain while the reaping goes on behind her. The verse underneath is
          their prayer: “Goddess mighty over the crops, glory of the fertile countryside, we worship you,
          humbly we venerate you, who bestow rich wealth on us and supply the whole human race with most
          welcome gifts.”
        </p>

        <div className="max-w-xl mx-auto">
          <PageFigure
            src={CULT_OF_CERES}
            alt="Engraving: Ceres, crowned with ears of wheat and holding a sickle and a twisted horn full of roots, fruit and grain, stands before three farm workers, two of them kneeling, one with clasped hands; behind them reapers and a plough team work the fields under a rising sun, and a chariot drawn by dragons crosses the sky. Four lines of Latin verse run beneath."
            href="/artwork/goltzius-the-cult-of-ceres"
            source={<>Jan Saenredam after Hendrick Goltzius, <em>The Cult of Ceres</em> (1596)</>}
            credit="National Gallery of Art, Washington. Public domain (CC0)"
          >
            The worship of Ceres, first of three prints on the worship of Ceres, Venus and Bacchus.
          </PageFigure>
        </div>

        <p className={p}>
          For reformers this ancestry was a charge against the custom, and the same page of Brand cites two
          of them making it. The governor of Plymouth reasoned in the same way. When Morton’s settlement set
          up a maypole, Bradford wrote that they danced about it “
          <Spelt modern="As if they had anew revived and celebrated the feasts of the Roman goddess Flora">
            As if they had anew revived &amp; celebrated the feasts of ye Roman Goddes Flora
          </Spelt>
          ” (<Link href={`${BOOK.bradford}?page=268`}>p. 237</Link>).
        </p>

        <p className={p}>
          Europeans had been finding Ceres in America for a century before Plymouth. At the front of the
          Florentine Codex (1577) Bernardino de Sahagún’s painters set out the gods of the Mexica four to a
          leaf, each with a caption. The caption over Chicomecoatl reads <em>es otra diosa ceres</em>: “is
          another goddess Ceres”.
        </p>

        <div className="max-w-lg mx-auto">
          <PageFigure
            src={IMG('69dfeba8090ad7d5c33b0f36', 33)}
            alt="A leaf of the Florentine Codex in four panels, each a painted god with a caption: Quetzalcoatl; Chicome coatl, in a rose dress holding up a vessel and a shield with a flower, captioned ‘es otra diosa ceres’; Cioacoatl; and Teteu inna."
            href={`${BOOK.sahagun}?page=33`}
            source={<>Sahagún, Florentine Codex, vol. 1 (1577)</>}
          >
            Chicomecoatl, top right, captioned as another Ceres.
          </PageFigure>
        </div>

        <h2 id="horn" className={h2}>{Q.horn}</h2>

        <p className={p}>
          The horn of plenty has its own descent, and Erasmus set it out in the{' '}
          <Link href={`${BOOK.erasmus}?page=299`}><em>Adages</em></Link> under <em>Copiae cornu</em>. There are
          two stories. In the first the infant Jupiter is hidden on Cretan Ida and fed by a she-goat. She
          breaks a horn against a tree, and the nymph Amalthea wreathes it with herbs, fills it with fruit and
          brings it to the child. In the second the horn belongs to the river Achelous, which wrestles
          Hercules as a bull and loses it, and the nymphs “filled it with every kind of fruit and called it
          the horn of plenty” (<Link href={`${BOOK.ovid}?page=269`}>commentary in a Venice Ovid of 1565</Link>).
          Erasmus adds what the image means: “The
          horn, for its part, signifies the hardness of the earth, and the fruits signify its fertility”
          (Basel, 1559, p. 193).
        </p>

        <p className={p}>
          Goltzius also engraved Ceres by herself, the third of a set with Bacchus and Venus, and the horn he
          gave her is hard to take for a goat’s. It is ribbed and soft and lies coiled in her lap like a
          length of gut, with fruit, roots and ears of grain coming out of its mouth. Her daughter Proserpina
          stands beside her. The couplet under the picture reads: “Now that the oak is scorned and the acorn
          put away, take the welcome gifts of the grain-bearing goddess.”
        </p>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={CERES_OVAL}
            alt="Engraving in an oval frame: Ceres, half length, crowned with ears of wheat, holds a posy of flowers in one hand and in the other arm a long ribbed horn that coils like an intestine and spills fruit, roots and grain; a child with braided hair looks up at her, a sickle is held up behind them, dragons fill the upper corners and vegetables the lower. Two lines of Latin verse run beneath."
            href="/artwork/goltzius-ceres-bacchus-venus-en-ceres-serietitel"
            source={<>Hendrick Goltzius, <em>Ceres</em>, from the series Bacchus, Venus and Ceres</>}
            credit="Rijksmuseum, Amsterdam, RP-P-OB-10.581, which dates it between 1575 and 1607. Public domain"
          >
            Ceres with Proserpina, and a horn of plenty that coils.
          </PageFigure>
        </div>

        <p className={p}>
          In pictures the horn became a harvest object. In the{' '}
          <Link href={BOOK.colonna}><em>Hypnerotomachia Poliphili</em></Link> (Venice, 1499) a carving of the
          seasons shows Summer crowned with grain and holding a horn of ripe grain, and Autumn as an infant
          with a horn of grapes. Cesare Ripa’s <Link href={BOOK.ripa}><em>Iconologia</em></Link> (Rome, 1603),
          a handbook of personifications, opens with Abundance, a woman crowned with flowers who holds “the
          horn of plenty filled with many and diverse fruits, grapes, olives, and others”.
        </p>

        <div className="grid gap-x-8 md:grid-cols-2 items-start">
          <PageFigure
            src={IMG('6a0850ea15c643eb1af4913f', 199)}
            alt="A page of the 1499 Hypnerotomachia with two arched woodcuts: a woman crowned with wheat holding a horn full of grain, captioned FLAVAE MESSI S, and a naked child crowned with grapes, captioned MVSTVLENTO AVTVMNO S."
            href={`${BOOK.colonna}?page=199`}
            source={<><em>Hypnerotomachia Poliphili</em> (Venice, 1499)</>}
          >
            Summer with a horn of ripe grain, inscribed to the yellow harvest, and Autumn with a horn of
            grapes.
          </PageFigure>
          <PageFigure
            src={IMG('699050547d19f3f2aac1e087', 29)}
            alt="The first page of Ripa’s Iconologia, headed ABONDANZA: a woodcut of a woman crowned with flowers who holds a horn spilling fruit in one hand and a sheaf of wheat in the other."
            href={`${BOOK.ripa}?page=29`}
            source={<>Ripa, <em>Iconologia</em> (Rome, 1603)</>}
          >
            Abundance, with the horn in her right hand and a sheaf of wheat in her left arm.
          </PageFigure>
        </div>

        <p className={p}>
          Ripa gives the horn to many of his figures, among them Europe, who{' '}
          <Link href={`${BOOK.ripa}?page=356`}>sits between two crossed horns</Link>.{' '}
          <Link href={`${BOOK.ripa}?page=362`}>His America</Link> has none. She carries a bow and an arrow.
          She was given a horn in Amsterdam in 1638, at the entry of Marie de’ Medici, which Olfert
          Dapper describes in his <Link href={`${BOOK.dapper}?page=167`}>history of the city</Link> (1663).
          Four water goddesses stood for Europe, Asia, America and Africa, and “Each had a cornucopia under
          the arm, furnished with the fruits that fall in each’s region”.
        </p>

        <h2 id="name" className={h2}>{Q.name}</h2>

        <p className={p}>
          Winslow’s word was rejoice. The name his three days now carry is on a page printed in Boston in
          1841. That year Alexander Young published{' '}
          <Link href={BOOK.young}><em>Chronicles of the Pilgrim Fathers</em></Link>, the colony’s first
          documents collected with notes, and in it Winslow’s letter. In his edition the feast has a
          paragraph of its own. Over the page he set the running head “The First Thanksgiving”, and at “the
          fruit of our labors” he added a footnote.
        </p>

        <SourceQuote
          book="chronicles-of-the-pilgrim-fathers-of-the-colony-of-plymouth-from-1602"
          page={261}
          printedPage={231}
          src={LOCAL('young-1841-p231')}
          source={<>Young, <em>Chronicles of the Pilgrim Fathers</em> (Boston, 1841), note 3</>}
          pageAlt="Page 231 of Young’s Chronicles of the Pilgrim Fathers, with the running head THE FIRST THANKSGIVING, Winslow’s account of the feast in modern spelling, and four footnotes."
        >
          This was the first Thanksgiving, the harvest festival of New England. On this occasion they no doubt
          feasted on the wild turkey as well as venison.
        </SourceQuote>

        <p className={p}>
          “No doubt” is the editor’s. Winslow names no turkey. Young had it from Bradford, whose manuscript
          was not yet in print and whom he read in the extracts made by Thomas Prince:{' '}
          <Link href={`${BOOK.young}?page=259`}>two pages earlier</Link> he quotes “abundance of wild turkeys,
          with venison” and cites it “Bradford, in Prince”. So the footnote joined two accounts that say
          different things, and gave the result a name.
        </p>

        <h2 id="turkey" className={h2}>{Q.turkey}</h2>

        <p className={p}>
          By then the New England Thanksgiving had a supper of its own, and it had been described in print.
          Sarah Josepha Hale’s novel <Link href={BOOK.northwood}><em>Northwood</em></Link> (Boston, 1827) sits
          an English visitor down at a New Hampshire farmer’s Thanksgiving table.
        </p>

        <SourceQuote
          book="northwood-a-tale-of-new-england-vol-1-sarah-josepha-hale"
          page={108}
          printedPage={109}
          src={LOCAL('northwood-1827-p109')}
          source={<>Hale, <em>Northwood; a Tale of New England</em>, vol. 1 (Boston, 1827)</>}
          pageAlt="Page 109 of Hale’s Northwood in the Boston printing of 1827: a full page of type describing the Thanksgiving supper, from the roasted turkey to the chicken pie."
        >
          The roasted turkey took precedence on this occasion, being placed at the head of the table; and well
          did it become its lordly station, sending forth the rich odour of its savoury stuffing, and finely
          covered with the frost of the basting. … A goose and pair of ducklings occupied side stations on the
          table, the middle being graced, as it always is on such occasions, by that rich burgomaster of the
          provisions, called a chicken pie. This pie … is, like the celebrated pumpkin pie, an indispensable
          part of a good and true Yankee Thanksgiving; the size of the pie usually denoting the gratitude of
          the party who prepares the feast.
        </SourceQuote>

        <p className={p}>
          Hale’s farmer ends the meal by thanking God “as tens of thousands throughout our state are doing
          this day” (<Link href={`${BOOK.northwood}?page=116`}>p. 117</Link>). The day was a State’s, and
          each State chose its own.
        </p>

        <h2 id="national" className={h2}>{Q.national}</h2>

        <p className={p}>
          A thanksgiving proclaimed for the whole country began with a victory. After Burgoyne’s surrender the
          Continental Congress recommended a day to the States, and it was kept on 18 December 1777 (
          <Link href={`${BOOK.love}?page=416`}>Love, p. 400</Link>). On 25 September 1789 Elias Boudinot moved
          in the House that the President be asked to recommend a day of thanksgiving for the new
          Constitution. Mr. Burke of South Carolina “did not like this mimicking of European customs”, and Mr.
          Tucker, of the same State, said: “It is a religious matter, and as such is proscribed to us” (
          <Link href={`${BOOK.love}?page=419`}>pp. 403–404</Link>). The resolution passed, and Washington
          appointed Thursday 26 November 1789. The yearly harvest day stayed with the States.
        </p>

        <p className={p}>
          By 1863 Hale was the editor of <em>Godey’s Lady’s Book</em>. Her editorial “Our National
          Thanksgiving”, in the{' '}
          <Link href={`${BOOK.godeys}?page=60`}>number for September 1863</Link> (pp. 276–277), reports that in
          1859 “thirty States and three Territories held the Thanksgiving Festival on the same day”, which
          was “the last Thursday in November”, and asks whether the proclamation for “Thursday the 26th of
          November (1863)” should not “emanate from the President of the Republic”. Her precedent is not
          Plymouth, which the editorial does not mention. It rests the day on “the appointment of Jehovah in
          the ‘Feast of Weeks,’ or Harvest Festival”. Lincoln appointed that Thursday, and Love counts it the
          first national appointment of the yearly harvest thanksgiving (
          <Link href={`${BOOK.love}?page=425`}>p. 409</Link>).
        </p>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src={LOCAL('godeys-1863-p276')}
            alt="A column of page 276 of Godey’s Lady’s Book for September 1863, a black-and-white microfilm frame: the heading OUR NATIONAL THANKSGIVING, a verse from Nehemiah, and the first four paragraphs of the editorial."
            href={`${BOOK.godeys}?page=60`}
            source={<><em>Godey’s Lady’s Book</em>, September 1863, p. 276</>}
          >
            Hale’s editorial, with the States of 1859 and the last Thursday in November.
          </PageFigure>
        </div>

        <p className={p}>
          Love’s own book holds both stories. His chapter on 1621 is headed “The Harvest Festival at
          Plymouth”, and yet on his last page about the national day he writes that the forefathers
          “christened it at Plymouth in the golden autumn of 1621” (
          <Link href={`${BOOK.love}?page=425`}>p. 409</Link>).
        </p>

        <h2 id="summary" className={h2}>Each part, and its page</h2>

        <dl className="not-prose my-8 font-body text-secondary">
          {(
            [
              [
                'The three days, the ninety guests, the five deer',
                <>Winslow’s letter of 1621, <a href={MOURT_PAGE(61)}>printed in 1622</a>.</>,
              ],
              [
                'The turkey',
                <>
                  <Link href={`${BOOK.bradford}?page=136`}>Bradford’s history</Link>, and the head of the table in{' '}
                  <Link href={`${BOOK.northwood}?page=108`}>Hale’s novel of 1827</Link>.
                </>,
              ],
              [
                'The name “first Thanksgiving”',
                <><Link href={`${BOOK.young}?page=261`}>Young’s footnote</Link> of 1841.</>,
              ],
              [
                'The Thursday',
                <>
                  Washington’s in 1789 and Lincoln’s in 1863. Both fell on 26 November, as Thanksgiving does
                  in 2026.
                </>,
              ],
              [
                'The word thanksgiving',
                <>
                  At Plymouth it belonged to a different kind of day, such as the one{' '}
                  <Link href={`${BOOK.winslow}?page=58`}>set apart in 1623 for rain</Link>.
                </>,
              ],
              [
                'The harvest supper',
                <>
                  The English harvest home, which{' '}
                  <Link href={`${BOOK.brand}?page=476`}>antiquaries traced to Ceres</Link> and reformers held
                  against Rome.
                </>,
              ],
              [
                'The horn of plenty',
                <>
                  Amalthea’s or Achelous’s, as <Link href={`${BOOK.ripa}?page=29`}>Ripa’s Abundance</Link> holds
                  it.
                </>,
              ],
              [
                'Meeting to sing, dance, feast and give thanks for plenty',
                <>
                  What <Link href={`${BOOK.winslow}?page=61`}>Winslow says the Wampanoag did</Link>.
                </>,
              ],
            ] as [string, ReactNode][]
          ).map(([part, source]) => (
            <div key={part} className="grid gap-x-6 gap-y-1 border-b border-stone-200/70 py-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <dt className="text-primary">{part}</dt>
              <dd>{source}</dd>
            </div>
          ))}
        </dl>

        <p className="text-sm text-muted leading-relaxed mt-12 font-body">
          Sources. Quotations from English books are the printed words as the library transcribes them, with
          the long s set as s. The modern spellings were written for this article: spelling and capitals are
          brought to present use, “&amp;”, “&amp;c.” and “ye” are written out, and names with a settled modern
          form (Massasoit, Patuxet, Golgotha) are given it; Kiehtan, the words, their order and the
          punctuation are as printed. The library’s reader offers a reading of the same kind on some pages of
          its early English books, as on{' '}
          <Link href="/book/the-most-excellent-and-lamentable-tragedie-of-romeo-and-juli?page=12">
            this page of the 1599 <em>Romeo and Juliet</em>
          </Link>
          . The two verses under the Goltzius prints were translated for this article from the prints.
          Quotations from Latin, Italian, Spanish and Dutch books are the library’s English translations as
          they stand on the linked pages. Mourt’s Relation is quoted from the images of the John Carter Brown
          Library’s copy on the Internet Archive. The counts of thanksgiving-day prints come from catalogue
          titles, classed by the occasion each names, on 26 November 2026. The books of 1827 to 1895 are quoted in their own spelling. The proclamations of 1777, 1789
          and 1863 are not in the library in their first printings; their dates are given from Love, who
          reprints the first. Hale’s editorial is read from a black-and-white film scan of the magazine. The
          pages of Young, Hale and Love are shown from the Internet Archive’s scans. The engraving from{' '}
          <em>Harper’s Weekly</em> is the Metropolitan Museum’s open-access image of its own impression; the
          engraving in <em>Gleason’s Pictorial</em> is described from the catalogue record and was not seen
          for this article. The pictures beside the
          nine questions at the top are details of pages and prints shown or linked in the article.
        </p>
      </article>
    </ContentPageLayout>
  );
}
