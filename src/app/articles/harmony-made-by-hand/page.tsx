import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import { withArticleMeta } from '@/lib/article-metadata';
import PageFigure from '@/components/articles/PageFigure';
import SourceQuote from '@/components/articles/SourceQuote';
import PageEditMode from '@/components/PageEditMode';
import { posts } from '../posts';

// "Harmony Made by Hand": how people in the past measured, tuned, built and used harmony, read for whoever
// designs for it now. Every quotation is from a page in Source Library and was checked against that page
// (#558); the claims behind it are in the harmony conceptual history (/explore/histories/harmony).

const LEAD_IMAGE =
  'https://images.sourcelibrary.org/artwork/art-musicians-from-the-de-rerum-naturis-manuscript-monte-cassino-ms-casin-132.jpg';
const LEAD_ALT =
  'Eleventh-century manuscript painting: a bearded man clashing two cymbals, a seated youth playing a stringed instrument, another youth playing a lute, and on the floor a small frame of six strings over two bowls, labelled musica';

export const metadata: Metadata = withArticleMeta('harmony-made-by-hand', {
  title: 'Harmony Made by Hand - Articles - Source Library',
  description:
    'How people in the past made harmony and used it: measuring strings, tuning scales, building instruments, rooms and states, curing the body, and the strangest things they tried.',
  openGraph: {
    title: 'Harmony Made by Hand',
    description:
      'The monochord, the comma that will not close, jars tuned inside a theatre, music as medicine, pitch pipes buried to catch the months, and two clocks that fell into step.',
    images: [{ url: LEAD_IMAGE, alt: LEAD_ALT }],
  },
  twitter: {
    card: 'summary_large_image',
    images: [{ url: LEAD_IMAGE, alt: LEAD_ALT }],
  },
  alternates: {
    canonical: '/articles/harmony-made-by-hand',
  },
});

function Section({ children }: { children: React.ReactNode }) {
  return <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">{children}</h2>;
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-secondary leading-relaxed mb-6">{children}</p>;
}

/** What one part of the essay suggests to someone designing for harmony now. Ours, and marked as ours. */
function ForTheNextHarmony({ children }: { children: React.ReactNode }) {
  return (
    <aside className="my-10 border-l-4 border-stone-400 bg-stone-100 px-5 py-4">
      <p className="text-xs uppercase tracking-wide text-stone-500 mb-2">For the next harmony</p>
      <div className="text-secondary leading-relaxed">{children}</div>
    </aside>
  );
}

/** One entry in the cabinet of stranger uses. */
function Oddity({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border border-stone-300 rounded p-5 bg-white/60">
      <h3 className="text-lg text-primary mb-2">{title}</h3>
      <div className="text-secondary leading-relaxed text-[0.95rem] space-y-3">{children}</div>
    </div>
  );
}

/** The e-book and the related reading, at the top of the article. Web only: the EPUB build drops it. */
function TopLinks() {
  const epub = posts.find((p) => p.slug === 'harmony-made-by-hand')?.epub;
  return (
    <aside data-epub-skip="" className="not-prose mb-10 rounded border border-stone-300 bg-white/60 px-5 py-4 text-sm text-secondary leading-relaxed">
      {epub && (
        <p className="mb-2">
          <strong className="text-primary">Read it offline, with every page it quotes:</strong>{' '}
          <a href={epub.colour.href} className="underline underline-offset-2">EPUB ({epub.colour.mb} MB)</a>
          {epub.eink && (
            <>
              {' · '}
              <a href={epub.eink.href} className="underline underline-offset-2">for Kindle and e-ink ({epub.eink.mb} MB)</a>
            </>
          )}
        </p>
      )}
      <p className="mb-1">
        <strong className="text-primary">Read with it:</strong>{' '}
        <Link href="/explore/histories/harmony" className="underline underline-offset-2">Harmony: a conceptual history</Link>,
        the claims behind this essay on a map and a timeline, each tied to its page
      </p>
      <p>
        <strong className="text-primary">The other harmony articles:</strong>{' '}
        <Link href="/articles/nature-of-harmony" className="underline underline-offset-2">The Nature of Harmony</Link>{' '}
        (the long quarrel between hearing and measuring) ·{' '}
        <Link href="/articles/concords-not-unisons" className="underline underline-offset-2">Concords, Not Unisons</Link>{' '}
        (harmony as the fitting of unlike things) ·{' '}
        <Link href="/articles/harmony-map" className="underline underline-offset-2">Eleven Ideas About Harmony</Link>{' '}
        (what harmony would mean for people, machines and the natural world) ·{' '}
        <Link href="/articles/harmonic-justice" className="underline underline-offset-2">Harmonic Justice</Link>{' '}
        (money and fair exchange as proportion)
      </p>
    </aside>
  );
}

const IMG = (id: string, page: number) =>
  `https://images.sourcelibrary.org/pages/${id}/${String(page).padStart(4, '0')}.jpg`;

// Opening
const IAMBLICHUS_MS = 'iamblichus-iamblikos-iamblichus';
const IAMBLICHUS_MS_ID = '699389a70f04c37dcfa61f76';
const NICOMACHUS = 'musici-scriptores-graeci-alypius';
const NICOMACHUS_ID = '6955742ef63a757109173030';
const HERO_BOOK = 'musicians-from-the-de-rerum-naturis-manuscript-monte-cassino-ms-casin-132';
// The string
const PHAEDO = 'phaedo-plato';
const PHAEDO_ID = '69937767b0a84a57639639fe';
const THEON = 'expositio-rerum-mathematicarum-ad-legendum-platonem-utilium-ed';
const EUCLID = 'euclidis-opera-omnia-vol-8-phaenomena-et-scripta-musica-ed';
const EUCLID_ID = '69affc8ece64b61898f12640';
const WALLIS_PORPHYRY = 'opera-mathematica-volumen-tertium-wallis';
const PTOLEMY = 'claudii-ptolemaei-harmonicorum-libri-tres-wallis-1682-wallis';
const PTOLEMY_ID = '69aff366c83500af1dbf724d';
const PTOLEMY_MS = 'harmonica-ptolemy';
const ARISTIDES = 'de-musica-libri-tres-quintilianus';
const ARISTOXENUS = 'harmonika-stoicheia-greek-with-english-ed';
const GAFFURIUS_THEORICA = 'theorica-musicae-gaffurius';
// Tuning
const PHILOLAUS = 'fragmenta-philosophorum-graecorum-mullach';
const GAFFURIUS = 'practica-musicae-utriusque-cantus-excellentis-franchini-gaffori';
const GAFFURIUS_ID = '69b6493418b87551bfc5b5b7';
const SALINAS = 'de-musica-libri-septem-salinas';
const SALINAS_ID = '695575b157e3b773024f206d';
const ZHU = 'complete-works-on-music-and-tuning-vol-1';
const ZHU_ID = '69c6613501a26ccff09f4ec6';
const ZHU_PIPES = 'complete-works-on-music-and-tuning-vols-4-5';
const TARTINI = 'trattato-di-musica-secondo-la-vera-scienza-dell-armonia-tartini';
const TARTINI_ID = '6990585617295890441358e0';
const SCHOPENHAUER = 'die-welt-als-wille-und-vorstellung-schopenhauer';
const HELMHOLTZ = 'on-the-sensations-of-tone-helmholtz';
const MERSENNE = 'universal-harmony-volume-ii-mersenne';
// The instrument
const IKHWAN = 'rasa-il-ikhwan-al-safa-epistles-of-the-brethren-of-purity-al-safa';
const IKHWAN_ID = '69b6363a8ab57a1de53a75c8';
const ALEXANDER = 'de-anima-ex-aristotelis-institutione-tr-hieronymus-donatus-alexander-aphrodisae';
const THEOLOGY = 'the-theology-of-aristotle-arabic-text-dieterici-pseudo-aristotle';
const THEOLOGY_ID = '6a7c1ddf7fbf2dd065f998f5';
const VINAYA = 'vinaya-texts-part-2-sbe-vol-17-trans';
const VINAYA_ID = '69924736d263adc1aa7b1098';
const SOYEN = 'sermons-of-a-buddhist-abbot-soyen-shaku-daisetz';
const BOEHME = 'signatura-rerum-signature-of-all-things-bohme';
const DELMEDIGO = 'joseph-solomon-delmedigo-sefer-elim-1629-delmedigo';
const PRAETORIUS = 'syntagma-musicum-ii-de-organographia-praetorius';
// The room
const VITRUVIUS = 'vitruvius-de-architectura-libri-decem-aldine-press-vitruvius';
const VITRUVIUS_ID = '69b2234e56715b0e32477031';
const ALBERTI = 'alberti-de-re-aedificatoria-1512-paris-alberti';
const ALBERTI_ID = '17c0e140-78f4-420f-98b3-01bf7dbb683a';
const PALLADIO = 'palladio-quattro-libri-1616-venice-palladio';
const WOLFF = 'vernunfftige-gedancken-von-gott-der-welt-und-der-seele-des-wolff';
const WOLFF_ID = '69ade7c3da7f32a00beda515';
const GIORGI = 'de-harmonia-mundi-totius-zorzi';
const SCHELLING = 'philosophie-der-kunst-schelling';
// The body
const AVICENNA = 'avicennae-canon-medicinae-vol-i-1595-latin-sina';
const AVICENNA_ID = '69af13c46de7e4b9449474af';
const IAMBLICHUS = 'greek-de-vita-pythagorae-jamblichus';
const GALEN = 'claudii-galeni-de-placitis-hippocratis-et-platonis-libri-galen';
const PICO = 'pico-della-mirandola-900-theses-c-1487-incunabulum-mirandola';
const FICINO = 'three-books-on-life-1489-first-edition-ficino';
const FICINO_ID = '694f396c23a1d0c2ad1d8698';
const KANGEN = 'gunsho-ruiju-classified-collection-incl-igoshiki-by-genson-ed';
const SANCAI_57 = 'sancai-tuhui-juan-57';
const SPECULUM = 'speculum-humanae-salvationis-dutch-dat-speghel-onser-behoude';
// The household and the state
const PLATO_LAWS = 'dialogues-of-plato-vol-5-laws-epinomis-letters-plato';
const PLATO_LAWS_ID = '69ad656c75811c30866e1810';
const ARISTOTLE = 'aristotle-opera-vol-6-metaphysica-aldine-editio-princeps-aristotle';
const LIKI = 'the-sacred-books-of-china-li-ki-part-2-sbe-vol-28-trans';
const LIKI_ID = '699246adbc722ec0ee810bd9';
const XUNZI = 'xunzi-siku-quanshu-huiyao-vol-4';
const XUNZI_ID = '6ac774dd541cd556e64f2f98';
const SANGITA = 'sangita-ratnakara-ocean-of-music-sarngadeva';
const ZEAMI = 'fshikaden-kadensho-zeamis-treatise-on-noh';
const ZEAMI_ID = '69e014fb27a1381d25599509';
const NIGHT_CHANT = 'the-night-chant-a-navaho-ceremony-matthews';
const JUNOD = 'the-life-of-a-south-african-tribe-vol-2-the-psychic-life-junod';
const SANCAI_45 = 'sancai-tuhui-juan-45';
// The cosmos
const PTOLEMY_ZODIAC = PTOLEMY;
const MACROBIUS = 'macrobii-commentarii-in-somnium-scipionis-macrobius';
const KEPLER = 'the-harmony-of-the-world-kepler';
const KEPLER_ID = '697d9ca2e930671f09614566';
// Listening
const PROBLEMATA = 'aristotelis-opera-vol-2-aristotle';
const PEIWEN = 'vol-402';
const PEIWEN_ID = '6a3c63e4af3c49b59c5c951a';
const ZISHI = 'vol-84-4';
const MENGXI = 'mengxi-bitan-dream-pool-essays-vols-1-6-kuo';
const BERMUDO = 'declaracion-de-instrumentos-musicales-bermudo';
const BERMUDO_ID = '69557dd157e3b773024f4041';
const PORTA = 'magia-naturalis-libri-viginti-porta';
const FRACASTORO = 'de-sympathia-et-antipathia-rerum-fracastoro';
const HUYGENS = 'oeuvres-completes-tome-5-correspondance-1664-1665-huygens';
const HUYGENS_ID = '69ac5f457f20875486da3eb7';
const BIRCH = 'the-history-of-the-royal-society-of-london-for-improving-of-natural-kn-2';
const KIRCHER = 'universal-musical-work-volume-ii-musurgia-universalis-kircher';
const RUMI = 'the-mathnawi-of-jalalu-ddin-rumi-vols-1-2-trans';
const UPANISHADS = 'the-thirteen-principal-upanishads-trans';
// Stranger uses
const KIRCHER_ID = '69520516ab34727b1f04245b';
const BARTHOLOMAEUS = 'de-proprietatibus-rerum-medieval-manuscript-anglicus';
const SCHOTT = 'p-gasparis-schotti-magiae-universalis-naturae-et-artis-pars-schott';
const ORDO = 'ordo-virtutum-reigen-der-tugenden-bingen';
const HEIKE = 'heike-monogatari-vol-2';
const SANCAI_35 = 'sancai-tuhui-juan-35';
const SANCAI_35_ID = '6992cd8b43713c66ea637249';
const LULU = 'vol-41-52';
const JIZUAN = 'vol-3-1782364751855';
const JIANG_YONG = 'vol-4-1782364524502';
const KORNMANN = 'templum-naturae-historicum-henrici-kornmanni-ex-kirchaina-kornmann-2';
const AGRIPPA = 'de-occulta-philosophia-agrippa-von';
const ECKARTSHAUSEN = 'key-to-the-secrets-of-nature-eckartshausen-2';
const MAIER = 'atalanta-fugiens-hoc-est-emblemata-nova-de-secretis-naturae-maier-3';

