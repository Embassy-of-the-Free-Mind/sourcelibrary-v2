import { describe, it, expect } from 'vitest';

// The Loeb cut (#1256): 49 two-page Loebs were read as ONE page in two columns (no <page-break/>, one <column-break/>,
// <page-num>70, 71</page-num>). split-book.mjs --cut-at-column-break cuts such a frame at its column-break, and
// split-swap.mjs --facing-edition lets the leaves in without a stored English on the original and English leaves.
// The frames below are real reads from these books (bodies shortened, shapes kept).

const stage = await import('../../scripts/lib/split-stage.mjs');
const facing = await import('../../scripts/lib/facing-translation.mjs');
const { isTranslatablePage, sameLanguageReason } = await import('../../scripts/lib/translate-core.mjs');

// Appian II (6a089a20…) p.40, printed pp. 70–71: Greek on the left, the Loeb English on the right.
const APPIAN_40 = `<scan-quality>good</scan-quality>
<language>Ancient Greek, English</language>
<script>printed</script>
<page-type>text</page-type>
<columns>2</columns>
<page-num>70, 71</page-num>
<header>APPIAN'S ROMAN HISTORY, BOOK X / THE ILLYRIAN WARS</header>

<margin>CAP. II</margin> πεζοῖς καὶ ἱππεῦσιν ἑξακοσίοις. οἱ δὲ πυθόμενοι, καὶ ἔτι ὄντες ἀπαράσκευοι, πρέσβεις ἔπεμψαν μεταγιγνώσκοντες καὶ δεόμενοι. καὶ ἡ βουλὴ τὰς βλάβας αὐτοῖς ἐκέλευσεν ἀποδοῦναι τοῖς ἠδικημένοις. οὐκ ἀποδιδόντων δὲ ἐστράτευεν ἐπ' αὐτοὺς Φούλουιος Φλάκκος. καὶ ὁ πόλεμος ἄρα μέχρι καταδρομῆς ἔληξε μόνης. οὐ γὰρ ηὗρον αὐτοῦ τέλος ἀκριβές.

<column-break/>

<margin>CHAP. II B.C. 135</margin> When the Illyrians learned this, as they were not yet prepared for fighting, they sent ambassadors to crave pardon. The Senate ordered them to make reparation to those whom they had wronged. As they did not do so, Fulvius Flaccus marched against them. This war resulted in a raid only, for I cannot find any definite end to it.

<vocab>Illyrians, Fulvius Flaccus, Sempronius Tuditanus</vocab>`;

// Friends III (6a089cc4…) p.41, printed pp. 14–15: Latin with English footnotes, then the English. A centred line is
// written ->text<-; a tag-stripper that took "<-" for the start of a tag ate the English paragraphs and called the
// English side the original (2026-11-27).
const FRIENDS_41 = `<scan-quality>good</scan-quality>
<language>Latin</language>
<script>printed</script>
<page-type>text</page-type>
<columns>2</columns>
<page-num>14-15</page-num>
<header>CICERO / EPISTULAE AD FAMILIARES, XIII. ii.-iii.</header>

### II

->**CICERO MEMMIO S.**<-

**C. Aviano Evandro**, qui habitat in tuo sacrario, et ipso multum utor, et patrono eius M. Aemilio familiarissime. Peto igitur a te in maiorem modum, quod sine tua molestia fiat, ut ei de habitatione accommodes. Nam propter opera instituta multa multorum subitum est ei remigrare Kal. Quint.

<margin>
* A freedman of M. Aemilius Avianius (xiii. 27). He was a distinguished sculptor, and Cicero had dealings with him.
</margin>

<column-break/>

### II

->**CICERO TO MEMMIUS**<-
->**Laodicea, May (?), 50 B.C.**<-

I am on intimate terms with C. Avianius Evander himself, who is lodging in your family shrine, and very much so with his patron M. Aemilius. I therefore beg of you, with more earnestness than usual, so far as it can be done without inconvenience to yourself, to accommodate him in the matter of his residence.`;

