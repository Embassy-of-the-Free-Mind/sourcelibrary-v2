import { Metadata } from 'next';
import Link from 'next/link';
import { ReactNode } from 'react';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import PageFigure from '@/components/articles/PageFigure';
import SourceQuote from '@/components/articles/SourceQuote';
import { withArticleMeta } from '@/lib/article-metadata';

// A picture atlas of Renaissance magic, 1489 to 1617, in eleven plates (#2360). Every plate is a
// picture from a public book in the library, opened at full size on 2026-12-13, with a passage from
// the same book. Quotations are the library's English as it stood that day; the originals are the
// page's transcription, with the long s printed as s; printers' abbreviations are written out in some quotes and kept as printed in others. Reader links (?page=N) are scan numbers; the printed page is given where the leaf
// carries one.

const TITLE = 'An Atlas of Renaissance Magic';
const DESCRIPTION =
  'Eleven pictures from the books of Renaissance magic, 1489 to 1617: Ficino, Agrippa, Dee, Bruno, Trithemius, Khunrath and Fludd, each beside its own passage.';

export const metadata: Metadata = withArticleMeta('atlas-of-renaissance-magic', {
  title: `${TITLE} - Articles - Source Library`,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION },
  alternates: { canonical: '/articles/atlas-of-renaissance-magic' },
});

const P = 'text-secondary leading-relaxed mb-6 font-body';
const H2 = 'font-serif text-2xl md:text-3xl text-primary mt-12 mb-6';

const IMG = (bookId: string, file: number) => `https://images.sourcelibrary.org/pages/${bookId}/${String(file).padStart(4, '0')}.jpg`;

const PICO = 'works-1496-bologna-incunabulum-pico-della-mirandola';
const PICO_ID = '6952b01b77f38f6761bc1cc9';
const FICINO = 'de-vita-libri-tres-de-triplici-vita-apologia-quod-necessaria-ficinus';
const FICINO_ID = '69dbc9fe1040d1d5e20a8528';
const PORTAE = 'gates-of-light-portae-lucis-gikatilla';
const PORTAE_ID = '6985ca6c9d0a51f652882357';
const AGRIPPA = 'de-occulta-philosophia-libri-tres-agrippa';
const AGRIPPA_ID = '69b3e5a2c94a4ff7cce22e04';
const DEE = 'the-hieroglyphic-monad-1564-antwerp-dee';
const DEE_ID = '6952d04f77f38f6761bc4ee2';
const BRUNO = 'giordano-bruno-de-umbris-idearum-1582-first-edition-bruno';
const BRUNO_ID = '699050d07d19f3f2aac1e6e4';
const SCOT = 'the-discoverie-of-witchcraft-scot';
const SCOT_ID = '695926cc15b4070cb1e80050';
const PORTA = 'de-humana-physiognomonia-libri-iv-porta';
const PORTA_ID = '6990616fef12272ffdc8db47';
const DELRIO = 'disquisitionum-magicarum-libri-sex-rio';
const DELRIO_ID = '698fb9446b95eeda7d2d38b9';
const TRITHEMIUS = 'steganographia-hoc-est-ars-per-occultam-scripturam-animi-trithemius';
const TRITHEMIUS_ID = '69b51e7e9a81ef7feb3d63b1';
const KHUNRATH = 'amphitheater-of-eternal-wisdom-the-only-true-christian-kabba-khunrath-80a2a0';
const KHUNRATH_ID = '6970e3729b09d309d780a2a0';
const KHUNRATH_PLATE = `https://images.sourcelibrary.org/pages/${KHUNRATH_ID}/plate-6974f8b6501ac7478d4455a3-display.jpg`;
const FLUDD = 'history-of-both-worlds-macrocosm-fludd';
const FLUDD_ID = '6952dac677f38f6761bc683a';

type Plate = { id: string; n: string; year: string; place: string; title: string };

const PLATES: Plate[] = [
  { id: 'ficino', n: 'I', year: '1489', place: 'Florence', title: 'A room painted like the sky' },
  { id: 'gates-of-light', n: 'II', year: '1516', place: 'Augsburg', title: 'The tree of the ten names' },
  { id: 'agrippa', n: 'III', year: '1533', place: 'Cologne', title: 'The man in the pentagram' },
  { id: 'dee', n: 'IV', year: '1564', place: 'Antwerp', title: 'One sign for everything' },
  { id: 'bruno', n: 'V', year: '1582', place: 'Paris', title: 'Wheels for the memory' },
  { id: 'scot', n: 'VI', year: '1584', place: 'London', title: 'The head in the platter' },
  { id: 'porta', n: 'VII', year: '1586', place: 'Vico Equense', title: 'The forehead of a lion' },
  { id: 'del-rio', n: 'VIII', year: '1603', place: 'Mainz', title: 'Moses before Pharaoh' },
  { id: 'trithemius', n: 'IX', year: '1606', place: 'Frankfurt', title: 'Where the spirits live' },
  { id: 'khunrath', n: 'X', year: '1609', place: 'Hanau', title: 'Oratory and laboratory' },
  { id: 'fludd', n: 'XI', year: '1617', place: 'Oppenheim', title: 'Nature and her ape' },
];

