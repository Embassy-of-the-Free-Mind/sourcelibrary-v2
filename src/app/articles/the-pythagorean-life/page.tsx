import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import { withArticleMeta } from '@/lib/article-metadata';
import PageFigure from '@/components/articles/PageFigure';
import SourceQuote from '@/components/articles/SourceQuote';
import PageEditMode from '@/components/PageEditMode';
import { posts } from '../posts';

// "The Pythagorean Life": how the Pythagoreans lived, practice by practice, read for
// whoever wants to live by it now (#565). Modelled on Sacred Baths. Every quotation is
// from a page in Source Library, linked to that page, and was checked against the
// page's text through the quote API before this was opened.

const LEAD_IMAGE = '/articles/the-pythagorean-life/raphael-pythagoras.jpg';
const LEAD_ALT =
  'Raphael, study for the School of Athens: Pythagoras seated and writing in a book, with pupils crowding round to watch and a youth standing beside them';

export const metadata: Metadata = withArticleMeta('the-pythagorean-life', {
  title: 'The Pythagorean Life - Articles - Source Library',
  description:
    'How the Pythagoreans lived, practice by practice: the years of silence, the morning walk and the evening review, beans, meat and wine, music as medicine, the riddling rules, friendship, and the fire that ended the school.',
  openGraph: {
    title: 'The Pythagorean Life',
    description:
      'The testing of newcomers, the five years of silence, the review before sleep, the bean, the lyre at bedtime and the friend who came back to die: the Pythagorean way of life in the words of the oldest books that describe it.',
    images: [{ url: LEAD_IMAGE, alt: LEAD_ALT }],
  },
  twitter: {
    card: 'summary_large_image',
    images: [{ url: LEAD_IMAGE, alt: LEAD_ALT }],
  },
  alternates: {
    canonical: '/articles/the-pythagorean-life',
  },
});

function Section({ children }: { children: React.ReactNode }) {
  return <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">{children}</h2>;
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-secondary leading-relaxed mb-6">{children}</p>;
}

const DIELS = 'die-fragmente-der-vorsokratiker-diels';

/**
 * Where a part's evidence sits in Diels, Die Fragmente der Vorsokratiker (3rd ed., 1912),
 * the edition the library holds. Its chapters 4 and 45 are chapters 14 and 58 in the
 * later Diels-Kranz numbering, which is given in brackets.
 */
function Diels({ refs }: { refs: [label: string, page: number, dk: string][] }) {
  return (
    <p className="text-sm text-stone-500 mb-6">
      In Diels (1912):{' '}
      {refs.map(([label, page, dk], i) => (
        <span key={label}>
          {i > 0 && ' · '}
          <Link href={`/book/${DIELS}?page=${page}`} className="underline underline-offset-2">
            {label}
          </Link>{' '}
          ({dk})
        </span>
      ))}
    </p>
  );
}

/** What one part suggests to someone who wants to live this way now. Ours, and marked as ours. */
function ForTheNextPythagorean({ children }: { children: React.ReactNode }) {
  return (
    <aside className="my-10 border-l-4 border-stone-400 bg-stone-100 px-5 py-4">
      <p className="text-xs uppercase tracking-wide text-stone-500 mb-2">
        For the next Pythagorean: our suggestion, not the sources&rsquo;
      </p>
      <div className="text-secondary leading-relaxed">{children}</div>
    </aside>
  );
}

/** One entry in the cabinet of stranger stories. */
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
  const epub = posts.find((p) => p.slug === 'the-pythagorean-life')?.epub;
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
          {' · '}
          <a href="https://images.sourcelibrary.org/article-epubs/share/the-pythagorean-life.html" className="underline underline-offset-2">the book&rsquo;s page</a>
        </p>
      )}
      <p>
        <strong className="text-primary">Read with it:</strong>{' '}
        <Link href="/articles/pythagoras-in-the-library" className="underline underline-offset-2">Pythagoras in the Library</Link>,
        every telling of his life the library holds, on a map and a family tree ·{' '}
        <Link href="/articles/harmony-made-by-hand" className="underline underline-offset-2">Harmony Made by Hand</Link>,
        the mathematics this essay leaves out ·{' '}
        <Link href="/articles/philolaus-in-the-library" className="underline underline-offset-2">Philolaus in the Library</Link>,
        the first Pythagorean who wrote a book
      </p>
    </aside>
  );
}

const IMG = (id: string, page: number) =>
  `https://images.sourcelibrary.org/pages/${id}/${String(page).padStart(4, '0')}.jpg`;

// The lives
const IAMB = 'de-vita-pythagorica-graece-et-latine-ed';
const IAMB_ID = '69557398f63a757109171e75';
const NAUCK = 'de-vita-pythagorica-liber-codex-florentinus-nauck';
const NAUCK_ID = '69d144c11c2a66dc094b1de5';
const PORPH = 'sententiae-ad-intelligibilia-ducentes-aphormai-pros-ta-noeta-holstenius';
const PORPH_ID = '69a956cd65ddd05bbcd3d083';
const DL = 'pal-gr-182-laertius';
const DL_ID = '6993882874305116d72cf9f3';
const DL_LAT = 'vitae-et-sententiae-philosophorum-tr-ambrosius-tra-diogenes-laertius';
const DL_LAT_ID = '69de1f66a297dce7d44bfb6b';
// Opening
const PLATO = 'omnia-platonis-opera-aldine-editio-princeps-plato';
const PLATO_ID = '69ae67594b74f168e0c15d24';
const DIGBY = 'bodleian-library-ms-digby-46-silvestris';
const DIGBY_ID = '699067d3249ce014347d422a';
// Joining
const GELLIUS_1585 = 'auli-gellii-noctes-atticae-estienne';
const GELLIUS_1585_ID = '69b2f372a9a500a45e5e81c6';
const APULEIUS = 'l-apuleii-metamorphoseos-siue-lusus-asini-libri-xi-floridoru-2';
const APULEIUS_ID = '6a0850fa15c643eb1af493d5';
const CLEMENT = 'opera-quae-exstant-first-greek-edition-sylburg-alexandria';
const SENECA = 'lucius-annaeus-seneca-opera-quae-extant-omnia-1557-seneca';
const SENECA_ID = '69b4ccf9d5b6c3815e1a3082';
// The day
const POEMATA = 'poemata-pythagorae-et-phocylidis-pythagoras';
const POEMATA_ID = '69b659df18b87551bfcfe80c';
const HIEROCLES = 'hieroclis-expositio-versuum-pythagorae-qui-aurei-dicuntur-trismegistus';
const HIEROCLES_ID = '699389a6ce15387065947dc0';
const CICERO_SEN = 'in-hoc-volumine-haec-continentur-mt-cic-officiorum-lib-3-cat';
// Food
const GELLIUS_1515 = 'auli-gellii-noctium-atticarum-libri-undeuiginti-gellius-aulu';
const GELLIUS_1515_ID = '6a08502d15c643eb1af469ff';
const CICERO_DIV = '2-m-tullii-ciceronis-de-philosophia-volumen-secundum-idest-cicero';
const CICERO_DIV_ID = '6a06d4e89a48d513999643b4';
const FUCHS = 'de-historia-stirpium-commentarii-insignes-fuchs-2';
const FUCHS_ID = '69a5d8114d84314297c08924';
const PLUTARCH_MOR = 'moralia-opuscula-plutarch';
const PLUTARCH_MOR_ID = '69b2fedda1a4246ddb45a8df';
const ABSTINENCE = 'on-abstinence-from-animal-food-porphyrius';
const PLATINA = 'de-honesta-voluptate-et-valetudine-on-right-pleasure-and-platina';
// Music
const BOETHIUS = 'de-institutione-musica-15th-c-ms-boethius';
const BOETHIUS_ID = '6955739df63a7571091720cf';
const ATHENAEUS = 'deipnosophistarum-libri-xv-naucratis';
const ATHENAEUS_ID = '69938ddcd5a98fd66f42f600';
const QUINTILIAN = 'm-fabii-quintiliani-institutionum-oratoriarum-libri-xii-quin';
const CENSORINUS = 'macrobii-in-somnium-scipionis-ex-ciceronis-6-libro-de-rep-er';
// Akousmata
const ERASMUS = 'adages-erasmus';
const ERASMUS_ID = '6970e3549b09d309d780a242';
const ORBIS = 'orbis-sensualium-pictus-1698-nuremberg-comenius';
const ORBIS_ID = '69cfb6fe709cb88a028365a4';
// Friendship
const VALERIUS = 'valerius-maximus-de-dictis-factisque-memorabilibus-maximus';
const VALERIUS_ID = '69ad6a975e7e0803b48e6d61';
const CICERO_OFF = 'de-officiis-comm-petrus-marsus-add-laelius-sive-de-amicitia-cicero-2';
const PLUTARCH_DIDOT = 'plutarchi-chaeronensis-scripta-moralia-vol-3-didot-greek-dubner';
// The end of the school
const JUSTIN = 'trogi-pompei-externae-historiae-in-compendium-ab-iustino-red';
const POLYBIUS = 'polybii-historiarum-libri-quinque-polybius';
const MILO = '/book/raphael-perugino-milon-of-croton';
// Cabinet
const AELIAN = 'varia-historia-various-history-aelianus';
const AELIAN_ID = '69938de6d5a98fd66f42f8aa';
const ORIGEN = 'opera-pars-secunda-origen';
const LUCIAN = 'loukianou-hapanta-luciani-opera';
const NAUDE = 'considerations-politiques-sur-les-coups-d-estat-naude';
const BIDERMANN = 'scientia-hermetica-veterum-philosophorum-restituta-oder-bidermann';
const BOISSARD = 'tractatus-posthumus-jani-jacobi-boissardi-de-divinatione-boissard-2';
const BOISSARD_ID = '69bd9e106120d54bd037b2d8';
const AGRIPPA = 'henrici-cornelii-agrippae-ab-nettesheim-operum-pars-quorum-agrippa-von';
const WILKINS = 'mercury-or-the-secret-and-swift-messenger-wilkins';
const HERODOTUS = 'herodotus-erodotos-herodotus';
const HERODOTUS_ID = '6993897c74305116d72d1d5f';
// Close
const STANLEY = 'the-history-of-philosophy-vol-iii-pythagoras-italick-school-stanley';
const STANLEY_ID = '6991d8a58c1030b12444c22f';