// Suetonius II (6a089b73…) p.202, printed pp. 394–395: the English bibliographical note on the left, the Latin of the
// next work on the right — English, then the original.
const SUETONIUS_202 = `<scan-quality>good</scan-quality>
<language>English, Latin</language>
<script>printed</script>
<page-type>text</page-type>
<columns>2</columns>
<page-num>394-395</page-num>

# BIBLIOGRAPHICAL NOTE

THERE are three editions of the *De Grammaticis et Rhetoribus* that rank as *principes*: one of uncertain authorship and date, believed by some to have been published by Nicolas Jensen at Venice in 1472, a Venetian edition of 1474, and one issued at Florence in 1478. The only translation into English, so far as I know, is that of T. Forester in the Bohn library.

<column-break/>

# DE GRAMMATICIS ET RHETORIBUS

SEVERAL of the better manuscripts have before or after the title the following Index: Grammatici: Saevius Nicanor, Aurelius Opilius, M. Antonius Gnipho, M. Pompilius Andronicus, L. Orbilius (Pupillus), L. Ateius Philologus, P. Valerius Cato, Cornelius Epicadius, Curtius Nicias, Lenaeus, Q. Caecilius (Epirota), M. Verrius Flaccus, L. Crassicius, Scribonius Aphrodisius, C. Iulius Hyginus.`;

// Dio II (6a089b9b…) p.26, printed pp. 40–41: an empty first column and TWO column-breaks.
const DIO_26 = `<scan-quality>good</scan-quality>
<language>Greek, English</language>
<script>printed</script>
<page-type>text</page-type>
<columns>2</columns>
<page-num>40-41</page-num>
<header>DIO'S ROMAN HISTORY | BOOK XII</header>
<sig>40-41</sig>

<column-break/>

**Zonaras 8, 19-20.**

ἤπειρον καὶ ὑπὲρ τὴν Μακεδονίαν τήν τε Θράκην τὴν ἐντὸς τοῦ Αἵμου καὶ τὴν πρὸς τῇ Ῥοδόπῃ, καὶ ἔστιν ἐν τῷ μέσῳ τούτων τῶν ὀρῶν καὶ τῶν Ἄλπεων.

<column-break/>

**Zonaras 8, 19-20.**

interior of the mainland and to the region above Macedonia and the part of Thrace lying this side of Haemus and next to Rhodope. It lies between these mountains and the Alps, also between the river Aenus and the Ister, extending as far as the Euxine Sea.`;

