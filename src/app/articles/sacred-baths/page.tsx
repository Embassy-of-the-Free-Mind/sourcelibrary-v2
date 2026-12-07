import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import { withArticleMeta } from '@/lib/article-metadata';
import PageFigure from '@/components/articles/PageFigure';
import SourceQuote from '@/components/articles/SourceQuote';
import PageEditMode from '@/components/PageEditMode';
import { posts } from '../posts';

// "Sacred Baths": how the sacred baths of the past were laid out and used, read for
// whoever builds the next one. Every quotation is from a page in Source Library and was
// checked against that page; the practices behind it are in the bath sourcebook.

const LEAD_IMAGE = '/articles/sacred-baths/tudela-temazcal.jpg';
const LEAD_ALT =
  'Painting from the Codex Tudela (Mexico, mid-sixteenth century): a temazcal, a domed sweat house with a face above its door and flames at the stoke-hole, a man feeding the fire, and three seated figures below';

export const metadata: Metadata = withArticleMeta('sacred-baths', {
  title: 'Sacred Baths - Articles - Source Library',
  description:
    'How the sacred baths of the past were built and used, from the door to the rest afterwards, and the strangest things people did in them: a sourcebook for whoever builds the next one.',
  openGraph: {
    title: 'Sacred Baths',
    description:
      'Sweat houses, hammams, holy pools, waterfall baths and the white terraces of Rotomahana, in the words of the people who built and used them: what they did at each step, and what it meant.',
    images: [{ url: LEAD_IMAGE, alt: LEAD_ALT }],
  },
  twitter: {
    card: 'summary_large_image',
    images: [{ url: LEAD_IMAGE, alt: LEAD_ALT }],
  },
  alternates: {
    canonical: '/articles/sacred-baths',
  },
});

function Section({ children }: { children: React.ReactNode }) {
  return <h2 className="text-2xl md:text-3xl text-primary mt-16 mb-6">{children}</h2>;
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-secondary leading-relaxed mb-6">{children}</p>;
}

/** What one part of the essay suggests to someone building a bath now. Ours, and marked as ours. */
function ForTheNextBath({ children }: { children: React.ReactNode }) {
  return (
    <aside className="my-10 border-l-4 border-stone-400 bg-stone-100 px-5 py-4">
      <p className="text-xs uppercase tracking-wide text-stone-500 mb-2">For the next bath</p>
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
  const epub = posts.find((p) => p.slug === 'sacred-baths')?.epub;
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
          <a href="https://images.sourcelibrary.org/article-epubs/share/sacred-baths.html" className="underline underline-offset-2">the book&rsquo;s page</a>
        </p>
      )}
      <p className="mb-1">
        <strong className="text-primary">Read with it:</strong>{' '}
        <Link href="/articles/what-the-bath-does" className="underline underline-offset-2">What the Bath Does</Link>, the
        same sources in five parts by theme ·{' '}
        <Link href="/explore/histories/bath" className="underline underline-offset-2">The bath: a conceptual history</Link>,
        the claims behind this essay on a map and a timeline ·{' '}
        <Link href="/collection/bathing" className="underline underline-offset-2">Baths and Healing Waters</Link>, the
        collection of 131 books
      </p>
      <p>
        <strong className="text-primary">Related articles:</strong>{' '}
        <Link href="/articles/maya-ritual-in-the-colonial-dictionaries" className="underline underline-offset-2">Maya Religion in the Colonial Sources</Link>{' '}
        (the sweat bath after childbirth) ·{' '}
        <Link href="/articles/techniques-of-the-body" className="underline underline-offset-2">Techniques of the Body</Link>{' '}
        (postures, breathing and exercise from the books that prescribe them)
      </p>
    </aside>
  );
}

const IMG = (id: string, page: number) =>
  `https://images.sourcelibrary.org/pages/${id}/${String(page).padStart(4, '0')}.jpg`;

// Opening
const VITR_ARCH = 'vitruvius-on-architecture-third-copy-vitruvius';
const VITR_ARCH_ID = '69b52c9f3dd6d94230281710';
const CESARIANO = 'di-lucio-vitruvio-pollione-de-architectura-libri-dece-1521-cesariano';
const VITRUVIUS = 'm-vitruvii-pollionis-de-architectura-libri-decem-vitruvius';
const VITRUVIUS_ID = '69af45f461b03be5fb7af39e';
const ANTHOLOGY = 'anthologia-diaphoron-epigrammaton-archaiois-suntetheimenon-s';
const ANTHOLOGY_ID = '6a0859db49638a50931c872c';
// The door
const LEIHAN = 'vol-412-2';
const ABOAB = 'seder-berakot-orden-de-bendiciones-y-las-ocaziones-en-que-aboab';
const ABOAB_ID = '69b525ac29577f283b57a775';
const LANE = 'an-account-of-the-manners-and-customs-of-the-modern-lane';
const LANE_ID = '69907936b621b177c1af59d3';
const RGYUD = 'rtsa-rgyud-gsang-ba-snying-po-zhes-bya-ba-ma-la-ya-i-dka-collection';
const RGYUD_61 = 'https://images.sourcelibrary.org/pages/69e78a5b4a6785cfd60d3304/lf6af9036ca8876d52a9c092fc.jpg';
const CHARAKA = 'caraka-samhita-charaka';
const CHARAKA_ID = '69e80670fdad300064d9ef9d';
const NIGHT_CHANT = 'the-night-chant-a-navaho-ceremony-matthews';
// Someone in the water
const ATAMI = 'atami-onsen-zuko';
const ATAMI_ID = '6a1ed94509c2a0509ef9ebb6';
const ARIMA = 'arimayama-onsen-shokan-1685';
const DE_CER = 'de-cerimoniis-aulae-byzantinae-libri-duo-porphyrogenitus';
const DE_CER_ID = '69aebfe651d30e6c1f6c8eaf';
const JASTROW = 'the-religion-of-babylonia-and-assyria';
// The made heat
const FC1 = 'florentine-codex-vol-1-books-1-5';
const FC2 = 'florentine-codex-vol-2-books-6-9';
const FC2_ID = '69dfebaa090ad7d5c33b1211';
const TUDELA = 'tudela-codex-anonymous-nahua-tlacuilo';
const VINAYA = 'the-vinaya-pitaka-vol-iii-suttavibhanga-oldenberg';
const SAGARD = 'le-grand-voyage-du-pays-des-hurons';
const SAGARD_ID = '6adf00f6bf12d2ef205600f9';
const OLEARIUS = 'vermehrte-newe-beschreibung-der-muscowitischen-und-persischen-reyse-ad';
const OLAUS = 'historia-de-gentibus-septentrionalibus-magnus';
const KALEVALA = 'kalewala-taikka-wanhoja-karjalan-runoja-part-2-lonnrot';
const KALEVALA_ID = '69e748ff85f786e884a4d031';
// Room after room
const LEO = 'de-totius-africae-descriptione-africanus';
const LEO_ID = '69b30404983e01f74b987740';
const PALLADIO = 'palladio-quattro-libri-1616-venice-palladio';
const NANAYU = 'nanayu-no-shiori-1811-part-1';
const TAYLOR = 'te-ika-a-maui-or-new-zealand-and-its-inhabitants-2nd-ed-richard-taylor';
const TAYLOR_ID = '6ad16e91bb536f40f3636ed0';
// Silence and company
const BAIZHANG = 'harvard-26035123';
const BAIZHANG_91 = 'https://images.sourcelibrary.org/pages/6a3c6befc4e8626320db3909/0091-marked.jpg';
const ZHIXU = 'essential-record-of-the-ten-precepts-and-decorum-for';
const POGGIO = 'poggii-florentini-opera-bracciolini';
const POGGIO_ID = '69aeade197d553c75e9d9421';
const MONTAIGNE = 'les-essais-de-michel-seigneur-de-montaigne-montaigne';
const HUJWIRI = 'kashf-al-mahjub-persian-critical-edition-zhukovsky';
const HUJWIRI_ID = '69935b208e28d8f4c5d3c445';
// Going down, coming up
const NPNF = 'nicene-and-post-nicene-fathers-series-1-vol-7-augustine-ed';
const NPNF_ID = '69ad70abb543a6cdd23d0d0d';
const GOSPELS = 'bodleian-library-ms-auct-t-inf-1-10-anonymous';
const MANDA = 'mandaische-liturgien-ed';
const MANDA_ID = '69b6335f77eb44185357387b';
const OERTEL = 'theologia-aethiopum-ex-liturgiis-fidei-confessionibus-oertel';
const HALLENBERG = 'the-secret-doctrine-of-the-ancient-orientals-and-jews-hallenberg';
const SKEAT = 'malay-magic-being-an-introduction-to-the-folklore-and-skeat';
const SKEAT_ID = '6990799fdb8b55d19ec668cf';
const PAUSANIAS = 'accurata-graeciae-descriptio-greek-latin-pausanias';
const KOJIKI = 'kojiki-vol-1';
const KOJIKI_ID = '69dfebad090ad7d5c33b1903';
// Where visions come
const KANJUR = 'neyphug-kanjur-mdo-sde-kha-monastery';
const KANJUR_ID = '69e7ab9a5f1a22ab19a9ab63';
const DORE = 'recherches-sur-les-superstitions-en-chine-vol-15-dore';
const BAROCCI = 'bodleian-library-ms-barocci-74-magister';
const BAROCCI_ID = '69938a93e07f979c72ac681b';
const EUNAPIUS = 'lives-of-the-sophists-philostratus-and-eunapius-eunapius';
const MOUNTAIN_CHANT = 'the-mountain-chant-a-navajo-ceremony-matthews';
const MOUNTAIN_CHANT_ID = '699249a2a2d53df4853bdc70';
const MOONEY = 'the-ghost-dance-religion-and-the-sioux-outbreak-of-1890-mooney';
const SMITH = 'ancient-tales-and-folklore-of-japan-smith';
const HEIKE = 'heike-monogatari-vol-2';
const SCHEUNEMANN = 'hydromantia-paracelsica-hoc-est-discursus-philosophicus-de-scheunemann';
const DESCARTES = 'discourse-on-the-method-and-metaphysical-meditations-descartes';
// Stranger uses
const ROGERS = 'cuneiform-parallels-to-the-old-testament';
const THUREAU = 'rituels-accadiens-thureau-dangin';
const LANGDON = 'babylonian-liturgies-sumerian-texts-from-the-early-period-langdon';
const SHISHI = 'shishi-yuanliu-illustrated-life-of-the-buddha';
const SHISHI_ID = '6992f3d4dc69844b023ff228';
const WENSHI = 'sixi-canon-1608-wenshi-xiyu-zhongseng-jing';
const AUGUSTINE = 'confessions-hippo';
const TACITUS = 'opera-lipsius-edition-tacitus';
const CHOYA = 'choya-chibyo-29-kwon';
const PLUTARCH = 'plutarchi-vitae-parallelae-plutarch';
const RUMI = 'the-mathnawi-of-rumi-vol-3-4-nicholson-nicholson';
const RAINSFORD = 'a-mytho-hermetic-dictionary-1798-rainsford';
const MAIER_CABINET = 'chemical-cabinet-maier';

