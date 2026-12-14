import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import SourceQuote from '@/components/articles/SourceQuote';
import { withArticleMeta } from '@/lib/article-metadata';

// How European writers read Marco Polo's burning black stones of Cathay against the coal they
// already had (#2295). Every quotation is the library's translation as it stood on 2026-12-11,
// and each quoted page was checked against its scan that day. Reader links (?page=N) are scan
// numbers; the printed page is given where the leaf carries one.

const TITLE = 'Black Stones: Coal in Europe after Marco Polo';
const DESCRIPTION =
  'Marco Polo described stones that burn in China. Sixteenth-century writers matched them to the coal of Liège, Aachen and Scotland, and to fuel for smiths and salt pans.';

export const metadata: Metadata = withArticleMeta('black-stones', {
  title: `${TITLE} - Articles - Source Library`,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION },
  alternates: { canonical: '/articles/black-stones' },
});

const P = 'text-secondary leading-relaxed mb-6 font-body';
const H2 = 'font-serif text-2xl md:text-3xl text-primary mt-12 mb-6';

const ARCHIVED = (bookId: string, page: number) => `https://images.sourcelibrary.org/pages/${bookId}/${String(page).padStart(4, '0')}.jpg`;

const POLO = 'il-milione-polo';
const POLO_ID = '69e961732beefe2f6f72b7d9';
const MUNSTER = 'cosmographey-das-ist-beschreibung-aller-laender-munster';
const LIBAVIUS = 'singularium-andreae-libavii-pars-3-continens-octo-libros-libavius';
const LIBAVIUS_ID = '69b51d0c261c58d636648948';
const HEYNS = 'spieghel-der-werelt-ghestelt-in-ryme-door-m-peeter-heyns-heyns';
const HEYNS_ID = '69b5258c2379d2fed6c28e3b';
const THOLDE = 'haliographia-a-description-of-all-salt-minerals-tholde';
const DIGBY = 'theatrum-sympateticum-ofte-wonder-toneel-der-natuirs-digby';