describe('the Loeb cut (cutAtColumnBreak)', () => {
  it('cuts a two-column frame at its one column-break, each leaf with its own number, language and header', () => {
    const t = stage.cutAtColumnBreak(APPIAN_40);
    expect(t.kind).toBe('cut');
    expect(t.left).toContain('<page-num>70</page-num>');
    expect(t.right).toContain('<page-num>71</page-num>');
    expect(t.left).toContain('<language>Ancient Greek</language>');
    expect(t.right).toContain('<language>English</language>');
    expect(t.left).toContain("<header>APPIAN'S ROMAN HISTORY, BOOK X</header>");
    expect(t.right).toContain('<header>THE ILLYRIAN WARS</header>');
    for (const side of [t.left, t.right]) {
      expect(side).toContain('<scan-quality>good</scan-quality>');
      expect(side).toContain('<page-type>text</page-type>');
      expect(side).toContain('<columns>1</columns>');
      expect(side).not.toContain('<column-break/>');
    }
    expect(t.left).toContain('πεζοῖς καὶ ἱππεῦσιν');
    expect(t.left).not.toContain('When the Illyrians');
    expect(t.right).toMatch(/When the Illyrians[\s\S]*<vocab>/);
    // Each leaf is now what the census and the reader take it for.
    expect(facing.leafRole(t.left)).toBe('original');
    expect(facing.leafRole(t.right)).toBe('translation');
    expect(facing.isFacingPair({ page_number: 1, ocr: { data: t.left } }, { page_number: 2, ocr: { data: t.right } })).toBe(true);
  });

  it('reads a Latin side with English footnotes as the original, and a centred English heading as English', () => {
    const t = stage.cutAtColumnBreak(FRIENDS_41);
    expect(t.kind).toBe('cut');
    expect(t.roles).toEqual(['original', 'translation']);
    expect(t.left).toContain('<language>Latin</language>');
    expect(t.right).toContain('<language>English</language>');
    expect(facing.leafRole(t.left)).toBe('original');
  });

  it('does not cut a frame that reads English, then the original: its leaves are read fresh', () => {
    const t = stage.cutAtColumnBreak(SUETONIUS_202);
    expect(t.kind).toBe('shape');
    expect(t.why).toMatch(/not original then English/);
    expect(stage.leavesForFrame({ fold: 500, ocr: SUETONIUS_202, sides: 'lr', cutAt: 'column-break' }).map((l) => l.ocr)).toEqual([null, null]);
  });

  it('does not cut a frame with two column-breaks', () => {
    expect(stage.cutAtColumnBreak(DIO_26)).toEqual({ kind: 'shape', why: '2 column-breaks' });
    expect(stage.leavesForFrame({ fold: 500, ocr: DIO_26, sides: 'lr', cutAt: 'column-break' }).map((l) => l.ocr)).toEqual([null, null]);
  });

  it('does not cut without two printed numbers in sequence, a named original language, or a two-column read', () => {
    expect(stage.cutAtColumnBreak(APPIAN_40.replace('70, 71', '70')).why).toMatch(/page-num "70"/);
    expect(stage.cutAtColumnBreak(APPIAN_40.replace('70, 71', '70, 73')).why).toMatch(/not two numbers in sequence/);
    expect(stage.cutAtColumnBreak(APPIAN_40.replace('Ancient Greek, English', 'English')).why).toMatch(/names no original language/);
    expect(stage.cutAtColumnBreak(APPIAN_40.replace('<columns>2</columns>', '<columns>1</columns>')).why).toMatch(/not <columns>2/);
    expect(stage.cutAtColumnBreak(APPIAN_40.replace('<column-break/>', '<page-break/>')).why).toMatch(/page-break/);
    expect(stage.cutAtColumnBreak('')).toEqual({ kind: 'none' });
  });

  // Moralia 2 (69b21e66…) printed pp. 24–25: each column carries its own <page-num>, and the right one its own <header>.
  // Before #1256 follow-up (b) this read as page-num "24" and both leaves went for a fresh read, which the filter refused.
  const MORALIA_24 = `<language>Ancient Greek, English</language>
<page-type>text</page-type>
<columns>2</columns>
<page-num>24</page-num>
<header>PLUTARCH'S MORALIA</header>

ἰδίᾳ καὶ θεραπεύων. Ποστουμίαν δὲ τὸ γελᾶν προχειρότερον καὶ λαλιᾷ χρῆσθαι θρασυτέρᾳ πρὸς ἄνδρας διέβαλεν, ὥστε κριθῆναι φθορᾶς. εὑρέθη μὲν οὖν καθαρὰ τῆς αἰτίας, ἀπολύσας δ᾽ αὐτὴν ὁ ἀρχιερεὺς Σπόριος Μινούκιος ὑπέμνησε μὴ χρῆσθαι λόγοις ἀσεμνοτέροις τοῦ βίου.

<column-break/>

<page-num>25</page-num>
<header>HOW TO PROFIT BY ONE'S ENEMIES, 89-90</header>

interviews with her and paid her much attention. Again, Postumia's ready laughter and overbold talk in men's company put her under unjust suspicion, so that she was tried for unchastity. She was found innocent of the charge, but in dismissing her the Pontifex Maximus reminded her not to use words less decorous than her life.`;

  it('cuts the per-column shape: the right column\'s own <page-num> and <header> go to the right leaf', () => {
    const r = stage.cutAtColumnBreak(MORALIA_24);
    expect(r.kind).toBe('cut');
    expect(r.left).toContain('<page-num>24</page-num>');
    expect(r.left).toContain("<header>PLUTARCH'S MORALIA</header>");
    expect(r.left).not.toContain('HOW TO PROFIT');
    expect(r.right).toContain('<page-num>25</page-num>');
    expect(r.right).toContain("<header>HOW TO PROFIT BY ONE'S ENEMIES, 89-90</header>");
    expect(r.right).not.toContain('MORALIA');
    expect(r.right).toContain('<language>English</language>');
    expect((r.right.match(/<page-num>/g) || []).length).toBe(1);
    expect(r.right.trim().endsWith('than her life.')).toBe(true);
    // only a right header (no own number): the frame's number pair still decides, the header goes right
    const headerOnly = APPIAN_40.replace('<column-break/>\n\n', '<column-break/>\n\n<header>THE ILLYRIAN WARS</header>\n');
    const h = stage.cutAtColumnBreak(headerOnly);
    expect(h.kind).toBe('cut');
    expect(h.right).toContain('<header>THE ILLYRIAN WARS</header>');
    expect(h.left).toContain("<header>APPIAN'S ROMAN HISTORY, BOOK X</header>");
  });

  it('gives the frame head to the left leaf only when the right column has its own number, and keeps a second right header as body', () => {
    const noOwnHeader = MORALIA_24.replace("<header>HOW TO PROFIT BY ONE'S ENEMIES, 89-90</header>\n", '');
    const r = stage.cutAtColumnBreak(noOwnHeader);
    expect(r.kind).toBe('cut');
    expect(r.left).toContain("<header>PLUTARCH'S MORALIA</header>");
    expect(r.right).not.toContain('<header>');
    const twoPart = MORALIA_24.replace("<header>PLUTARCH'S MORALIA</header>", "<header>PLUTARCH'S MORALIA / HOW TO PROFIT</header>");
    expect(stage.cutAtColumnBreak(twoPart).left).toContain("<header>PLUTARCH'S MORALIA</header>");
    const second = MORALIA_24.replace("89-90</header>\n", "89-90</header>\n<header>CHAP. III</header>\n");
    expect(stage.cutAtColumnBreak(second).right).toContain('<header>CHAP. III</header>');
  });

  it('does not cut a per-column frame whose numbers are missing or out of sequence', () => {
    expect(stage.cutAtColumnBreak(MORALIA_24.replace('<page-num>25</page-num>', '<page-num>27</page-num>')).why).toMatch(/page-num "24, 27"/);
    expect(stage.cutAtColumnBreak(MORALIA_24.replace('<page-num>24</page-num>\n', '')).why).toMatch(/not two numbers in sequence/);
    expect(stage.cutAtColumnBreak(MORALIA_24.replace('<page-num>24</page-num>', '<page-num>24, 25</page-num>')).why).toMatch(/not two numbers in sequence/);
  });

  it('is opt-in: the default cut is still the <page-break/>', () => {
    expect(stage.leavesForFrame({ fold: 500, ocr: APPIAN_40, sides: 'lr' }).map((l) => l.ocr)).toEqual([null, null]);
    const leaves = stage.leavesForFrame({ fold: 500, ocr: APPIAN_40, sides: 'lr', cutAt: 'column-break' });
    expect(leaves.map((l) => [l.side, l.text_from])).toEqual([['left', 'column-break'], ['right', 'column-break']]);
    expect(leaves[0].ocr).toContain('<page-num>70</page-num>');
    // sides null (unsure): both read fresh; a frame kept whole keeps its whole text.
    expect(stage.leavesForFrame({ fold: 500, ocr: APPIAN_40, sides: null, cutAt: 'column-break' }).map((l) => l.ocr)).toEqual([null, null]);
    expect(stage.leavesForFrame({ fold: null, ocr: APPIAN_40, cutAt: 'column-break' })[0].ocr).toContain('<column-break/>');
  });
});