const IAMB_SRC = (
  <>
    Iamblichus, <em>On the Pythagorean Life</em>, Greek text ed. Kiessling (Leipzig, 1815); English translation
    by Source Library
  </>
);
const NAUCK_SRC = (
  <>
    Iamblichus, <em>On the Pythagorean Life</em>, Greek text ed. Nauck (St Petersburg, 1884); English
    translation by Source Library
  </>
);
const PORPH_SRC = (
  <>
    Porphyry, <em>Life of Pythagoras</em>, Greek and Latin ed. Holstenius (Rome, 1630); English translation by
    Source Library
  </>
);
const DL_SRC = (
  <>
    Diogenes Laertius, <em>Lives of the Philosophers</em> VIII, Greek manuscript of about 1300 (Vatican, Pal. gr.
    182); English translation by Source Library
  </>
);
const DL_LAT_SRC = (
  <>
    Diogenes Laertius, <em>Lives of the Philosophers</em> VIII, in Ambrogio Traversari&rsquo;s Latin
    (1472); English translation by Source Library
  </>
);

export default function ThePythagoreanLifePage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader feature headerVariant="dark"
          title="The Pythagorean Life"
          subtitle="How the Pythagoreans lived, practice by practice: the testing and the silence, the day from the morning walk to the review before sleep, beans, meat and wine, music as medicine, the riddling rules, friendship, and the fire that ended the school. A sourcebook for whoever wants to live that way now"
          image={LEAD_IMAGE}
          imageAlt={LEAD_ALT}
        >
          <p className="text-stone-400 text-sm mt-4">19 November 2026 &middot; 30 min read</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <PageEditMode />
      <article className="prose-content max-w-none">
        <TopLinks />

        <p className="text-xl text-secondary leading-relaxed mb-8">
          Plato mentions Pythagoras by name only once. In the tenth book of the <em>Republic</em> Socrates asks
          whether Homer ever taught anyone privately and left them a way of living, as one teacher famously did:
        </p>

        <SourceQuote
          book={PLATO}
          page={150}
          src={IMG(PLATO_ID, 150)}
          source={<>Plato, <em>Republic</em> X, 600a, in the first printed Greek Plato (Venice: Aldus, 1513); English translation by Source Library</>}
          original="ὥσπερ Πυθαγόρας αὐτός τε διαφερόντως ἐπὶ τούτῳ ἠγαπήθη, καὶ οἱ ὕστεροι ἔτι καὶ νῦν Πυθαγόρειον τρόπον ἐπονομάζοντες τοῦ βίου, διαφανεῖς πῃ δοκοῦσιν εἶναι ἐν τοῖς ἄλλοις."
          pageAlt="A page of Greek type from the Aldine Plato of 1513"
        >
          Just as Pythagoras was himself exceptionally beloved for this reason, and those who came after him, even
          now, by calling it the Pythagorean way of life, appear to be somewhat distinct from others?
        </SourceQuote>

        <Diels refs={[['4 A 10', 52, 'DK 14 A 10']]} />

        <P>
          A way of life, then, and recognisable from outside: that is the oldest thing anyone says about the
          Pythagoreans. Pythagoras himself wrote nothing that survives. What the library holds are the books
          written about the way of life, most of them centuries later. The fullest are three lives of
          Pythagoras from the third century AD, by Diogenes Laertius, by Porphyry and by Porphyry&rsquo;s pupil
          Iamblichus, each assembled from older writers whose books are lost: Aristotle, who wrote a treatise on
          the Pythagoreans; Aristoxenus, who knew the last of them; Dicaearchus, Timaeus, Neanthes, Nicomachus.
          When the lives disagree, it is usually because one of those older writers is speaking through them.
        </P>

        <P>
          This essay goes through the life one practice at a time, in the order a newcomer would have met them,
          and quotes each from the oldest copy the library holds. Under each it notes where later writers changed
          the practice, and closes with a note of our own for anyone who wants to try it. The mathematics, the
          monochord and the music of the spheres, are left to{' '}
          <Link href="/articles/harmony-made-by-hand">Harmony Made by Hand</Link>; this is about how they lived.
        </P>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src={IMG(DIGBY_ID, 19)}
            alt="Medieval painting of a bearded man in a blue robe and red cap seated at a sloping desk under a curtain, writing, with the name Pythagoras above"
            href={`/book/${DIGBY}?page=19`}
            source={<>Bodleian Library, MS Digby 46 (about 1300)</>}
          >
            Pythagoras at his desk, as a medieval book of divination imagined him: a scholar like its readers.
          </PageFigure>
        </div>

        {/* ───────────────────────── 1. Joining ───────────────────────── */}

        <Section>1. Joining: the test and the silence</Section>

        <P>
          No one simply turned up. Iamblichus, who had the most detailed account, says that Pythagoras looked
          at a candidate before he let him in, and looked at the whole person:
        </P>

        <SourceQuote
          book={IAMB}
          page={169}
          src={IMG(IAMB_ID, 169)}
          source={<>{IAMB_SRC}, §71</>}
          original="πῶς τοῖς γονεῦσι καὶ τοῖς οἰκείοις τοῖς λοιποῖς εἰσὶν ὡμιληκότες· ἔπειτα θεωρῶν αὐτῶν τούς τε γέλωτας τοὺς ἀκαίρους, καὶ τὴν σιωπήν, καὶ τὴν λαλιὰν παρὰ τὸ δέον"
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus, 1815"
        >
          he would inquire how they had interacted with their parents and the rest of their relatives. Next, &hellip; he
          would observe whether their laughter was ill-timed, as well as their use of silence and their tendency to
          speak when it was not necessary. Furthermore, he investigated what their desires were, which
          acquaintances they associated with
        </SourceQuote>

        <P>
          He also{' '}
          <Link href={`/book/${IAMB}?page=169`}>
            &ldquo;scrutinized their physical appearance, their gait, and the overall movement of their body.&rdquo;
          </Link>{' '}
          Aulus Gellius, writing in the second century from an older Greek source, gives this reading of the body
          its technical name: Pythagoras{' '}
          <Link href={`/book/${GELLIUS_1585}?page=57`}>
            &ldquo;would examine the adolescents who had offered themselves for learning with physiognomonia&rdquo;
          </Link>
          , judging character from the face and the carriage of the body.
        </P>

        <P>
          Those he accepted then kept quiet. Iamblichus again:
        </P>

        <SourceQuote
          book={IAMB}
          page={171}
          src={IMG(IAMB_ID, 171)}
          source={<>{IAMB_SRC}, §72</>}
          original="μετὰ δὲ τοῦτο τοῖς προσιοῦσι προσέταττε σιωπὴν πενταετῆ, ἀποπειρώμενος, πῶς ἐγκρατῶς ἔχουσιν, ὡς χαλεπώτερον τῶν ἄλλων ἐγκρατευμάτων τοῦτο, τὸ γλώσσης κρατεῖν"
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          he prescribed a five-year silence for those who approached him, testing how well they &hellip; possessed
          self-control, as he considered this the most difficult of all forms of self-restraint: to master the
          tongue
        </SourceQuote>

        <P>
          During those five years their property was held in common by stewards. They heard Pythagoras but did not
          see him: they{' '}
          <Link href={`/book/${IAMB}?page=171`}>
            &ldquo;remained outside the veil and never looked upon him, participating in the discourses through
            hearing alone&rdquo;
          </Link>
          . Those who passed went inside the curtain and became, in Iamblichus&rsquo; word, esoteric, the
          ones within. Those who failed were dismissed in a way that is hard to forget:
        </P>

        <SourceQuote
          book={IAMB}
          page={173}
          src={IMG(IAMB_ID, 173)}
          source={<>{IAMB_SRC}, §73</>}
          original="οὐσίαν ἐλάμβανον διπλῆν, μνῆμα δὲ αὐτοῖς ὡς νεκροῖς ἐχώννυτο ὑπὸ τῶν ὁμακόων"
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          they received their property back doubled. Furthermore, a tomb was built for them by their
          fellow-listeners as if they were already dead
        </SourceQuote>

        <P>
          and if the others met them afterwards,{' '}
          <Link href={`/book/${IAMB}?page=173`}>
            &ldquo;they encountered them as if they were meeting entirely different people.&rdquo;
          </Link>{' '}
          A member who left later was treated the same way: the community would{' '}
          <Link href={`/book/${IAMB}?page=175`}>
            &ldquo;raise a certain stele and a memorial for such a person in the lecture hall&rdquo;
          </Link>{' '}
          and send him away loaded with gold and silver. The tomb was for the person he had been inside. The same
          fate met a member who talked. Iamblichus copies a letter in which Lysis, one of the last of the school,
          reproaches a Hipparchus who{' '}
          <Link href={`/book/${IAMB}?page=177`}>
            &ldquo;even teach[es] philosophy publicly to those you happen to meet, a practice which Pythagoras deemed
            unworthy&rdquo;
          </Link>
          , and ends it:{' '}
          <Link href={`/book/${IAMB}?page=179`}>
            &ldquo;If indeed you should change your ways, I shall be glad; &hellip; but if not, you are dead to us.&rdquo;
          </Link>{' '}
          Clement of Alexandria knew the sequel: Hipparchus{' '}
          <Link href={`/book/${CLEMENT}?page=265`}>
            &ldquo;was expelled from the school, and a tomb was erected for him as if he were dead.&rdquo;
          </Link>
        </P>

        <h3 className="text-xl text-primary mt-10 mb-4">How long, and for whom</h3>

        <P>
          Five years is the figure that stuck. Diogenes Laertius gives it in one line, and in the Latin that most
          Renaissance readers used it reads:{' '}
          <Link href={`/book/${DL_LAT}?page=209`}>
            &ldquo;They were accustomed to listening in silence for five whole years, and until they were prepared,
            they were never admitted.&rdquo;
          </Link>{' '}
          Seneca took it for granted in a letter:{' '}
          <Link href={`/book/${SENECA}?page=155`}>
            &ldquo;Among the Pythagoreans, it was necessary for the disciples to be silent for five years.&rdquo;
          </Link>{' '}
          But two other ancient writers say it was not the same for everyone. Gellius:
        </P>

        <SourceQuote
          book={GELLIUS_1585}
          page={57}
          src={IMG(GELLIUS_1585_ID, 57)}
          source={<>Aulus Gellius, <em>Attic Nights</em> I.9, ed. Henri Estienne (Paris, 1585); English translation by Source Library</>}
          original="non in omnes idem, sed aliud aliis tempus pro existimato captu sollertiæ. Is autem qui tacebat, quæ dicebātur ab aliis, audiebat; neque percunctari, si parum intellexerat, neque commentari, quæ audierat, fas erat"
          pageAlt="A page of Latin from the 1585 Estienne edition of Gellius"
        >
          not the same for all, but different for different people according to their estimated capacity for
          intelligence. He, however, who was silent, would listen to what was being said by others; nor was it
          permitted to ask questions if he had understood too little, or to comment on what he had heard. But no
          one was silent for less than two years.
        </SourceQuote>

        <P>
          The silent were called <em>akoustikoi</em>, listeners. When they{' '}
          <Link href={`/book/${GELLIUS_1585}?page=57`}>
            &ldquo;had learned the most difficult of all things, to be silent and to listen&rdquo;
          </Link>
          , they were allowed to ask, to write down what they heard and to say what they thought, and were
          called <em>mathematikoi</em>, learners. Apuleius, a generation after Gellius, goes further and makes the
          full term a penalty:
        </P>

        <SourceQuote
          book={APULEIUS}
          page={264}
          src={IMG(APULEIUS_ID, 264)}
          source={<>Apuleius, <em>Florida</em> 15, (1521); English translation by Source Library</>}
          original="Prorsus inquam hoc erat primum sapientiae rudimentum, meditari, condiscere, loquitari dediscere"
          pageAlt="A printed page of Latin from the 1521 Apuleius, with a handwritten note in the margin"
        >
          I say that this was truly the first rudiment of wisdom: to meditate, to learn, [and] to unlearn how to
          speak. Yet they were not deprived of voice for all time, nor did they all follow the master speechless for
          an equal time; but for more serious men, a moderated silence seemed sufficient in a short space. For the
          more talkative &hellip; were almost punished with a five-year exile of the voice.
        </SourceQuote>

        <P>
          So there are two versions of the rule. In Iamblichus and Diogenes it is the same five years for everyone,
          a novitiate. In Gellius and Apuleius it is measured to the person: at least two years, five for those who
          talked too much. An early reader of this copy of Apuleius wrote a note in the margin beside the passage.
        </P>

        <ForTheNextPythagorean>
          <p className="mb-3">
            The test was of ordinary things: how someone treats their family, when they laugh, whom they spend
            time with, how they walk. A group could ask the same of a newcomer now, over a season, before any
            teaching.
          </p>
          <p>
            Silence need not mean five years without speaking. In Gellius it meant something narrower: not asking
            and not commenting until you have understood what you heard. A year of listening to a teacher or a
            text without arguing back is within anyone&rsquo;s reach, and Gellius&rsquo; version, set by the
            teacher for each person, is kinder than the legend.
          </p>
        </ForTheNextPythagorean>

        {/* ───────────────────────── 2. The day ───────────────────────── */}

        <Section>2. The day: the morning walk, the evening review, the Golden Verses</Section>

        <P>
          Iamblichus sets out a whole Pythagorean day, from waking to sleep, in one long chapter. It starts with a
          walk taken alone:
        </P>

        <SourceQuote
          book={IAMB}
          page={227}
          src={IMG(IAMB_ID, 227)}
          source={<>{IAMB_SRC}, §96</>}
          original="Τοὺς μὲν ἑωθινοὺς περιπάτους ἐποιοῦντο οἱ ἄνδρες οὗτοι καταμόνας τε καὶ εἰς τοιούτους τόπους, ἐν οἷς συνέβαινεν ἠρεμίαν τε καὶ ἡσυχίαν εἶναι σύμμετρον"
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus, where the chapter on the Pythagorean day begins"
        >
          These men would take their morning walks alone and in such places where there was appropriate quiet and
          stillness, specifically where there were temples, groves, and other such pleasant environments. For they
          believed it was necessary not to meet anyone else until they had first settled their own souls and
          harmonized their minds.
        </SourceQuote>

        <P>
          The reason he gives is plain:{' '}
          <Link href={`/book/${IAMB}?page=229`}>
            &ldquo;to be thrust into crowds immediately upon rising was a source of disturbance.&rdquo;
          </Link>{' '}
          Then the day runs in order. After the walk they met, usually in a temple, for teaching and{' '}
          <Link href={`/book/${IAMB}?page=229`}>
            &ldquo;the correction of character&rdquo;
          </Link>
          . Then exercise: most{' '}
          <Link href={`/book/${IAMB}?page=229`}>
            &ldquo;utilized anointing with oil and running; a smaller number also practiced wrestling in gardens and
            groves.&rdquo;
          </Link>{' '}
          Breakfast was{' '}
          <Link href={`/book/${IAMB}?page=229`}>
            &ldquo;bread and honey or honeycomb, and they did not partake of wine during the daylight hours.&rdquo;
          </Link>{' '}
          The middle of the day went to public business, for these were men who governed cities. In the afternoon
          they walked again, this time in company:
        </P>

        <SourceQuote
          book={IAMB}
          page={231}
          src={IMG(IAMB_ID, 231)}
          source={<>{IAMB_SRC}, §97–98</>}
          original="ἀλλὰ σύνδυο καὶ σύντρεις ποιεῖσθαι τὸν περίπατον, ἀναμιμνησκομένους τὰ μαθήματα καὶ ἐγγυμναζομένους τοῖς καλοῖς ἐπιτηδεύμασι."
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          they would walk in pairs or in groups of three, &hellip; recalling their lessons and training themselves in
          noble pursuits. &hellip; After the walk, they would make use of the bath; having bathed, they would gather for
          their &hellip; communal meals. These groups were arranged so that no more than ten people feasted together.
        </SourceQuote>

        <P>
          Dinner ended before sunset. Then came reading aloud:{' '}
          <Link href={`/book/${IAMB}?page=233`}>
            &ldquo;It was the custom for the youngest to read, while the eldest presided over what should be read and
            how it should be done.&rdquo;
          </Link>{' '}
          They dressed and slept in white:{' '}
          <Link href={`/book/${IAMB}?page=235`}>
            &ldquo;They were to use white and clean clothing; and likewise, white and clean bedding,&rdquo;
          </Link>{' '}
          of linen, not sheepskin.
        </P>

        <h3 className="text-xl text-primary mt-10 mb-4">The review before sleep</h3>

        <P>
          The best-known Pythagorean practice is the last of the day. It comes from the <em>Golden Verses</em>, a
          short poem of rules in Greek hexameters, put together from older Pythagorean sayings some time in
          antiquity and copied, printed and commented on ever since. Porphyry already quotes it in his life of
          Pythagoras. Here it is in a Greek printing of 1578:
        </P>

        <SourceQuote
          book={POEMATA}
          page={20}
          src={IMG(POEMATA_ID, 20)}
          source={<><em>Golden Verses</em> 40&ndash;44, in <em>Poemata Pythagorae et Phocylidis</em> (1578); English translation by Source Library</>}
          pageAlt="A page of Greek verse headed Golden Verses of Pythagoras, 1578"
        >
          Do not admit sleep to your soft eyes Before you have gone over each of the day&rsquo;s deeds three
          times. Where did I go wrong? What did I do? What duty was left undone? Starting from the first, go through
          them, and afterward Reproach yourself for the base deeds, and rejoice in the good.
        </SourceQuote>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG(PORPH_ID, 28)}
            alt="A printed page with Latin prose in a left column and Greek in a right column, and below them three lines of Greek verse with a Latin verse rendering"
            href={`/book/${PORPH}?page=28`}
            source={<>Porphyry, <em>Life of Pythagoras</em>, ed. Holstenius (Rome, 1630)</>}
          >
            Porphyry quotes the evening verses as Pythagoras&rsquo; own advice for the two times of day that
            matter, going to bed and getting up. Holstenius printed them in Greek with a Latin verse version beneath.
          </PageFigure>
        </div>

        <P>
          Porphyry pairs it with a couplet for the morning:{' '}
          <Link href={`/book/${PORPH}?page=29`}>
            &ldquo;First, when rising from honey-minded sleep, Exert yourself well upon the works you will complete
            in the day.&rdquo;
          </Link>{' '}
          Hierocles of Alexandria wrote a whole commentary on the poem in the fifth century, and a Latin copy made
          about 1450 is in the library. He reads the review as a court in which the mind judges itself by divine
          law:
        </P>

        <SourceQuote
          book={HIEROCLES}
          page={142}
          src={IMG(HIEROCLES_ID, 142)}
          source={<>Hierocles, <em>Commentary on the Golden Verses</em>, Latin manuscript of about 1450; English translation by Source Library</>}
          original="Hic omnium praeceptorum sententia colliga. et iudicium intimi animi adhertanquam ad divinas leges prospiciens benefacta et malefacta discernat."
          pageAlt="A page of a fifteenth-century Latin manuscript in a gothic hand"
        >
          Here, collect the meaning of all the precepts, and let the judgment of the inner mind as looking toward
          divine laws, discern good deeds and bad deeds. For whence could memory be able to accuse and correct us if
          we have admitted base things, or to praise and approve if we have done good things
        </SourceQuote>

        <P>
          The Pythagoreans also used the evening to train the memory, and this is a different exercise from the
          moral review, though the two were soon run together. Iamblichus describes it as done in the morning,
          before getting up:
        </P>

        <SourceQuote
          book={IAMB}
          page={367}
          src={IMG(IAMB_ID, 367)}
          source={<>{IAMB_SRC}, §165</>}
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          A Pythagorean man did not rise from his bed until he had first recollected what happened yesterday. He
          made the recollection in this manner. He tried &hellip; to recover in his mind what he first said, or heard,
          or ordered those in the house [to do] after rising; or what was second, or what was third.
        </SourceQuote>

        <P>
          Then whom he met first in the street, and what was said, and so through the whole day in order; and{' '}
          <Link href={`/book/${IAMB}?page=369`}>
            &ldquo;if they had more leisure during their waking ritual, &hellip; they would try to recover the events of
            the third day in the &hellip; same manner.&rdquo;
          </Link>
        </P>

        <Diels refs={[['45 D 1', 382, 'DK 58 D 1']]} />

        <h3 className="text-xl text-primary mt-10 mb-4">What the Romans made of it</h3>

        <P>
          The Romans kept the evening review and dropped most of the rest. Cicero has the elder Cato, in his old age,
          say:{' '}
          <Link href={`/book/${CICERO_SEN}?page=180`}>
            &ldquo;according to the custom of the Pythagoreans, for the sake of exercising my memory, I review in the
            evening whatever I have said, heard, or done.&rdquo;
          </Link>{' '}
          For Cato it is the memory exercise. A century later Seneca made it a moral one, learnt from Quintus
          Sextius, a Roman who taught a Pythagorean way of life:
        </P>

        <SourceQuote
          book={SENECA}
          page={359}
          src={IMG(SENECA_ID, 359)}
          source={<>Seneca, <em>On Anger</em> III.36, in his <em>Works</em> (1557); English translation by Source Library</>}
          pageAlt="A page of Latin from the 1557 Basel Seneca"
        >
          Sextius used to do this: when he had retired to his nightly rest at the end of the day, he would question
          his mind, &ldquo;What evil of yours did you heal today? What vice did you resist? In what part are you
          better?&rdquo;
        </SourceQuote>

        <P>
          And Seneca did it himself:{' '}
          <Link href={`/book/${SENECA}?page=359`}>
            &ldquo;When the light has been removed from sight, and my wife, already conscious of my custom, has become
            silent, I examine the whole day with myself; I measure my deeds and words again. I hide nothing from
            myself, I pass over nothing&rdquo;
          </Link>
          . In the <em>Golden Verses</em> the review ends with rejoicing as well as reproach. Seneca&rsquo;s
          version is mostly an audit of faults.
        </P>

        <ForTheNextPythagorean>
          <p className="mb-3">
            The day has a shape you can copy: the first hour alone and outdoors before meeting anyone, company and
            work in the middle, a walk with one or two friends in the late afternoon, an early supper with no more
            than ten at the table, something read aloud by the youngest present.
          </p>
          <p>
            For the evening, the verses give three questions: where did I go wrong, what did I do, what did I leave
            undone. They also say to go through the day from the start, in order, and to end with what went well.
            Iamblichus&rsquo; memory drill, the whole of yesterday in sequence before you get up, is harder and
            takes about ten minutes.
          </p>
        </ForTheNextPythagorean>

        {/* ───────────────────────── 3. Food ───────────────────────── */}

        <Section>3. Food and abstentions: beans, meat, wine</Section>

        <P>
          Everyone knows that the Pythagoreans would not eat beans and were vegetarians. Both are true for some of
          them and not for others, and the ancient writers argued about it.
        </P>

        <P>
          Begin with what they did eat. Diogenes Laertius, quoting earlier writers, says Pythagoras{' '}
          <Link href={`/book/${DL}?page=299`}>
            &ldquo;was content with honey alone, they say, or honeycomb or bread. And not to taste wine during the
            day. And for side-dishes, mostly boiled vegetables and raw. And rarely [those from] the sea.&rdquo;
          </Link>{' '}
          Porphyry adds the evening meal:{' '}
          <Link href={`/book/${PORPH}?page=24`}>
            &ldquo;his lunch consisted of honeycomb or honey; dinner was bread made of millet, or porridge, and cooked
            or raw vegetables; but very rarely meat from sacrificial victims; and not indiscriminately from any
            part.&rdquo;
          </Link>{' '}
          The disciples, Diogenes says,{' '}
          <Link href={`/book/${DL}?page=297`}>
            &ldquo;drink plain water; for from there the health of the body; and the sharpness of the soul come to
            be&rdquo;
          </Link>
          . That is the day&rsquo;s food in Iamblichus too: bread and honey in the morning, no wine until evening.
        </P>

        <h3 className="text-xl text-primary mt-10 mb-4">Meat</h3>

        <P>
          Iamblichus has two rules, one for each kind of follower. For the most advanced:
        </P>

        <SourceQuote
          book={IAMB}
          page={251}
          src={IMG(IAMB_ID, 251)}
          source={<>{IAMB_SRC}, §107</>}
          original="μήτε ἔμψυχον μηδὲν μηδέποτε ἐσθίειν εἰσηγούμενος, μήτε οἶνον ὅλως πίνειν, μήτε θύειν ζῶα θεοῖς"
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          He instructed them never to eat anything that possessed a soul
        </SourceQuote>

        <P>
          The Greek goes on: nor to drink wine at all, nor to sacrifice animals to the gods. But for the rest the
          rule was softer:{' '}
          <Link href={`/book/${IAMB}?page=253`}>
            &ldquo;he permitted others to consume certain animals, those whose lives were not entirely purified,
            sacred, and philosophical&rdquo;
          </Link>
          . The reason for the strict rule was kinship with animals, and justice:{' '}
          <Link href={`/book/${IAMB}?page=253`}>
            &ldquo;For how could they have persuaded others to act justly, if they themselves were caught in a greed
            against their own kin&rdquo;
          </Link>
          . Porphyry, in his own book <em>On Abstinence</em>, puts it in a sentence:{' '}
          <Link href={`/book/${ABSTINENCE}?page=307`}>
            &ldquo;The Pythagoreans made gentleness toward beasts a practice of philanthropy and compassion.&rdquo;
          </Link>
        </P>

        <P>
          But the oldest witness of all disagreed. Aristoxenus, who knew Pythagoreans personally, said Pythagoras ate
          meat. Diogenes reports him as{' '}
          <Link href={`/book/${DL}?page=299`}>
            &ldquo;allowing him to eat all other living things, only abstained from the plowing ox. And the ram.&rdquo;
          </Link>{' '}
          Gellius, who had read Aristoxenus, opens a chapter with the correction:
        </P>

        <SourceQuote
          book={GELLIUS_1515}
          page={208}
          src={IMG(GELLIUS_1515_ID, 208)}
          source={<>Aulus Gellius, <em>Attic Nights</em> IV.11 (1515); English translation by Source Library</>}
          original="Opinio uetus falsa occupauit, et conualuit Pythagoram philosophum non esitauisse ex animalibus."
          pageAlt="A printed page of Latin from the 1515 Gellius, with a chapter heading on Pythagoras"
        >
          An old, false opinion has taken hold and grown strong: that Pythagoras the philosopher did not eat of
          animals.
        </SourceQuote>

        <P>
          According to Gellius, Aristoxenus even says Pythagoras{' '}
          <Link href={`/book/${GELLIUS_1515}?page=208`}>
            &ldquo;lived on very small piglets and more tender kids.&rdquo;
          </Link>{' '}
          Diogenes also preserves a story that he was{' '}
          <Link href={`/book/${DL}?page=296`}>
            &ldquo;the first to train athletes with meat&rdquo;
          </Link>
          . Most likely both reports are true of different people at different times, which is what Iamblichus&rsquo;
          two-tier rule suggests.
        </P>

        <P>
          Rome produced the most famous convert. Seneca, as a young man, heard the Pythagorean teacher Sotion explain
          why Pythagoras and Sextius had given up meat, and gave it up himself. Sotion&rsquo;s argument was a wager:{' '}
          <Link href={`/book/${SENECA}?page=279`}>
            &ldquo;If these things are true, to have abstained from animals is innocence; if false, it is
            frugality.&rdquo;
          </Link>{' '}
          A year later Seneca returned to meat,{' '}
          <Link href={`/book/${SENECA}?page=280`}>
            &ldquo;at the request of my father, who did not fear the slander but hated philosophy&rdquo;
          </Link>
          . Plutarch reversed the question entirely:{' '}
          <Link href={`/book/${PLUTARCH_MOR}?page=296`}>
            &ldquo;you ask by what reason Pythagoras refrained from flesh-eating. For my part, I wonder by what passion
            and with what soul or reason the first human being touched slaughter with his mouth&rdquo;
          </Link>
          .
        </P>

        <h3 className="text-xl text-primary mt-10 mb-4">Beans</h3>

        <P>
          The bean rule is the oldest and the hardest to explain. Aristotle, in his lost book on the Pythagoreans,
          already offered a list of possible reasons, which Diogenes Laertius copied:
        </P>

        <SourceQuote
          book={DL}
          page={303}
          src={IMG(DL_ID, 303)}
          source={<>{DL_SRC}, §34</>}
          original="φησὶ δὲ ἀριστοτέλης ἐν τῷ περὶ πυθαγορείων, παραγγέλλειν αὐτὸν ἀπέχεσθαι τῶν κυάμων. ἢ ὅτι αἰδοίοις εἰσὶν ὅμοιοι. ἢ ὅτι ᾅδου πύλαις"
          pageAlt="A page of a Greek manuscript of Diogenes Laertius, about 1300"
        >
          Aristotle says in his work On the Pythagoreans that he ordered [them] to abstain from beans, either because
          they are similar to the genitals, or because they are gates of Hades
        </SourceQuote>

        <P>
          or because the bean{' '}
          <Link href={`/book/${DL}?page=303`}>
            &ldquo;is similar to the nature of the whole, or because it is oligarchic. For they are chosen by lot using
            them&rdquo;
          </Link>
          . Another of Diogenes&rsquo; sources gives a reason from digestion and dreams: beans are{' '}
          <Link href={`/book/${DL}?page=300`}>
            &ldquo;flatulent and participate most of the psychic&rdquo;
          </Link>
          , and abstaining from them makes{' '}
          <Link href={`/book/${DL}?page=300`}>
            &ldquo;the phantasms in sleep smooth and undisturbed.&rdquo;
          </Link>{' '}
          Cicero gives the same reason in <em>On Divination</em>: the Pythagoreans were forbidden beans{' '}
          <Link href={`/book/${CICERO_DIV}?page=197`}>
            &ldquo;because that food has a great inflation, contrary to the tranquility of the mind that seeks the
            truth&rdquo;
          </Link>
          , and later in the same book he mocks it:{' '}
          <Link href={`/book/${CICERO_DIV}?page=276`}>
            &ldquo;as if the mind were inflated by that food and not the stomach.&rdquo;
          </Link>
        </P>

        <P>
          Porphyry has the strangest explanation. Beans and people, he says, came out of the same primordial
          decay, and it can be proved:
        </P>

        <SourceQuote
          book={PORPH}
          page={32}
          src={IMG(PORPH_ID, 32)}
          source={<>{PORPH_SRC}, §44</>}
          original="τότε δὴ ἀπὸ τῆς αὐτῆς σηπεδόνος, ἀνθρώπους συστῆναι, καὶ κυάμους βλαστῆσαι."
          pageAlt="A page of Greek and Latin from Holstenius' edition of Porphyry, 1630"
        >
          then from that same decay, both humans emerged and beans blossomed. He brought forward manifest proofs of
          this matter: for if someone chews a bean, and exposes it, crushed by the teeth, to the burning rays of the
          sun for a little while, and returns after a short interval of time, they will perceive in it the scent of
          human blood.
        </SourceQuote>

        <P>
          Bury a bean flower in a pot, he goes on, and dig it up after some days, and{' '}
          <Link href={`/book/${PORPH}?page=32`}>
            &ldquo;they will see grown in place of the bean either the head of a young boy or the genitals of a
            woman.&rdquo;
          </Link>{' '}
          So the rule is as strict as the rule against eating people:{' '}
          <Link href={`/book/${PORPH}?page=31`}>
            &ldquo;he advised abstaining from beans, just as from human flesh.&rdquo;
          </Link>
        </P>

        <P>
          Aristoxenus again said the opposite. Gellius reports that in his account Pythagoras{' '}
          <Link href={`/book/${GELLIUS_1515}?page=208`}>
            &ldquo;of the legumes, most especially approved of the bean, for it is highly stimulating and
            purgative&rdquo;
          </Link>
          . Gellius thought the whole rule a misreading of a line of Empedocles,{' '}
          <Link href={`/book/${GELLIUS_1515}?page=209`}>
            &ldquo;Wretches, all-wretches, to take hands away from beans&rdquo;
          </Link>
          , in which <em>kyamos</em>, bean, meant testicles, so that Empedocles{' '}
          <Link href={`/book/${GELLIUS_1515}?page=209`}>
            &ldquo;did not wish to lead men away from eating beans, but from the wastefulness of venereal
            activity.&rdquo;
          </Link>{' '}
          A Renaissance cookery book kept two of the old reasons. Platina says Pythagoras{' '}
          <Link href={`/book/${PLATINA}?page=111`}>
            &ldquo;abstained from broad bean stew, either because the souls of the dead, as he himself claimed, used
            them as dwellings, or because by these foods or their flatulence, peace of mind perished&rdquo;
          </Link>
          .
        </P>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src={IMG(FUCHS_ID, 423)}
            alt="Full-page woodcut of a broad bean plant, roots to flowering tops, labelled FABA and Bonen"
            href={`/book/${FUCHS}?page=423`}
            source={<>Leonhart Fuchs, <em>De historia stirpium</em> (Basel, 1542)</>}
          >
            The broad bean, <em>faba</em>, the plant of the rule. The bean of Greece and Italy was this one; the
            kidney bean came from the Americas later.
          </PageFigure>
        </div>

        <P>
          Diogenes&rsquo; list of forbidden foods also included hearts, the red mullet, the blacktail fish, eggs and
          animals that lay them, and{' '}
          <Link href={`/book/${DL}?page=303`}>
            &ldquo;the meat of dead animals&rdquo;
          </Link>
          , that is, animals not killed for sacrifice. Several of these are the abstentions priests kept before a
          rite, and Diogenes says so.
        </P>

        <Diels refs={[['4 A 9', 51, 'DK 14 A 9'], ['45 C 3', 378, 'DK 58 C 3']]} />

        <ForTheNextPythagorean>
          <p className="mb-3">
            The sources support a simple diet: bread and honey in the morning, vegetables cooked and raw at night,
            water by day and wine, if at all, only in the evening. Every writer agrees on that much.
          </p>
          <p>
            On meat they disagree, and Iamblichus&rsquo; answer is a fair one: no meat for those who take the life
            most seriously, some for those who do not. Sotion&rsquo;s wager is still a good argument. The bean rule
            has no agreed reason; keeping it now is a matter of loyalty to the tradition, which is as good a reason
            as the Pythagoreans had.
          </p>
        </ForTheNextPythagorean>

        {/* ───────────────────────── 4. Music ───────────────────────── */}

        <Section>4. Music as medicine</Section>

        <P>
          Iamblichus says that Pythagoras{' '}
          <Link href={`/book/${IAMB}?page=149`}>
            &ldquo;established education through music as the foremost method&rdquo;
          </Link>
          , and that he used it daily, at the same two points of the day as the verses:
        </P>

        <SourceQuote
          book={IAMB}
          page={151}
          src={IMG(IAMB_ID, 151)}
          source={<>{IAMB_SRC}, §65</>}
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          When his disciples turned toward sleep in the evening, he would free them from the disturbances and echoes
          of the day, and he thoroughly cleansed the intellectual faculty &hellip; that had been agitated like a stormy
          sea. In this way, he rendered their sleep quiet and full of good dreams, and even prophetic.
        </SourceQuote>

        <P>
          In the morning other songs{' '}
          <Link href={`/book/${IAMB}?page=153`}>
            &ldquo;would rid them of the night&rsquo;s stupor, exhaustion, and sluggishness&rdquo;
          </Link>
          . The practice had a name:{' '}
          <Link href={`/book/${IAMB}?page=255`}>
            &ldquo;he gave the name &lsquo;medical treatment through music&rsquo; to this practice.&rdquo;
          </Link>{' '}
          There were tunes for particular passions:{' '}
          <Link href={`/book/${IAMB}?page=257`}>
            &ldquo;other melodies for anger, for rage, and for every deviation of the soul.&rdquo;
          </Link>{' '}
          Porphyry, who says Pythagoras began his own mornings{' '}
          <Link href={`/book/${PORPH}?page=23`}>
            &ldquo;tuning his own soul to the lyre&rdquo;
          </Link>
          , extends it to the body:
        </P>

        <SourceQuote
          book={PORPH}
          page={24}
          src={IMG(PORPH_ID, 24)}
          source={<>{PORPH_SRC}, §33</>}
          original="ἦν γὰρ αὐτῷ μέλη καὶ πρὸς νόσους σωμάτων … ἃ ἐπάδων ἀνίστη τοὺς κάμνοντας. ἦν δὲ ἃ καὶ λύπης λήθην εἰργάζετο, καὶ ὀργὰς ἐπράϋνε, καὶ ἐπιθυμίας ἀτόπους ἐξήρει."
          pageAlt="A page of Greek and Latin from Holstenius' edition of Porphyry"
        >
          For he had certain special songs with which he healed the diseases of bodies; when he sang these, he
          restored the sick to their former health. There were also those by which he brought about the forgetting
          of pain, mitigated anger, and removed unseasonable lust.
        </SourceQuote>

        <h3 className="text-xl text-primary mt-10 mb-4">The young man at the door</h3>

        <P>
          One story was told again and again. A young man of Tauromenium, drunk and jealous, was about to set fire
          to a house where his rival was, while a piper played a Phrygian tune. Pythagoras, out late watching the
          stars, told the piper to change the mode:
        </P>

        <SourceQuote
          book={IAMB}
          page={259}
          src={IMG(IAMB_ID, 259)}
          source={<>{IAMB_SRC}, §112</>}
          original="καὶ τὴν εἰς τὸ σπονδειακὸν μεταβολὴν ὑπέθετο τῷ αὐλητῇ, δι’ ἧς ἀμελλητὶ κατασταλὲν κοσμίως οἴκαδε ἀπηλλάγη τὸ μειράκιον"
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          He suggested a change to the spondaic mode to the flute-player, through which the youth was instantly
          calmed and returned home in an orderly fashion.
        </SourceQuote>

        <P>
          The spondee is a slow, even metre of long syllables. Iamblichus follows it with a companion story in which
          Empedocles calms a young man with a drawn sword by singing a line of Homer about{' '}
          <Link href={`/book/${IAMB}?page=261`}>
            &ldquo;Nepenthe, soothing all anger, and bringing forgetfulness of every evil&rdquo;
          </Link>
          , and so{' '}
          <Link href={`/book/${IAMB}?page=261`}>
            &ldquo;rescued his host Anchitus from death and the youth from the crime of murder.&rdquo;
          </Link>{' '}
          The Romans retold the Tauromenium story in their own ways. In Quintilian the young men are trying to break
          into a respectable house; Seneca reduces the whole practice to a line,{' '}
          <Link href={`/book/${SENECA}?page=350`}>
            &ldquo;Pythagoras used to compose the perturbations of the mind with a lyre.&rdquo;
          </Link>{' '}
          Boethius, at the start of his textbook on music in the early sixth century, put it on the first pages,
          where every medieval student of music met it:
        </P>

        <SourceQuote
          book={BOETHIUS}
          page={5}
          src={IMG(BOETHIUS_ID, 5)}
          source={<>Boethius, <em>De institutione musica</em> I.1, manuscript of about 1490; English translation by Source Library</>}
          original="Vulgatum quippe est qua sepe iracundias cantilena represserit: quam multa uel in corporum: uel animorum affectionibus miranda fecerint."
          pageAlt="A page of a fifteenth-century Latin manuscript of Boethius on music, with red initials"
        >
          Indeed, it is common knowledge how often a song has repressed fits of anger, and how many wondrous things
          music has done for the affections of either the body or the soul.
        </SourceQuote>

        <P>
          And he keeps the bedtime songs:{' '}
          <Link href={`/book/${BOETHIUS}?page=6`}>
            &ldquo;Pythagoras and his followers, when they released their daily cares in sleep, would use certain
            songs so that a gentle and quiet slumber might creep over them.&rdquo;
          </Link>{' '}
          Censorinus has Pythagoras sing to the lyre{' '}
          <Link href={`/book/${CENSORINUS}?page=654`}>
            &ldquo;before he gave himself to sleep, and when he was awake&rdquo;
          </Link>
          . The gentlest version is in Athenaeus, about the Pythagorean Clinias, who{' '}
          <Link href={`/book/${ATHENAEUS}?page=376`}>
            &ldquo;whenever it happened that he grew harsh through anger, would take up his lyre and play the
            cithara. To those who sought the reason, he would say: &lsquo;I am being calmed.&rsquo;&rdquo;
          </Link>
        </P>

        <Diels refs={[['45 D 1', 382, 'DK 58 D 1']]} />

        <ForTheNextPythagorean>
          <p className="mb-3">
            The practice is easy to copy and needs no theory: something played or sung at the end of the day to
            settle it, something different on waking, and one piece kept for anger. The tradition prefers music you
            make yourself, on a lyre or with the voice, to music you only hear.
          </p>
          <p>
            Clinias&rsquo; habit may be the most useful thing in this essay: when you notice you are angry, stop and
            play something, and if anyone asks, say what he said.
          </p>
        </ForTheNextPythagorean>

        {/* ───────────────────────── 5. Akousmata ───────────────────────── */}

        <Section>5. The akousmata, and how they were read</Section>

        <P>
          The Pythagoreans kept a set of short oral rules called <em>akousmata</em>, things heard, or{' '}
          <em>symbola</em>, tokens. Many sound absurd. Diogenes Laertius lists some of them:
        </P>

        <SourceQuote
          book={DL}
          page={298}
          src={IMG(DL_ID, 298)}
          source={<>{DL_SRC}, §17</>}
          original="πῦρ μαχαίρᾳ μὴ σκαλεύειν. ζυγὸν μὴ ὑπερβαίνειν. ἐπὶ χοίνικος μὴ καθίζειν. καρδίαν μὴ ἐσθίειν."
          pageAlt="A page of a Greek manuscript of Diogenes Laertius, about 1300"
        >
          Do not stir fire with a knife. Do not step over a yoke. Do not sit on a measure. Do not eat the heart.
        </SourceQuote>

        <P>
          Iamblichus preserves the longest list, in his <em>Protrepticus</em>, and Diels printed it: walk by
          footpaths, not highways; do not receive a swallow into the house; do not wear a ring; on getting up, roll
          up the bedclothes and smooth out the mark of your body; wipe out the mark of the pot in the ashes; do not
          speak about Pythagorean matters without a light. In the <em>Life</em> he explains that they came in three
          kinds, those that say what a thing is, those that say what is most so, and those that say what to do. The
          second kind are a catechism:
        </P>

        <SourceQuote
          book={IAMB}
          page={195}
          src={IMG(IAMB_ID, 195)}
          source={<>{IAMB_SRC}, §82</>}
          pageAlt="A page of Greek from Kiessling's edition of Iamblichus"
        >
          What is most just? To sacrifice. What is wisest? Number. And second [in wisdom] is he who assigned names
          to things. What is the wisest thing among us? Medicine. What is most beautiful? Harmony.
        </SourceQuote>

        <P>
          Some came with reasons attached:{' '}
          <Link href={`/book/${IAMB}?page=199`}>
            &ldquo;Do not help take down a burden; for one must not be a cause of avoiding labor; but do help take one
            up&rdquo;
          </Link>
          ;{' '}
          <Link href={`/book/${IAMB}?page=205`}>
            &ldquo;One must not break the bread; for some say that it is not right to dissolve that which brings
            people together.&rdquo;
          </Link>{' '}
          Iamblichus is frank that the reasons were added later and were not all good:{' '}
          <Link href={`/book/${IAMB}?page=203`}>
            &ldquo;Some of these added explanations seem naturally suited to the rules they accompany, whatever they
            may be; but others seem far-fetched.&rdquo;
          </Link>
        </P>

        <h3 className="text-xl text-primary mt-10 mb-4">Two ways to keep a rule</h3>

        <P>
          The school split over how to keep them. One party, the <em>akousmatikoi</em>, Iamblichus says, held the
          rules as given, without argument, and tried to keep every one; the other, the <em>mathematikoi</em>,
          wanted the reasons. Outsiders, from Porphyry on, almost all took the second road and read the rules as
          coded moral advice. Porphyry:
        </P>

        <SourceQuote
          book={PORPH}
          page={30}
          src={IMG(PORPH_ID, 30)}
          source={<>{PORPH_SRC}, §42</>}
          pageAlt="A page of Greek and Latin from Holstenius' edition of Porphyry"
        >
          And do not walk on the highways: through which he forbade following the opinions of the many, but to
          pursue those of the few and the educated. Nor receive swallows into the houses: that is, do not make
          talkative men or those with unrestrained tongues your housemates.
        </SourceQuote>

        <P>
          The fire rule became{' '}
          <Link href={`/book/${PORPH}?page=30`}>
            &ldquo;do not provoke a man who is swollen and angry with sharp words&rdquo;
          </Link>
          , and the scales{' '}
          <Link href={`/book/${PORPH}?page=29`}>
            &ldquo;must not be stepped over&rdquo;: that is, greed must be fled
          </Link>
          . The Latin Diogenes gives a full key:
        </P>

        <SourceQuote
          book={DL_LAT}
          page={210}
          src={IMG(DL_LAT_ID, 210)}
          source={<>{DL_LAT_SRC}, §18</>}
          pageAlt="A page of a Latin incunable of Diogenes Laertius, 1472"
        >
          The meaning of this was: not to stir the fire with a sword meant not to stir up the anger and indignation
          of a powerful person. Not to sit on a choenix meant to make provision for the future, for a choenix is a
          daily ration. Not to cross a balance meant not to transgress what is equal and just. Not to eat the heart
          meant not to torment the soul with anxieties and pains.
        </SourceQuote>

        <P>
          Erasmus put the symbols at the very front of his <em>Adages</em>, which made them part of every
          Renaissance schoolboy&rsquo;s Latin, and gave the allegorical reading its classic defence:
        </P>

        <SourceQuote
          book={ERASMUS}
          page={121}
          src={IMG(ERASMUS_ID, 121)}
          source={<>Erasmus, <em>Adages</em> I.i.2 (1559); English translation by Source Library</>}
          pageAlt="A printed folio page of Latin from Erasmus' Adages, with a heading for the symbols of Pythagoras"
        >
          although these may seem at first glance to be somewhat superstitious or even ridiculous, nevertheless, if
          one extracts the allegory, he will see they are nothing other than certain precepts for living rightly.
        </SourceQuote>

        <P>
          His choenix, the day&rsquo;s ration of grain, teaches{' '}
          <Link href={`/book/${ERASMUS}?page=121`}>
            &ldquo;always to leave something of the present for the future, and to remember tomorrow while it is yet
            today.&rdquo;
          </Link>{' '}
          The heart:{' '}
          <Link href={`/book/${ERASMUS}?page=123`}>
            &ldquo;do not torture your own soul with cares.&rdquo;
          </Link>{' '}
          And even the beans become politics, after Plutarch: abstain{' '}
          <Link href={`/book/${ERASMUS}?page=123`}>
            &ldquo;from handling the duties of the republic, because anciently, in the election of magistrates, votes
            were cast by beans instead of pebbles&rdquo;
          </Link>
          .
        </P>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src={IMG(ORBIS_ID, 228)}
            alt="Woodcut under the heading Ethica, Die Sittenlehre: a hilly landscape with a road winding up towards a town on a crag, and a young man and a woman standing at the foot, with small numbers keyed to the text"
            href={`/book/${ORBIS}?page=228`}
            source={<>Comenius, <em>Orbis sensualium pictus</em> (Nuremberg, 1698)</>}
          >
            Ethics in a seventeenth-century schoolbook for children. Its lesson begins with the Pythagorean letter
            Y: life is a road that forks in youth, one branch hard and rising, the other easy and falling.
          </PageFigure>
        </div>

        <Diels refs={[['45 C 2', 378, 'DK 58 C 2'], ['45 C 4', 379, 'DK 58 C 4'], ['45 C 6', 381, 'DK 58 C 6']]} />

        <ForTheNextPythagorean>
          <p className="mb-3">
            The tradition offers two ways to use the rules, and both are honest. The listeners&rsquo; way is to keep
            a few small rules exactly, without asking why: roll up the bedclothes, smooth the ashes, do not break
            bread with a knife, help someone lift a load but not put it down. Small observances kept daily are a
            discipline in themselves.
          </p>
          <p>
            The learners&rsquo; way is to take one rule a week and work out what it might mean, as Porphyry and
            Erasmus did. Iamblichus allows that some explanations are better than others, so you do not have to
            accept anyone&rsquo;s reading, including theirs.
          </p>
        </ForTheNextPythagorean>

        {/* ───────────────────────── 6. Friendship ───────────────────────── */}

        <Section>6. Friendship and the common life</Section>

        <P>
          The newcomers&rsquo; property went into a common fund, and the life that followed was shared. Gellius
          calls it by its Greek name:
        </P>

        <SourceQuote
          book={GELLIUS_1585}
          page={58}
          src={IMG(GELLIUS_1585_ID, 58)}
          source={<>Aulus Gellius, <em>Attic Nights</em> I.9, ed. Estienne (Paris, 1585); English translation by Source Library</>}
          pageAlt="A page of Latin from the 1585 Estienne edition of Gellius"
        >
          all those together who had been received into that cohort of disciplines by Pythagoras gave into the
          common store whatever each had of family and money; and an inseparable society was formed, just as if
          that were the ancient fellowship which was called in deed and in word koinobion (a common life).
        </SourceQuote>

        <P>
          The proverb that went with it, &ldquo;friends&rsquo; things are common&rdquo;, is the first entry in
          Erasmus&rsquo; <em>Adages</em>, and he traces it to Pythagoras through Cicero:{' '}
          <Link href={`/book/${ERASMUS}?page=120`}>
            &ldquo;For whence comes that Pythagorean voice: The things of friends are common, and friendship is
            equality?&rdquo;
          </Link>{' '}
          Other sayings belong with it:{' '}
          <Link href={`/book/${ERASMUS}?page=120`}>
            &ldquo;friendship is equality, and one soul, and a friend is another self.&rdquo;
          </Link>
        </P>

        <P>
          Iamblichus gives the Pythagoreans credit for the friendship itself, and says the name outlived them:
          even in his day, people{' '}
          <Link href={`/book/${NAUCK}?page=246`}>
            &ldquo;say of those who are more strongly well-disposed to one another that they are &lsquo;of the
            Pythagoreans.&rsquo;&rdquo;
          </Link>{' '}
          His rules for friendship are concrete:{' '}
          <Link href={`/book/${NAUCK}?page=246`}>
            &ldquo;one ought to allow as few scratches and wounds as possible in friendships&rdquo;
          </Link>
          , and
        </P>

        <SourceQuote
          book={NAUCK}
          page={247}
          src={IMG(NAUCK_ID, 247)}
          source={<>{NAUCK_SRC}, §232</>}
          pageAlt="A page of Greek from Nauck's edition of Iamblichus, 1884"
        >
          They held that one should never remove trust from a friendship, whether in jest or in earnest; for it is
          not easy to heal a friendship once it exists, if falsehood has once slipped into the habits of those who
          claim to be friends.
        </SourceQuote>

        <P>
          Plutarch records how they ended a quarrel. They{' '}
          <Link href={`/book/${PLUTARCH_DIDOT}?page=584`}>
            &ldquo;would not allow anything to lead to abuse due to anger; before the sun set, they would join their
            right hands to one another and, having greeted each other, would dissolve their anger.&rdquo;
          </Link>
        </P>

        <h3 className="text-xl text-primary mt-10 mb-4">Damon and Phintias</h3>

        <P>
          The great story of Pythagorean friendship came from a tyrant. Iamblichus tells it from Aristoxenus, who
          had it from Dionysius of Syracuse himself:{' '}
          <Link href={`/book/${NAUCK}?page=248`}>
            &ldquo;Dionysius, having fallen from his tyranny and arriving in Corinth, often related to us the story of
            Phintias and Damon, the Pythagoreans.&rdquo;
          </Link>{' '}
          Dionysius had a test staged: Phintias was falsely accused of plotting and condemned to death. He asked
          for the rest of the day{' '}
          <Link href={`/book/${NAUCK}?page=249`}>
            &ldquo;so that he might arrange both his own affairs and those concerning Damon; for these men lived
            together and shared everything&rdquo;
          </Link>
          , and Damon stood surety for him, to die in his place if he did not return. The court laughed. Then:
        </P>

        <SourceQuote
          book={NAUCK}
          page={250}
          src={IMG(NAUCK_ID, 250)}
          source={<>{NAUCK_SRC}, §234</>}
          pageAlt="A page of Greek from Nauck's edition of Iamblichus"
        >
          When the sun was already about to set, Phintias arrived to die, at which everyone was struck with wonder
          and brought to submission.
        </SourceQuote>

        <P>
          Dionysius asked to be taken in as a third friend, and was refused. The Romans loved the story. Valerius
          Maximus, who calls the pair Damon and Pythias, made it a chapter of his book of examples, and Cicero
          used it, though he warned that it showed what friendship is among{' '}
          <Link href={`/book/${CICERO_OFF}?page=235`}>
            &ldquo;wise and perfect men&rdquo;
          </Link>
          , not ordinary ones.
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src={IMG(VALERIUS_ID, 325)}
            alt="A printed page of Latin in two blocks, with a heading De Damone et Pythia and a large decorated initial D"
            href={`/book/${VALERIUS}?page=325`}
            source={<>Valerius Maximus, <em>Memorable Deeds and Sayings</em> IV.7 (1512)</>}
          >
            &ldquo;Damon and Pythias, initiated into the sacred rites of Pythagorean wisdom&rdquo;: the chapter in
            a printing of 1512.
          </PageFigure>
        </div>

        <P>
          The friendship reached strangers too. Pythagoreans, Iamblichus says,{' '}
          <Link href={`/book/${NAUCK}?page=251`}>
            &ldquo;even while unknown to one another, attempted to perform acts of friendship for those they had
            never even seen, whenever they received some token that they shared the same teachings.&rdquo;
          </Link>{' '}
          He tells of a Pythagorean who fell ill at an inn far from home and was nursed by the innkeeper. Dying,
          with nothing to pay, he drew a sign on a tablet and asked the innkeeper to{' '}
          <Link href={`/book/${NAUCK}?page=252`}>
            &ldquo;hang the tablet by the road and observe if any passerby recognizes the symbol.&rdquo;
          </Link>{' '}
          Long after, a Pythagorean came by, saw it, and paid the debt.
        </P>

        <Diels refs={[['45 D 7', 386, 'DK 58 D 7'], ['45 D 9', 392, 'DK 58 D 9']]} />

        <ForTheNextPythagorean>
          <p className="mb-3">
            Three practices from this part need no community to begin: never lie to a friend, even as a joke; end
            every quarrel before sunset, with a handshake; and treat a stranger who shares your way of life as a
            friend you have not met.
          </p>
          <p>
            Holding property in common is the hardest part, and the sources show it was the first thing tested.
            A group could begin with something smaller that is genuinely shared, a library, a garden, a fund for
            whoever falls ill on the road.
          </p>
        </ForTheNextPythagorean>

        {/* ───────────────────────── 7. The end of the school ───────────────────────── */}

        <Section>7. The end of the school</Section>

        <P>
          The Pythagoreans governed the cities of southern Italy, and they were resented for it. The ancient writers
          agree that the trouble began with a man they had turned away. Cylon of Croton was rich, violent and
          ambitious, and when he{' '}
          <Link href={`/book/${PORPH}?page=39`}>
            &ldquo;approached Pythagoras, boasting of himself and seeking his conversation&rdquo;
          </Link>
          , Pythagoras read his character, the test of the first part of this essay, and refused him. Cylon became
          the school&rsquo;s enemy. The end came at a meeting:
        </P>

        <SourceQuote
          book={NAUCK}
          page={259}
          src={IMG(NAUCK_ID, 259)}
          source={<>{NAUCK_SRC}, §249</>}
          pageAlt="A page of Greek from Nauck's edition of Iamblichus"
        >
          while the Pythagoreans were meeting and deliberating about political matters in the house of Milo in
          Croton, they set fire to the house
        </SourceQuote>

        <P>
          and{' '}
          <Link href={`/book/${NAUCK}?page=260`}>
            &ldquo;burned the men, except for two, Archippus and Lysis. Being the youngest and most vigorous, they
            managed to scramble out somehow.&rdquo;
          </Link>{' '}
          Lysis went to Thebes and became the teacher of Epaminondas; it is the same Lysis who wrote the letter to
          Hipparchus. Polybius, the historian, saw the burning as a political event that changed the whole of the
          Greek south:{' '}
          <Link href={`/book/${POLYBIUS}?page=156`}>
            &ldquo;the assembly of Pythagorei was burned due to a clandestine conspiracy, a great change of
            commonwealths occurred, as the leaders of each city were rashly killed.&rdquo;
          </Link>
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/art-raphael-perugino-milon-of-croton.jpg"
            alt="Pen drawing of a nude young man striding forward with a club raised over his shoulder and an animal slung across his back"
            href={MILO}
            source={<>Perugino, <em>Milo of Croton</em>, drawing (Ashmolean Museum, Oxford, WA1846.9)</>}
            credit="Public domain, via Wikimedia Commons"
          >
            Milo of Croton, the wrestler, whose house the Pythagoreans were meeting in when it was set alight.
            Ancient writers counted him among them. Perugino drew him carrying an animal, after the story that he
            carried a bull round the stadium at Olympia.
          </PageFigure>
        </div>

        <P>
          Where was Pythagoras? Here the sources split. Iamblichus, after giving Aristoxenus&rsquo; account, notes
          that{' '}
          <Link href={`/book/${NAUCK}?page=262`}>
            &ldquo;Nicomachus, while agreeing with him on other matters, says that this conspiracy took place during
            Pythagoras&rsquo;s absence.&rdquo;
          </Link>{' '}
          Porphyry says that he got away to Metapontum and that there{' '}
          <Link href={`/book/${PORPH}?page=41`}>
            &ldquo;he remained there for forty days in want of necessities&rdquo;
          </Link>
          . Diogenes gives Dicaearchus&rsquo; version:
        </P>

        <SourceQuote
          book={DL}
          page={305}
          src={IMG(DL_ID, 305)}
          source={<>{DL_SRC}, §40</>}
          original="φησὶ δὲ Δικαίαρχος τὸν Πυθαγόραν ἀποθανεῖν, καταφυγόντα εἰς τὸ σῆμα τῶν Μουσῶν ἐν Μεταποντίῳ· τετταράκοντα ἡμέρας ἀσιτήσαντα"
          pageAlt="A page of a Greek manuscript of Diogenes Laertius, about 1300"
        >
          Dicaearchus says that Pythagoras died after fleeing to the tomb of the Muses at Metapontum, having fasted
          for forty days.
        </SourceQuote>

        <P>
          The people of Metapontum kept his memory. Justin, abridging a lost history, says they{' '}
          <Link href={`/book/${JUSTIN}?page=184`}>
            &ldquo;made his house a temple and worshipped him as a god.&rdquo;
          </Link>{' '}
          In the Latin Diogenes it is more exact:{' '}
          <Link href={`/book/${DL_LAT}?page=210`}>
            &ldquo;The Metapontines, indeed, called his house the temple of Ceres, and his hall was sacred to the
            Muses&rdquo;
          </Link>
          .
        </P>

        <P>
          The survivors scattered. Porphyry says what they did with the teaching: they{' '}
          <Link href={`/book/${PORPH}?page=42`}>
            &ldquo;composed certain summary commentaries, collecting both the writings of the ancients and those
            things which they themselves remembered, which they left behind in whatever place each of them died. They
            instructed their sons and daughters, or their wives, not to make these available to anyone outside their
            own family.&rdquo;
          </Link>{' '}
          A century and a half later Aristoxenus could name the last of them, and Diogenes copies his list:{' '}
          <Link href={`/book/${DL_LAT}?page=216`}>
            &ldquo;For the last of the Pythagoreans were those whom Aristoxenus also saw: Zenophilus of Chalcidice
            from Thrace, and Phaton the Phliasian, and Echecrates, and Diocles, and Polymnastus of Phlius.&rdquo;
          </Link>{' '}
          After that the way of life lived on in books, in the lives this essay has been quoting, and in the
          people who read them and tried it, from Sextius in Rome to the readers who wrote in the margins of these
          copies.
        </P>

        <Diels refs={[['4 A 13', 53, 'DK 14 A 13'], ['4 A 15', 53, 'DK 14 A 15'], ['4 A 16', 53, 'DK 14 A 16']]} />

        <ForTheNextPythagorean>
          <p className="mb-3">
            The school did not end because its practices failed. It ended because it governed, kept others out,
            and made an enemy of a man it turned away. A community that wants to last could take from this that
            exclusion has a cost, and that ruling and withdrawing do not mix well.
          </p>
          <p>
            The survivors&rsquo; answer was to write things down and keep them in families. That is how this life
            reached us, and it is the oldest argument for a library.
          </p>
        </ForTheNextPythagorean>

        {/* ───────────────────────── Cabinet ───────────────────────── */}

        <Section>A cabinet of stranger stories</Section>

        <P>
          Around the practices grew a set of wonder stories. Aristotle was already telling some of them in his lost
          book, which makes them nearly as old as anything we know about Pythagoras. Each has a first version and a
          later one, and the two often differ.
        </P>

        <div className="grid gap-5 md:grid-cols-2 my-8">
          <Oddity title="The golden thigh">
            <p>
              Aelian, citing Aristotle, has the oldest version:{' '}
              <Link href={`/book/${AELIAN}?page=44`}>
                &ldquo;Pythagoras was also seen revealing that one of his thighs was made of gold.&rdquo;
              </Link>{' '}
              Porphyry and Iamblichus add a witness, Abaris, the priest of the Hyperborean Apollo, to whom
              Pythagoras showed it as proof of who he was. Origen, listing the marvels told of Pythagoras, makes
              it ivory:{' '}
              <Link href={`/book/${ORIGEN}?page=886`}>
                &ldquo;in a gathering of Greeks he revealed his thigh of ivory&rdquo;
              </Link>
              .
            </p>
            <p>
              Later readers explained it away. Naudé, citing Plutarch, called it{' '}
              <Link href={`/book/${NAUDE}?page=84`}>
                &ldquo;a ruse and a stratagem of that philosopher to establish &hellip; the opinion of his
                divinity&rdquo;
              </Link>
              . An alchemist of 1724 thought Pythagoras had studied the art{' '}
              <Link href={`/book/${BIDERMANN}?page=18`}>
                &ldquo;so deeply that he overlaid his entire thigh with such a thick layer of gold that it was judged
                to be entirely made of gold.&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="Two places at once">
            <p>
              Aristotle again, in Aelian: Pythagoras{' '}
              <Link href={`/book/${AELIAN}?page=44`}>
                &ldquo;was seen by many people in both Metapontum and at the games in Croton&rdquo;
              </Link>{' '}
              on the same day and at the same hour. By Porphyry&rsquo;s time the second town had moved to Sicily:{' '}
              <Link href={`/book/${PORPH}?page=20`}>
                &ldquo;on one and the same day he was present both at Metapontum in Italy and at Tauromenium in
                Sicily, where he spoke with the friends he had in both places&rdquo;
              </Link>
              . Some, Porphyry says, suspected he had used Abaris&rsquo; arrow, on which Abaris flew{' '}
              <Link href={`/book/${PORPH}?page=21`}>
                &ldquo;over rivers and seas and other inaccessible places as if flying through the air.&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="The river that said hello">
            <p>
              Aelian, from Aristotle:{' '}
              <Link href={`/book/${AELIAN}?page=74`}>
                &ldquo;while crossing the river Cosa, he was addressed by the river itself, which said to him,
                &lsquo;Greetings, Pythagoras!&rsquo;&rdquo;
              </Link>{' '}
              The river changes name from book to book. In Porphyry it is the Caucasus; in Iamblichus the Nessus,
              where{' '}
              <Link href={`/book/${IAMB}?page=301`}>
                &ldquo;the river, in a clear and distinct voice, called out in response so that all heard:
                &lsquo;Hail, Pythagoras!&rsquo;&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="Euphorbus, and the others">
            <p>
              Pythagoras remembered his earlier lives. Heraclides of Pontus, quoted by Diogenes, says that he had
              once been Aethalides, son of Hermes, who was offered any gift but immortality and{' '}
              <Link href={`/book/${DL}?page=294`}>
                &ldquo;asked to retain memory of what happens, both while living and when dead.&rdquo;
              </Link>{' '}
              Then he was Euphorbus, the Trojan killed by Menelaus, and then:
            </p>
            <p>
              <Link href={`/book/${DL}?page=294`}>
                &ldquo;When Hermotimus died, he became Pyrrhus the Delian fisherman, and again remembered everything,
                how before he was Aethalides, then Euphorbus, then Hermotimus, then Pyrrhus. And when Pyrrhus died, he
                became Pythagoras, and remembered all the things mentioned.&rdquo;
              </Link>
            </p>
            <p>
              Hermotimus proved it by recognising Euphorbus&rsquo; shield in Apollo&rsquo;s temple at Branchidae;
              in Porphyry the shield hangs at Mycenae. Lucian made a comedy of it, in which a cockerel claims to
              have been Pythagoras, and Euphorbus before that, and says that Homer cannot be trusted on Troy,
              because at the time{' '}
              <Link href={`/book/${LUCIAN}?page=201`}>
                &ldquo;he was a camel in Bactria&rdquo;
              </Link>
              .
            </p>
          </Oddity>

          <Oddity title="The bean field">
            <p>
              One version of his death puts the bean rule to the test. Diogenes:{' '}
              <Link href={`/book/${DL}?page=305`}>
                &ldquo;having come to a place with beans, he chose to be captured rather than to step on them, and he
                was killed&rdquo;
              </Link>
              . Hermippus tells it of a war between Acragas and Syracuse, where{' '}
              <Link href={`/book/${DL}?page=305`}>
                &ldquo;he circled around the land of the beans and was killed by the Syracusans.&rdquo;
              </Link>
            </p>
            <p>
              Iamblichus moves the story to a band of his followers, stopped by a{' '}
              <Link href={`/book/${IAMB}?page=413`}>
                &ldquo;field sown with beans&rdquo;
              </Link>{' '}
              and cut down there. Two survivors, Myllias and his wife Timycha, were taken to Dionysius, who asked
              why. Myllias would say only that he{' '}
              <Link href={`/book/${IAMB}?page=417`}>
                &ldquo;would rather trample on beans&rdquo;
              </Link>{' '}
              than tell. Timycha, pregnant, was threatened with torture:{' '}
              <Link href={`/book/${IAMB}?page=417`}>
                &ldquo;But that noble woman, biting her tongue through with her teeth until it was severed, spat it
                at the tyrant.&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="The bear, the ox and the eagle">
            <p>
              In Daunia he tamed a bear that had been attacking people, and{' '}
              <Link href={`/book/${PORPH}?page=17`}>
                &ldquo;having stroked it for a long time, and fed it with bread and fruit, and having made it swear
                never again to touch a living thing, he let it go.&rdquo;
              </Link>{' '}
              At Tarentum he whispered to an ox eating green beans, which never touched them again and lived out
              its life at the temple of Hera, called{' '}
              <Link href={`/book/${PORPH}?page=18`}>
                the Sacred Ox
              </Link>
              . At Olympia he called down an eagle and{' '}
              <Link href={`/book/${PORPH}?page=18`}>
                &ldquo;after stroking it, let it go again.&rdquo;
              </Link>
            </p>
            <p>
              He also told fishermen exactly how many fish were in their net, on condition that they let them all
              go if he was right; they counted, and he was. They are the same story each time: an animal treated as
              a person.
            </p>
          </Oddity>

          <Oddity title="The room under the house">
            <p>
              Hermippus, a biographer fond of scandal, told a story of fraud. Pythagoras{' '}
              <Link href={`/book/${DL}?page=305`}>
                &ldquo;built a small underground dwelling, and instructed his mother to write what was happening on a
                tablet&rdquo;
              </Link>
              , and came up after a long time,{' '}
              <Link href={`/book/${DL}?page=306`}>
                &ldquo;thin and emaciated. Having entered the assembly, they say he arrived as if from the
                underworld&rdquo;
              </Link>
              , and told them all that had happened. They wept, and believed him divine.
            </p>
            <p>
              Herodotus, centuries earlier, tells the same story of Zalmoxis, a Thracian who he heard had been
              Pythagoras&rsquo; slave in Samos: Zalmoxis{' '}
              <Link href={`/book/${HERODOTUS}?page=350`}>
                &ldquo;was constructing an underground dwelling&rdquo;
              </Link>
              , lived in it for three years while the Thracians mourned him, and in the fourth year came back to
              them.
            </p>
          </Oddity>

          <Oddity title="Writing on the moon">
            <p>
              The Renaissance added a trick of its own. Agrippa, in his attack on the sciences, says that Pythagoras
              would write{' '}
              <Link href={`/book/${AGRIPPA}?page=101`}>
                &ldquo;whatever he pleased in blood on a mirror, which, held toward the disk of the moon when full, he
                showed those standing behind him the things carved onto the disk of the moon.&rdquo;
              </Link>{' '}
              John Wilkins, in his book on secret writing of 1641, considered it as a way of sending signals over a
              distance:{' '}
              <Link href={`/book/${WILKINS}?page=167`}>
                &ldquo;the letters would appeare thorough it, as if they were writ in the circumference of her
                body.&rdquo;
              </Link>
            </p>
          </Oddity>
        </div>

        <div className="grid gap-6 md:grid-cols-2 my-8">
          <PageFigure
            src={IMG(BOISSARD_ID, 314)}
            alt="Engraving of a bearded philosopher in a long robe holding a branch, with a bear sitting at his feet, inside an ornamental frame headed Pythagoras"
            href={`/book/${BOISSARD}?page=314`}
            source={<>Jean-Jacques Boissard, <em>De divinatione</em> (Oppenheim, 1615)</>}
          >
            Pythagoras with the bear of Daunia at his feet, in a seventeenth-century book of diviners and magicians.
          </PageFigure>
          <PageFigure
            src={IMG(AELIAN_ID, 44)}
            alt="A printed page of Greek, with a copyright notice from the digitising service at the foot"
            href={`/book/${AELIAN}?page=44`}
            source={<>Aelian, <em>Various History</em> II.26 (1546)</>}
            credit="Image from ProQuest Early European Books, as shown on the page"
          >
            Aelian&rsquo;s page with the oldest versions of the golden thigh, the two places at once and the
            speaking river, all credited to Aristotle.
          </PageFigure>
        </div>

        <Diels refs={[['4 A 7', 50, 'DK 14 A 7'], ['4 A 2', 48, 'DK 14 A 2']]} />

        {/* ───────────────────────── Close ───────────────────────── */}

        <Section>What the Pythagoreans knew</Section>

        <P>
          The sources come from a thousand years and disagree on many details, but some things recur in nearly all
          of them. This is our summary of those, for anyone who wants to live this way:
        </P>

        <ol className="list-decimal pl-6 space-y-3 text-secondary leading-relaxed mb-8">
          <li>
            <strong>A way of life is learnt by listening first.</strong> Every version begins with a silence, long
            or short, in which the newcomer hears and does not argue.
          </li>
          <li>
            <strong>Character shows in small things.</strong> The test was laughter, gait, family and friends,
            before any doctrine.
          </li>
          <li>
            <strong>The day has two hinges.</strong> The first hour and the last are kept apart: a walk alone in the
            morning, a review and a song at night.
          </li>
          <li>
            <strong>Go over the day in order.</strong> The review is done in sequence, from the first thing to the
            last, and ends with what went well as well as what did not.
          </li>
          <li>
            <strong>Eat simply.</strong> Bread, honey, vegetables and water; meat and wine little or never, and
            beans not at all, for reasons nobody agreed on.
          </li>
          <li>
            <strong>Music is used, not only heard.</strong> A tune for sleep, another for waking, and one for anger.
          </li>
          <li>
            <strong>Small rules are kept daily.</strong> Some are kept exactly, some are read for what they might
            mean, and both ways are part of the tradition.
          </li>
          <li>
            <strong>Friends share, and do not lie to each other.</strong> Quarrels end before sunset, and a stranger
            on the same road is treated as a friend.
          </li>
        </ol>

        <div className="max-w-xs mx-auto">
          <PageFigure
            src={IMG(STANLEY_ID, 18)}
            alt="Engraving of a robed and bearded man standing in a landscape, one hand raised as if speaking, with the name Pythagoras below"
            href={`/book/${STANLEY}?page=18`}
            source={<>Thomas Stanley, <em>The History of Philosophy</em> III (London, 1660)</>}
          >
            Pythagoras at the head of his volume in Thomas Stanley&rsquo;s <em>History of Philosophy</em>, the
            first in English, which gathers the ancient lives.
          </PageFigure>
        </div>

        <P>
          The longer story of how Pythagoras was told and retold, with every telling the library holds on a map
          and a family tree, is <Link href="/articles/pythagoras-in-the-library">Pythagoras in the Library</Link>.
          Philolaus, the first Pythagorean whose words survive, has his own:{' '}
          <Link href="/articles/philolaus-in-the-library">Philolaus in the Library</Link>.
        </P>

        <Section>A note on the sources</Section>

        <P>
          Every book quoted is in Source Library in the language it was written in, and each link opens the page
          beside its scan. The English is Source Library&rsquo;s own translation of that page, made with AI and
          quoted as it stands, except that its dashes are given here as commas, and words in square brackets are
          the translator&rsquo;s. John Wilkins wrote in English and is quoted in his own spelling. For each practice we quote the oldest copy the library holds of the oldest
          writer to describe it. For Iamblichus that is the Greek edition of Kiessling (1815) for most of the
          <em> Life</em> and of Nauck (1884) for its last chapters, because the earlier printings in the library
          have no translation yet. For Diogenes Laertius it is a Greek manuscript of about 1300, with the Latin
          printing of 1472 where the manuscript&rsquo;s text is damaged. The section numbers are the standard ones.
          Diels labels refer to the third edition of <em>Die Fragmente der Vorsokratiker</em> (1912), which the
          library holds, with the later Diels-Kranz number in brackets. Paintings from museums carry the
          museum&rsquo;s credit and licence.
        </P>
      </article>
    </ContentPageLayout>
  );
}