export default function BlackStonesPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader
          feature
          headerVariant="dark"
          title="Black Stones"
          subtitle="Marco Polo saw the Chinese burn stones instead of wood. What European writers made of it, and of the coal under their own feet."
          image="https://images.sourcelibrary.org/pages/69b5258c2379d2fed6c28e3b/0102.jpg"
          imageAlt="An open book: on the left a verse on the bishopric of Liège with the printed side note Anno 1198, on the right an engraved map of the Meuse valley from Aachen to Namur."
        >
          <p className="text-stone-400 text-sm mt-4">11 December 2026 &middot; 10 min read</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <article className="prose-content max-w-none">
        <p className="text-xl text-secondary leading-relaxed mb-6 font-body">
          Among the wonders Marco Polo brought back from the court of Kublai Khan was a fuel. Across the
          province of Cathay, he said, people dug black stones out of the mountains in veins and burned them
          like charcoal. A stone laid on the fire in the evening was still alight in the morning.
        </p>
        <p className={P}>
          Readers in Europe met this chapter for three centuries, and they read it with their own coal in
          mind. The library holds the chain of books in which that happened: the chapter itself, a German
          geographer who set it beside the coal of Aachen, a chemist who quoted the geographer, and a run of
          sixteenth- and seventeenth-century writers on what stone coal was, who used it, and what its smoke
          did to a city.
        </p>

        <h2 className={H2}>What Polo saw</h2>
        <p className={P}>
          The chapter is headed <em>Della sorte di vino, che si fa nella provincia del Catajo; e delle pietre,
          che abbruciano &agrave; modo di carboni</em>: of the wine of Cathay, which is rice wine, and of the
          stones that burn like coals. The stones, Polo writes, keep a fire better than wood does. Then he
          gives a reason for their use that has nothing to do with a shortage of trees:
        </p>
        <SourceQuote
          book={POLO}
          page={251}
          printedPage={213}
          src={ARCHIVED(POLO_ID, 251)}
          pageAlt="A printed page of Italian text from the 1827 Florence edition of Il Milione, with a chapter heading half way down."
          source={
            <>
              Marco Polo, <em>Il Milione</em> (Florence, 1827)
            </>
          }
        >
          It is true that they have much wood, but such is the multitude of people, and stoves, and baths
          that are continuously heated, that the wood could not be enough, because there is no one who does
          not go to the stove at least three times a week and bathe; and in winter every day, provided they
          can, and every nobleman or rich man has his stove in his house in which he washes, so that wood
          would not suffice for such burning, and of these stones there is found a very great quantity, and
          they cost little.
        </SourceQuote>
        <p className={P}>
          So in Polo&rsquo;s account coal is a matter of demand: a crowded country with heated baths in every
          rich house burns more than its forests can supply, and the stones are cheap. The editor of the 1827
          Florence edition adds a long note to the chapter (
          <Link href="/book/il-milione-polo?page=250">p. 212</Link>). It says the stones are fossil coal from the
          hills near Peking, and that the Jesuit Gabriel de Magalh&atilde;es had used the rice wine and the
          coal together as one of his proofs that Polo&rsquo;s Cathay was northern China. The note also
          reports the missionary&rsquo;s estimate that the coal lasts five or six times as long as charcoal.
        </p>

        <h2 className={H2}>Behind Aachen on the Meuse</h2>
        <p className={P}>
          Sebastian M&uuml;nster&rsquo;s <em>Cosmographey</em>, first printed at Basel in 1544 and reissued for
          the rest of the century, retold Polo&rsquo;s Cathay chapter by chapter and sent readers who wanted
          more to &ldquo;Paulum Venetum&rdquo;, Polo himself. When M&uuml;nster reached the stones, he added one
          clause of his own.
        </p>
        <SourceQuote
          book={MUNSTER}
          page={1545}
          src="https://images.sourcelibrary.org/cropped/69c8716b6c6f3cc53c857589/69f774b26028036f8e239885.jpg"
          pageAlt="A page in German black letter from Münster's Cosmographey, with a woodcut of a musk deer in the lower half."
          source={
            <>
              Sebastian M&uuml;nster, <em>Cosmographey</em> (Basel, 1598)
            </>
          }
          original={
            <>
              Es ist auch grosser mangel an etlichen orten dieses Landts an Holz / vnnd dargegen hat Gott ihnen
              etwas anders geben / nemlich schwarze Stein / dergleichen man hinder Aach an der Ma&szlig; auch
              findet &hellip;
            </>
          }
        >
          There is also a great lack of wood in some parts of this land, and in exchange, God has given them
          something else, namely black stones, such as are also found behind Aachen on the Meuse; they burn
          just like wood and keep the heat a very long time: for if one is placed in the fire in the evening,
          it keeps the fire until morning.
        </SourceQuote>
        <p className={P}>
          Two things have changed on the way from Venice to Basel. The reason is now scarcity (&ldquo;a great
          lack of wood&rdquo;), where Polo had said there was plenty of wood and not enough of it for the
          baths. And the strange fuel of the Great Khan has become something a German reader could go and
          see in person.
        </p>
        <p className={P}>
          Andreas Libavius, writing a long Latin treatise on bitumens and coals in 1601, shows the next step.
          In his chapter on stone coal he collects reports from Li&egrave;ge, Namur, Waldeck and Zwickau, and
          then cites &ldquo;Muniterus&rdquo; on the people of Cathay, evidently M&uuml;nster, since the words
          follow the <em>Cosmographey</em> closely.
        </p>
        <SourceQuote
          book={LIBAVIUS}
          page={1060}
          src={ARCHIVED(LIBAVIUS_ID, 1060)}
          pageAlt="A dense page of Latin from Libavius's treatise on bitumens, with two printed side notes in the margin."
          source={
            <>
              Andreas Libavius, <em>Singularia</em>, part 3 (Frankfurt, 1601)
            </>
          }
        >
          Regarding the Cataini, Muniterus: In certain places there is a great shortage of wood, in whose
          place certain black stones are dug up from the mountains, which, thrown into the fire, burn like
          coals and preserve the fire, so that if they are lit in the evening, they retain life throughout the
          night.
        </SourceQuote>
        <p className={P}>
          By 1601, then, Polo&rsquo;s stones had become an entry in a European catalogue of coals, filed
          between the pits of Namur and the coal mountain at Zwickau.
        </p>

        <h2 className={H2}>Coal Europe already had</h2>
        <p className={P}>
          None of these writers thought Polo had told them something unknown. Coal had been dug in the Meuse
          valley since before he was born, and the books say so. Peeter Heyns&rsquo;s rhymed atlas, the{' '}
          <em>Spieghel der werelt</em> (Antwerp, 1583), gives each region a verse and a map. The verse for the
          bishopric of Li&egrave;ge lists its lead, iron, sulphur, saltpetre and marble, and ends with its
          coal. A printed note in the margin gives the year.
        </p>
        <SourceQuote
          book={HEYNS}
          page={102}
          src={ARCHIVED(HEYNS_ID, 102)}
          pageAlt="The verse on the bishopric of Liège beside a small engraved map of the Meuse valley, with the side note Anno 1198 in the left margin."
          source={
            <>
              Peeter Heyns, <em>Spieghel der werelt</em> (Antwerp, 1583), side note &ldquo;Anno 1198&rdquo;
            </>
          }
          original={
            <>
              De Hoelie oft steen-colen voor beschreuen,
              <br />
              Is wonderlijck eerst vonden ende ghewrocht hier,
              <br />
              Wt diepe putten, niet sonder vrees van d&rsquo;leuen.
              <br />
              Om gelt en goet wordt dick siele en lijf vercocht hier.
            </>
          }
        >
          The Hoelie, or stone-coal described before,
          <br />
          Was wondrously found and worked here for the first time,
          <br />
          Out of deep pits, not without fear for one&rsquo;s life.
          <br />
          For money and goods, soul and body are often sold here.
        </SourceQuote>
        <p className={P}>
          1198 is more than fifty years before Polo&rsquo;s birth. The French edition of the same atlas, made
          by Heyns&rsquo;s son Zacharias in 1598, says of Hainaut and Namur that the region has &ldquo;houille, which is used in
          place of wood for heating&rdquo; (
          <Link href="/book/zacharias-heyns-miroir-du-monde-1598-heyns?page=49">Miroir du monde, p. 49</Link>).
        </p>
        <p className={P}>
          The other old coal country was Scotland. Girolamo Cardano had seen stone coal at Lyon, where only
          the blacksmiths used it, and Scottish coal arriving in France.
        </p>
        <SourceQuote
          book="de-rerum-varietate-cardano-2"
          page={198}
          printedPage={162}
          src="https://images.sourcelibrary.org/cropped/69c8001f6c6f3cc53c843e25/69f764b178e36db7a74cc3c9.jpg"
          pageAlt="A page of Latin from Cardano's De rerum varietate, the chapter on stones that burn, with two printed side notes."
          source={
            <>
              Girolamo Cardano, <em>De rerum varietate</em> (Basel, 1557)
            </>
          }
        >
          But in Scotland, that is, in the furthest part of Britain toward the North, they are used everywhere
          on account of the scarcity of wood. &hellip; I saw a fairly small cart brought by eight pairs of oxen,
          an indication not so much of the weight of the stones as of the weakness of the oxen.
        </SourceQuote>
        <p className={P}>
          Johann Boehme&rsquo;s{' '}
          <em>Historia Moralis</em> (Frankfurt, 1604) passes on the best-known Scottish story, from Aeneas
          Silvius Piccolomini, later Pope Pius II, who visited Scotland as a young envoy: &ldquo;the beggars
          ask passers-by for stones, which they use for fire, for this region has no wood, and instead of it
          they have coal&rdquo; (<Link href="/book/historia-moralis-das-ist-warhafftige-erzelung-aller-boehme?page=506">p. 488</Link>).
        </p>
        <p className={P}>
          That is the frame M&uuml;nster put Polo into. The black stones were what people burned where the
          trees ran out: on the Meuse, in Scotland, and at the far end of Asia.
        </p>

        <h2 className={H2}>Fuel for smiths and salt pans</h2>
        <p className={P}>
          Who burned it is the next question, and the answer in these books is: the trades that needed a hot
          fire for a long time. Libavius&rsquo;s sources say the smiths of Namur prefer stone coal because
          they &ldquo;can soften iron more easily than others from wood coals&rdquo;, and that the people of
          the district and the regions it is carried to &ldquo;build for themselves very hot and bright fires
          from these in their homes&rdquo; (<Link href="/book/singularium-andreae-libavii-pars-3-continens-octo-libros-libavius?page=1060">p. 1060</Link>). At the
          spa of Boll in W&uuml;rttemberg, Johann Bauhin reported in 1602 that a burning stone found nearby
          was put to two uses: &ldquo;Nowadays some use it for smelting iron; others cook food with it instead
          of wood&rdquo; (<Link href="/book/ein-new-badbuch-und-historische-beschreibung-von-der-bauhin?page=72">p. 52</Link>).
        </p>
        <p className={P}>
          Salt was another. Brine had to be boiled down over a fire for hours at a time. Johann Th&ouml;lde&rsquo;s <em>Haliographia</em> (Leipzig,
          1612), a survey of every salt works he knew, describes how the boilers at Allendorf used what would
          otherwise be wasted. The coal was sifted on a drum of iron wire; two troughs of the dust were mixed
          with one trough of clay and salt water, worked to a dough and rolled into balls &ldquo;the size of a
          child&rsquo;s head&rdquo;, then dried against the warm walls of the pans.
        </p>
        <SourceQuote
          book={THOLDE}
          page={103}
          printedPage={98}
          src="https://images.sourcelibrary.org/cropped/697d9c999788c62e1238c86e/697db26078955ad1a74f4215.jpg"
          pageAlt="A small page of German black letter from Thölde's Haliographia, describing coal balls burned under the salt pans."
          source={
            <>
              Johann Th&ouml;lde, <em>Haliographia</em> (Leipzig, 1612)
            </>
          }
          original={
            <>
              Also man mit warheit sagen darff / da&szlig; ein Land in der Welt / da man mit Leimen Saltz sieden
              kan.
            </>
          }
        >
          These coal-balls are then taken / and laid layer by layer upon the grate / and are lit with wood /
          just like the other coarse coals / this then begins to burn with great force / and can maintain a
          strong fire for several hours / so that a considerable amount of brine can be boiled away with it /
          &hellip; So that one may say with truth / that there is a land in the world / where one can boil salt
          with clay.
        </SourceQuote>
        <p className={P}>
          Even the slag was sold: the townspeople of Allendorf bought it as a light building stone.
        </p>

        <h2 className={H2}>The smoke</h2>
        <p className={P}>
          Polo had noted that the stones give almost no flame, only a long glow. The Europeans who burned them
          indoors found out what else they gave. Libavius ends his chapter with a warning: the smoke &ldquo;in
          an enclosed place is not very healthy&rdquo;. His example is the Dutch crew of Willem Barentsz, who
          wintered on Novaya Zemlya in 1596&ndash;97 and made a fire of coal in their hut. When the hut was
          closed up, &ldquo;all were seized by vertigo, some even fell down astonished, until the chimney was
          cleared and the doors opened&rdquo; (
          <Link href="/book/singularium-andreae-libavii-pars-3-continens-octo-libros-libavius?page=1061">p. 1061</Link>).
        </p>
        <p className={P}>
          A century later the problem was a city&rsquo;s. A Dutch collection of 1709, the{' '}
          <em>Theatrum sympateticum</em>, includes Kenelm Digby&rsquo;s discourse on the powder of sympathy,
          and Digby&rsquo;s example of bad air is London. The black dust, he says, gets into closed chests,
          settles on linen and blossoms, and blackens the phlegm of the inhabitants, and &ldquo;nearly half of
          those who die in London pass away before their time&rdquo; of wasting lungs. Then he names the cause, and the other city that
          shares it:
        </p>
        <SourceQuote
          book={DIGBY}
          page={29}
          printedPage={15}
          src="https://images.sourcelibrary.org/cropped/69c8597a6c6f3cc53c8545c9/69f6e1a3a2dea3705823e6a5.jpg"
          pageAlt="A page of Dutch text from the Theatrum sympateticum, with a side note on the quality of the air."
          source={
            <>
              Kenelm Digby, in <em>Theatrum sympateticum</em> (Leeuwarden and Amsterdam, 1709), pp. 14&ndash;15
            </>
          }
        >
          The same thing, though a bit less, happens in the city of Luyk, just as in London, because the common
          people there also burn only such coal, which is called Houille or smithy-coal.
        </SourceQuote>
        <p className={P}>
          Luyk is Li&egrave;ge. The Meuse town where the coal was first dug, by Heyns&rsquo;s reckoning in 1198,
          had become, with London, the European example of a city living on it. The English words above are our
          translation of the Dutch translator&rsquo;s text, not Digby&rsquo;s own.
        </p>

        <h2 className={H2}>What the books show</h2>
        <p className={P}>
          A nineteenth-century survey of China in the library, S. Wells Williams&rsquo;s{' '}
          <em>The Middle Kingdom</em>, says of Polo&rsquo;s stones that coal &ldquo;seems to have been unknown
          in Europe till after the return of the Venetian to his native land&rdquo; (
          <Link href="/book/the-middle-kingdom-a-survey-of-the-geography-government-education-soci?page=347">p. 305</Link>). The older books contradict him. Li&egrave;ge
          put the start of its pits in 1198, Cardano saw Scottish coal carted into France, and Libavius could
          list coal from half a dozen German districts.
        </p>
        <p className={P}>
          What Polo&rsquo;s chapter gave European readers was a picture of a whole country running on a fuel
          that, at home, belonged to smiths, salt boilers and the poor of treeless places. M&uuml;nster set that
          picture beside the pits of Aachen, Libavius filed it with the coals of Namur and Zwickau, and the
          later books record what came of burning coal at scale: cheaper salt, hotter forges, and the black air
          of Li&egrave;ge and London.
        </p>

        <p className="text-sm text-muted leading-relaxed mt-12 font-body">
          The English of every quotation is Source Library&rsquo;s translation, made with AI assistance and
          checked against the page scans; the original wording is given where it carries the point. Page
          references are to the printed page where the leaf has one, linked to the scan in the reader. The
          picture at the top is the Li&egrave;ge opening of Heyns&rsquo;s <em>Spieghel der werelt</em>.
        </p>
      </article>
    </ContentPageLayout>
  );
}