describe('the swap on a facing edition (swapTranslatable facing)', () => {
  const t = stage.cutAtColumnBreak(APPIAN_40);
  const leaf = (n: number, ocr: string) => ({ id: `l${n}`, page_number: stage.stagedPageNumber(n), staged_split: { run: 'r', leaf: n, frame_id: 'f1' }, ocr: { data: ocr } });
  const greek = leaf(1, t.left);
  const english = leaf(2, t.right);
  const book = { language: 'Greek' };

  it('a Greek book\'s original and English leaves wait for English unless the book is a facing edition', () => {
    const plain = stage.swapTranslatable({ book, isTranslatablePage, sameLanguageReason });
    expect(stage.leafNeeds(greek, plain)).toBe('translation');
    const fe = stage.swapTranslatable({ book, isTranslatablePage, sameLanguageReason, facing: true });
    expect(fe(greek)).toEqual({ ok: false, reason: 'facing-edition' });
    expect(stage.leafNeeds(greek, fe)).toBeNull();
    expect(stage.leafNeeds(english, fe)).toBeNull();
  });

  it('a leaf too short to have a role is judged as before', () => {
    const plain = stage.swapTranslatable({ book, isTranslatablePage, sameLanguageReason });
    const fe = stage.swapTranslatable({ book, isTranslatablePage, sameLanguageReason, facing: true });
    const short = leaf(3, '<language>Ancient Greek</language>\n\nΠΛΟΥΤΑΡΧΟΥ ΒΙΟΙ. ΘΗΣΕΥΣ ΚΑΙ ΡΩΜΥΛΟΣ. ' + 'ὥσπερ ἐν ταῖς γεωγραφίαις, ὦ Σόσσιε Σενεκίων, οἱ ἱστορικοὶ τὰ διαφεύγοντα. ');
    expect(facing.leafRole(short.ocr.data)).toBeNull();
    expect(fe(short)).toEqual(plain(short));
  });
});