export default function HarmonyMadeByHandPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader feature headerVariant="dark"
          title="Harmony Made by Hand"
          subtitle="How people in the past measured strings, tuned scales, built instruments and rooms, cured bodies and ordered households with harmony, and the strangest things they tried: a sourcebook for whoever designs for harmony now"
          image={LEAD_IMAGE}
          imageAlt={LEAD_ALT}
        >
          <p className="text-stone-400 text-sm mt-4">19 November 2026 &middot; 33 min read</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <PageEditMode />
      <article className="prose-content max-w-none">
        <TopLinks />

        <p className="text-xl text-secondary leading-relaxed mb-8">
          The oldest story about how harmony was found begins with a man who wanted a tool. Iamblichus, writing
          around 300 AD, says that Pythagoras was walking one day and thinking hard about a gap in the
          equipment of the senses:
        </p>

        <SourceQuote
          book={IAMBLICHUS_MS}
          page={88}
          src={IMG(IAMBLICHUS_MS_ID, 88)}
          source={<>Iamblichus, <em>On the Pythagorean Life</em> 26, in a Greek manuscript of about 1450 (Florence, Laurenziana); English translation by Source Library</>}
          original="εἰ ἄρα δύναιτο τῇ ἀκοῇ βοήθειάν τινα ὀργανικὴν ἐπινοῆσαι παγίαν καὶ ἀπαραλόγιστον. οἵαν ἡ μὲν ὄψις διὰ τοῦ διαβήτου καὶ διὰ τοῦ κανόνος"
          romanized="ei ara dynaito tēi akoēi boētheian tina organikēn epinoēsai pagian kai aparalogiston. hoian hē men opsis dia tou diabētou kai dia tou kanonos"
          pageAlt="A page of a fifteenth-century Greek manuscript of Iamblichus"
        >
          Being once in thought and intense calculation, as to whether he might be able to devise some stable and
          unmistakable instrumental aid for hearing, such as sight has through the compass and the ruler, or
          through sighting instruments &hellip; And touch through the balance, or through the invention of
          measures.
        </SourceQuote>

        <P>
          Passing a smithy, the story goes, he heard hammers ringing in concord, went in, weighed them, went home
          and hung weights on strings: from a peg in the wall{' '}
          <Link href={`/book/${IAMBLICHUS_MS}?page=89`}>
            &ldquo;he arranged four strings &hellip; equal in thickness and equal in tension&rdquo;
          </Link>
          . The physics is wrong, as{' '}
          <Link href="/articles/harmony-map">Eleven Ideas About Harmony</Link> shows: hammers do not sound in
          proportion to their weight, and a string&rsquo;s pitch does not rise in step with the weight on it. But
          the shape of the story is right, and it is the shape of everything below. Harmony was something you
          could hear, and the question was how to make it again on purpose, with a tool that would not lie.
          Nicomachus, telling the same story a century earlier, says what Pythagoras did once he had his rule:
        </P>

        <SourceQuote
          book={NICOMACHUS}
          page={350}
          src={IMG(NICOMACHUS_ID, 350)}
          source={<>Nicomachus of Gerasa, <em>Manual of Harmonics</em> 6 (second century), in Karl von Jan&rsquo;s edition (Leipzig, 1895); English translation by Source Library</>}
          original="ἐπιβάθρᾳ τε ταύτῃ χρώμενος καὶ οἷον ἀνεξαπατήτῳ γνώμονι εἰς ποικίλα ὄργανα τὴν πεῖραν λοιπὸν ἐξέτεινε, λεκίδων τε κροῦσιν καὶ αὐλοὺς καὶ σύριγγας καὶ μονόχορδα καὶ τρίγωνα"
          pageAlt="A printed page of Greek from Nicomachus's Manual of Harmonics, with notes"
        >
          Using this as a stepping-stone and as an unerring rule, he extended his experiment from then on to various
          instruments: the striking of bowls, flutes, reed pipes, monochorda, triangles, and the like; and in all of
          them he found the grasp of harmony through number to be consistent and unerring.
        </SourceQuote>

        <P>
          This essay follows harmony through the hands of the people who made it, in roughly the order a maker
          meets the problem: measuring a string, tuning a scale on it, building an instrument, putting the
          instrument in a room, playing it to a sick body, playing it to a household and a state, hearing it in
          the sky, and finally listening, which turns out to be the hardest part. Then it opens a cabinet of
          stranger uses. Every voice is from a book in Source Library, quoted from its page, and the claims behind
          them are gathered in the library&rsquo;s{' '}
          <Link href="/explore/histories/harmony">conceptual history of harmony</Link>. At the end of each part
          is a short note, ours and marked as ours, on what it suggests to someone designing for harmony now: a
          room, an instrument, a team, a city or a machine. The other harmony articles tell the story of the idea;{' '}
          <Link href="/articles/nature-of-harmony">The Nature of Harmony</Link> follows the long quarrel between
          those who heard it and those who measured it. This one is about the workshop.
        </P>

        {/* ───────────────────────── 1. The string ───────────────────────── */}

        <Section>The string and the monochord</Section>

        <P>
          The first harmonists tested every material they could strike. A note in an old manuscript of Plato,
          explaining the proverb &ldquo;the art of Glaucus&rdquo;, records a set of bronze plates that a person
          could still make today:
        </P>

        <SourceQuote
          book={PHAEDO}
          page={306}
          src={IMG(PHAEDO_ID, 306)}
          source={<>Scholium on Plato, <em>Phaedo</em> 108d, after Aristoxenus, in John Burnet&rsquo;s edition (Oxford, 1911); English translation by Source Library</>}
          original="Ἵππασος γάρ τις κατεσκεύασε χαλκοῦς τέτταρας δίσκους οὕτως, ὥστε τὰς μὲν διαμέτρους αὐτῶν ἴσας ὑπάρχειν"
          romanized="Hippasos gar tis kateskeuase chalkous tettaras diskous houtōs, hōste tas men diametrous autōn isas hyparchein"
          pageAlt="A printed page of Greek scholia at the back of an edition of Plato's Phaedo"
        >
          For a certain Hippasus constructed four bronze discs in such a way that their diameters were equal, but
          the thickness of the first disc was one and one-third that of the second, one and one-half that of the
          third, and twice that of the fourth; and when these were struck, they produced a certain harmony.
        </SourceQuote>

        <P>
          Unlike the hammers, the discs work: a plate&rsquo;s pitch does follow its thickness, so plates in the
          proportions 4:3, 3:2 and 2:1 give the fourth, the fifth and the octave. Theon of Smyrna credits Hippasus
          with a second rig made of identical vessels, one{' '}
          <Link href={`/book/${THEON}?page=81`}>
            &ldquo;empty and filled the other half-way with liquid; he then struck each one, and to him the
            consonance of the octave &hellip; was produced&rdquo;
          </Link>
          . Theon adds the other fills: a quarter of the vessel for the fourth, a third for the fifth.
        </P>

        <P>
          What were these tools measuring? The answer the Greeks settled on was motion. Archytas, quoted by
          Porphyry, put it in a sentence anyone can try at a table:{' '}
          <Link href={`/book/${WALLIS_PORPHYRY}?page=279`}>
            &ldquo;if someone, taking a stick, should move it sluggishly and weakly, he will make a low sound with
            the stroke; but if he moves it strongly, a high one.&rdquo;
          </Link>{' '}
          (He was wrong about force; it is speed of vibration, not strength of blow. But the sense that pitch is a
          rate held.) The <em>Division of the Canon</em> that goes under Euclid&rsquo;s name turns this into the
          working rule of every tuner since:
        </P>

        <SourceQuote
          book={EUCLID}
          page={216}
          src={IMG(EUCLID_ID, 216)}
          source={<>Euclid (attributed), <em>Division of the Canon</em>, introduction, in the edition of Heiberg and Menge (Leipzig, 1916); English translation by Source Library</>}
          original="ὥστε τοὺς μὲν ὀξυτέρους τοῦ δέοντος ἀνιεμένους ἀφαιρέσει κινήσεως τυγχάνειν τοῦ δέοντος"
          pageAlt="A printed page of Greek from the Division of the Canon"
        >
          Thus, those that are sharper than they should be are corrected by the removal of motion, and those that
          are deeper are corrected by the addition of motion. Wherefore it must be said that sounds are composed of
          parts, since they are corrected by addition and subtraction.
        </SourceQuote>

        <P>
          Ptolemy, in the second century, wrote the clearest account of how the measuring tool and the ear were
          meant to work together. The first chapter of his <em>Harmonics</em> opens:{' '}
          <Link href={`/book/${PTOLEMY}?page=33`}>
            &ldquo;The criteria of harmony are two: hearing and reason. But they function in different ways.
            Indeed, hearing judges according to matter and affection; reason, according to form and the
            cause.&rdquo;
          </Link>{' '}
          Hearing gets close; reason, on the one-stringed canon, makes it exact. When the ratios on the canon and
          the ear agree, he says, there is no doubt left at all:
        </P>

        <SourceQuote
          book={PTOLEMY}
          page={79}
          src={IMG(PTOLEMY_ID, 79)}
          source={<>Ptolemy, <em>Harmonics</em> I.10, in John Wallis&rsquo;s edition (Oxford, 1682); English translation by Source Library</>}
          original="Ἡ μὲν γὰρ αἴσθησις … κέκραγεν· ἐπιγινώσκουσα σαφῶς καὶ ἀδιστάκτως, τήν τε διὰ πέντε συμφωνίαν"
          pageAlt="A page of Greek and Latin in parallel columns from Wallis's Ptolemy"
        >
          For the sense all but screams, clearly and indubitably recognizing the Dia-pente consonance when, in the
          previously exposed demonstration on the monochord, it is taken according to the sesquialtera ratio, and
          the Dia-tessaron when taken according to the sesquitertia.
        </SourceQuote>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/69b3e5e7304c1c6b3950a83c/96.jpg"
            alt="Manuscript page of Greek text with a tall red drawing at the left of a one-string instrument: a long box with a peg at the top and a string running down to a round sound-bowl, labelled monochord canon"
            href={`/book/${PTOLEMY_MS}?page=96`}
            source={<>Ptolemy, <em>Harmonics</em>, Greek manuscript of the early fifteenth century</>}
          >
            A scribe draws the &ldquo;monochord canon&rdquo; beside Ptolemy&rsquo;s text: one string, a peg to
            stretch it, and a bowl to make it heard.
          </PageFigure>
        </div>

        <P>
          Ptolemy also designed experiments to settle quarrels. The followers of Aristoxenus held that the
          octave is exactly six whole tones. Aristoxenus himself had proposed testing intervals by ear: build up
          a series of fourths and fifths by consonance, and then the{' '}
          <Link href={`/book/${ARISTOXENUS}?page=124`}>
            &ldquo;outer notes of the defined pitches must be brought to the test of hearing&rdquo;
          </Link>
          . Ptolemy proposed a harder test. Ask{' '}
          <Link href={`/book/${PTOLEMY}?page=82`}>
            &ldquo;one most skilled in music&rdquo;
          </Link>{' '}
          to sing or set six whole tones in a row, each by itself, without help from any other consonant note,
          and compare the seventh note with the first. On the next page he gives the result:{' '}
          <Link href={`/book/${PTOLEMY}?page=83`}>
            &ldquo;not only is the Dia-pason not created, but neither is anything else, given the magnitude of the
            difference&rdquo;
          </Link>
          . Six tones overshoot the octave. A musician stacking them by ear will not notice, and that is the point.
        </P>

        <P>
          Aristides Quintilianus records a story that Pythagoras, on his way out of life, told his companions to
          practise on the monochord,{' '}
          <Link href={`/book/${ARISTIDES}?page=143`}>
            &ldquo;showing that the extremity in music must be grasped intellectually through numbers rather than
            sensibly through hearing.&rdquo;
          </Link>{' '}
          Then he gives the recipe: half the string, a quarter, three quarters, two thirds. The monochord was not
          an instrument for playing. It was a ruler for sound.
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/695688febe7c607c5f03c1da/46.jpg"
            alt="Woodcut of six smiths swinging hammers of different sizes at one anvil, with handwritten Latin notes on ratios in the margins"
            href={`/book/${GAFFURIUS_THEORICA}?page=46`}
            source={<>Franchino Gaffurio, <em>Theorica musicae</em> (Milan, 1492)</>}
            credit="Scan: Early European Books, © 2011 ProQuest LLC, reproduced by courtesy of the Biblioteca Nazionale Centrale di Firenze."
          >
            The smiths of the legend in a book of 1492. An early owner has worked out the ratios in ink around
            them.
          </PageFigure>
        </div>

        <ForTheNextHarmony>
          Give the thing you are tuning two judges. A measurement that does not depend on anyone&rsquo;s taste,
          and a person who listens. Ptolemy&rsquo;s rule was that hearing gets close and the instrument makes it
          exact, and that when the two disagree you build a test rather than argue. The rig need not be grand. A
          set of plates, a row of jars of water, one string over a ruler: something anyone in the room can strike
          and check.
        </ForTheNextHarmony>

        {/* ───────────────────────── 2. Tuning ───────────────────────── */}

        <Section>Tuning a scale, and the comma that will not close</Section>

        <P>
          Once you can measure the concords, you try to build a whole scale out of them, and something goes wrong.
          Philolaus, in the fifth century BC, already counted the parts of the octave and found they did not come
          out even:{' '}
          <Link href={`/book/${PHILOLAUS}?page=110`}>
            &ldquo;Thus harmony contains five epogdoa and two dieses; the di&rsquo; oxeian is three epogdoa and a
            diesis; and the syllaba is two epogdoa and a diesis.&rdquo;
          </Link>{' '}
          In plain terms: an octave (his <em>harmonia</em>) is five whole tones of 9:8 and two small leftovers. The{' '}
          <em>Division of the Canon</em> proves why the leftover cannot be shared out fairly:
        </P>

        <SourceQuote
          book={EUCLID}
          page={234}
          src={IMG(EUCLID_ID, 234)}
          source={<>Euclid (attributed), <em>Division of the Canon</em>, proposition 16, in the edition of Heiberg and Menge (Leipzig, 1916); English translation by Source Library</>}
          original="Ὁ τόνος οὐ διαιρεθήσεται εἰς δύο ἴσα οὔτε εἰς πλείω."
          romanized="Ho tonos ou diairethēsetai eis dyo isa oute eis pleiō."
          pageAlt="A printed page of Greek from the Division of the Canon, with propositions 16 and 17"
        >
          The whole-tone shall not be divided into two equal [parts] nor into more. For it was shown to be
          superparticular; but no intermediate [numbers], neither more than one nor even one, fall proportionally
          into a superparticular interval.
        </SourceQuote>

        <P>
          On the same page is the tuner&rsquo;s method, using only the intervals the ear is sure of. Take your
          middle note,{' '}
          <Link href={`/book/${EUCLID}?page=234`}>
            &ldquo;Let it be raised by a fourth to &Gamma;, and from &Gamma; let it be lowered by a fifth to
            &Delta;. Therefore, B&Delta; is a whole-tone.&rdquo;
          </Link>{' '}
          Do it again and you have the next note. Up a fourth, down a fifth: this is how strings were tuned for
          two thousand years, and it is also where the trouble starts, because twelve fifths stacked up overshoot
          seven octaves by a small amount, the comma, which has to go somewhere.
        </P>

        <P>
          The people who had to deal with it first were organists, whose instruments cannot be retuned in the
          middle of a piece. Franchino Gaffurio, choirmaster at Milan, reported their secret in 1496:
        </P>

        <SourceQuote
          book={GAFFURIUS}
          page={107}
          src={IMG(GAFFURIUS_ID, 107)}
          source={<>Franchino Gaffurio, <em>Practica musicae</em> III.3 (Milan, 1502 edition); English translation by Source Library</>}
          original="Tamen quinta ipsa (quod organistæ afferunt) minimæ ac latentis incertæq; quodammodo quantitatis diminutionem patienter sustinet: quæ quidem ab ipsis participata uocatur."
          pageAlt="A printed page of Latin from Gaffurio's Practica musicae"
        >
          Nevertheless, the fifth itself (as organists claim) tolerates the diminution of a small, hidden, and in
          some way uncertain quantity, which is indeed called &ldquo;participated&rdquo; by them.
        </SourceQuote>

        <P>
          A few pages earlier he notes that singers do the same with a third inside a sixth: it{' '}
          <Link href={`/book/${GAFFURIUS}?page=103`}>
            &ldquo;requires the middle chord to be relaxed slightly (as we are taught by the experiment of
            instruments)&rdquo;
          </Link>
          . Players were tempering by ear long before anyone wrote down how. Francisco de Salinas, the blind
          professor of music at Salamanca, gave the instruction that would eventually win:
        </P>

        <SourceQuote
          book={SALINAS}
          page={187}
          src={IMG(SALINAS_ID, 187)}
          source={<>Francisco de Salinas, <em>De musica libri septem</em> III.31 (Salamanca, 1577); English translation by Source Library</>}
          original="Vnum hoc Violarum artificibus obseruandum esse iudicamus, vt regularis fiat tactuum dispositio, diuidendam esse Diapason in duodecim partes æquè proportionales, quæ duodecim erunt æqualia Semitonia."
          pageAlt="A printed page of Latin with a large right-triangle diagram, from Salinas's De musica"
        >
          We judge that one thing must be observed by the makers of Viols: so that the arrangement of the frets
          &hellip; becomes regular, the Octave Diapason must be divided into twelve equally proportional parts,
          which will be twelve equal Semitones.
        </SourceQuote>

        <P>
          The triangle Salinas drew beneath this, a cut by the golden section, would not in fact give twelve equal
          steps; the instruction was right before the method was. On the next page he says that players who tune
          by ear{' '}
          <Link href={`/book/${SALINAS}?page=188`}>
            &ldquo;know the Comma in name only, since it is never found [as a distinct key or fret] on artificial
            instruments&rdquo;
          </Link>
          .
        </P>

        <P>
          The first person to compute twelve equal steps exactly was a Ming prince, Zhu Zaiyu, around 1584. He
          began by throwing out the old method of making pitch pipes by taking away and adding a third of the
          length:
        </P>

        <SourceQuote
          book={ZHU}
          page={114}
          src={IMG(ZHU_ID, 114)}
          source={<>Zhu Zaiyu, <em>Lülü xinshuo</em> (New Account of the Pitch Pipes) 1, in his <em>Yuelü quanshu</em>, Qing manuscript copy for the Siku quanshu; English translation by Source Library</>}
          original="律家三分損其一三分益其一歷家四分度之一四分日之一 … 皆舉大略而言之耳非精義也"
          romanized="lǜjiā sān fēn sǔn qí yī sān fēn yì qí yī, lìjiā sì fēn dù zhī yī sì fēn rì zhī yī … jiē jǔ dàlüè ér yán zhī ěr, fēi jīngyì yě"
          pageAlt="A manuscript page of Chinese text from Zhu Zaiyu's treatise on the pitch pipes"
        >
          Musical theorists use the &ldquo;three-part loss and gain&rdquo;. Calendar makers use the
          &ldquo;quarter-degree&rdquo; and &ldquo;quarter-day&rdquo;. These, along with such ratios as &hellip; are
          all just rough approximations. They are not the refined principles.
        </SourceQuote>

        <P>
          The ratios he cut from that sentence are the carpenter&rsquo;s rules of thumb, a diagonal of seven for a
          square of side five and a circumference of three for a diameter of one. In their place he took a square
          root, another square root and then a cube root, by hand, to twenty-five places:{' '}
          <Link href={`/book/${ZHU}?page=116`}>
            &ldquo;Applying the cubic root method to divide it, one obtains 1.059463094359295264561825 feet.&rdquo;
          </Link>{' '}
          That number is the twelfth root of two. He closes the step with a sentence about the circle of pitches:{' '}
          <Link href={`/book/${ZHU}?page=116`}>
            &ldquo;Since the twelve pitches begin with Huangzhong and end with Yingzhong, returning to the beginning
            in an endless cycle, this is a natural truth.&rdquo;
          </Link>{' '}
          The Qing editors who copied his book into the imperial library two centuries later were not impressed.
          His &ldquo;dense ratio&rdquo;, they noted on a correcting leaf,{' '}
          <Link href={`/book/${ZHU}?page=56`}>
            &ldquo;is in fact the method of roots and powers found within the Shuli Jingyun. It was disguised under
            the name of gougu.&rdquo;
          </Link>
        </P>

        <div className="max-w-lg mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/69c6614901a26ccff09f5036/99.jpg"
            alt="Chinese woodblock diagram across two leaves: twelve L-shaped bars of decreasing length, each labelled with the name of a pitch pipe and its length"
            href={`/book/${ZHU_PIPES}?page=99`}
            source={<>Zhu Zaiyu, <em>Yuelü quanshu</em>, Qing manuscript copy for the Siku quanshu</>}
          >
            The twelve pitch pipes drawn as lengths. In China the scale was a set of measured pipes before it was
            anything else.
          </PageFigure>
        </div>

        <P>
          Equal steps did not end the argument; they only moved it. Giuseppe Tartini, the violinist, describes the
          state of play in Padua in 1754:
        </P>

        <SourceQuote
          book={TARTINI}
          page={114}
          src={IMG(TARTINI_ID, 114)}
          source={<>Giuseppe Tartini, <em>Trattato di musica secondo la vera scienza dell&rsquo;armonia</em> (Padua, 1754); English translation by Source Library</>}
          original="si studia molto per trovar quel tal temperamento ragionevole, in cui convengano, e si accordino le nazioni (in ciò tra loro discordanti)"
          pageAlt="A printed page of Italian from Tartini's treatise on music"
        >
          much study is devoted to finding that reasonable temperament in which the nations (discordant among
          themselves in this) might agree and harmonize, for they make common use of this music and these
          instruments. But the case is desperate, because there is no room for temperament in the reason of the
          system
        </SourceQuote>

        <P>
          Tartini preferred the organ tuning of his Paduan colleague Vallotti, which kept the common keys pure and pushed
          the error onto the keys that were rarely used, so that every key sounded a little different.{' '}
          <Link href={`/book/${TARTINI}?page=114`}>
            &ldquo;If the temperament were equal, or a little more or a little less, there would certainly not be
            this chiaro oscuro, which in practice produces an excellent effect.&rdquo;
          </Link>{' '}
          A century later Schopenhauer drew the general lesson:{' '}
          <Link href={`/book/${SCHOPENHAUER}?page=338`}>
            &ldquo;a perfectly pure harmonic system of tones is not only physically, but even arithmetically
            impossible&rdquo;
          </Link>
          . And Hermann von Helmholtz, who measured what equal temperament does to the major third, in the English
          of his translator Alexander Ellis, could not get past the sound of it:{' '}
          <Link href={`/book/${HELMHOLTZ}?page=336`}>
            &ldquo;These bad combinational tones have always been to me the most annoying part of equally tempered
            harmonies. When moderately slow passages in Thirds at rather a high pitch are played, they form a
            horrible bass to them&rdquo;
          </Link>
          .
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/695575d2f63a757109174bb7/533.jpg"
            alt="Printed French page with woodcuts of metal tuning cones: a funnel-shaped cone joined by a bar to a solid cone, and a single hollow cone"
            href={`/book/${MERSENNE}?page=533`}
            source={<>Marin Mersenne, <em>Harmonie universelle</em> (Paris, 1636&ndash;37)</>}
          >
            Organ tuner&rsquo;s cones. A pipe was put in tune by pressing a cone into its mouth to close it a
            fraction, or the other way to open it.
          </PageFigure>
        </div>

        <ForTheNextHarmony>
          Any system of many parts that must all agree with each other will have a comma: a small error that
          cannot be shared out to nothing. The old tuners did not pretend it away. They decided where it would
          go, and the choice was a choice of character. Equal temperament spreads it so thinly that every key is
          equally usable and none is pure. Vallotti kept the common keys clean and put the roughness where it was
          rarely heard. Decide on purpose who carries the error, and tell them.
        </ForTheNextHarmony>

        {/* ───────────────────────── 3. The instrument ───────────────────────── */}

        <Section>The instrument</Section>

        <P>
          The fullest instructions for building a harmonious instrument in these books come from the Brethren of
          Purity, a circle of scholars in tenth-century Basra whose <em>Epistles</em> include one on music. They
          start with the body of the lute: its length one and a half times its width, its depth half the width,
          its neck a quarter of the length, the wood thin and light. Then the strings, made of twisted silk, whose
          thicknesses are themselves the ratio of a fourth:
        </P>

        <SourceQuote
          book={IKHWAN}
          page={101}
          src={IMG(IKHWAN_ID, 101)}
          source={<>Brethren of Purity (Ikhwan al-Safa), <em>Epistles</em>, the epistle on music, in the Bombay edition of 1887; English translation by Source Library</>}
          original="وهو ان يكون البم اربعا وستين طاقة ابريشم والمثلث ثمانية واربعين طاقة والمثنى ستة وثلثين طاقة والزير سبعا وعشرين طاقة"
          pageAlt="A printed page of Arabic from the Epistles of the Brethren of Purity"
        >
          Then, four strings are adopted, some thicker than others in the best proportion: the thickness of the bamm
          equals the thickness of the mathlath plus one-third of it &hellip; This means the bamm is sixty-four strands
          of silk, the mathlath is forty-eight strands, the mathna is thirty-six strands, and the zir is
          twenty-seven strands.
        </SourceQuote>

        <P>
          The ratios are built into the materials, but the last step is still the ear. The top string is
          tightened as far as it will bear, and each lower string is brought to it: stop the lower string with
          the little finger, pluck the open string above, and{' '}
          <Link href={`/book/${IKHWAN}?page=101`}>
            &ldquo;If their two tones are heard as equal, as if they were one tone, then they are level; otherwise,
            one increases the tightening of the mathna or loosens it until they are level.&rdquo;
          </Link>{' '}
          Once that is done, the Brethren say,{' '}
          <Link href={`/book/${IKHWAN}?page=102`}>
            &ldquo;there is no string or dastān among these strings and frets whose note does not bear a
            proportional relation to another.&rdquo;
          </Link>
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG('69b4cd36d5b6c3815e1a4e66', 72)}
            alt="Open book of Hebrew text with a tall woodcut of a long-necked stringed instrument, its strings marked with Hebrew and Latin letters at the points where they are divided"
            href={`/book/${DELMEDIGO}?page=72`}
            source={<>Joseph Solomon Delmedigo, <em>Sefer Elim</em> (Amsterdam, 1629)</>}
          >
            A stringed instrument drawn as a measuring device: the letters mark where a half, a third or a ninth
            of the string falls.
          </PageFigure>
        </div>

        <P>
          A tuned instrument holds its harmony even when nobody is playing it. Alexander of Aphrodisias made the
          point in arguing that the soul cannot simply be the harmony of the body:{' '}
          <Link href={`/book/${ALEXANDER}?page=56`}>
            &ldquo;For it is not the same thing for a cithara to be tuned by harmony and to emit sounds. For it is
            already tuned by harmony, even if it emits no sounds.&rdquo;
          </Link>{' '}
          And it does not tune itself. The Arabic paraphrase of Plotinus known as the <em>Theology of
          Aristotle</em> uses the instrument for the same argument from the other side:
        </P>

        <SourceQuote
          book={THEOLOGY}
          page={392}
          src={IMG(THEOLOGY_ID, 392)}
          source={<><em>Theology of Aristotle</em> (an Arabic paraphrase of Plotinus), in Friedrich Dieterici&rsquo;s edition (Leipzig, 1882); English translation by Source Library</>}
          original="لانّا نرى اوتار آلات الموسيقار لا تتألّف من ذاتها لانها ليست كلّها مؤلّفة وانما المؤلّف هو الموسيقار الذي يمدّ الاوتار ويؤلّف بعضها الى بعض"
          pageAlt="A printed page of Arabic from Dieterici's edition of the Theology of Aristotle"
        >
          We see that the strings of musical instruments do not harmonize by themselves, for they are not all
          harmonized naturally. Rather, the harmonizer is the musician &hellip; who stretches the strings,
          harmonizes them with one another, and also produces a delightful effect.
        </SourceQuote>

        <P>
          The most famous lesson ever taken from a stringed instrument is about how tight to make it. A monk
          named Sona had worn himself out with effort and was ready to give up. The Buddha, knowing he had been a
          lute player, asked him what happened when the strings were too tight, and then too slack, and then:
        </P>

        <SourceQuote
          book={VINAYA}
          page={22}
          src={IMG(VINAYA_ID, 22)}
          source={<><em>Mahavagga</em> V.1.16, in the English of T. W. Rhys Davids and Hermann Oldenberg, <em>Vinaya Texts</em> II (Oxford, 1882), as printed</>}
          pageAlt="A printed page of English from Vinaya Texts in the Sacred Books of the East"
        >
          &lsquo;Now what think you, Sona,&mdash;when the strings of your lute were neither too much stretched nor
          too loose, but fixed in even proportion, had your lute sound then, was it then in a fit state to be
          played upon?&rsquo;
        </SourceQuote>

        <P>
          The advice that follows is{' '}
          <Link href={`/book/${VINAYA}?page=23`}>
            &ldquo;be steadfast in evenness of determination, press through to harmony of your mental
            powers.&rdquo;
          </Link>{' '}
          The <em>Sutra of Forty-two Chapters</em> tells the same story with a monk who had played the guitar, as
          the 1906 translation calls it. Too tight?{' '}
          <Link href={`/book/${SOYEN}?page=31`}>
            &ldquo;&lsquo;They crack.&rsquo; &lsquo;How when they were neither too tight nor too loose?&rsquo;
            &lsquo;Every note sounds in its proper tone.&rsquo;&rdquo;
          </Link>
        </P>

        <P>
          The organ taught a different lesson: many voices, one supply. Jacob Boehme used it for the way one spirit
          sounds differently through everything it fills,{' '}
          <Link href={`/book/${BOEHME}?page=386`}>
            &ldquo;just as an organ of many voices is driven by a single air, so that every voice&mdash;indeed,
            every pipe&mdash;gives its own tone, and yet there is only one kind of air in all the voices, which
            echoes in each voice according to how the instrument or organ is constructed.&rdquo;
          </Link>{' '}
          The single air had to come from somewhere, and in a large organ it came from men.
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG('695573e7f63a757109172b1d', 297)}
            alt="Woodcut of two men in a stone room leaning on long poles to work a row of large wedge-shaped bellows on the floor"
            href={`/book/${PRAETORIUS}?page=297`}
            source={<>Michael Praetorius, <em>Syntagma musicum</em> II (Wolfenb&uuml;ttel, 1619)</>}
          >
            The bellows of an old organ and the two men who worked them, so that every pipe had the same wind.
          </PageFigure>
        </div>

        <ForTheNextHarmony>
          Harmony between parts is not a property of the parts. Good strings, well-proportioned, still have to be
          stretched and brought to each other by someone listening, and kept there, and the test at the end is
          whether two of them sound &ldquo;as if they were one tone&rdquo;. Build the proportions in where you can
          (the silk strands of the lute were counted in advance), name who does the tuning, and set the tension
          where the Buddha set Sona&rsquo;s: not so tight that it cracks, not so slack that nothing sounds.
        </ForTheNextHarmony>

        {/* ───────────────────────── 4. The room ───────────────────────── */}

        <Section>The room and the building</Section>

        <P>
          Vitruvius, the Roman architect, thought a builder of theatres needed to know harmonics, and he put a
          chapter of it in his fifth book before he told them why. There are{' '}
          <Link href={`/book/${VITRUVIUS}?page=182`}>
            &ldquo;six: diatessaron, diapente, diapason, diapason with diatessaron, diapason with diapente, [and]
            disdiapason&rdquo;
          </Link>{' '}
          concords, he says, and the next chapter puts them in the seating:
        </P>

        <SourceQuote
          book={VITRUVIUS}
          page={183}
          src={IMG(VITRUVIUS_ID, 183)}
          source={<>Vitruvius, <em>De architectura</em> V.5, in an octavo edition of the early sixteenth century; English translation by Source Library</>}
          original="Ita ex his indagationibus mathematicis rationibus fiunt vasa ærea pro ratione magnitudinis theatri, eaq; ita fabricentur, vt cũ tanguntur, sonitum facere possint inter se, diatessaron, diapente"
          pageAlt="A printed page of Latin in italic type from the Aldine Vitruvius"
        >
          Thus, from these mathematical investigations, bronze vessels are made in proportion to the size of the
          theatre, and they should be fabricated so that when they are touched, they can make a sound among
          themselves of diatessaron, diapente, in order up to disdiapason.
        </SourceQuote>

        <P>
          The vessels go into small vaulted cells under the seats, thirteen of them in a small theatre, and{' '}
          <Link href={`/book/${VITRUVIUS}?page=183`}>
            &ldquo;they should be placed there so that they touch no wall, and have empty space around them and a
            space from the ceiling, and they should be placed inverted&rdquo;
          </Link>
          , propped on wedges on the side towards the stage. The result, he says, is that the voice{' '}
          <Link href={`/book/${VITRUVIUS}?page=183`}>
            &ldquo;striking the hollows of the individual vessels, will have excited an increased clarity and a
            concordant harmony suited to itself.&rdquo;
          </Link>{' '}
          He anticipated the objection that Rome built new theatres every year without any such thing: they were
          wooden, and{' '}
          <Link href={`/book/${VITRUVIUS}?page=184`}>
            &ldquo;all public wooden theatres have many tiers of planks, which are necessary to make a sound.&rdquo;
          </Link>{' '}
          Stone does not ring, so stone theatres need the jars, and a builder without money for bronze could use
          pots:{' '}
          <Link href={`/book/${VITRUVIUS}?page=186`}>
            &ldquo;Many skillful architects also, who have constructed theaters in not-so-large towns, because of a
            lack of resources, have achieved very useful effects by using clay vessels chosen for their
            resonance&rdquo;
          </Link>
          .
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG(VITRUVIUS_ID, 186)}
            alt="Page of italic Latin above a woodcut of a theatre plan: three curved rows of seating cells labelled for the diatonic, chromatic and enharmonic scales, each cell marked with a letter and a small vessel"
            href={`/book/${VITRUVIUS}?page=186`}
            source={<>Vitruvius, <em>De architectura</em>, octavo edition of the early sixteenth century</>}
            credit="Scan: Early European Books, © 2010 ProQuest LLC, reproduced by courtesy of the Biblioteca Nazionale Centrale di Firenze."
          >
            Where the tuned jars go: three rows of cells in the seating of a large theatre, one for each kind of
            scale.
          </PageFigure>
        </div>

        <P>
          Leon Battista Alberti, rebuilding Vitruvius for the fifteenth century, made the step from the ear to the
          eye in one sentence, in the ninth book of <em>On the Art of Building</em>:
        </P>

        <SourceQuote
          book={ALBERTI}
          page={314}
          src={IMG(ALBERTI_ID, 314)}
          source={<>Leon Battista Alberti, <em>De re aedificatoria</em> IX.5 (Paris, 1512); English translation by Source Library</>}
          original="Hi quidē numeri p quos fiat vt vocū illa cōcinnitas aurib⁹ gratissima reddať / ijdem ipsi numeri perficiūt / vt oculi / animusq₃ voluptate mirifica cōpleā tur."
          pageAlt="A printed page of Latin from Alberti's De re aedificatoria"
        >
          those very same numbers that cause that harmony of voices to be most pleasing to the ears are the very
          same numbers that cause the eyes and the mind to be filled with wonderful pleasure. Therefore, the entire
          method of Finishing will be derived from musicians, for whom such numbers are perfectly understood
        </SourceQuote>

        <P>
          The numbers are the ones from the monochord, and he names them: the fifth, which is 3:2; the fourth,
          4:3; the octave, 2:1; the twelfth, 3:1; the double octave, 4:1; and{' '}
          <Link href={`/book/${ALBERTI}?page=314`}>
            &ldquo;To these they added the tone, which is also called the sesquioctave [9:8].&rdquo;
          </Link>{' '}
          (English by this article: the library&rsquo;s translation of that sentence leaves out the ratios.){' '}
          <Link href={`/book/${ALBERTI}?page=315`}>
            &ldquo;Architects use all these numbers very conveniently: they are taken in pairs when laying out
            marketplaces, squares, and open-air areas&rdquo;
          </Link>
          , and in threes for halls, where the height comes in too.
        </P>

        <P>
          Andrea Palladio turned the threes into a calculation any builder could do. A vaulted room&rsquo;s
          height should be a mean of its length and width:{' '}
          <Link href={`/book/${PALLADIO}?page=57`}>
            &ldquo;Or, let the room to be vaulted be 12 feet long and 6 wide; adding 6 to 12 results in 18, half of
            which is nine; therefore, the vault should be nine feet high.&rdquo;
          </Link>{' '}
          He gives three such means, and a practical reason for having a choice: with them a builder can give
          rooms of different sizes vaults of the same height,{' '}
          <Link href={`/book/${PALLADIO}?page=58`}>
            &ldquo;From this, there results both beauty for the eye and convenience for the floor or pavement that
            will go above them, because it will all come out level.&rdquo;
          </Link>
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG('f20894c1-495f-4afe-815b-e8bf3c8938a5', 58)}
            alt="Printed Italian page with a small square construction diagram, a worked table of numbers 12, 9, 6 and 108, 72, 54 and 8, and seven small woodcuts of vaults"
            href={`/book/${PALLADIO}?page=58`}
            source={<>Andrea Palladio, <em>I quattro libri dell&rsquo;architettura</em> (Venice, 1570)</>}
          >
            Palladio works out the height of a vault for a room of 12 by 6 feet, and draws the kinds of vault.
          </PageFigure>
        </div>

        <P>
          The philosopher Christian Wolff, in 1720, noticed what happens when a rule of harmony meets a rule of
          use. Every perfection has its own rules, he wrote, and they can conflict; take a door:
        </P>

        <SourceQuote
          book={WOLFF}
          page={103}
          src={IMG(WOLFF_ID, 103)}
          source={<>Christian Wolff, <em>Vern&uuml;nfftige Gedancken von Gott, der Welt und der Seele des Menschen</em> &sect;164 (Halle, 1720); English translation by Source Library</>}
          original="Die erste ist diese: die Höhe zur Breite soll eine Verhältnis haben / die sich in kleinen Zahlen ausdrucken lasset."
          pageAlt="A printed page of German in Fraktur from Wolff's Vernünfftige Gedancken"
        >
          The first is this: the height relative to the width should have a ratio that can be expressed in small
          numbers. The other states: the door must be so high and so wide that one can pass through it unhindered
          and bring into the building the things that must be brought inside.
        </SourceQuote>

        <P>
          If loaded hay carts have to pass through the gate, he goes on, the second rule wins. Francesco Giorgi, a
          Venetian friar, found a different kind of harmony in the most portable building of all, the tabernacle
          of the Israelites in the desert, whose boards came in harmonic numbers and were jointed so that it could
          be struck and raised again:{' '}
          <Link href={`/book/${GIORGI}?page=200`}>
            &ldquo;Therefore, all things pertaining to the tabernacle are said to be bound into one: yet they are
            dissolvable and can be reconnected by the ministers, the Levites&rdquo;
          </Link>
          . By 1806 the comparison had become a commonplace. A student taking notes at Schelling&rsquo;s lectures
          on art wrote down that{' '}
          <Link href={`/book/${SCHELLING}?page=238`}>
            &ldquo;a beautiful building is a simultaneous concert of harmony and harmonic connections frozen in
            space.&rdquo;
          </Link>
        </P>

        <ForTheNextHarmony>
          The room is part of the instrument. Vitruvius did not make the actors louder; he put resonators where
          the voice would strike them and tuned them to the concords, and where there was no money for bronze he
          used clay. Proportions in small whole numbers are a cheap way to make a building hang together, and
          Palladio shows they can also solve a plain problem like a level floor. But Wolff&rsquo;s door has to let
          the hay cart through. When the rule of proportion and the rule of use conflict, the old builders let use
          win and kept the proportion everywhere else.
        </ForTheNextHarmony>

        {/* ───────────────────────── 5. The body ───────────────────────── */}

        <Section>The body</Section>

        <P>
          Doctors listened to the body as if it were an instrument, and the instrument they listened to most was
          the pulse. Galen had claimed that the beats of a healthy pulse stand to each other in musical ratios.
          Avicenna, in the <em>Canon of Medicine</em>, repeated it and then admitted his doubt:
        </P>

        <SourceQuote
          book={AVICENNA}
          page={208}
          src={IMG(AVICENNA_ID, 208)}
          source={<>Avicenna, <em>Canon of Medicine</em> I.2.3, in the Latin of the Giunta edition (Venice, 1595); English translation by Source Library</>}
          original="Debes autem scire, quòd in pulsu reperitur natura musica … & ego quidem miror, quomodo proportiones istæ per tactu discerni possint."
          pageAlt="A printed page of Latin in two columns from the Canon of Avicenna"
        >
          You must know that a musical nature is found in the pulse. &hellip; I marvel indeed how these proportions
          can be discerned through touch. Yet I say that it is easy for one who is accustomed in the degree of
          palpation, and who understands the proportion of sounds by nature through art
        </SourceQuote>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/6992cddac8c0c1ab515dcded/8.jpg"
            alt="Chinese woodcut in two parts: a doctor's hand laying three fingertips on another person's upturned wrist, and below, a person taking their own pulse with one hand across the other wrist"
            href={`/book/${SANCAI_57}?page=8`}
            source={<>Wang Qi and Wang Siyi, <em>Sancai tuhui</em> (1609)</>}
          >
            Where to put the three fingers: taking another person&rsquo;s pulse, and your own.
          </PageFigure>
        </div>

        <P>
          Playing music to the sick is older than measuring the pulse. Iamblichus says Pythagoras had melodies for
          each passion, for sorrow, anger, fear and desire, and{' '}
          <Link href={`/book/${IAMBLICHUS}?page=96`}>
            &ldquo;used appropriate and congruent melodies for each of these vices, as if mixing salutary
            medicines.&rdquo;
          </Link>{' '}
          There were evening songs for sleep and morning songs for waking. The Stoic Posidonius, quoted by Galen,
          told the classic case of treatment by an opposite: the musician Damon came upon a girl playing the pipe
          in the Phrygian mode for some drunken young men, and{' '}
          <Link href={`/book/${GALEN}?page=468`}>
            &ldquo;order[ed] her to play the Dorian mode, and they immediately ceased their turbulent
            behavior&rdquo;
          </Link>
          . (The library&rsquo;s English drops the word Phrygian; the Greek on the page has it.)
        </P>

        <P>
          The Brethren of Purity give the most complete practice. Each of the four strings of their lute
          strengthens one humour and weakens its opposite, and they add the hour:
        </P>

        <SourceQuote
          book={IKHWAN}
          page={108}
          src={IMG(IKHWAN_ID, 108)}
          source={<>Brethren of Purity (Ikhwan al-Safa), <em>Epistles</em>, the epistle on music, in the Bombay edition of 1887; English translation by Source Library</>}
          original="فاذا الفت هذه النغمات في الالحان المشاكلة لها واستعملت تلك الالحان في اوقات الليل والنهار المتضادة طبيعتها لطبيعة الامراض الغالبة والعلل العارضة"
          pageAlt="A printed page of Arabic from the Epistles of the Brethren of Purity"
        >
          When these tones are arranged in melodies suitable for them, and those melodies are used during times of
          the night and day whose nature is contrary to the nature of prevailing diseases and occurring ailments,
          they soothe them, break their intensity, and alleviate the pain of the sick.
        </SourceQuote>

        <P>
          How does sound reach the body at all? Pico della Mirandola, in one of his nine hundred theses of 1486,
          put it as a mirror of medicine:{' '}
          <Link href={`/book/${PICO}?page=39`}>
            &ldquo;Medicine heals the soul through the body, but music heals the body through the soul.&rdquo;
          </Link>{' '}
          His friend Marsilio Ficino went further. In the third of his <em>Three Books on Life</em> (1489) he tells
          the reader to find which planet a cure needs, listen to the songs its people use, and imitate them,
          because sung music is almost alive:
        </P>

        <SourceQuote
          book={FICINO}
          page={159}
          src={IMG(FICINO_ID, 159)}
          source={<>Marsilio Ficino, <em>De vita libri tres</em> III.21 (Florence, 1489); English translation by Source Library</>}
          original="ſuis quibuſdā articulis artubuſq; cōpoſitus/ ſicut animal:nec ſolū motum ferēs/affectūq; pręferēs: uerū etiā ſignificatū afferens quaſi mentē"
          pageAlt="A printed page of Latin in roman type from the first edition of Ficino's De vita"
        >
          It is composed of its own &ldquo;joints&rdquo; and &ldquo;limbs&rdquo; like an animal. It does not only
          carry motion and display affection, but it even brings a meaning, as if it had a mind; thus, it can be
          called a kind of aerial and rational animal.
        </SourceQuote>

        <P>
          In Japan the court music of gagaku was mapped onto the body organ by organ: each mode belonged to an
          element and an organ, and the heart was the king of the others. A treatise on the instruments, the{' '}
          <em>Kangen ongi</em>, draws the conclusion:{' '}
          <Link href={`/book/${KANGEN}?page=12`}>
            &ldquo;If the heart practices the true law, all subordinates follow, and the rule is just and peaceful.
            Thus the five organs are harmonized&rdquo;
          </Link>
          , and{' '}
          <Link href={`/book/${KANGEN}?page=12`}>
            &ldquo;There are no illnesses or distress, and one preserves their lifespan to the end.&rdquo;
          </Link>
        </P>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/69dbcc121040d1d5e20bc839/154.jpg"
            alt="Woodcut under a Gothic arch: a crowned king seated with a sword across his lap, and a young man in a tall hat standing before him playing a frame harp"
            href={`/book/${SPECULUM}?page=154`}
            source={<><em>Dat speghel onser behoudenisse</em> (Culemborg, 1483)</>}
          >
            David plays the harp to ease King Saul, the oldest music cure in the Bible.
          </PageFigure>
        </div>

        <ForTheNextHarmony>
          Two old rules for using music on a person, and they point in opposite directions: give like to like
          (Pythagoras&rsquo;s melody &ldquo;congruent&rdquo; to the passion) or give the opposite (Damon&rsquo;s
          Dorian against the Phrygian, the Brethren&rsquo;s hour contrary to the illness). Both rules start from
          finding out the state the person is in. And the Brethren add something easy to forget: when. The same
          music does different work at different hours.
        </ForTheNextHarmony>

        {/* ───────────────────────── 6. The household and the state ───────────────────────── */}

        <Section>The household and the state</Section>

        <P>
          The step from the body to the city was a short one for the Greeks. Aristotle, in the eighth book of the{' '}
          <em>Politics</em>, says the modes put listeners into different states, some{' '}
          <Link href={`/book/${ARISTOTLE}?page=417`}>
            &ldquo;more mournful and restrained&mdash;for example, toward the one called Mixolydian&rdquo;
          </Link>
          , and the Dorian alone makes them settled, so the young must be taught to play. Plato, in the{' '}
          <em>Laws</em>, wanted the whole city to sing, and saw the danger of a single song:
        </P>

        <SourceQuote
          book={PLATO_LAWS}
          page={245}
          src={IMG(PLATO_LAWS_ID, 245)}
          source={<>Plato, <em>Laws</em> II, 665c, in the English of Benjamin Jowett (Oxford, 1875), as printed</>}
          pageAlt="A printed page of English from Jowett's translation of Plato's Laws"
        >
          That every man and boy, slave and free, both sexes, and the whole city, should never cease charming
          themselves with the strains of which we have spoken; and that there should be every sort of change and
          variation of them in order to take away the effect of sameness, so that the singers may always receive
          pleasure from their hymns, and may never weary of them.
        </SourceQuote>

        <P>
          The Chinese <em>Record of Music</em>, a chapter of the <em>Book of Rites</em>, treats music and ceremony
          as two tools that do opposite jobs, and says you need both:
        </P>

        <SourceQuote
          book={LIKI}
          page={112}
          src={IMG(LIKI_ID, 112)}
          source={<><em>Record of Music</em> (Yueji), <em>Book of Rites</em> XVII, in the English of James Legge (Oxford, 1885), as printed</>}
          pageAlt="A printed page of English from Legge's translation of the Li Ki"
        >
          Similarity and union are the aim of music; difference and distinction, that of ceremony. From union comes
          mutual affection; from difference, mutual respect. Where music prevails, we find a weak coalescence;
          where ceremony prevails, a tendency to separation.
        </SourceQuote>

        <P>
          Xunzi, writing his essay on music in the third century BC, says where the union happens: in the
          listening, when people of different rank hear the same music in the same place.
        </P>

        <SourceQuote
          book={XUNZI}
          page={95}
          src={IMG(XUNZI_ID, 95)}
          source={<>Xunzi, &ldquo;Discourse on Music&rdquo;, with Yang Liang&rsquo;s commentary, Qing manuscript copy; English translation by Source Library</>}
          original="樂在宗廟之中君臣上下同聽之則莫不和敬閨門之内父子兄弟同聽之則莫不和親"
          romanized="yuè zài zōngmiào zhī zhōng jūn chén shàng xià tóng tīng zhī zé mò bù hé jìng; guīmén zhī nèi fù zǐ xiōng dì tóng tīng zhī zé mò bù hé qīn"
          pageAlt="A manuscript page of Chinese text from the Xunzi"
        >
          when music sounds within the ancestral temple and ruler and minister, high and low, listen to it together,
          all are filled with harmony and reverence. Within the inner household, when father and son, elder and
          younger brother, listen to it together, all are filled with harmony and affection.
        </SourceQuote>

        <P>
          The Chinese state also used its pitch pipes as the standard for its measures of length, volume and
          weight; that story is told in <Link href="/articles/concords-not-unisons">Concords, Not Unisons</Link>.
          Indian music theory went the other way and described the notes of a mode as a little court. In
          Śārṅgadeva&rsquo;s <em>Saṅgītaratnākara</em>, of the thirteenth century,{' '}
          <Link href={`/book/${SANGITA}?page=125`}>
            &ldquo;The &lsquo;Sonant&rsquo; (Vadi) is sung here as the King. &hellip; The &lsquo;Dissonant&rsquo;
            (Vivadi), because of its contrary nature, is called the Enemy by the brave.&rdquo;
          </Link>{' '}
          The note that agrees with the king is his minister, and the rest are servants.
        </P>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/6992cdae43713c66ea637ec9/9.jpg"
            alt="Chinese woodcut of a tall wooden bell frame on two carved bases, hung with two rows of six small bells"
            href={`/book/${SANCAI_45}?page=9`}
            source={<>Wang Qi and Wang Siyi, <em>Sancai tuhui</em> (1609)</>}
          >
            A set of tuned bronze bells for the music of court and temple.
          </PageFigure>
        </div>

        <P>
          A performer facing an audience has to bring a crowd into one state before anything else can happen.
          Zeami, the master of Noh, tells the actor to wait for the moment:
        </P>

        <SourceQuote
          book={ZEAMI}
          page={15}
          src={IMG(ZEAMI_ID, 15)}
          source={<>Zeami, <em>F&umacr;shikaden</em> III (written about 1400), in a modern Japanese edition; English translation by Source Library</>}
          original="時を得て出で、一聲をもあぐれば、やがて座敷も時の調子にうつりて、萬人の心、してのふるまひ、和合してしみじみとなれば"
          romanized="toki o ete ide, hitokoe o mo agureba, yagate zashiki mo toki no chōshi ni utsurite, banjin no kokoro, shite no furumai, wagō shite shimijimi to nareba"
          pageAlt="A printed page of Japanese from Zeami's Fushikaden"
        >
          When the audience has been waiting impatiently for the sarugaku and the hearts of ten thousand people
          have aligned, look at the dressing room, emerge at the right time, and lift even one voice; the seating
          area will immediately shift to the rhythm of the time, and the hearts of the ten thousand, as well as the
          actor&rsquo;s behavior, will harmonize
        </SourceQuote>

        <P>
          If the house is still restless, he says on the next page, raise the voice and step harder. Some rites
          allowed no margin at all. Washington Matthews, who studied the Navajo Night Chant at first hand, was told
          that{' '}
          <Link href={`/book/${NIGHT_CHANT}?page=165`}>
            &ldquo;if a single syllable is omitted or misplaced, the ceremony terminates at once; all the preceding
            work of nine days is considered valueless&rdquo;
          </Link>
          , and so the singers were drilled long in private before they sang in public. And Henri Junod, writing
          down Thonga songs in Mozambique, marked under the notes where the feet came down, and noted that{' '}
          <Link href={`/book/${JUNOD}?page=264`}>
            &ldquo;boys answered to men and girls to women in the usual antiphonic way.&rdquo;
          </Link>
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG('69907a2cdb8b55d19ec6922b', 264)}
            alt="Printed page of short songs in staff notation, with the word Foot written under several notes and labels for the voices of men and of boys"
            href={`/book/${JUNOD}?page=264`}
            source={<>Henri A. Junod, <em>The Life of a South African Tribe</em> II (Neuch&acirc;tel, 1913)</>}
          >
            Thonga songs written down with the foot-stamps under the notes, and the men&rsquo;s and boys&rsquo;
            voices answering each other.
          </PageFigure>
        </div>

        <ForTheNextHarmony>
          Most of these books put the harmony of a group in what its members hear together rather than in what
          they agree to. Xunzi&rsquo;s ruler and minister listen to the same music in the same room; the Thonga boys
          answer the men. They also knew its failure: Plato wanted variation &ldquo;to take away the effect of
          sameness&rdquo;, and the <em>Record of Music</em> warns that union without distinction becomes a
          weak coalescence. Zeami&rsquo;s advice is practical for anyone who opens a meeting: read the room
          before the first note, and come in when it is ready for you.
        </ForTheNextHarmony>

        {/* ───────────────────────── 7. The cosmos ───────────────────────── */}

        <Section>The cosmos</Section>

        <P>
          The largest instrument anyone tried to tune was the sky. Nicomachus laid the seven strings of the old
          lyre along the seven planets, Saturn the lowest note and the Moon the highest, with the Sun on the middle
          string,{' '}
          <Link href={`/book/${NICOMACHUS}?page=344`}>
            &ldquo;just as the Sun among the seven planets is fourth on either side, being the middlemost.&rdquo;
          </Link>{' '}
          Ptolemy did the same with the zodiac, cutting the circle at an equinox and laying it out flat along a
          two-octave scale, so that{' '}
          <Link href={`/book/${PTOLEMY_ZODIAC}?page=282`}>
            &ldquo;that equinoctial point which is not cut will correspond to the Mese&rdquo;
          </Link>
          , the middle note. The obvious objection was that nobody hears any of it. Macrobius had an answer that
          a traveller would understand:
        </P>

        <SourceQuote
          book={MACROBIUS}
          page={610}
          src={IMG('69a979f2daf647306a736eab', 610)}
          source={<>Macrobius, <em>Commentary on the Dream of Scipio</em> II.4.14, in Franz Eyssenhardt&rsquo;s edition (Leipzig, 1893); English translation by Source Library</>}
          original="nam si Nili Catadupa ab auribus incolarum altitudinem fragoris excludunt, quid mirum, si nostrum sonus excedit auditum, quem mundanae molis inpulsus emittit?"
          pageAlt="A printed page of Latin from Macrobius's Commentary on the Dream of Scipio"
        >
          the reason why we do not clearly perceive by hearing the music born from the perpetual rotation of heaven
          is that the sound is greater than can be received within the narrow limits of human ears. For if the
          Catadupa of the Nile shut out the magnitude of their roar from the ears of the inhabitants, what wonder is
          it if the sound that the impulse of the cosmic mass emits exceeds our hearing?
        </SourceQuote>

        <P>
          The Brethren of Purity made the spheres physical: they are harder than ruby, so{' '}
          <Link href={`/book/${IKHWAN}?page=103`}>
            &ldquo;They touch one another, collide, rub against each other, and resonate just as iron and copper
            resonate.&rdquo;
          </Link>{' '}
          And they gave earthly music a job in relation to it: the musician&rsquo;s notes{' '}
          <Link href={`/book/${IKHWAN}?page=104`}>
            &ldquo;remind the partial souls in the world of generation and corruption of the joy of the world of the
            spheres&rdquo;
          </Link>
          , as children at play copy their parents.
        </P>

        <P>
          Johannes Kepler is the one who made the old idea pay. He spent years trying to fit the planets&rsquo;
          speeds to musical intervals, and in the course of it found the law that still carries his name, that the
          squares of the planets&rsquo; periods go as the cubes of their distances. He recorded the day:
        </P>

        <SourceQuote
          book={KEPLER}
          page={316}
          src={IMG(KEPLER_ID, 316)}
          source={<>Johannes Kepler, <em>Harmonices mundi</em> V.3 (Linz, 1619); English translation by Source Library</>}
          original="8. Mart. hujus anni millesimi sexcentesimi decimi octavi animo concepta, sed infœliciter ad calculos vocata, eòque pro falsâ rejecta, denique 15. Maji reversa"
          pageAlt="A printed page of Latin from Kepler's Harmonices mundi"
        >
          it was conceived in the mind on the 8th of March of this year, 1618, but brought to calculations
          unluckily, and therefore rejected as false. Finally, returning on the 15th of May with a new impulse, it
          overcame the darkness of my mind
        </SourceQuote>

        <P>
          It overcame it, he goes on, because it agreed with seventeen years of work on Tycho Brahe&rsquo;s
          observations. His harmony of the heavens is not a chord but a piece with tension in it:{' '}
          <Link href={`/book/${KEPLER}?page=341`}>
            &ldquo;the motions of the heavens are nothing other than a certain perennial concert (rational, not
            vocal) tending toward certain and prescribed musical endings [clausulae] through dissonant tensions,
            like certain Syncopations or Cadences&rdquo;
          </Link>
          . How Kepler&rsquo;s measured harmony collided with Robert Fludd&rsquo;s mystical one is told in{' '}
          <Link href="/articles/nature-of-harmony">The Nature of Harmony</Link>.
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG(KEPLER_ID, 336)}
            alt="Printed page with short staves of diamond-shaped notes, each labelled with a planet: Saturn, Jupiter, Mars, Earth, Venus, Mercury"
            href={`/book/${KEPLER}?page=336`}
            source={<>Johannes Kepler, <em>Harmonices mundi</em> (Linz, 1619)</>}
          >
            Kepler writes out the range of each planet&rsquo;s speed as a phrase of music. Earth sings only mi, fa,
            mi; Venus hardly moves.
          </PageFigure>
        </div>

        <ForTheNextHarmony>
          Kepler&rsquo;s harmony is worth copying for its method, not its music. He held a beautiful idea against
          seventeen years of someone else&rsquo;s measurements, threw out his first result when it failed the
          numbers, and kept going until something fitted. A model of harmony you cannot check is a picture. One
          you can check, even against data gathered for another purpose, may turn out to be a law.
        </ForTheNextHarmony>

        {/* ───────────────────────── 8. Listening ───────────────────────── */}

        <Section>Listening and sympathy</Section>

        <P>
          The strangest thing about a tuned string is that it answers. The <em>Problems</em> that go under
          Aristotle&rsquo;s name ask:{' '}
          <Link href={`/book/${PROBLEMATA}?page=137`}>
            &ldquo;Why, if one strikes the nete and stops it, does the hypate alone seem to sound in
            response?&rdquo;
          </Link>{' '}
          A few lines on, they ask why we like songs we already know, and suggest it is because{' '}
          <Link href={`/book/${PROBLEMATA}?page=137`}>
            &ldquo;the listener feels sympathy with the one singing what is familiar? For he sings along with
            him.&rdquo;
          </Link>{' '}
          Both answers, the string and the listener, use the same idea. In Han China, Dong Zhongshu had already
          written it down as an experiment, and insisted it was not magic:
        </P>

        <SourceQuote
          book={PEIWEN}
          page={119}
          src={IMG(PEIWEN_ID, 119)}
          source={<>Dong Zhongshu, <em>Luxuriant Dew of the Spring and Autumn Annals</em>, quoted in the <em>Peiwen yunfu</em> (1711), Qing manuscript copy; English translation by Source Library</>}
          original="試調琴瑟而錯之鼓其宮則他宮應之 … 五音比而自鳴非有神其數然也"
          romanized="shì tiáo qín sè ér cuò zhī, gǔ qí gōng zé tā gōng yìng zhī … wǔ yīn bǐ ér zì míng, fēi yǒu shén, qí shù rán yě"
          pageAlt="A manuscript page of Chinese text from the Peiwen yunfu"
        >
          If one attempts to tune a zither or lute and sets them together, drumming the Gong string on one will
          cause the Gong on the other to respond. Drumming its Shang string will cause the other Shang to respond.
          The five tones harmonize and sound of their own accord; it is not due to spirits, but because the
          numerical ratios are so.
        </SourceQuote>

        <P>
          Shen Kuo, the eleventh-century polymath, made the answer visible:{' '}
          <Link href={`/book/${ZISHI}?page=107`}>
            &ldquo;first tune the strings so the tones are harmonious, then cut out paper figures and place them on
            the strings. When you strike the corresponding string, the paper figure will jump, while those on other
            strings remain still.&rdquo;
          </Link>{' '}
          In his <em>Dream Pool Essays</em> he tells of a friend who kept a lute in an empty room, and{' '}
          <Link href={`/book/${MENGXI}?page=135`}>
            &ldquo;Whenever a wind instrument played in the Shuangdiao, the lute strings would immediately sound in
            sympathetic response.&rdquo;
          </Link>{' '}
          The friend thought the lute a marvel. Shen Kuo explains that it was simply a matter of pitches that
          coincide.
        </P>

        <P>
          Five hundred years later, in Spain, Juan Bermudo gave the same test as a way of tuning:
        </P>

        <SourceQuote
          book={BERMUDO}
          page={235}
          src={IMG(BERMUDO_ID, 235)}
          source={<>Juan Bermudo, <em>Declaraci&oacute;n de instrumentos musicales</em> (Osuna, 1555); English translation by Source Library</>}
          original="Ponga encima de las cuerdas deſta vihuela templada una pajita muy ſutil, y tome la otra vihuela y tiemplela."
          pageAlt="A printed page of Spanish in gothic type from Bermudo's Declaración"
        >
          Place a very thin little straw upon the strings of this tuned vihuela, then take the other vihuela and
          tune it. He will find by experience that as long as the second vihuela is not in unison with the first,
          the straw on the strings of the first vihuela will not move; but upon reaching unison, the straw trembles
          because the string moves.
        </SourceQuote>

        <P>
          Giambattista della Porta saw the use for someone with no ear at all:{' '}
          <Link href={`/book/${PORTA}?page=318`}>
            &ldquo;Hence, anyone could tune a lyre without knowing the tone&rdquo;
          </Link>
          , by watching the resting string. Girolamo Fracastoro gave the cause,{' '}
          <Link href={`/book/${FRACASTORO}?page=37`}>
            &ldquo;because strings that are stretched similarly are naturally suited both to create and to receive
            similar waves of air&rdquo;
          </Link>
          , and on the same page says he once saw a single wax votive figure in a church tremble when one
          particular bell was rung, while the others stayed still.
        </P>

        <P>
          The best-documented case of sympathy in these books is not musical at all. In February 1665 Christiaan
          Huygens, kept to his room for a few days, noticed that two of his pendulum clocks hanging side by side kept perfect time
          with each other. He wrote to his father:
        </P>

        <SourceQuote
          book={HUYGENS}
          page={264}
          src={IMG(HUYGENS_ID, 264)}
          source={<>Christiaan Huygens to his father, February 1665, in his <em>Oeuvres compl&egrave;tes</em> V (The Hague, 1893); English translation by Source Library</>}
          original="j'ay enfin trouvè que cela arrivoit par une espece de sympathie"
          pageAlt="A printed page of French from Huygens's correspondence"
        >
          After marvelling at this for some time, I finally found that it happened through a kind of sympathy. When
          I made the pendulums swing out of rhythm, I found that within half an hour they always returned to
          harmony.
        </SourceQuote>

        <P>
          The Royal Society in London, when the news reached it, asked for experiments{' '}
          <Link href={`/book/${BIRCH}?page=28`}>
            &ldquo;to find out upon what account this pretended sympathy should happen ; whether from a magnetical
            cause, or from the agitation of the air&rdquo;
          </Link>
          . Huygens found the answer himself within days, and it was neither. The clocks were joined through the
          beam they hung from, as he wrote to Robert Moray on 6 March:{' '}
          <Link href={`/book/${HUYGENS}?page=276`}>
            &ldquo;the cause of the sympathy I wrote to you about in my last letter does not come from the movement
            of the air, but from this small shaking. Because it was entirely imperceptible, I had not noticed it
            then.&rdquo;
          </Link>
        </P>

        <P>
          Sympathy also runs between music and the listener, and here the old writers noticed that listeners are
          not all tuned alike. Athanasius Kircher set five glasses on a table, filled with spirit of wine, wine,
          thin water, thick water and common water, rubbed the rim of one until it rang, and watched which liquid
          shivered most, as a model of the four temperaments under music:{' '}
          <Link href={`/book/${KIRCHER}?page=227`}>
            &ldquo;Take five glass cups, all of the same size and capacity &hellip; let one cup be filled with
            spirit of wine, another cup with a better quality wine, another with subtle [thin] water, another with
            thick water, such as seawater or oil; and the middle one with common water.&rdquo;
          </Link>
        </P>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src={IMG(KIRCHER_ID, 227)}
            alt="Printed Latin page headed Experimentum, with a woodcut of a four-legged table holding five stemmed glasses filled with liquid"
            href={`/book/${KIRCHER}?page=227`}
            source={<>Athanasius Kircher, <em>Musurgia universalis</em> II (Rome, 1650)</>}
          >
            Kircher&rsquo;s five glasses: ring one, and the spirit of wine leaps most and thick water hardly at
            all.
          </PageFigure>
        </div>

        <P>
          Rumi put the listener&rsquo;s part more sharply in the opening lines of the <em>Masnavi</em>, where the
          reed flute complains that its hearers each heard their own thing:{' '}
          <Link href={`/book/${RUMI}?page=25`}>
            &ldquo;Every one became my friend from his own opinion; none sought out my secrets from within
            me.&rdquo;
          </Link>{' '}
          And the <em>Maitri Upanishad</em> sends the listener inward altogether:{' '}
          <Link href={`/book/${UPANISHADS}?page=459`}>
            &ldquo;By closing the ears with the thumbs they hear the sound of the space within the heart.&rdquo;
          </Link>{' '}
          (Both in the printed English of their translators, R. A. Nicholson and R. E. Hume.)
        </P>

        <ForTheNextHarmony>
          Sympathy has conditions. The straw jumps only when the second string reaches the first one&rsquo;s
          pitch; Shen Kuo&rsquo;s paper figures stay still on every string that is not in tune with the one
          struck. Huygens&rsquo;s clocks agreed because they shared a beam, and the agreement was traced to the
          shaking of the thing they shared. If you want two parts of a system to fall into step, tune them near
          each other first and then look for what connects them. And remember Kircher&rsquo;s glasses: the same
          note moves different listeners by different amounts.
        </ForTheNextHarmony>

        {/* ───────────────────────── Stranger uses ───────────────────────── */}

        <Section>A cabinet of stranger uses</Section>

        <P>
          Not everything people did with harmony was sound physics or good medicine, and some of the strangest
          uses are the most revealing. Robert Fludd&rsquo;s monochord stretched from earth to heaven and tuned
          by a hand from a cloud is the best known; it is shown in{' '}
          <Link href="/articles/harmony-map">Eleven Ideas About Harmony</Link>. Here are some less familiar ones.
        </P>

        <div className="space-y-6 my-8">
          <Oddity title="The tune for a spider's bite">
            <p>
              In Apulia, the bite of the tarantula was treated with music: musicians tried one tune after another
              until they found the one that made the patient dance, and kept playing until the poison was danced
              out. Athanasius Kircher collected cases. A nobleman of Taranto lay as if dying until{' '}
              <Link href={`/book/${KIRCHER}?page=236`}>
                &ldquo;a skilled musician was summoned and brought to the man in his death-agony; in place of
                mourning, the usual types of melodies were attempted. To one of these, which was proportioned to
                his ailment, the man&mdash;who had been lying motionless and deprived of the use of his senses,
                fixed to his bed&mdash;was finally roused by the grateful repercussions of the harmonic air.&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="Wolf strings and sheep strings">
            <p>
              A medieval encyclopedia passed on a belief about enmity between animals that outlived them:{' '}
              <Link href={`/book/${BARTHOLOMAEUS}?page=454`}>
                &ldquo;if a string made from wolf guts is put on a lute along with a string made from sheep guts,
                the wolf string will consume or ruin the sheep string.&rdquo;
              </Link>{' '}
              In Rome in the seventeenth century Kircher tested it, as his pupil Kaspar Schott reports. He{' '}
              <Link href={`/book/${SCHOTT}?page=246`}>
                &ldquo;had two polychords prepared, one strung with wolf-gut strings, the other with sheep-gut
                strings; and he had the wolf polychord played inside the sheepfold, then had both played together
                outside; but he could not in any way note the terror of the sheep, nor that celebrated rupturing
                of the strings&rdquo;
              </Link>
              .
            </p>
          </Oddity>

          <Oddity title="Pipes buried to catch the months">
            <p>
              Chinese astronomers believed that the qi of each month rose through the earth and could be caught by
              the pitch pipe tuned to it. The method, as an eighteenth-century imperial compendium gives it from the
              old dynastic histories:{' '}
              <Link href={`/book/${LULU}?page=119`}>
                &ldquo;build a chamber with three layers of walls, with the doors closed, the cracks plastered over,
                and everything tightly sealed. Hang curtains of orange-red silk.&rdquo;
              </Link>{' '}
              The twelve pipes were buried at different depths with their tops level, and{' '}
              <Link href={`/book/${SANCAI_35}?page=73`}>
                &ldquo;Fill the interior of the pipes with ash from reed membranes. Observe them: when the qi
                arrives, the ash flies out from the corresponding pitch pipe.&rdquo;
              </Link>{' '}
              The Sui emperor Wen asked his minister Niu Hong how to read the ash, and was told that{' '}
              <Link href={`/book/${JIZUAN}?page=11`}>
                &ldquo;when the ash flies half out, it is harmonious qi; when it all flies out, it is fierce qi; when
                it does not fly out, it is mournful qi&rdquo;
              </Link>{' '}
              (English by this article). The scholar Jiang Yong, in the eighteenth century, traced the method back
              through the histories and reported Zhu Zaiyu&rsquo;s verdict:{' '}
              <Link href={`/book/${JIANG_YONG}?page=96`}>
                &ldquo;all of these were hearsay picked up on the road, never once tested.&rdquo;
              </Link>
            </p>
            <div className="max-w-xs mx-auto">
              <PageFigure
                src={IMG(SANCAI_35_ID, 72)}
                alt="Chinese woodblock diagram: a large circle with the four directions outside it and rings of text giving each of the twelve pitch pipes, its length, and how deep in the ground its qi stops"
                href={`/book/${SANCAI_35}?page=72`}
                source={<>Wang Qi and Wang Siyi, <em>Sancai tuhui</em> (1609)</>}
              >
                How deep to bury each pitch pipe so that each month&rsquo;s qi blows the ash out of its own pipe.
              </PageFigure>
            </div>
          </Oddity>

          <Oddity title="Music to warm a valley">
            <p>
              On the same page as Niu Hong, a Song encyclopedia records an older story:{' '}
              <Link href={`/book/${JIZUAN}?page=11`}>
                &ldquo;In Yan there was the Millet Valley; the land was good but cold and grew no grain. Zou Yan blew
                the pitch pipe and warm qi arrived&rdquo;
              </Link>{' '}
              (English by this article).
            </p>
          </Oddity>

          <Oddity title="A lyre against the plague">
            <p>
              Schott collected the classical cures by sound, among them that{' '}
              <Link href={`/book/${SCHOTT}?page=263`}>
                &ldquo;Hermenias the Theban tried to put to flight the pains of the hips of the Boeotians with
                melodies; Thales of Miletus used the cithara against the plague&rdquo;
              </Link>
              . The Thales is a slip for Thaletas of Gortyn, the Cretan musician who was said to have ended a
              plague at Sparta with his songs.
            </p>
          </Oddity>

          <Oddity title="Bells against thunder">
            <p>
              Church bells were rung in storms all over Europe. Heinrich Kornmann, in 1611, weighed the reasons
              given for it and had doubts about the newest one, that the sound breaks up the clouds:{' '}
              <Link href={`/book/${KORNMANN}?page=278`}>
                &ldquo;But who could believe that such a thin sound, which is barely perceived at one mile, could
                reach such a distance where the clouds are, and their altitude, and still exercise its
                powers?&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="The one who cannot sing">
            <p>
              In Hildegard of Bingen&rsquo;s play the <em>Ordo virtutum</em>, of about 1151, every character
              sings: the Soul, the Virtues, the chorus. The Devil only shouts. In the modern edition his
              lines stand without a note:{' '}
              <Link href={`/book/${ORDO}?page=116`}>
                &ldquo;Foolish! Foolish! What does it profit you to labor? Look at the world, and it will embrace
                you with great honor.&rdquo;
              </Link>
            </p>
            <div className="max-w-xs mx-auto">
              <PageFigure
                src={IMG('69e75a32095c302d3fdded0b', 116)}
                alt="Printed music page: sung lines on staves with the words under the notes, and between them one speech in bold type with no staff"
                href={`/book/${ORDO}?page=116`}
                source={<>Hildegard of Bingen, <em>Ordo virtutum</em>, edition of 1927</>}
              >
                Everyone sings except the Devil.
              </PageFigure>
            </div>
          </Oddity>

          <Oddity title="A dragon on the sleeve">
            <p>
              In the <em>Tale of the Heike</em>, the young warrior Tsunemasa, sailing to the island shrine of
              Chikubushima on Lake Biwa before a battle, is handed a lute by the monks and plays for the goddess.{' '}
              <Link href={`/book/${HEIKE}?page=50`}>
                &ldquo;The deity, moved by the resonance, caused a white dragon to appear upon Tsunemasa&rsquo;s
                sleeve.&rdquo;
              </Link>{' '}
              He took it as a sign that the enemy would fall.
            </p>
          </Oddity>

          <Oddity title="A third note that nobody plays">
            <p>
              Tartini noticed that two notes played loud together produce a third, lower one. He gave a way to
              hear it:{' '}
              <Link href={`/book/${TARTINI}?page=28`}>
                &ldquo;A listener placed exactly in the middle between the two players will hear this third sound
                much more clearly than if they were standing close to either individual player.&rdquo;
              </Link>{' '}
              He used it to check his intonation: if the third sound is right, the interval is in tune.
            </p>
            <div className="max-w-xs mx-auto">
              <PageFigure
                src={IMG(TARTINI_ID, 28)}
                alt="Printed page of Italian with staves showing pairs of notes and, under them, black notes for the sound that results"
                href={`/book/${TARTINI}?page=28`}
                source={<>Giuseppe Tartini, <em>Trattato di musica</em> (Padua, 1754)</>}
              >
                Tartini writes the &ldquo;third sound&rdquo; as a black note under each interval.
              </PageFigure>
            </div>
          </Oddity>

          <Oddity title="Songs for camels">
            <p>
              Cornelius Agrippa, listing what music does to animals:{' '}
              <Link href={`/book/${AGRIPPA}?page=196`}>
                &ldquo;And the Arabs say that camels carrying burdens are cheered when their drivers sing. In like
                manner those carrying heavy loads sing, and are made capable and relieved by it&rdquo;
              </Link>
              .
            </p>
          </Oddity>

          <Oddity title="A harpsichord for the eyes">
            <p>
              Karl von Eckartshausen built a keyboard that played colours, and printed songs for it in which
              each line of a song has its tones and its colours, like this one:{' '}
              <Link href={`/book/${ECKARTSHAUSEN}?page=333`}>
                &ldquo;Words: The homeless little orphan. Tones: Mournful flute tones. Colors: Olive, mixed with rose
                and white.&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="Fugues for the alchemists">
            <p>
              Michael Maier&rsquo;s <em>Atalanta fugiens</em> of 1618 set each of its fifty emblems to a three-part
              canon, because the chase of the myth is a fugue:{' '}
              <Link href={`/book/${MAIER}?page=17`}>
                &ldquo;As this Atalanta flees, so one musical voice always flees before another, and the other
                follows, like Hippomenes. Yet in the third, they are stabilized and confirmed&rdquo;
              </Link>
              .
            </p>
          </Oddity>
        </div>

        {/* ───────────────────────── Close ───────────────────────── */}

        <Section>What the old harmonists knew</Section>

        <P>
          These books come from very different places and centuries, but some things recur in most of them. This
          is our summary of those, for anyone designing for harmony:
        </P>

        <ol className="list-decimal pl-6 space-y-3 text-secondary leading-relaxed mb-8">
          <li>
            <strong>Measure, then listen.</strong> The monochord and the ear were two judges, and the work was
            done where they agreed.
          </li>
          <li>
            <strong>Small whole numbers do most of the work.</strong> 2:1, 3:2, 4:3 tuned strings, sized silk,
            spaced frets and laid out halls and vaults.
          </li>
          <li>
            <strong>Something will not close.</strong> Every complete system has a comma. The tuners chose where
            it went, and the choice gave the system its character.
          </li>
          <li>
            <strong>Parts do not harmonize themselves.</strong> Someone has to stretch the strings, bring them to
            each other by ear, and keep them there.
          </li>
          <li>
            <strong>The room plays too.</strong> Wood rings and stone does not; where the room is dead, put
            resonators in it.
          </li>
          <li>
            <strong>Groups are harmonized by listening together.</strong> Variation keeps it from going stale, and
            the moment of starting matters.
          </li>
          <li>
            <strong>Like answers like, through something shared.</strong> Sympathy needs tuning first and a
            connection second; and claims of sympathy deserve a test, as Kircher gave the wolf strings.
          </li>
        </ol>

        <P>
          The history of the idea behind all this is told in{' '}
          <Link href="/articles/nature-of-harmony">The Nature of Harmony</Link> and{' '}
          <Link href="/articles/concords-not-unisons">Concords, Not Unisons</Link>; its uses for people, machines and
          the natural world in <Link href="/articles/harmony-map">Eleven Ideas About Harmony</Link>; its economics in{' '}
          <Link href="/articles/harmonic-justice">Harmonic Justice</Link>. The claims behind this essay, each tied to
          its page, are in <Link href="/explore/histories/harmony">a conceptual history of harmony</Link>.
        </P>

        <Section>A note on the sources</Section>

        <P>
          Every book quoted is in Source Library in the language it was written in, or in the nineteenth- and
          twentieth-century English translation the library holds, and each link opens the page beside its scan.
          The English is Source Library&rsquo;s own translation of that page, made with AI and quoted as it stands,
          except in three cases. Where the book is itself an English translation (Rhys Davids and Oldenberg, Soyen
          Shaku, Jowett, Legge, Nicholson, Hume, Ellis&rsquo;s Helmholtz, Matthews, Junod and the Royal
          Society&rsquo;s minutes), the quotation is the printed English. Where the source line or the text says
          &ldquo;English by this article&rdquo; (a sentence of Alberti, and the encyclopedia page with Niu Hong and
          Zou Yan), the page&rsquo;s translation was incomplete or missing, and the
          English is ours. And in Galen&rsquo;s story of Damon one word, Phrygian, is taken from the Greek on the
          page. Many of the Greek texts are in nineteenth- and twentieth-century editions, the earliest printed
          form the library holds; the Chinese works are in Qing manuscript copies. The point that the smithy story
          is physically wrong, and that equal plates of different thickness do give the concords, is modern
          acoustics, as are the dates of Zhu Zaiyu (1584) and of Kepler&rsquo;s third law. The picture at the top
          is from an eleventh-century manuscript of Hrabanus Maurus&rsquo;s encyclopedia at Monte Cassino,{' '}
          <Link href={`/book/${HERO_BOOK}`}>held in the library as an artwork record</Link>.
        </P>
      </article>
    </ContentPageLayout>
  );
}