export default function SacredBathsPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader feature headerVariant="dark"
          title="Sacred Baths"
          subtitle="How the sacred baths of the past were built and used, from the door to the long rest afterwards, and the strangest things people did in them: a sourcebook for whoever builds the next one"
          image={LEAD_IMAGE}
          imageAlt={LEAD_ALT}
        >
          <p className="text-stone-400 text-sm mt-4">12 November 2026, rewritten 17 November &middot; 22 min read</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <PageEditMode />
      <article className="prose-content max-w-none">
        <TopLinks />

        <p className="text-xl text-secondary leading-relaxed mb-8">
          The most famous idea ever to arrive in a bath arrived in a tub that overflowed. King Hiero of Syracuse
          suspected his goldsmith of keeping back some of the gold for a crown, and asked Archimedes to find out
          without damaging it. Archimedes was turning the problem over when, in the words of the oldest account:
        </p>

        <SourceQuote
          book={VITR_ARCH}
          page={282}
          src={IMG(VITR_ARCH_ID, 282)}
          source={<>Vitruvius, <em>De architectura</em> IX, preface, in a fifteenth-century manuscript; English translation by Source Library</>}
          original="casu uenit in balneum ibiqz cum in solium descenderet animaduertit quantu corporis sui in eo insideret tantum aquę extra solium effluere."
          pageAlt="A page of a fifteenth-century manuscript of Vitruvius in a humanist hand"
        >
          he happened to go to a bath, and there, as he was descending into the tub, he observed that just as much
          of his body sat in it, so much water flowed out of the tub.
        </SourceQuote>

        <P>
          He{' '}
          <Link href={`/book/${VITR_ARCH}?page=282`}>
            &ldquo;leaped from the tub and, going home naked, signified with a loud voice that he had found what he
            was seeking.&rdquo;
          </Link>{' '}
          Vitruvius adds that he shouted it in Greek: <em>heureka</em>.
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="/articles/what-the-bath-does-where-insight-comes/archimedes-tub.jpg"
            alt="Woodcut of a man sitting in a large wooden tub in a vaulted room, with vessels and balls on the floor labelled with letters, under a heading about Archimedes' discovery."
            href={`/book/${CESARIANO}?page=310`}
            source={<><em>Di Lucio Vitruvio Pollione De architectura</em> (Como, 1521)</>}
          >
            Archimedes in his tub, with the vessels of his test, in the first Italian Vitruvius.
          </PageFigure>
        </div>

        <P>
          The man who tells the story was an architect, and the same ten books are the oldest surviving manual for
          building a bath. In the fifth book Vitruvius puts the men&rsquo;s and women&rsquo;s hot rooms side by
          side so that{' '}
          <Link href={`/book/${VITRUVIUS}?page=206`}>
            &ldquo;the use of the water vessels and furnaces is common for both&rdquo;
          </Link>
          , and he gives the round sweating room a device for its heat:
        </P>

        <SourceQuote
          book={VITRUVIUS}
          page={208}
          src={IMG(VITRUVIUS_ID, 208)}
          source={<>Vitruvius, <em>De architectura</em> V.10; English translation by Source Library</>}
          original="mediumque lumen in hemisphaerio relinquatur, ex eoque clypeum aeneum catenis pendeat, per cuius reductiones & demissiones perficietur sudationis temperatura"
          pageAlt="A printed page of Vitruvius in Latin, from the chapter on baths"
        >
          A central opening should be left in the hemisphere, from which a bronze shield hangs by chains; by
          raising or lowering this, the temperature of the sweating chamber can be adjusted.
        </SourceQuote>

        <P>
          Someone had to raise and lower that disc, so even the oldest plan has a keeper of the heat. Greek poets
          went further. A set of epigrams on a bath, in an Aldine
          anthology of 1550, says that Homer called it{' '}
          <Link href={`/book/${ANTHOLOGY}?page=425`}>
            &ldquo;griefless, free from bile, and a forgetter of all evils&rdquo;
          </Link>
          , and gives the order of admission:
        </P>

        <SourceQuote
          book={ANTHOLOGY}
          page={425}
          src={IMG(ANTHOLOGY_ID, 425)}
          source={<>Epigram on a bath, in the <em>Anthology of Various Epigrams</em> (Venice, Aldus, 1550); English translation by Source Library</>}
          original="Ἀθάνατοι λούονται, ἀνοιγομένου βαλανείου· πέμπτῃ δ᾽, ἡμίθεοι· μετέπειτα δὲ, ἤματα πάντα."
          romanized="Athanatoi louontai, anoigomenou balaneiou; pemptēi d’, hēmitheoi; metepeita de, ēmata panta."
          pageAlt="A page of Greek epigrams in the Aldine anthology of 1550"
        >
          The immortals bathe when the bathhouse is opening; on the fifth day, the demigods; and after that, every
          day.
        </SourceQuote>

        <P>
          This essay walks through a sacred bath in the order a bather meets it: the door, the presence in the
          water, the heat, the sequence of rooms, the choice between silence and company, the going under and
          coming up, and the visions that came afterwards. Then it opens a cabinet of stranger uses. Every voice
          is from a book in Source Library, quoted from its page, and the practices behind it are drawn from more
          than two hundred rites gathered in the library&rsquo;s bath sourcebook. At the end of each part is a
          short note, ours and marked as ours, on what it suggests to someone building a bath now. The five-part
          companion piece, <Link href="/articles/what-the-bath-does">What the Bath Does</Link>, follows the same
          sources by theme.
        </P>

        {/* ───────────────────────── 1. The door ───────────────────────── */}

        <Section>The door</Section>

        <P>
          Almost no one in these books simply walks into hot water. The Chinese <em>Record of the Three Qin</em>{' '}
          says that the hot spring at Mount Li was brought forth by a goddess the First Emperor had offended, and
          that afterwards{' '}
          <Link href={`/book/${LEIHAN}?page=103`}>
            <span lang="zh">以三牲祭乃得入</span>
          </Link>{' '}
          (<em>yǐ sān shēng jì nǎi dé rù</em>): only after sacrificing the three victims, an ox, a sheep and a pig, could one enter. Two thousand years
          later and nearly five thousand miles west, a Jewish prayer book printed in Amsterdam in 1687 gives the words a
          bather says before undressing in the bathhouse:
        </P>

        <SourceQuote
          book={ABOAB}
          page={509}
          src={IMG(ABOAB_ID, 509)}
          source={<>Isaac Aboab, <em>Seder berakhot</em> (Amsterdam, 1687), the prayer on entering the bathhouse; English translation by Source Library</>}
          original="הנכנס לבית המרחץ אומר קודם שיפשיט את בגדיו :"
          romanized="ha-nikhnas le-veit ha-merḥaṣ omer qodem she-yafshiṭ et begadav"
          pageAlt="A page of the 1687 Amsterdam prayer book in Hebrew square type"
        >
          And save me from the burning of fire, from the sinking of waters, and from falling stones.
        </SourceQuote>

        <P>
          On the way out there is a second blessing:{' '}
          <Link href={`/book/${ABOAB}?page=509`}>
            &ldquo;I give thanks before You, O Lord my God, that You have saved me from the fire&rdquo;
          </Link>
          . The heated bath was a real danger, a building with a furnace under its floor, and the prayer treats it
          as one. In Cairo the danger was spirits. Edward Lane, who lived there in the 1830s, says the bath{' '}
          <Link href={`/book/${LANE}?page=376`}>
            &ldquo;is believed to be a favourite resort of ginn (or genii), and therefore when a person is about to
            enter it, he should offer up an ejaculatory prayer for protection against evil spirits, and should put
            his left foot first over the threshold.&rdquo;
          </Link>
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af785944074f9777b9e8133.jpg"
            alt="Lithograph of the tall carved and arched doorway of a bath-house in Cairo, with figures and a donkey in the street in front"
            href="/artwork/the-doorway-to-the-turkish-bath-el-telet-cairo-lithograph-by-la-asseli"
            source={<>Émile Prisse d&rsquo;Avennes, lithograph by Léon Asselineau</>}
            credit={<>Wellcome Collection · Public Domain Mark</>}
          >
            The doorway of a bath in Cairo. The threshold the bather crosses left foot first.
          </PageFigure>
        </div>

        <P>
          A Tibetan commentary on the medical tantras, which tells the healer how to choose a hot spring for a
          patient, makes the threshold an offering:
        </P>

        <SourceQuote
          book={RGYUD}
          page={61}
          src={RGYUD_61}
          source={<>A commentary on the <em>rGyud bzhi</em>, the Tibetan medical tantras, chapter on hot springs; English translation by Source Library</>}
          original="འཇུག་དུས་ཆུ་བདག་མེ་ལྷ་དང་། །སྙུག་ མར་གནས་པའི་གཞི་བདག་ལ། །རང་རང་ལུགས་ལྟར་གཏོར་མ་འབུལ།"
          romanized="’jug dus chu bdag me lha dang / snyug mar gnas pa’i gzhi bdag la / rang rang lugs ltar gtor ma ’bul (Wylie)"
          pageAlt="A long Tibetan manuscript leaf in black ink"
        >
          at the time of entry, offer torma to the Water-Lord, the Fire-God, and the local spirits of the place
          according to their respective traditions. Furthermore, give appropriate offerings to the spirits behind
          the disease. Perform the declaration of truth.
        </SourceQuote>

        <P>
          The classical Indian physician Charaka, describing the sweat house, has the physician send the patient in with a greeting:{' '}
          <Link href={`/book/${CHARAKA}?page=169`}>&ldquo;Enter with peace for your health.&rdquo;</Link> In the
          Navajo Night Chant the threshold is a whole procession:{' '}
          <Link href={`/book/${NIGHT_CHANT}?page=96`}>
            &ldquo;The shaman sprinkles pollen on the ground in the direction they are to take. The patient leads,
            the chanter immediately follows him, and the assistant singers and relatives of the patient come
            after.&rdquo;
          </Link>{' '}
          Inside, the patient{' '}
          <Link href={`/book/${NIGHT_CHANT}?page=97`}>
            &ldquo;sits on spruce twigs which have been spread on the ground before he enters.&rdquo;
          </Link>{' '}
          In the Nahua sweat house the door itself is the rite: it is so low that the bather goes in on hands and
          knees.
        </P>

        <ForTheNextBath>
          Nearly every bath here asks the bather to do something before going in: a sacrifice at Mount Li, a
          prayer before undressing in Amsterdam, cakes for the water spirits in Tibet, pollen on the path to the
          Navajo sweat house. Some ask for something on the way out as well, like Aboab&rsquo;s thanks for being
          kept from the fire. A bath built now could leave room at the entrance for a pause before undressing,
          and again on leaving.
        </ForTheNextBath>

        {/* ───────────────────────── 2. Someone in the water ───────────────────────── */}

        <Section>Someone in the water</Section>

        <P>
          In Japan a hot spring had a god. An illustrated guide to Atami, painted in the last decades of the Edo
          period, closes its rules on diet during the cure with an instruction about attitude:
        </P>

        <SourceQuote
          book={ATAMI}
          page={13}
          src={IMG(ATAMI_ID, 13)}
          source={<>Shirai Tsūki, <em>Atami onsen zukō</em> (Edo period, manuscript), rules for the cure; English by this article</>}
          original="温泉を神のことく君のごとく心得養生怠る 事なくして浴する時は甚効験甚た篤し"
          romanized="onsen o kami no gotoku kimi no gotoku kokoroe, yōjō okotaru koto naku shite yokusuru toki wa hanahada kōken hanahada atsushi"
          pageAlt="A handwritten page of the Atami hot spring guide in Japanese"
        >
          If you regard the hot spring as a god and as a lord, and bathe without neglecting your regimen, its
          effect is very great.
        </SourceQuote>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/6a1ed94509c2a0509ef9ebb6/17.jpg"
            alt="Painting of a small Shinto shrine and a Benzaiten shrine among pine trees, with a torii gate, in the Atami guide"
            href={`/book/${ATAMI}?page=17`}
            source={<><em>Atami onsen zukō</em></>}
          >
            The shrine before the hot water, Yuzen jinja, with a shrine of Benzaiten among the pines. The spring
            has its own god, and the guide paints the god&rsquo;s house.
          </PageFigure>
          <PageFigure
            src="/articles/what-the-bath-does-water-is-someone/clitumnus-piranesi.jpg"
            alt="Etching of a small classical temple with a columned front, overgrown with plants, standing on arched substructures among ruins."
            credit={<>The Metropolitan Museum of Art · CC0 · via <a href="https://commons.wikimedia.org/wiki/File:Plate_26-_Temple_of_Clitumnus_between_Foligno_and_Spoleto_._._._(Tempio_di_Clitumno_tra_Fuligno_e_Spoletti_._._.)_MET_DP827958.jpg">Wikimedia Commons</a></>}
          >
            Piranesi&rsquo;s temple of Clitumnus, about 1748. Pliny says a bridge across the stream marked where
            the god&rsquo;s water ended and bathing began.
          </PageFigure>
        </div>

        <P>
          The guide printed at Arima in 1685 calls its water{' '}
          <Link href={`/book/${ARIMA}?page=28`}>
            &ldquo;a sacred miraculous spring, an altered spring blessed by the Buddhas and gods&rdquo;
          </Link>
          , and the town told its founding under Yakushi, the Medicine Buddha. At Clitumnus in Umbria, as Pliny
          describes it in a letter (<Link href="/articles/what-the-bath-does">What the Bath Does</Link> tells the
          whole visit), the spring rises clear under a temple and a bridge divides the sacred water from the
          water anyone may swim in. Byzantine emperors made the presence visible. At the holy pool of
          Blachernai in Constantinople, the <em>Book of Ceremonies</em> has them undress, put on cloths of gold
          linen, and enter the water, where:
        </P>

        <SourceQuote
          book={DE_CER}
          page={674}
          src={IMG(DE_CER_ID, 674)}
          source={<>Constantine VII Porphyrogennetos, <em>De cerimoniis</em> (tenth century), the emperors at the holy bath of Blachernai; English translation by Source Library</>}
          original="ἥτις ἐκ τῶν τῆς αὐτῆς ἁγίων χειρῶν προχεῖ τὸ ἁγίασμα."
          romanized="hētis ek tōn tēs autēs hagiōn cheirōn prochei to hagiasma."
          pageAlt="A page of the Bonn edition of the Book of Ceremonies, Greek with Latin facing"
        >
          they light candles before the marble image of the Theotokos, which pours out holy water from its own holy
          hands. After lighting the candles, the praipositos takes the holy stakten from the balniarites and gives
          it to the lords. The lords sign themselves with their own hands and then bathe.
        </SourceQuote>

        <P>
          The temples of Babylon kept the presence in a basin. The historian Morris Jastrow describes a great stone
          tank called <em>apsu</em>, after the god Ea&rsquo;s freshwater deep:{' '}
          <Link href={`/book/${JASTROW}?page=673`}>
            &ldquo;The shape of the &lsquo;sea&rsquo; was oblong or round. It was cut of large blocks of stone and
            was elaborately decorated.&rdquo;
          </Link>{' '}
          One of them{' '}
          <Link href={`/book/${JASTROW}?page=673`}>
            &ldquo;has a frieze of female figures on it, holding in their outstretched hands flagons from which they
            pour water.&rdquo;
          </Link>
        </P>

        <ForTheNextBath>
          In these sources the spring usually has an owner, and the owner has a house near the water: the shrine
          above the spring at Atami, the temple at Clitumnus, the image of the Mother of God in the pool at
          Blachernai. At Clitumnus people bathed below the bridge, not at the source. A modern bath could keep its
          source visible and untouched, and feed the pools from it.
        </ForTheNextBath>

        {/* ───────────────────────── 3. The made heat ───────────────────────── */}

        <Section>The made heat</Section>

        <P>
          Where there was no hot spring, people built a small hot dark room, and often it was round.
          In Mexico it was the <em>temazcalli</em>, a low dome of brick or stone with a firebox against its wall,
          and it was a person. In the Spanish column of the Florentine Codex, which the friar Bernardino de
          Sahagún compiled with Nahua scholars in the 1570s, the midwife says:
        </P>

        <SourceQuote
          book={FC2}
          page={282}
          printedPage="fo. 128"
          src={IMG(FC2_ID, 282)}
          source={<>Bernardino de Sahagún and Nahua scholars, <em>Florentine Codex</em>, Book 6, ch. 27 (1577), Spanish column; English translation by Source Library</>}
          original="calientese el baño, que es la casa florida, de nuestro señor entre en el mj hija, entre en nuestra madre la que se llama ioalticitl"
          pageAlt="Folio 128 of the Florentine Codex, Book 6: two columns of handwriting, Spanish on the left and Nahuatl on the right"
        >
          let the bath be heated, which is the flowery house of Our Lord; let my daughter enter it, let her enter
          into our mother, the one called Yoalticitl.
        </SourceQuote>

        <P>
          The heat had a keeper (the midwife decided how hot it was, and for a pregnant woman it was never very
          hot) and a guardian goddess, and the newborn met it too. Guests greeting a new mother tell her to go
          gently{' '}
          <Link href={`/book/${FC1}?page=628`}>
            &ldquo;when they place you in the <em>temazcaltzinco</em>&rdquo;
          </Link>
          , the little sweat house.
        </P>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="https://images.sourcelibrary.org/gallery/69dfeba8090ad7d5c33b0f36/69dfeba8090ad7d5c33b11aa-0.jpg"
            alt="Two painted panels from the Florentine Codex: above, two kneeling women stand a newborn child in a basin of water; below, an old man speaks to a seated woman holding the child"
            href={`/book/${FC1}?page=628`}
            source={<>Sahagún, <em>Florentine Codex</em>, Book 4 (1577)</>}
          >
            Two women stand a newborn in a basin of water, and an elder speaks over the child.
          </PageFigure>
          <PageFigure
            src="https://images.sourcelibrary.org/gallery/6acc3bbcc1411f8cc6290a86/6acc3bbdc1411f8cc6290af5-0.jpg"
            alt="Leaf of the Codex Tudela: a painted temazcal with a face over the door, a man stoking the fire, and seated figures"
            href={`/book/${TUDELA}?page=111`}
            source={<>Codex Tudela (Mexico, mid-sixteenth century)</>}
          >
            A Nahua painter&rsquo;s temazcal, with a face painted above the door.
          </PageFigure>
        </div>

        <P>
          Charaka gives the plan of the Indian sweat house, the <em>jentāka</em>, as exactly as an architect:
        </P>

        <SourceQuote
          book={CHARAKA}
          page={169}
          src={IMG(CHARAKA_ID, 169)}
          source={<>Charaka, <em>Charaka Saṃhitā</em>, Sūtrasthāna 14, on sweating; English translation by Source Library</>}
          original="उत्सेधविस्तारतः परमरत्नीः षोडश समन्तात् सुवृत्तं मृत्कर्मसम्पन्नमनेकवातायनम्"
          romanized="utsedhavistārataḥ paramaratnīḥ ṣoḍaśa samantāt suvṛttaṃ mṛtkarmasampannam anekavātāyanam"
          pageAlt="A page of the Charaka Saṃhitā printed in Devanagari"
        >
          It should face east or north, be sixteen cubits in dimension, circular, well-plastered, and with many
          windows.
        </SourceQuote>

        <P>
          It is built by water, and{' '}
          <Link href={`/book/${CHARAKA}?page=169`}>
            &ldquo;In the center of this house, a clay furnace, shaped like a bell with many small holes, should be
            built to hold charcoal.&rdquo;
          </Link>{' '}
          A bench runs round the wall, and Charaka tells the patient not to leave it while he sweats, even if he
          feels faint, because{' '}
          <Link href={`/book/${CHARAKA}?page=169`}>
            &ldquo;If one attempts to leave and falls from the bench, not finding the door, one might lose their
            life.&rdquo;
          </Link>
          {' '}The Buddhist monks&rsquo; rule, the Pali <em>Vinaya</em>, builds the same room one complaint at a time.{' '}
          <Link href={`/book/${VINAYA}?page=111`}>
            &ldquo;I allow you, O Bhikkhus, to make the fire-place at one side of a small bath-room, and in the
            middle of a large one.&rdquo;
          </Link>{' '}
          The fire scorched their faces, so they were allowed clay to spread over them. A thatched roof would not
          make them sweat, so it was plastered. Then come stools, a drain,{' '}
          <Link href={`/book/${VINAYA}?page=113`}>
            &ldquo;an antechamber&rdquo;
          </Link>
          , and a cell for cooling down after the steam.
        </P>

        <P>
          In the Great Lakes, the Récollet friar Gabriel Sagard watched the Wendat build a sweat lodge inside a
          cabin in 1623. A man who wants to sweat calls his friends,{' '}
          <Link href={`/book/${SAGARD}?page=295`}>
            &ldquo;for he could not easily do it alone&rdquo;
          </Link>
          ; they heap red-hot stones, set{' '}
          <Link href={`/book/${SAGARD}?page=296`}>
            &ldquo;stakes driven into the ground to the height of the waist or more, bent over at the top in the
            manner of a round table&rdquo;
          </Link>
          , cover it all with bark and skins, and get in:
        </P>

        <SourceQuote
          book={SAGARD}
          page={296}
          src={IMG(SAGARD_ID, 296)}
          source={<>Gabriel Sagard, <em>Le grand voyage du pays des Hurons</em> (Paris, 1632); English translation by Source Library</>}
          original="l'vn d'eux chante, & les autres diſent & repetent continuellement auec force & vehemence (comme en leurs dances,) Het, het, het"
          pageAlt="A page of Sagard's Grand voyage in French"
        >
          To warm themselves even more and induce themselves to sweat, one of them sings, and the others
          continually utter and repeat with force and vehemence, as in their dances, &ldquo;Het, het, het!&rdquo;
        </SourceQuote>

        <P>
          Sometimes{' '}
          <Link href={`/book/${SAGARD}?page=297`}>
            &ldquo;they burn tobacco there as a sacrifice and offering&rdquo;
          </Link>
          ; afterwards{' '}
          <Link href={`/book/${SAGARD}?page=296`}>
            &ldquo;they go out and throw themselves into the water if they are near some river&rdquo;
          </Link>
          , and then they feast. In Livonia, the German traveller Adam Olearius found the bath-room of a house
          made fragrant for guests:{' '}
          <Link href={`/book/${OLEARIUS}?page=283`}>
            &ldquo;Upon the floor lie finely chopped and bruised fir branches, which produce a very pleasant scent
            and delight.&rdquo;
          </Link>{' '}
          The benches were set{' '}
          <Link href={`/book/${OLEARIUS}?page=283`}>
            &ldquo;one always higher than the other&rdquo;
          </Link>
          , strewn with flowers and herbs, and the windows dressed with green sprigs.
        </P>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="https://images.sourcelibrary.org/gallery/699065763dc2ed39a49f155d/699065763dc2ed39a49f17c5-0.jpg"
            alt="Woodcut of a northern steam bath-room: men on tiered benches, one stoking a stove and another splashing water on it"
            href={`/book/${OLAUS}?page=616`}
            source={<>Olaus Magnus, <em>Historia de gentibus septentrionalibus</em> (Rome, 1555)</>}
          >
            The northern bath-room: the stove, the tiered benches, the bucket.
          </PageFigure>
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af78c204074f9777b9e8301.jpg"
            alt="Photograph of a low smoke sauna built of rough-hewn logs, its small door open"
            href="/artwork/savusauna-tanhuankylassa-matala-sauna-on-rakennettu-karkeasti-veistety"
            source={<>Kullervo Kuusela, 1953</>}
            credit={<>Lusto, the Finnish Forest Museum · CC BY 4.0</>}
          >
            A Finnish smoke sauna of rough logs, with a door a person must stoop through.
          </PageFigure>
        </div>

        <P>
          In the Finnish <em>Kalevala</em>, as Elias Lönnrot printed it in 1835, the sauna is where children are
          born, and it is heated in secret:
        </P>

        <SourceQuote
          book={KALEVALA}
          page={135}
          src={IMG(KALEVALA_ID, 135)}
          source={<>Elias Lönnrot, <em>Kalevala</em> (1835); English translation by Source Library</>}
          original="Lämmitä wälehen sauna, Pian pirtti riuwuttele, Kyläkunnan kuulematta,"
          pageAlt="A page of the 1835 Kalevala in Finnish, in Gothic type"
        >
          Heat the sauna quickly, Soon rattle the bathhouse, Without the village folk hearing,
        </SourceQuote>

        <P>
          The outcast Marjatta, about to give birth, sends her maid to ask for a sauna{' '}
          <Link href={`/book/${KALEVALA}?page=230`}>
            &ldquo;Where the wretched might find care&rdquo;
          </Link>
          .
        </P>

        <ForTheNextBath>
          The sweat houses described here are small and mostly round, with a single low door and a bench along the
          wall, and someone was in charge of the heat: the midwife decided how hot the temazcal was, and
          Vitruvius&rsquo;s bronze disc needed a person to raise and lower it. Charaka tells the patient to stay on
          the bench until the sweating is done. The lesson we would draw from his warning is that the door should
          be easy to find.
        </ForTheNextBath>

        {/* ───────────────────────── 4. Room after room ───────────────────────── */}

        <Section>Room after room</Section>

        <P>
          The great city baths turned the heat into a path. In Fez in the early sixteenth century, Leo Africanus counted{' '}
          <Link href={`/book/${LEO}?page=291`}>
            &ldquo;more than one hundred baths, of much artifice and very elegant structure; and although they are
            of unequal size, they are all built in the same manner.&rdquo;
          </Link>{' '}
          The manner is a sequence:
        </P>

        <SourceQuote
          book={LEO}
          page={292}
          src={IMG(LEO_ID, 292)}
          source={<>Leo Africanus, <em>De totius Africae descriptione</em> (Leiden, 1632), on the baths of Fez; English translation by Source Library</>}
          original="Primò igitur balneum intrare volentes, aulam quandam transeunt frigidam, in qua frigida servatur aqua"
          pageAlt="A page of Leo Africanus's Description of Africa in Latin"
        >
          those wishing to enter the bath first pass through a cold hall, in which cold water is kept, with which
          they are accustomed to mix the hot; then they go to another place somewhat warmer, where they are cleaned
          and washed by servants; afterwards, they proceed to the third steam room, where they may sweat as much as
          they please.
        </SourceQuote>

        <P>
          Afterwards,{' '}
          <Link href={`/book/${LEO}?page=293`}>
            &ldquo;Both men and women are accustomed to indulge their spirits here after washing and to show the
            joy of their hearts with very vocal singing.&rdquo;
          </Link>{' '}
          Men and women shared the building by hours, and while the women bathed{' '}
          <Link href={`/book/${LEO}?page=293`}>
            &ldquo;they stretch a rope across the first entrance&rdquo;
          </Link>
          . The Venetian architect Andrea Palladio, describing the baths of the ancient Greek palaestra after
          Vitruvius, gives the same order and says it imitated nature: the ancients wanted{' '}
          <Link href={`/book/${PALLADIO}?page=196`}>
            &ldquo;that one should not immediately enter from the cold room into the hot, but by means of the tepid
            one.&rdquo;
          </Link>
        </P>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af7946f399c238c0fde9053.jpg"
            alt="Woodcut section of an ancient Roman bath house, with its hot and cold steam rooms labelled in Latin"
            href="/artwork/balneology-roman-bath-house-hot-and-cold-steam-baths"
            source={<>Roman bath house, hot and cold steam baths</>}
            credit={<>Wellcome Collection · CC BY 4.0</>}
          >
            A section through a Roman bath house, its hot and cold steam rooms labelled.
          </PageFigure>
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af785984074f9777b9e8134.jpg"
            alt="Engraving of the domed interior of an Egyptian bath-house, a seated man being washed by kneeling attendants"
            href="/artwork/the-interior-of-an-egyptian-bath-house-a-seated-man-is-being-washed-an"
            source={<>Vivant Denon, engraved by G. B. Cecchi, 1808</>}
            credit={<>Wellcome Collection · Public Domain Mark</>}
          >
            Inside an Egyptian bath-house: the hot room under its dome, the bather in the attendants&rsquo; hands.
          </PageFigure>
        </div>

        <P>
          Lane walks the same route in Cairo: the <em>meslakh</em>, a hall with raised platforms and a fountain,
          where{' '}
          <Link href={`/book/${LANE}?page=376`}>
            &ldquo;In warm weather, the bathers mostly prefer to undress&rdquo;
          </Link>
          ; then the closed and warmer <em>beyt-owwal</em>; then the hot <em>harārah</em>. There the attendant{' '}
          <Link href={`/book/${LANE}?page=378`}>
            &ldquo;cracks almost every joint of his frame&rdquo;
          </Link>
          , kneads the flesh, rasps the soles with baked clay, scrubs with a woollen bag and lathers with palm
          fibre. Then the bather goes back to the warm room and{' '}
          <Link href={`/book/${LANE}?page=379`}>
            &ldquo;generally remains half-an-hour, or an hour, smoking his shibuk or sheesheh; then dresses, and goes
            out.&rdquo;
          </Link>
        </P>

        <P>
          Japan&rsquo;s spa guides add the first minute. The Atami guide tells the bather to sit on the warmed edge
          of the tub with the feet in, scoop water over the face, enter quietly, keep the breath even and the mind
          level, and get out when the heat has gone right through. At Hakone the waters arrive in more than one
          way:
        </P>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="https://images.sourcelibrary.org/archived/6a1ed94509c2a0509ef9ebb6/7.jpg"
            alt="Painted interior of an Atami bathroom: a bather in a sunken plank tub fed by a spout, a wooden barrel with a tap hung above for pouring water on the head and shoulders"
            href={`/book/${ATAMI}?page=7`}
            source={<><em>Atami onsen zukō</em></>}
          >
            The bath-room at Atami: the tub, the spout, and a barrel hung overhead as a small waterfall for the
            head and shoulders.
          </PageFigure>
          <PageFigure
            src="https://images.sourcelibrary.org/pages/6af779049e1555f108519463/sp6k8r-0221.jpg"
            alt="Hand-coloured drawing of the waterfall bath at Miyanoshita: hot water falling from a pipe through a board wall into a tub"
            href={`/book/${NANAYU}?page=221`}
            source={<><em>Nanayu no shiori</em> (Hakone, 1811)</>}
          >
            The waterfall bath at Miyanoshita, Hakone: the bather lies on a board and lets the hot water strike
            the hips.
          </PageFigure>
        </div>

        <P>
          The most beautiful sequence in these books was not built at all. In New Zealand, the missionary Richard
          Taylor climbed the silica terraces at Rotomahana, which were destroyed by the eruption of Mount Tarawera
          in 1886:
        </P>

        <SourceQuote
          book={TAYLOR}
          page={482}
          src={IMG(TAYLOR_ID, 482)}
          source={<>Richard Taylor, <em>Te Ika a Maui, or New Zealand and its Inhabitants</em> (2nd ed., London, 1870)</>}
          pageAlt="A printed page of Taylor's Te Ika a Maui in English"
        >
          it had the appearance of an immense flight of white marble stairs, each step being from one to three feet
          in height, formed by a silicious deposit of the waters
        </SourceQuote>

        <P>
          Each step held its own pools,{' '}
          <Link href={`/book/${TAYLOR}?page=485`}>
            &ldquo;some of cold water, others of warm, and some even of both in the same basin&rdquo;
          </Link>
          . His companion and two or three of the Māori with them got into one of the largest, which{' '}
          <Link href={`/book/${TAYLOR}?page=485`}>&ldquo;was nearly fifty feet in length&rdquo;</Link>.
        </P>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af785354074f9777b9e8108.jpg"
            alt="Albumen photograph of about fifteen Māori children standing and crouching in a timber-walled thermal bath at Rotorua"
            href="/artwork/rotorua-new-zealand-maori-children-in-a-thermal-bath-albumen-print"
            source={<>Rotorua, New Zealand, albumen print, 19th century</>}
            credit={<>Wellcome Collection · Public Domain Mark</>}
          >
            Children in a timber-walled thermal bath at Rotorua, near the lost terraces.
          </PageFigure>
        </div>

        <ForTheNextBath>
          Fez, Cairo and the ancient baths Palladio describes all take the bather from a cool room through a warm
          one to the hot room. In Cairo the bather then went back to the warm room to rest, with coffee and a
          pipe; in Fez they sang. The Japanese guides add a step at the tub itself: sit on the edge with your feet
          in and pour water over your face before getting in. On the Rotomahana terraces the pools on each step
          held cold water, warm water or both.
        </ForTheNextBath>

        {/* ───────────────────────── 5. Silence and company ───────────────────────── */}

        <Section>Silence and company</Section>

        <P>
          The most exacting bath rule in these books is Chinese. The Chan monastic code of Baizhang, in its Yuan
          revision of the 1330s (printed in 1442), gives the bath master a calendar (every five days in the cold months, a daily rinse in summer), and
          an order of entry. First a little hot water is poured into tubs set out for the holy ones, incense is
          burnt, and they are invited to bathe. Then the drum sounds four times: at the first the monks go in, at
          the second the office heads, at the third the novices, and only then the abbot, behind a screen; at the
          fourth, the workmen. Inside, nobody calls out:
        </P>

        <SourceQuote
          book={BAIZHANG}
          page={91}
          src={BAIZHANG_91}
          source={<><em>Chixiu Baizhang qinggui</em>, the Chan monastic code (Yuan revision, print of 1442), the bath master; English by this article</>}
          original="室内掛小板旁釘小牌書云 鳴板一聲添湯二聲 添水三聲則止"
          romanized="shì nèi guà xiǎo bǎn, páng dìng xiǎo pái shū yún: míng bǎn yī shēng tiān tāng, èr shēng tiān shuǐ, sān shēng zé zhǐ"
          pageAlt="A page of the 1442 print of the Baizhang monastic code in Chinese"
        >
          Inside the room hang a small board, and beside it nail a small tablet that says: strike the board once
          for more hot water, twice for more cold, three times to stop.
        </SourceQuote>

        <P>
          A Ming code for novices tells the same rule with a warning:{' '}
          <Link href={`/book/${ZHIXU}?page=40`}>
            &ldquo;a Shramana once entered the bath and laughed, and as a result, he experienced the retribution of
            the boiling-water hell.&rdquo;
          </Link>{' '}
          So:{' '}
          <Link href={`/book/${ZHIXU}?page=40`}>
            &ldquo;If the water is too cold or too hot, strike the clapper according to the rules; do not shout
            loudly.&rdquo;
          </Link>
        </P>

        <P>
          At the other pole is Baden in Switzerland, where the Florentine humanist Poggio Bracciolini spent part of
          1416 and wrote home in wonder:
        </P>

        <SourceQuote
          book={POGGIO}
          page={314}
          printedPage={299}
          src={IMG(POGGIO_ID, 314)}
          source={<>Poggio Bracciolini, letter to Niccolò Niccoli from Baden, 1416, in his <em>Opera</em> (Basel, 1538); English translation by Source Library</>}
          original="In ipſis aquis ſæpe de ſymbolis edūt, cōpoſita meſa deſuper aqua natante"
          pageAlt="Page 299 of the 1538 Basel edition of Poggio’s works, in roman type with many abbreviations"
        >
          In the waters themselves, they often dine from shared contributions, with a table arranged floating on
          top of the water, at which they are accustomed to have men sit with them.
        </SourceQuote>

        <P>
          Montaigne, in the <em>Essays</em> of 1580, thought the company was part of the cure. Whoever does not bring
          enough cheer to enjoy{' '}
          <Link href={`/book/${MONTAIGNE}?page=817`}>
            &ldquo;the pleasure of the companies who are found there, and of the walks and exercises to which we are
            invited by the beauty of the places where these waters are commonly situated, loses without doubt the
            best and most assured part of their effect.&rdquo;
          </Link>
        </P>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="/articles/what-the-bath-does-held-by-others/public-bath-japan.jpg"
            alt="A Japanese woodblock triptych of a busy public bath: bathers wash with wooden buckets on a wooden floor, others soak beyond, and women in kimono sit at the attendant's raised desk on the right."
            credit={<>The Metropolitan Museum of Art · CC0 · <a href="https://www.metmuseum.org/art/collection/search/73578">museum record</a></>}
          >
            An Edo public bath, the town&rsquo;s meeting place. Japanese triptych print, 19th century.
          </PageFigure>
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af817fe40288bc78d6b3aa2.jpg"
            alt="Print of the interior of a sixteenth-century European bath-house: men and women sitting in tubs, attendants bringing food and water"
            href="/artwork/interior-of-a-16th-century-bath-house"
            credit={<>Wellcome Collection · CC BY 4.0</>}
          >
            A sixteenth-century bath-house in Europe: the tub as a dining room.
          </PageFigure>
        </div>

        <P>
          Between them is hospitality. The Persian Sufi Hujwiri, in the eleventh century, tells a dervish what to
          do when a traveller arrives:{' '}
          <Link href={`/book/${HUJWIRI}?page=455`}>
            &ldquo;The next day, he should offer him a bath, take him to the cleanest bathhouse, guard his clothes
            from the grime of the bathhouse&rdquo;
          </Link>
          , and then someone of the guest&rsquo;s own kind should look after him:
        </P>

        <SourceQuote
          book={HUJWIRI}
          page={456}
          src={IMG(HUJWIRI_ID, 456)}
          source={<>ʿAlī al-Hujwīrī, <em>Kashf al-maḥjūb</em> (ed. Zhukovsky, 1926); English translation by Source Library</>}
          original="وی بخارد و زانوها و کف پای و دستش بمالد و بیشتر ازین شرط نیست"
          romanized="vay bikhārad va zānū-hā va kaf-i pāy va dastash bimālad va bīshtar az īn sharṭ nīst"
          pageAlt="A page of the Kashf al-mahjub in Persian"
        >
          It is necessary that he scrubs his back and rubs his knees, the soles of his feet, and his hands. There
          is no condition beyond this.
        </SourceQuote>

        <P>
          The guest&rsquo;s robe is washed in the meantime{' '}
          <Link href={`/book/${HUJWIRI}?page=456`}>
            &ldquo;so he can wear it when coming out of the bathhouse.&rdquo;
          </Link>{' '}
          In Livonia, Olearius says,{' '}
          <Link href={`/book/${OLEARIUS}?page=283`}>
            &ldquo;When a foreign, known, and agreeable guest bathes with them, he is well tended, waited upon, and
            cared for.&rdquo;
          </Link>
        </P>

        <ForTheNextBath>
          The Chan monasteries wanted silence in the bath, and gave the bathers a board to strike so they did not
          have to call out to the stokers. Baden and Montaigne describe the opposite, meals and talk in the water.
          Fez and Cairo had both, at different hours of the day. Hujwiri adds hospitality: take the guest to the
          cleanest bath, have one of his own kind scrub his back, and have his robe clean for him when he comes
          out.
        </ForTheNextBath>

        {/* ───────────────────────── 6. Going down, coming up ───────────────────────── */}

        <Section>Going down, coming up</Section>

        <P>
          In the fourth century, in the week after Easter, Cyril of Jerusalem explained to the newly baptized what
          they had done at their baptism in the baptistery beside the Holy Sepulchre. There were three spaces: an
          outer room where they renounced Satan, an inner room, and the pool. In the inner room{' '}
          <Link href={`/book/${NPNF}?page=223`}>
            &ldquo;ye put off your tunic; and this was an image of putting off the old man with his deeds&rdquo;
          </Link>
          ; they stood{' '}
          <Link href={`/book/${NPNF}?page=223`}>&ldquo;naked in the sight of all, and were not ashamed&rdquo;</Link>
          ;{' '}
          <Link href={`/book/${NPNF}?page=223`}>&ldquo;ye were anointed with exorcised oil&rdquo;</Link>; and were
          led to the water and{' '}
          <Link href={`/book/${NPNF}?page=224`}>
            &ldquo;descended three times into the water, and ascended again&rdquo;
          </Link>
          . Then he tells them what it meant:
        </P>

        <SourceQuote
          book={NPNF}
          page={224}
          src={IMG(NPNF_ID, 224)}
          source={<>Cyril of Jerusalem, <em>Mystagogical Lecture</em> II, in the <em>Nicene and Post-Nicene Fathers</em> (1894)</>}
          pageAlt="A printed page of Cyril's lectures in English, in two columns"
        >
          And at the self-same moment ye were both dying and being born; and that Water of salvation was at once
          your grave and your mother.
        </SourceQuote>

        <div className="max-w-md mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/gallery/69bfcc958ab50eb88e8c5566/69bfcc958ab50eb88e8c5576-0.jpg"
            alt="Byzantine gospel painting of Christ standing in the river Jordan, John the Baptist on the bank laying a hand on him, angels holding cloths on the other bank"
            href={`/book/${GOSPELS}?page=16`}
            source={<>Gospel book, Byzantine, about 1100 (Bodleian Library, MS. Auct. T. inf. 1. 10)</>}
          >
            The baptism in the Jordan, the model for every Christian descent into water.
          </PageFigure>
        </div>

        <P>
          The Mandaeans of southern Iraq, who baptize in running rivers and call every such river the Jordan, open
          the rite with an invitation:
        </P>

        <SourceQuote
          book={MANDA}
          page={51}
          src={IMG(MANDA_ID, 51)}
          source={<><em>Qolastā</em>, the Mandaean baptismal liturgy, in Mark Lidzbarski&rsquo;s German (<em>Mandäische Liturgien</em>, 1920); English translation by Source Library</>}
          original="Ein jeder, der die Kraft dazu hat und dessen Seele es liebt, komme, steige zum Jordan hinab, werde getauft, empfange das reine Zeichen"
          pageAlt="A page of Lidzbarski's Mandaean Liturgies in German"
        >
          Everyone who has the strength for it and whose soul loves it, come, descend to the Jordan, be baptized,
          receive the pure sign
        </SourceQuote>

        <P>
          They{' '}
          <Link href={`/book/${MANDA}?page=52`}>
            &ldquo;shall descend behind you and immerse themselves three times, while your olive staff is at your
            left.&rdquo;
          </Link>{' '}
          Then the priest is to{' '}
          <Link href={`/book/${MANDA}?page=52`}>
            &ldquo;Give them three handfuls of water to drink and speak to them: &lsquo;Drink, find healing and
            subsistence&rsquo;&rdquo;
          </Link>
          , and set a wreath of myrtle on each head. In Ethiopia at Epiphany, the German theologian J. G. Oertel
          reports after Ludolf,{' '}
          <Link href={`/book/${OERTEL}?page=149`}>
            &ldquo;the King with the leaders of his court, the Metropolitan with the Clergy, nobles with commoners,
            old and young, descend naked (with very few exceptions among the most prominent) into rivers or ponds
            before sunrise. There, by immersing themselves, they spend a joyful day&rdquo;
          </Link>
          . A convert to Judaism, a Swedish scholar wrote in 1805, was immersed in cold water and{' '}
          <Link href={`/book/${HALLENBERG}?page=24`}>
            &ldquo;thereafter regarded as a newborn person&rdquo;
          </Link>
          .
        </P>

        <P>
          Sometimes the descent was upward. A raja of Selangor described to the colonial ethnographer Walter Skeat
          the bath for a royal wedding:
        </P>

        <SourceQuote
          book={SKEAT}
          page={443}
          src={IMG(SKEAT_ID, 443)}
          source={<>W. W. Skeat, <em>Malay Magic</em> (London, 1900)</>}
          original="Mandi ayer yang kaluar di mulut Naga"
          pageAlt="A printed page of Skeat's Malay Magic in English"
        >
          A small bath-house was built at the top of a flight of seven steps, and water was pumped up to it through
          a pipe, whose upper end was made fast under the roof of the shed, and terminated in the head of a dragon
          (naga), from whose jaws the water spouted.
        </SourceQuote>

        <P>
          The steps were lined with women, and the same royal bath-house served at coronations. The gods renewed
          themselves the same way. At the spring Kanathos near Nauplia, Pausanias says,{' '}
          <Link href={`/book/${PAUSANIAS}?page=96`}>
            &ldquo;the Argives say that Hera, bathing every year, becomes a virgin. This is one of the secret
            traditions regarding the mystery they celebrate for Hera.&rdquo;
          </Link>{' '}
          And in the Japanese <em>Kojiki</em>, the sun herself is born from a washing. Izanagi, back from the land
          of the dead, goes down into a river to purify himself:
        </P>

        <SourceQuote
          book={KOJIKI}
          page={20}
          src={IMG(KOJIKI_ID, 20)}
          source={<><em>Kojiki</em>, first book (compiled 712); English translation by Source Library</>}
          original="於是洗左御目時所成神名天照大御神。"
          romanized="koko ni hidari no mime o araitamau toki ni nareru kami no na wa Amaterasu-ōmikami"
          pageAlt="A page of the Kojiki printed in Chinese characters with small reading marks"
        >
          Then, when he washed his left eye, the deity born was Amaterasu-oo-mi-kami. Next, when he washed his
          right eye, the deity born was Tsukuyomi-no-mikoto. Next, when he washed his nose, the deity born was
          Takehaya-susanoo-no-mikoto.
        </SourceQuote>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af782a34074f9777b9e8093.jpg"
            alt="Japanese painting of courtiers performing a purification rite at a riverbank, with offerings set out by the water"
            href="/artwork/ablution-scene-misogi"
            source={<>Tawaraya Sōri, late 18th century</>}
            credit={<>Cleveland Museum of Art · CC0</>}
          >
            <em>Misogi</em>, purification at the river, the rite that repeats Izanagi&rsquo;s washing.
          </PageFigure>
          <PageFigure
            src="https://images.sourcelibrary.org/artwork/6af783244074f9777b9e80b3.jpg"
            alt="Photograph of crowds bathing at the stepped ghats on the Ganga at Varanasi"
            href="/artwork/bathing-people-by-the-ganga-river-at-varanasi-uttar-pradesh-india"
            source={<>Varanasi, photograph, about 1895</>}
            credit={<>Rijksmuseum, Amsterdam · CC0</>}
          >
            Bathers on the ghats at Varanasi: steps down into the river, used by everyone at once.
          </PageFigure>
        </div>

        <ForTheNextBath>
          The immersion rites here follow the same steps: undress, go down into water deep enough to go under (three
          times for Cyril and for the Mandaeans), and receive something on coming up, such as the Mandaean
          priest&rsquo;s three handfuls of water and myrtle wreath. Cyril&rsquo;s baptistery gives the plan in three
          spaces: an outer room, an inner room for undressing and anointing, and the pool.
        </ForTheNextBath>

        {/* ───────────────────────── 7. Where visions come ───────────────────────── */}

        <Section>Where visions come</Section>

        <P>
          Archimedes was not the first person to stand up out of the water knowing something new. In the Tibetan
          canon&rsquo;s life of the Buddha, the bath comes on the last morning before the awakening:
        </P>

        <SourceQuote
          book={KANJUR}
          page={212}
          src={IMG(KANJUR_ID, 212)}
          source={<><em>Lalitavistara</em>, ch. 18&ndash;19, in the Neyphug Kanjur; English translation by Source Library</>}
          original="དགེ་སློང་དག་དེ་ལྟར་བྱང་ཆུབ་སེམས་དཔའ་ཀླུང་ནཻ་རཉྫ་ནར་ཁྲུས་བྱས་ཏེ་ཟས་ཟོས་ནས།"
          romanized="dge slong dag de ltar byang chub sems dpa’ klung nai rany+dza nar khrus byas te zas zos nas (Wylie)"
          pageAlt="A leaf of the Neyphug Kanjur in Tibetan script"
        >
          O Monks, thus the Bodhisattva, having bathed in the river Nairanjana and eaten the food, increased his
          physical strength.
        </SourceQuote>

        <P>
          He went on from the river to the Bodhi tree. In a Chinese life retold by the Jesuit Henri Doré, the gods{' '}
          <Link href={`/book/${DORE}?page=148`}>
            &ldquo;drew some of the water that had served for Shakyamuni&rsquo;s bath, and carried it into the
            divine courts to venerate it&rdquo;
          </Link>
          . At Delphi the women who served the temple, a Byzantine commentator on Euripides says,{' '}
          <Link href={`/book/${BAROCCI}?page=304`}>
            &ldquo;were called messengers of the gods, who sang prophetic songs after taking water from the
            Castalian spring&rdquo;
          </Link>
          . At the hot baths of Gadara in Syria, the philosopher Iamblichus, in a story Eunapius gives as hearsay,
          had his pupils ask the local people the names of two small springs, and they were told{' '}
          <Link href={`/book/${EUNAPIUS}?page=419`}>
            &ldquo;There is no pretence about it, this spring is called Eros, and the name of the one next to it is
            Anteros.&rdquo;
          </Link>{' '}
          Sitting on the ledge, he touched the water and{' '}
          <Link href={`/book/${EUNAPIUS}?page=421`}>&ldquo;called forth a boy from the depth of the spring.&rdquo;</Link>
        </P>

        <P>
          The Navajo Mountain Chant, recorded by Washington Matthews, tells how an old man had his sons build a
          sweat-house before a hunt:
        </P>

        <SourceQuote
          book={MOUNTAIN_CHANT}
          page={18}
          src={IMG(MOUNTAIN_CHANT_ID, 18)}
          source={<>Washington Matthews, <em>The Mountain Chant: A Navajo Ceremony</em> (Washington, 1887)</>}
          pageAlt="A printed page of Matthews's Mountain Chant in English"
        >
          In this way they sweated themselves four times, keeping all the time a perfect silence
        </SourceQuote>

        <P>
          They washed, slept with their heads to the east, and in the morning one said to the other:{' '}
          <Link href={`/book/${MOUNTAIN_CHANT}?page=18`}>
            &ldquo;Younger brother, I had a dream in the night; I dreamt I killed a buck deer.&rdquo;
          </Link>{' '}
          The hunt fulfilled it.
        </P>

        <div className="grid md:grid-cols-2 gap-6 my-8">
          <PageFigure
            src="/articles/what-the-bath-does-where-insight-comes/sweat-lodge.jpg"
            alt="Drawing of a dome-shaped sweat lodge covered with hides on open ground, the bare willow frame of another lodge beside it, tipis and a standing figure behind."
            href={`/book/${MOONEY}?page=428`}
            source={<>James Mooney, <em>The Ghost-Dance Religion</em> (1896)</>}
          >
            A Kiowa sweat lodge on the Washita, and the bare frame of another beside it.
          </PageFigure>
          <PageFigure
            src="/articles/what-the-bath-does-water-is-someone/roben-waterfall.jpg"
            alt="Woodblock print of a tall waterfall falling into a rocky pool, with nearly naked pilgrims standing in the water beneath it and inns along the bank."
            credit={<>Rijksmuseum, Amsterdam · CC0 · <a href="https://www.rijksmuseum.nl/en/collection/RP-P-1963-24">museum record</a></>}
          >
            Pilgrims purifying themselves under the Rōben waterfall at Ōyama. Hokusai, about 1830.
          </PageFigure>
        </div>

        <P>
          In Japan the cold bath was the prayer. A folk tale retold in 1908 has the girl O Ai stand naked under a
          waterfall in midwinter,{' '}
          <Link href={`/book/${SMITH}?page=295`}>
            &ldquo;as was the custom of all who wished to impress upon the Déity the earnestness and sincerity of
            their prayers&rdquo;
          </Link>
          . The <em>Tale of the Heike</em> tells how the monk Mongaku went to the falls of Nachi in winter, when{' '}
          <Link href={`/book/${HEIKE}?page=18`}>
            &ldquo;snow was falling and accumulating, icicles had formed, and even the valley streams made no
            sound&rdquo;
          </Link>
          , and vowed to stand under them for three times seven days. In Saxony in 1615, a widow who had been ill
          for fourteen years{' '}
          <Link href={`/book/${SCHEUNEMANN}?page=19`}>
            &ldquo;was taught in a dream by what remedy that foul ulcer on her foot could be healed&rdquo;
          </Link>
          , found the ruined spring of St Anne, and washed her feet in it; crowds followed. The author adds, to his
          credit, that{' '}
          <Link href={`/book/${SCHEUNEMANN}?page=21`}>
            &ldquo;the widow herself denies that she had seen anything in a dream&rdquo;
          </Link>
          . And Descartes, in the winter of 1619, worked out the first principles of his method{' '}
          <Link href={`/book/${DESCARTES}?page=17`}>
            &ldquo;shut up alone in a stove-heated room where I had full leisure to converse with my own
            thoughts&rdquo;
          </Link>
          .
        </P>

        <ForTheNextBath>
          Most of the insights and dreams in these books came after the bath rather than in it. The Navajo brothers
          dreamt in the night after four silent sweats, Augustine felt better only after he had slept, and
          Descartes thought for a whole day alone in his heated room. The cold-water practices, Mongaku at Nachi
          and O Ai under the waterfall, are a different thing: they went with a vow or a prayer.
        </ForTheNextBath>

        {/* ───────────────────────── 8. Stranger uses ───────────────────────── */}

        <Section>A cabinet of stranger uses</Section>

        <P>
          Some of what people did with baths fits no plan. These are the rites and uses in the library&rsquo;s
          books that surprised us most.
        </P>

        <div className="grid md:grid-cols-2 gap-5 my-8">
          <Oddity title="The river decides">
            <p>
              Hammurabi&rsquo;s laws, about 1750 BCE, settle a charge of sorcery in water. The accused{' '}
              <Link href={`/book/${ROGERS}?page=434`}>
                &ldquo;shall plunge into the river-god, and if the river-god overcome him, he who accused
                him&rdquo;
              </Link>{' '}
              <Link href={`/book/${ROGERS}?page=434`}>&ldquo;shall take to himself his house.&rdquo;</Link>{' '}
              If the river clears him, the accuser dies.
            </p>
          </Oddity>

          <Oddity title="Washing a statue’s mouth">
            <p>
              Babylonian priests brought statues of the gods to life with <em>mīs pî</em>,{' '}
              <Link href={`/book/${LANGDON}?page=24`}>&ldquo;&lsquo;washing of the mouth&rsquo;&rdquo;</Link>. In
              a temple ritual for a sacred bull,{' '}
              <Link href={`/book/${THUREAU}?page=31`}>
                &ldquo;you shall sprinkle it with water from the holy water vessel, and you shall wash its
                mouth.&rdquo;
              </Link>{' '}
              The priests, Langdon says, appear to have carried reed screens{' '}
              <Link href={`/book/${LANGDON}?page=24`}>
                &ldquo;so as to designate the ritual spot as holy&rdquo;
              </Link>
              .
            </p>
          </Oddity>

          <Oddity title="Bathing the Buddha">
            <p>
              On the eighth day of the fourth month, Chinese monasteries bathed an image of the newborn Buddha in
              fragrant water, poured with small ladles in a pavilion of flowers. An illustrated life of the Buddha
              printed in the Ming dynasty gives the reason:{' '}
              <Link href={`/book/${SHISHI}?page=172`}>
                <span lang="zh">浴佛形像。如佛在時。得福無量</span>
              </Link>{' '}
              (<em>yù fó xíngxiàng, rú fó zài shí, dé fú wúliàng</em>), to bathe the image as if the Buddha were present brings boundless blessing.
            </p>
            <PageFigure
              src={IMG(SHISHI_ID, 172)}
              alt="Coloured woodcut from a Ming life of the Buddha: bearers carrying lacquered chests on poles over a green hillside"
              href={`/book/${SHISHI}?page=172`}
              source={<><em>Shishi yuanliu</em> (Ming print)</>}
            >
              The page on bathing the Buddha&rsquo;s image.
            </PageFigure>
          </Oddity>

          <Oddity title="A bath as a gift">
            <p>
              The <em>Bathhouse Sutra</em> makes giving monks a bath a great act of merit, and lists the seven things
              a bath needs: fire, pure water, cleansing powder, scented ointment, pure ash, willow twigs for the
              teeth and an undergarment. The donor is promised beauty, fragrance and rebirth as a king, because the
              community of monks{' '}
              <Link href={`/book/${WENSHI}?page=22`}>
                &ldquo;is an infinite field of merit, immune to damage from drought or flood.&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="Against grief">
            <p>
              After burying his mother at Ostia, Augustine went to the baths, because he had heard that{' '}
              <Link href={`/book/${AUGUSTINE}?page=211`}>
                &ldquo;the bath [balneum] took its name from the Greek βαλανεῖον, because it drives trouble
                from the mind.&rdquo;
              </Link>{' '}
              The Greek word is <em>balaneion</em>. It did not help:{' '}
              <Link href={`/book/${AUGUSTINE}?page=211`}>
                &ldquo;I bathed, and felt the same as before I had done so.&rdquo;
              </Link>{' '}
              Sleep afterwards helped.
            </p>
          </Oddity>

          <Oddity title="A death in the warm pool">
            <p>
              Ordered by Nero to die, Seneca opened his veins, but the blood ran slowly. Tacitus:{' '}
              <Link href={`/book/${TACITUS}?page=422`}>
                &ldquo;Finally, he entered a pool of warm water, splashing the nearest slaves, adding the remark
                that he was offering that libation to Jupiter the Liberator. Then he was carried into a bath and
                killed by its steam&rdquo;
              </Link>
              .
            </p>
          </Oddity>

          <Oddity title="A cure as a royal progress">
            <p>
              A king of Joseon Korea went to the Onyang hot springs for an eye disease, and turned the cure into
              government:{' '}
              <Link href={`/book/${CHOYA}?page=2272`}>
                &ldquo;He then ordered that within the province, the elderly be honored, the filial and brotherly
                be recognized, and the loyal and virtuous be sacrificed to. He also reduced the land taxes.&rdquo;
              </Link>
            </p>
          </Oddity>

          <Oddity title="A bath walled up">
            <p>
              At Chaeronea a man was murdered in the town bath. Plutarch says that{' '}
              <Link href={`/book/${PLUTARCH}?page=591`}>
                &ldquo;because ghosts were seen in that place for a long time and groaning was heard, as we have
                received from our ancestors, the doors of the bath were blocked up.&rdquo;
              </Link>{' '}

            </p>
          </Oddity>

          <Oddity title="An onion at the steam-room door">
            <p>
              Once a year the bath servants of Fez marched out of the city with trumpets and pipes, found a wild
              onion, and{' '}
              <Link href={`/book/${LEO}?page=294`}>
                &ldquo;bring the onion up to the entrance of the steam room, where they hang the onion, enclosed in
                a small basket, saying that this will be a most happy omen for the steam room.&rdquo;
              </Link>{' '}
              Leo thought it a survival of the old sacrifices.
            </p>
          </Oddity>

          <Oddity title="The stokers">
            <p>
              Rumi, in the <em>Masnavi</em>, makes the men who feed the bath-stove with dung an image of worldly
              people, and of the stove itself a world:{' '}
              <Link href={`/book/${RUMI}?page=210`}>
                &ldquo;He that was born in the stove and never saw purity, the smell of musk produces a painful
                effect upon him.&rdquo;
              </Link>{' '}
              Leo noted the same fuel in Fez: the water was heated with{' '}
              <Link href={`/book/${LEO}?page=292`}>
                &ldquo;nothing but the dried dung of certain animals&rdquo;
              </Link>
              .
            </p>
          </Oddity>
        </div>

        <P>
          And the alchemists, who read every bath in this essay as a figure of their work, put a king in a sweat
          box over a fire. A dictionary of their language printed in 1798 says{' '}
          <Link href={`/book/${RAINSFORD}?page=200`}>
            &ldquo;Observe that Calcining, Tinging, Washing, Whitening &amp; bathing are One &amp; the same Thing,
            &amp; mean only Digesting the Matter to Perfection.&rdquo;
          </Link>
        </P>

        <div className="max-w-sm mx-auto">
          <PageFigure
            src="https://images.sourcelibrary.org/gallery/6978f4c9eb0dcfd39912341c/6978fd090ff5a51d64316cef-0.jpg"
            alt="Engraving of a crowned king reclining in a wicker sweat-box over a fire, steam rising round him, in a town setting"
            href={`/book/${MAIER_CABINET}?page=38`}
            source={<>Michael Maier, <em>Chymisches Cabinet</em> (1708)</>}
          >
            The king in his sweat bath: an alchemical emblem of the matter cooked to perfection.
          </PageFigure>
        </div>

        {/* ───────────────────────── Close ───────────────────────── */}

        <Section>What the old baths knew</Section>

        <P>
          These books come from very different places and centuries, but some things recur in most of them. This
          is our summary of those, for anyone designing a bath:
        </P>

        <ol className="list-decimal pl-6 space-y-3 text-secondary leading-relaxed mb-8">
          <li>
            <strong>Something happens at the door.</strong> A prayer, an offering or a set way of stepping in, and
            often a second one on the way out.
          </li>
          <li>
            <strong>The water belongs to someone.</strong> There is usually a shrine or an image near the source,
            and the source itself is often left alone.
          </li>
          <li>
            <strong>Someone is in charge of the heat.</strong> The sweat houses are small, mostly round and low,
            with a bench and one door.
          </li>
          <li>
            <strong>The heat comes in stages.</strong> Cool, warm, hot, then a return to the warm room to rest.
          </li>
          <li>
            <strong>Quiet and company both have a place.</strong> Some baths kept silence, some served dinner, and
            some did both at different hours.
          </li>
          <li>
            <strong>Immersion has a way down and a way up.</strong> Steps into deep water, going under, and
            something given to the bather on coming out.
          </li>
          <li>
            <strong>The rest afterwards matters.</strong> The dreams, cures and relief in these books mostly came
            later, lying down.
          </li>
        </ol>

        <P>
          The five-part <Link href="/articles/what-the-bath-does">What the Bath Does</Link> reads the same books by
          theme: the water as someone, the spring that heals, baths held by others, the doctors of water, and
          where insight comes. The books themselves are gathered in the collection{' '}
          <Link href="/collection/bathing">Baths and Healing Waters</Link>, and the claims behind this essay, each
          tied to its page, with more pictures from the books, are in{' '}
          <Link href="/explore/histories/bath">a conceptual history of the bath</Link>.
        </P>

        <Section>A note on the sources</Section>

        <P>
          Every book quoted is in Source Library in the language it was written in, and each link opens the page
          beside its scan. The English is Source Library&rsquo;s own translation of that page, made with AI and
          quoted as it stands, except where the source line says &ldquo;English by this article&rdquo; (the Atami
          guide and the Baizhang code, whose pages have no published translation yet) or the original is given
          without quotation marks. Descriptions of the Atami and Chinese rules that are not in quotation
          marks paraphrase the pages linked. Several sources are reports by outsiders and are named as such: the
          Spanish column of the Florentine Codex beside its Nahuatl, Sagard among the Wendat, Lane in Cairo, Skeat
          in Selangor, Oertel after Ludolf on Ethiopia. Dates the pages do not give, such as Descartes&rsquo;s winter of
          1619 or the eruption that destroyed the Rotomahana terraces in 1886, are the standard ones. Pictures from museums carry the museum&rsquo;s credit and
          licence.
        </P>
      </article>
    </ContentPageLayout>
  );
}