describe('the census rule shared by loeb-facing-census.mjs and split-swap.mjs (facingCensus)', () => {
  const t = stage.cutAtColumnBreak(APPIAN_40);
  const leaves = (n: number, w = 1500, h = 2100) => Array.from({ length: n * 2 }, (_, i) => ({
    page_number: i + 1, image_width: w, image_height: h,
    ocr: { data: (i % 2 ? t.right : t.left).replace(/<page-num>\d+/, `<page-num>${100 + i}`) },
  }));

  it('flags cut Loeb leaves as a facing edition, and only in the public-domain years', () => {
    const c = facing.facingCensus(leaves(20));
    expect(c).toMatchObject({ original_leaves: 20, english_leaves: 20, pairs: 20, spreads: false, facing: true });
    expect(facing.facingEligible(c, 1912)).toBe(true);
    expect(facing.facingEligible(c, 1969)).toBe(false);
    expect(facing.facingEligible(c, null)).toBe(false);
  });

  it('calls landscape leaves, or uncut two-number frames, spreads', () => {
    expect(facing.facingCensus(leaves(20, 3000, 2100))).toMatchObject({ spreads: true, facing: false });
    const frames = Array.from({ length: 30 }, (_, i) => ({ page_number: i + 1, ocr: { data: APPIAN_40.replace('70, 71', `<page-num>${2 * i}</page-num> <page-num>${2 * i + 1}`) } }));
    expect(facing.facingCensus(frames).spreads).toBe(true);
    expect(facing.facingCensus(leaves(19)).facing).toBe(false);
  });

  it('reads the year from `year`, else `published`', () => {
    expect(facing.publicationYear({ year: 1916 })).toBe(1916);
    expect(facing.publicationYear({ published: 'London: Heinemann, 1925' })).toBe(1925);
    expect(facing.publicationYear({})).toBeNull();
  });
});