const plate = (id: string) => PLATES.find((p) => p.id === id)!;

function Station({ id, children }: { id: string; children: ReactNode }) {
  const p = plate(id);
  return (
    <section id={p.id} className="mt-16 scroll-mt-24">
      <p className="text-xs uppercase tracking-[0.2em] text-muted font-body mb-2">
        Plate {p.n} &middot; {p.year} &middot; {p.place}
      </p>
      <h2 className="font-serif text-3xl text-primary mb-6 mt-0">{p.title}</h2>
      {children}
    </section>
  );
}

function Contents() {
  return (
    <nav aria-label="Plates" className="not-prose my-10">
      <p className="text-xs uppercase tracking-[0.2em] text-muted font-body mb-4">The plates</p>
      <ol className="grid grid-cols-2 md:grid-cols-3 gap-3 list-none p-0 m-0">
        {PLATES.map((p) => (
          <li key={p.id} className="m-0">
            <a
              href={`#${p.id}`}
              className="block h-full rounded-lg border border-border-light bg-white/70 px-3 py-2 hover:border-accent-gold/60 transition-colors"
            >
              <p className="text-[11px] uppercase tracking-wider text-muted font-body">
                {p.n} &middot; {p.year} &middot; {p.place}
              </p>
              <p className="text-sm text-primary font-serif leading-snug">{p.title}</p>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export default function AtlasOfRenaissanceMagicPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader
          feature
          headerVariant="dark"
          title={TITLE}
          subtitle="Eleven pictures from the books of learned magic, 1489 to 1617, each shown beside the passage it belongs to."
          image={KHUNRATH_PLATE}
          imageAlt="Engraved roundel: a man kneels in prayer at a tent on the left, a table of musical instruments stands in the middle, and furnaces and glass vessels fill the right."
        >
          <p className="text-stone-400 text-sm mt-4">13 December 2026 &middot; 14 min read</p>
          <p className="text-stone-400 text-xs mt-2">
            Heinrich Khunrath, <em>Amphitheatrum sapientiae aeternae</em> (Hanau, 1609), engraved by Paullus van der
            Doort. <Link href={`/book/${KHUNRATH}?page=241`} className="underline">Open the plate</Link>.
          </p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <article className="prose-content max-w-none">
        <p className="text-xl text-secondary leading-relaxed mb-6 font-body">
          Between the 1480s and the 1620s a run of learned books set out to say what magic was, how it worked and
          whether a Christian could practise it. Many of them were illustrated, and their pictures are some of the
          strangest of the age: a man stretched across a pentagram, a wheel of spirits&rsquo; names, an ape chained
          to the wrist of Nature.
        </p>
        <p className={P}>
          This atlas takes eleven of those pictures from books the library holds, in the order they were printed.
          Each plate gives the year and place, says plainly what the picture shows, and sets beside it a passage
          from the same book, so that the picture can be read as its author meant it. Every page opens in the
          reader, where the whole book can be read in Latin or English.
        </p>

        <h2 className={H2}>What they meant by magic</h2>
        <p className={P}>
          The word did not mean one thing. Most of these authors drew a line between two kinds. One was the
          dealing with spirits for harm or gain, which the Church condemned and which they called sorcery,
          witchcraft or <em>goetia</em>. The other they called <em>magia naturalis</em>, natural magic: the
          knowledge of the hidden powers God had put into stones, plants, stars and numbers, and the skill of
          using them. A natural magician, on this view, was a natural philosopher who had reached the end of his
          subject.
        </p>
        <p className={P}>
          The young Florentine Giovanni Pico della Mirandola put it most boldly in the speech he wrote in 1486 to
          open a public debate in Rome on nine hundred theses. The debate was forbidden and the speech was never
          given. It was printed after his death, in the collected works his nephew brought out at Bologna in 1496,
          and later readers called it the <em>Oration on the Dignity of Man</em>. The page carries a printed side
          note, <em>Duplex magia</em>, two kinds of magic:
        </p>
        <SourceQuote
          book={PICO}
          page={91}
          src={IMG(PICO_ID, 91)}
          source={<>Pico della Mirandola, <em>Commentationes</em> (Bologna, 1496)</>}
          original={
            <>
              Proposuimus &amp; magica theoremata in quibus duplicem esse magiam significamus quarum altera demonum
              tota opere &amp; auctoritate constat res medius fidius execranda &amp; portentosa. altera nihil est
              aliud cum bene exploratur quam naturalis philosophiae absoluta consumatio.
            </>
          }
          pageAlt="A page of Pico's Oration in roman type, with the printed side note Duplex magia in the margin."
        >
          We have also proposed magical theorems, in which we indicate that magic is of two kinds. The first
          consists entirely of the work and authority of demons; by God, it is an execrable and monstrous thing.
          The second kind, when properly explored, is nothing other than the absolute consummation of natural
          philosophy.
        </SourceQuote>
        <p className={P}>
          The <em>daemones</em> of the first kind are the evil spirits of Christian teaching; elsewhere in these
          books the same Greek word can mean the neutral or kindly spirits of Plato&rsquo;s world, which is why it
          is kept here in its Latin form. Nearly every picture below sits somewhere along Pico&rsquo;s line, and
          some of them were drawn to argue over where it ran.
        </p>

        <Contents />

        <Station id="ficino">
          <PageFigure
            src={IMG(FICINO_ID, 151)}
            alt="A page of roman type with red paragraph marks added by hand, and notes in red ink in the margin, among them Colores mundi, Lapis lazuli and Sphera mundi."
            href={`/book/${FICINO}?page=151`}
            source={<>Marsilio Ficino, <em>De vita libri tres</em> (Florence, 1489)</>}
          >
            The chapter on making a figure of the universe. A reader of this copy wrote the topics in the
            margin in red: the colours of the world, lapis lazuli, the sphere of the world.
          </PageFigure>
          <p className={P}>
            The first plate is a page of words, because the first great book of Renaissance magic had no pictures.
            Marsilio Ficino, the Florentine priest who translated Plato and the Hermetic writings into Latin,
            published <em>Three Books on Life</em> in 1489. The third book, on drawing life from the heavens, tells
            the scholar how to bring the good influence of the stars into his body through his <em>spiritus</em>,
            the fine vapour that was thought to join soul and flesh, by means of music, scents, colours and
            images.
          </p>
          <p className={P}>
            In chapter nineteen, on making a figure of the universe, the picture is in the text. The world has three
            colours, the page says: green, gold and sapphire blue. Ficino reports what a follower of the astrologers
            would do with them, and the chamber he describes is the whole cosmos painted on a ceiling:
          </p>
          <SourceQuote
            book={FICINO}
            page={151}
            src={IMG(FICINO_ID, 151)}
            source={<>Ficino, <em>De vita</em> III.19 (Florence, 1489)</>}
            original={
              <>
                &hellip; in ipsis suae domus penetralibus cubiculum &hellip; in fornice actum figuris eiusmodi &amp;
                coloribus insignitum. Vbi plurimum uigilet atque dormiat.
              </>
            }
            pageAlt="The page of De vita III.19 in roman type, with red paragraph marks and red notes in the margin."
          >
            Therefore, one should construct a chamber in the inner recesses of one&rsquo;s house, fashioned as a
            vaulted ceiling, decorated with such figures and colors. Where one may spend much time awake and
            asleep. &hellip; But let those creators of images see to that. You, however, will fashion a more
            excellent image within yourself.
          </SourceQuote>
          <p className={P}>
            The same page praises a working model of the heavens, like the one Archimedes built and one
            &ldquo;which a certain Florentine of ours, named Laurentius, recently fabricated&rdquo;: Lorenzo della
            Volpaia&rsquo;s planetary clock. Then Ficino steps back. The painted room is for the makers of images;
            the reader is to order his own life as the heavens are ordered.
          </p>
        </Station>

        <Station id="gates-of-light">
          <PageFigure
            src={IMG(PORTAE_ID, 12)}
            alt="Title woodcut: a bearded man in a robe holds a tree of ten linked circles, each with a Hebrew name, under the words Portae lucis."
            href={`/book/${PORTAE}?page=14`}
            source={<>Joseph Gikatilla, <em>Portae lucis</em>, translated by Paulus Ricius (Augsburg, 1516)</>}
          >
            The title woodcut: a man holds the tree of the ten <em>sefirot</em>, their names in Hebrew.
          </PageFigure>
          <p className={P}>
            <em>Sha&lsquo;are orah</em>, the <em>Gates of Light</em>, was written in Castile in the late thirteenth
            century by the Kabbalist Joseph Gikatilla. In 1516 a converted Jew, Paulus Ricius, physician to the
            emperor Maximilian, printed a Latin version of part of it at Augsburg, and Christian readers met the
            Kabbalah through books like this one.
          </p>
          <p className={P}>
            The woodcut shows a man holding the <em>sefirot</em>, the ten powers through which, in Kabbalah, the
            hidden God shows himself, drawn as circles on the branches of a tree. Each circle carries the
            Hebrew name of its <em>sefirah</em>. Under the title runs a line from Psalm 118, <em>Haec est porta Tetragrammaton, iusti
            intrabunt per eam</em>: this is the gate of the Lord, the righteous shall enter by it. Gikatilla&rsquo;s
            book opens as a reply to a friend:
          </p>
          <SourceQuote
            book={PORTAE}
            page={18}
            src={IMG(PORTAE_ID, 16)}
            source={<>Gikatilla, <em>Portae lucis</em> (Augsburg, 1516)</>}
            original={
              <>
                EFFLAGITASTI IAM DVDVM MI DILEctissime: vt circa sancta dei nomina: quæ mensuras: ac sphiros .i.
                numerationes appellari libuit semitā tibi lucis ostenderē
              </>
            }
            pageAlt="The first page of the text of Portae lucis, under the running head PORTAE LVCIS."
          >
            You have long and earnestly requested, my most beloved friend, that I show you the path of light
            concerning the holy names of God &hellip; so that you may be able to obtain your vow and reach the limit
            of your desire.
          </SourceQuote>
          <p className={P}>
            The Latin calls the names <em>mensurae</em> and <em>sphiri</em>, that is <em>numerationes</em>:
            measures, <em>sefirot</em>, numberings. For the Christian readers of 1516 this was the promise of
            Kabbalah, a key to the names of God hidden in the letters of Scripture, and the reason magicians
            from Agrippa to Khunrath wrote Hebrew into their figures.
          </p>
        </Station>

        <Station id="agrippa">
          <PageFigure
            src={IMG(AGRIPPA_ID, 179)}
            alt="Woodcut of a naked man with arms and legs spread inside a circle, his head, hands and feet on the points of a five-pointed star, with planet signs at the points."
            href={`/book/${AGRIPPA}?page=179`}
            source={<>Heinrich Cornelius Agrippa, <em>De occulta philosophia libri tres</em> ([Cologne], 1533), p. clxiii</>}
          >
            The human body measured on the pentagram, with a planet at each point.
          </PageFigure>
          <p className={P}>
            Heinrich Cornelius Agrippa wrote the first draft of his <em>Three Books of Occult Philosophy</em> about
            1510 and sent it to the abbot Trithemius, who appears below. It reached print in full only in 1533,
            and it became the handbook of the subject: natural magic in the first book, celestial magic in the
            second, ceremonial magic in the third. Its pages are full of the tools of the trade, the{' '}
            <em>sigillum</em> or seal, an image cut into metal or stone under a chosen star, and the{' '}
            <em>character</em>, a written sign that stands for a spirit or a planet.
          </p>
          <p className={P}>
            The second book is about number and proportion, and in it Agrippa draws the human body as a measure
            of the world. In this cut the man&rsquo;s head and limbs touch the five points of a pentagram, and each
            point carries a planet. The text beside it explains the geometry:
          </p>
          <SourceQuote
            book={AGRIPPA}
            page={179}
            printedPage="clxiii"
            src={IMG(AGRIPPA_ID, 179)}
            source={<>Agrippa, <em>De occulta philosophia</em> II (1533)</>}
            original={
              <>
                tunc circulum illum super imi pectinis centro ductum, in quinque æquas partes diuidunt,
                perfectumq; pentagonum constituunt
              </>
            }
            pageAlt="The page of Agrippa with the woodcut of the man in the pentagram."
          >
            But if a circle be fashioned upon the same center through the top of the head, and the arms lowered
            until the tips of the fingers touch the circumference of that circle, and the feet are set apart on the
            same circumference &hellip; then they divide that circle drawn upon the center of the pubic bone into
            five equal parts and constitute a perfect pentagon
          </SourceQuote>
          <p className={P}>
            The body is a small world built on the same numbers as the great one, so whatever governs the one has
            a hold on the other. That is the premise of most of the magic in this atlas.
          </p>
        </Station>

        <Station id="dee">
          <PageFigure
            src={IMG(DEE_ID, 1)}
            alt="Woodcut title page: an arch on two columns marked Ignis and Aer, with the sun on one column and the moon on the other, the motto Qui non intelligit aut taceat aut discat on the entablature, and in the centre a shield bearing the monad sign."
            href={`/book/${DEE}?page=1`}
            source={<>John Dee, <em>Monas hieroglyphica</em> (Antwerp, 1564)</>}
          >
            The title page, with the monad in a shield between columns marked fire and air.
          </PageFigure>
          <p className={P}>
            John Dee, mathematician and adviser to Elizabeth I, wrote the <em>Hieroglyphic Monad</em> in a few
            days at Antwerp in 1564 and dedicated it to Maximilian, then King of the Romans and soon the emperor Maximilian II. It is a single sign, built
            from a dot, a circle, a crescent, a cross and the sign of the Ram, from which Dee claimed the whole
            order of nature could be read. The title page says it is explained &ldquo;mathematicè, magicè,
            cabalisticè, anagogicéque&rdquo;: mathematically, magically, kabbalistically and mystically. Its motto
            warns off the casual reader: <em>Qui non intelligit, aut taceat, aut discat</em>, whoever does not
            understand should either keep quiet or learn. This copy belonged to the Roman College of the Jesuits,
            and a hand on the title page records that it was for the use of Christopher Clavius, the
            mathematician of the Gregorian calendar.
          </p>
          <p className={P}>
            The book proceeds like Euclid, by numbered theorems. The first one starts from the two simplest
            figures:
          </p>
          <SourceQuote
            book={DEE}
            page={23}
            printedPage={12}
            src={IMG(DEE_ID, 23)}
            source={<>Dee, <em>Monas hieroglyphica</em>, Theorem I (Antwerp, 1564)</>}
            original={
              <>
                Per Lineam rectam, Circulúmque; Prima, Simplicissimáque fuit Rerum, tum, non existentiũ, tum in
                Naturæ latentium Inuolucris, in Lucem Productio, representatioque.
              </>
            }
            pageAlt="The page of the Monas with Theorems I to III."
          >
            &hellip; the straight line and the circle, the first and simplest production and representation of
            things was brought to light, both of those not yet existing and of those hidden in the veils of
            Nature.
          </SourceQuote>
          <p className={P}>
            The third theorem reads the dot at the centre of the monad as the Earth, with the Sun, the Moon and
            the planets running their courses about it. Line, circle and point make the sign, and the sign is
            meant to hold the world.
          </p>
        </Station>

        <Station id="bruno">
          <PageFigure
            src={IMG(BRUNO_ID, 172)}
            alt="A woodcut wheel: thirty letters, Latin with a few Greek and Hebrew, in two rings round the rim, and five rings of vowels inside them running to the centre, cut off at the right edge."
            href={`/book/${BRUNO}?page=172`}
            source={<>Giordano Bruno, <em>De umbris idearum</em> (Paris, 1582), fol. 44v</>}
          >
            One of the five wheels of the art of memory, letters running inward to the centre.
          </PageFigure>
          <p className={P}>
            Giordano Bruno, a runaway Dominican from Nola, came to Paris in 1581 and won the favour of Henri III
            with his art of memory. <em>On the Shadows of Ideas</em>, printed there the next year, joins the old
            rhetorical art of remembering with the turning wheels of the medieval Catalan Ramon Llull. Images
            placed on concentric wheels could be combined without end, and a mind trained on them would, Bruno
            claimed, come to mirror the order of the universe.
          </p>
          <p className={P}>
            Above the wheel Bruno apologises for the size of the page:
          </p>
          <SourceQuote
            book={BRUNO}
            page={172}
            printedPage="fol. 44v"
            src={IMG(BRUNO_ID, 172)}
            source={<>Bruno, <em>De umbris idearum</em> (Paris, 1582)</>}
            original={
              <>
                Quoniam difficile est quinque rotas in modicam contrahere latitudinem, vnam tantum apponimus ad cuius
                similitudinem sunt aliæ
              </>
            }
            pageAlt="The page of De umbris idearum with the wheel of letters."
          >
            Since it is difficult to compress five wheels into a modest width, we set down only one, in the
            likeness of which the others are made; and this one is not extended, but contracted. For thirty
            principal standards are arranged upon the circumference, and the five subordinate items of each are
            arranged in scales leading from each standard toward the center.
          </SourceQuote>
          <p className={P}>
            Thirty letters round the rim, five rings deep: each combination of letters names an image, and the
            images are the shadows of ideas the title promises. Bruno was burned as a heretic in Rome in 1600.
          </p>
        </Station>

        <Station id="scot">
          <PageFigure
            src={IMG(SCOT_ID, 389)}
            alt="Woodcut in cutaway: a headless body lies on a table with a boy's head in a platter at its feet, a second boy sits hidden under the table, and above is a drawing of the boards with the holes cut in them."
            href={`/book/${SCOT}?page=389`}
            source={<>Reginald Scot, <em>The Discoverie of Witchcraft</em> (London, 1584; Nicholson&rsquo;s reprint, 1886), p. 293</>}
          >
            &ldquo;To cut off ones head, and to laie it in a platter, which the jugglers call the decollation of
            John Baptist.&rdquo;
          </PageFigure>
          <p className={P}>
            Reginald Scot, a Kentish gentleman, wrote <em>The Discoverie of Witchcraft</em> to save poor old women
            from the gallows. Most of what passed for witchcraft, he argued, was delusion, fraud or sleight of
            hand, and to prove it he explained how the conjurors of his day did their tricks. The library&rsquo;s
            copy is Brinsley Nicholson&rsquo;s reprint of 1886, which gives the 1584 text and its woodcuts.
          </p>
          <p className={P}>
            The most famous of the woodcuts shows how to cut off a man&rsquo;s head at the dinner table. Scot gives
            the recipe in English, no translation needed:
          </p>
          <SourceQuote
            book={SCOT}
            page={382}
            printedPage={286}
            src={IMG(SCOT_ID, 382)}
            source={<>Scot, <em>The Discoverie of Witchcraft</em>, book XIII (London, 1584)</>}
            pageAlt="The page of Scot's Discoverie describing the decollation trick."
          >
            TO shew a most notable execution by this art, you must cause a boord, a cloth, and a platter to be
            purposelie made, and in each of them holes fit for a boies necke. &hellip; A platter also must be set
            directlie over or upon one of them, having a hole in the midle thereof &hellip;
          </SourceQuote>
          <p className={P}>
            Two boys of a size do the work: one lies on the table with his head put down through a hole, the other
            sits underneath with his head put up through the platter. A printed side note
            adds that the trick &ldquo;was doone by one Kingsfield of London, at a Bartholomewtide, An. 1582.&rdquo;
            For Scot, the wonder was in the carpentry.
          </p>
        </Station>

        <Station id="porta">
          <PageFigure
            src={IMG(PORTA_ID, 72)}
            alt="An old man's bearded head beside the head of a lion, both turned towards the reader, the two foreheads alike in shape."
            href={`/book/${PORTA}?page=72`}
            source={<>Giambattista della Porta, <em>De humana physiognomonia</em> (Vico Equense, 1586), p. 54</>}
          >
            A man&rsquo;s square forehead set beside a lion&rsquo;s.
          </PageFigure>
          <p className={P}>
            Giambattista della Porta of Naples published his <em>Magia naturalis</em> in 1558, a book of secrets
            on the hidden powers of things and how to use them. For Porta natural
            magic meant finding the hidden likenesses between things, and in <em>Human Physiognomy</em> (1586) he
            looked for them in faces. A man who resembles an animal in some feature shares its nature, so the
            pictures set men beside sheep, oxen, dogs and lions.
          </p>
          <SourceQuote
            book={PORTA}
            page={72}
            printedPage={54}
            src={IMG(PORTA_ID, 72)}
            source={<>Porta, <em>De humana physiognomonia</em> II (1586)</>}
            original={
              <>
                Quadrata frons, &amp; pro faciei ratione mediocris, magnanimos dicit, ob similitudinem leonis.
                &hellip; Talis est frons tua Cardinalis amplissime.
              </>
            }
            pageAlt="The page of Porta's Physiognomy with the picture of the man and the lion."
          >
            The human forehead, reduced to a square figure, is proposed here with an exact comparison to a lion,
            so that you may not be deceived in its recognition. &hellip; A square forehead, and moderate in
            proportion to the face, denotes magnanimous men, due to the resemblance to a lion. &hellip; Such is
            your forehead, most eminent Cardinal. O, what excessive intelligence, magnificence, and virility.
          </SourceQuote>
          <p className={P}>
            The cardinal was Luigi d&rsquo;Este, Porta&rsquo;s patron. The science of faces could also be the art of
            flattery.
          </p>
        </Station>

        <Station id="del-rio">
          <PageFigure
            src={IMG(DELRIO_ID, 5)}
            alt="Engraved title page framed by eleven small scenes from Exodus: Moses and Aaron before Pharaoh, rods turned to serpents, and the plagues of Egypt."
            href={`/book/${DELRIO}?page=5`}
            source={<>Martín Del Rio, <em>Disquisitionum magicarum libri sex</em> (Mainz, 1603)</>}
          >
            The title page, framed by the contest of Moses and Aaron with the magicians of Pharaoh.
          </PageFigure>
          <p className={P}>
            Martín Del Rio was a Jesuit scholar of the Spanish Netherlands, and his <em>Six Books of Investigations
            into Magic</em>, first printed at Louvain in 1599 and 1600, became the Catholic reference work on the
            subject for a century. The library holds the revised and enlarged edition printed at Mainz in 1603. Its
            title page is framed by scenes from Exodus 7 to 11: Moses and Aaron before Pharaoh, the rods turned to
            serpents, the plagues. The magicians of Egypt could copy the first wonders and then failed, which was
            for Del Rio the whole case in little: true miracles come from God, and lesser wonders have lesser
            causes.
          </p>
          <p className={P}>
            His definition of magic is the widest in this atlas:
          </p>
          <SourceQuote
            book={DELRIO}
            page={31}
            printedPage={3}
            src={IMG(DELRIO_ID, 31)}
            source={<>Del Rio, <em>Disquisitionum magicarum</em> I.2 (Mainz, 1603)</>}
            original={
              <>
                vt sit ars seu facultas, vi creata, &amp; non supernaturali, quædam mira &amp; insolita efficiens,
                quorum ratio sensum &amp; communem hominem captum superat.
              </>
            }
            pageAlt="The opening of Del Rio's chapter defining magic, with marginal references."
          >
            I define Magic, taken in its most universal sense, in the broadest possible terms: that it is an art
            or faculty which, by a created and non-supernatural power, effects certain wonderful and unusual
            things, the reason for which surpasses the senses and common human understanding.
          </SourceQuote>
          <p className={P}>
            Pico&rsquo;s two kinds are both inside it. Del Rio allowed natural magic, under strict conditions, and
            spent the rest of six books on the other kind and on how judges should try it.
          </p>
        </Station>

        <Station id="trithemius">
          <PageFigure
            src={IMG(TRITHEMIUS_ID, 17)}
            alt="Woodcut circle of the regions of the world, mostly left blank; the segments by Oriens carry the names of spirits, Pamersiel, Podiel and Cimuel."
            href={`/book/${TRITHEMIUS}?page=17`}
            source={<>Johannes Trithemius, <em>Steganographia</em> (Frankfurt, 1606), p. 5</>}
          >
            The regions of the world and the principal spirits who rule them.
          </PageFigure>
          <p className={P}>
            Johannes Trithemius, abbot of Sponheim, wrote the <em>Steganographia</em> around 1500. It promised to
            send messages over any distance by calling on spirits, and it frightened readers for a century while it
            passed from hand to hand in manuscript. It was printed only in 1606. Much of it turned out to be a
            system of secret writing dressed up as conjuring: the spells are ciphers.
          </p>
          <p className={P}>
            The book still reads as a manual of spirits. Each <em>spiritus</em>, here a created intelligence with
            a name and a sign, dwells in a region of the world, and the operator has to know where to look:
          </p>
          <SourceQuote
            book={TRITHEMIUS}
            page={17}
            printedPage={5}
            src={IMG(TRITHEMIUS_ID, 17)}
            source={<>Trithemius, <em>Steganographia</em> I (Frankfurt, 1606)</>}
            original={<>ne morantem in meridie per ignorantiam vocet ab Aquilone</>}
            pageAlt="The page of the Steganographia with the circle of spirits."
          >
            Since it is necessary for every operator in this science to know the places, names, and signs of the
            principal spirits, lest through ignorance he summon from the North one who dwells in the South, which
            would not only hinder the intended purpose but could also bring harm upon the operator, I will next
            set before you in a circle the regions of the world in which the principal spirits dwell, together
            with their names and signs.
          </SourceQuote>
          <p className={P}>
            A printed note in the margin owns up to the woodcutter: through his carelessness the figure reads{' '}
            <em>Podiel</em> for <em>Padiel</em> and <em>Cimuel</em> for <em>Camuel</em>. Even the names of spirits
            could be misprinted.
          </p>
        </Station>

        <Station id="khunrath">
          <PageFigure
            src={KHUNRATH_PLATE}
            alt="Engraved roundel: a man kneels in prayer at a tent on the left, a table of musical instruments stands in the middle, and furnaces and glass vessels fill the right."
            href={`/book/${KHUNRATH}?page=241`}
            source={<>Heinrich Khunrath, <em>Amphitheatrum sapientiae aeternae</em> (Hanau, 1609)</>}
            wide
          >
            The oratory and the laboratory, engraved by Paullus van der Doort.
          </PageFigure>
          <p className={P}>
            Heinrich Khunrath, a physician from Leipzig, first issued his <em>Amphitheatre of Eternal Wisdom</em>{' '}
            at Hamburg in 1595; the library holds the enlarged Hanau edition of 1609. This is the most famous of
            its engraved plates. On the left a man kneels in prayer at a tent; on the right are the furnace and the
            glassware of the alchemist; between them is a table covered with musical instruments. Inscriptions
            round the room give the rules of the house: <em>Dormiens vigila</em>, keep watch while you sleep;{' '}
            <em>Festina lente</em>, make haste slowly.
          </p>
          <p className={P}>
            Khunrath glosses his own pictures in the commentary, and here he explains how the voice of God is
            heard in both halves of the room:
          </p>
          <SourceQuote
            book={KHUNRATH}
            page={25}
            printedPage={19}
            src={`https://images.sourcelibrary.org/cropped/${KHUNRATH_ID}/6974cdb4b04cb7e93b0b08da.jpg`}
            source={<>Khunrath, <em>Amphitheatrum sapientiae aeternae</em> (Hanau, 1609)</>}
            original={<>in Oratorio, Orando; in Laboratorio Laborando</>}
            pageAlt="A page of Khunrath's commentary in roman type."
          >
            We drink in this Universal voice with the ears of the senses, of reason, of the Intellect, and of the
            Mind: in the Oratory, by Praying; in the Laboratory, by Working, Micro- and Macro-Cosmically,
            Physically, Physico-Medically, Physico-Chemically, etc.
          </SourceQuote>
          <p className={P}>
            The Latin is a pun, <em>orando</em> and <em>laborando</em>, praying and working. Khunrath called his
            work Christian Kabbalah; the plate is a portrait of the magician as a pious man at his bench.
          </p>
        </Station>

        <Station id="fludd">
          <PageFigure
            src={IMG(FLUDD_ID, 13)}
            alt="Engraving of concentric rings of the heavens and the elements; a woman with a halo of stars stands in the middle, chained to a hand in a cloud above, and holds by a chain an ape sitting on a globe."
            href={`/book/${FLUDD}?page=13`}
            source={<>Robert Fludd, <em>Utriusque cosmi historia</em> I (Oppenheim, 1617), p. 5</>}
            wide
          >
            &ldquo;The mirror of the whole of Nature and the image of Art&rdquo;: Nature chained to the hand of
            God, and Art, an ape, chained to Nature.
          </PageFigure>
          <p className={P}>
            Robert Fludd, a London physician and defender of the Rosicrucians, began his <em>History of Both
            Worlds</em>, the great world and the small world of man, at Oppenheim in 1617. Its opening plate is a
            map of everything. Rings of angels, stars and planets enclose the elements and the kingdoms of animals,
            plants and minerals. A chain runs from the divine name in a cloud to the wrist of a woman who stands in
            the midst of it all, and from her hand a second chain runs down to an ape.
          </p>
          <SourceQuote
            book={FLUDD}
            page={16}
            printedPage={8}
            src={IMG(FLUDD_ID, 16)}
            source={<>Fludd, <em>Utriusque cosmi historia</em> I (Oppenheim, 1617)</>}
            original={
              <>
                sub se ancillam seu pedissequam habet &hellip; eam forma &amp; habitu Simiae sub pedibus Naturae
                effigiavimus; quam nomine etiam digniore Artem nuncupamus.
              </>
            }
            pageAlt="A page of Fludd's explanation of the plate."
          >
            This, I say, is Nature &hellip; who has beneath her a handmaid or follower who, by imitating her
            mistress, impresses the likenesses of things produced by her into herself through consent, and follows
            and imitates her tracks and outlines in a wondrous manner. And it is for this reason that we have
            depicted her in the form and habit of an Ape beneath the feet of Nature; which we call by the more
            worthy name of Art.
          </SourceQuote>
          <p className={P}>
            The woman is Nature, &ldquo;not a GODDESS, but God&rsquo;s closest minister&rdquo;, and the ape is Art,
            the human crafts that copy her. The second part of the volume follows the ape through the arts:
            arithmetic, music, geometry, perspective, painting and fortification among them. It is the same claim Pico made
            in 1486, drawn as a picture: the magician&rsquo;s work is a copy of Nature&rsquo;s, and Nature answers to
            God.
          </p>
        </Station>

        <h2 className={H2}>Further in</h2>
        <p className={P}>
          These eleven books are a small part of what the library holds on magic. The{' '}
          <Link href="/explore/histories/magic/sources">Map of Magic</Link> sets them in the longer history of
          the subject, book by book, and the <Link href="/collections/magic">magic shelves</Link> gather the
          texts themselves, ready to read.
        </p>
        <p className={P}>
          Three modern studies remain the best guides to the world of these pictures: D. P. Walker,{' '}
          <em>Spiritual and Demonic Magic from Ficino to Campanella</em> (Warburg Institute, 1958); Frances Yates,{' '}
          <em>Giordano Bruno and the Hermetic Tradition</em> (Routledge &amp; Kegan Paul, 1964); and Brian
          Copenhaver, <em>Magic in Western Culture: From Antiquity to the Enlightenment</em> (Cambridge University
          Press, 2015).
        </p>
      </article>
    </ContentPageLayout>
  );
}
