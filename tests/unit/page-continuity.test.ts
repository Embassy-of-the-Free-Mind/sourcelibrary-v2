import { describe, it, expect } from 'vitest';
import { pageContinuity, continuityHint } from '@/lib/page-continuity';
import fixtures from '../fixtures/page-continuity.json';
import report30 from '../fixtures/page-continuity-report-30.json';

// Every fixture is REAL, FULL page text captured from production Mongo on
// 2026-08-05 (see tests/fixtures/page-continuity.json, written by a script that
// applied stripEditorialWrappers — the same treatment the quote API gives text
// before serving it). Nothing is hand-written toward a wanted verdict, which is
// the failure recorded in .claude/docs/invariants/tests-that-are-not-guards.md:
// a fixture drafted after the answer is known reaches that answer by whichever
// path is available, and you never learn which.
//
// An earlier draft of this file DID paraphrase these pages down to ~170 chars
// for readability. Three tests failed — the elided text fell under the 200-char
// prose floor — and the temptation was to lower the floor to make them pass.
// That would have been tuning the code to fit invented evidence. Captured the
// real pages instead; the floor is unchanged.

const { p46, p47, p48, self_contained } = fixtures.thibault;
const arabic = fixtures.arabic.p7;

describe('pageContinuity', () => {
  it('catches a word split by a hyphen at the foot of the page', () => {
    // Thibault p46 ends "…the guide of our move-", and "movements" opens p47.
    const c = pageContinuity(p46);
    expect(c.hyphen_split_at_end).toBe(true);
    expect(c.continues_on_next).toBe(true);
    // p46 opens under a <header>TABLE I.</header> on "Circle No. 5" — a caption,
    // not a continuation. The two edges are judged independently, and a run-on
    // ending must never imply a run-on opening.
    expect(c.continues_from_previous).toBe(false);
  });

  it('catches the far half of that split word, and p47 running on in turn', () => {
    const c = pageContinuity(p47);
    expect(c.continues_from_previous).toBe(true);
    expect(c.continues_on_next).toBe(true);
    expect(c.hyphen_split_at_end).toBe(false); // ends on a comma, not a hyphen
  });

  it('catches a page opening mid-clause', () => {
    // p48 opens "that might arise from it…" — the clause began on p47.
    expect(pageContinuity(p48).continues_from_previous).toBe(true);
  });

  // The case that exposed a systematic false negative while this was being
  // written, and the reason page furniture is stripped before the edge test.
  // Thibault p61 opens:
  //     BOOK ONE
  //
  //     and of their interpretations, to demonstrate the true proportions…
  // The prose plainly continues from p60. A naive "starts with a capital" test
  // sees the running head and reports a clean opening. Most pages in most scans
  // carry a running head, so this was not an edge case — it was the common case.
  it('sees through a running head to the prose underneath', () => {
    expect(self_contained.startsWith('BOOK ONE')).toBe(true); // fixture really is head-first
    expect(pageContinuity(self_contained).continues_from_previous).toBe(true);
  });

  // The negative control that matters most. If this goes true, the flag fires on
  // ordinary pages, callers learn to ignore it, and the signal is worse than
  // nothing — one that cries wolf on 7 boundaries in 8 is noise.
  it('stays silent at an ending that closes cleanly', () => {
    // p61 ends "…will find in effect and with admiration." — a full stop.
    const c = pageContinuity(self_contained);
    expect(c.continues_on_next).toBe(false);
    expect(c.hyphen_split_at_end).toBe(false);
  });

  it('makes no case-based claim about a caseless script', () => {
    // The Arabic page ends "…من ان" with no terminal mark, so a naive
    // missing-punctuation rule would call it a run-on. We decline: in a script
    // with no case there is no corroborating signal, and a confident wrong
    // answer is worse than none.
    const c = pageContinuity(arabic);
    expect(/[\p{Ll}\p{Lu}]/u.test(arabic)).toBe(false); // fixture really is caseless
    expect(c.continues_on_next).toBe(false);
    expect(c.continues_from_previous).toBe(false);
  });

  // Production serves this text through markForExport (src/lib/provenance.ts),
  // which threads zero-width characters through it as the provenance mark. Those
  // are invisible, so a page ending "our move-" arrives ending in a zero-width
  // joiner and a naive /-$/ reports a clean break. This is not theoretical: the
  // flags came back all-false on a preview deploy while 10/10 tests were green,
  // because the tests ran on pre-mark text straight out of Mongo.
  it('sees through the zero-width provenance mark', () => {
    const ZWJ = '‍', ZWSP = '​', BOM = '﻿';
    const marked = p46 + ZWJ + ZWSP + BOM;
    expect(/[​-‏⁠-⁤﻿]/.test(marked)).toBe(true); // really is marked
    const c = pageContinuity(marked);
    expect(c.hyphen_split_at_end).toBe(true);
    expect(c.continues_on_next).toBe(true);
  });


  // THE REGRESSION. Reported from a live session against the deployed tool:
  // get_quote on p.269 of the Taylor Ethics said continues_from_previous:false
  // on a page opening "dom from pain" — the tail of "the prudent man pursues a
  // free-" on p.268. The most mechanically detectable case the feature exists
  // for, and it was the one it missed.
  //
  // Cause: stripInlineNoise removes `>` to kill markdown blockquote markers,
  // and `>` also closes every tag. Run first, it turned
  // `<page-num>276</page-num>` into `<page-num276</page-num`, after which the
  // furniture regex could not match and the head was never reached.
  //
  // Every existing fixture used a BARE running head ("BOOK ONE"), which the
  // uppercase-line branch catches with no tag involved — so the tagged path had
  // no coverage at all and 11 green tests said nothing about it.
  it('sees through TAGGED page furniture, not just bare running heads', () => {
    const p269 =
      '<page-num>276</page-num>\n<header>THE NICOMACHEAN BOOK VII.</header>\n\n' +
      'dom from pain, and not what is pleasant; for pleasure is not a generation, ' +
      'nor is it always accompanied by generation, but it is an energy and an end. ' +
      'Nor does it arise when we are being filled, but when we are exercising some ' +
      'power. Its end is not always something other than itself, but only in the ' +
      'case of those who are being led to the perfecting of their nature.';
    const c = pageContinuity(p269);
    expect(c.continues_from_previous, 'page opens mid-word after a tagged header').toBe(true);
  });

  it('sees a hyphen split through a TAGGED trailing block', () => {
    const p268 =
      '<page-num>275</page-num>\n<header>CHAP. XI. ETHICS.</header>\n\n' +
      'The discussion of pleasure follows, since it is proper to one who philosophises ' +
      'about political science to consider it. Some say that no pleasure is a good, ' +
      'either essentially or accidentally, and that the temperate man avoids pleasures. ' +
      'Furthermore, the prudent man pursues a free-';
    const c = pageContinuity(p268);
    expect(c.hyphen_split_at_end, 'trailing hyphen after a tagged header block').toBe(true);
    expect(c.continues_on_next).toBe(true);
  });

  it('declines to judge text too short to be prose', () => {
    // Real shape: a Chinese page whose entire stripped content was "道\n蔵\n1".
    expect(pageContinuity('道\n蔵\n1').continues_on_next).toBe(false);
    expect(pageContinuity('TABLE I.').continues_on_next).toBe(false);
    expect(pageContinuity('').continues_on_next).toBe(false);
    expect(pageContinuity(null).continues_on_next).toBe(false);
    expect(pageContinuity(undefined).continues_on_next).toBe(false);
  });
});

describe('continuityHint', () => {
  it('says nothing when both edges are clean', () => {
    // Constructed from the predicate's own output shape rather than a page, so
    // this states the contract even if no such page existed.
    expect(
      continuityHint(
        { continues_from_previous: false, continues_on_next: false, hyphen_split_at_end: false },
        12
      )
    ).toBeNull();
  });

  it('does not guess a neighbour\'s number: the next scan is not always the next leaf (v3#594)', () => {
    // Kepler, Harmonices mundi: scan 331 is a second capture of scan 329 and the reader skips it.
    // The hint used to say "continues on p.N+1" from the scan number alone.
    const hint = continuityHint(pageContinuity(p47), 47);
    expect(hint).not.toMatch(/p\.\d/);
    expect(hint).toContain('the leaf before');
    expect(hint).toContain('the next leaf');
    expect(hint).toContain('context: true');
  });

  it('names the leaves the context holds, and does not ask for the context again', () => {
    const hint = continuityHint(pageContinuity(p47), 330, { previous: 329, next: 333 });
    expect(hint).toContain('p.329 (context.previous_page)');
    expect(hint).toContain('p.333 (context.next_page)');
    expect(hint).not.toContain('p.331');
    expect(hint).not.toContain('context: true');
  });

  it('points only forward when only the ending runs on, and calls out the split word', () => {
    const hint = continuityHint(pageContinuity(p46), 46);
    expect(hint).toContain('the next leaf');
    expect(hint).toContain('split');
    expect(hint).toContain('foot of p.46');
    expect(hint).not.toContain('the leaf before');
  });

  it('says so when the context was asked for and holds no text for that side', () => {
    const hint = continuityHint(pageContinuity(p46), 46, { previous: 45, next: null });
    expect(hint).toContain('the next leaf, for which the context holds no text');
    expect(hint).not.toContain('context: true');
  });
});

describe('the hyphen signal is read from the ORIGINAL, not the translation', () => {
  // Reported twice, on two books and two languages (#3653 follow-ups #3 and #4):
  // hyphen_split_at_end "appears never to fire". The cause is that a TRANSLATOR
  // RESOLVES HYPHENS — the line-break hyphen is a fact about the printed page,
  // and the English rendering of that page simply carries the whole word. The
  // flag was being tested against the one text in which it can never appear.
  //
  // Text below is the real Diogenes Laertius p.33 (book 6993882874305116d72cf9f3),
  // trimmed. The Greek breaks ἐγέ-/-νετο across the leaf; the English does not.
  const body = 'He judged the case of a friend according to the law. '.repeat(6);
  const translation = `${body}He was most reputable among the Greeks.\n\n<margin></margin>\nThe level\n</margin>`;
  const original = `${body}εὐδοξότατος δὲ μάλιστα παρὰ τοῖς ἕλλησιν ἐγέ-\n\n<margin>\nἡ στάθμη\n</margin>`;

  it('does not fire on the translation alone — the hyphen is not there to find', () => {
    expect(pageContinuity(translation).hyphen_split_at_end).toBe(false);
  });

  it('fires when the original is supplied', () => {
    expect(pageContinuity(translation, original).hyphen_split_at_end).toBe(true);
  });

  it('carries the split through to continues_on_next', () => {
    // Without the original this page looks self-contained: the English ends on
    // a full stop. That is the misleading case the flag exists to catch.
    expect(pageContinuity(translation).continues_on_next).toBe(false);
    expect(pageContinuity(translation, original).continues_on_next).toBe(true);
  });

  it('steps past a trailing <margin> gloss to reach the hyphen', () => {
    // The gloss sits AFTER the hyphenated word in the markup, so a naive tail
    // read sees "ἡ στάθμη" and concludes the page ends cleanly.
    expect(pageContinuity(translation, original).hyphen_split_at_end).toBe(true);
  });

  it('falls back to the served text when there is no separate original', () => {
    // Monolingual books pass the same string twice, or only one; behaviour must
    // not change for them.
    const mono = `${body}the prudent man pursues a free-`;
    expect(pageContinuity(mono).hyphen_split_at_end).toBe(true);
    expect(pageContinuity(mono, null).hyphen_split_at_end).toBe(true);
  });
});

/**
 * The translator's ellipsis marker (#3721).
 *
 * Fixtures captured from production, not drafted: Taylor 1818 Nicomachean Ethics
 * pp.45-47. The reporter gave eight datapoints across five books and five
 * layouts, and also retracted their own earlier theory that hyphen resolution
 * was the cause — the mechanism is that the translation layer appends an
 * ellipsis where a sentence runs off the leaf, and TERMINAL contained both the
 * ellipsis and the dot. The marker meaning INCOMPLETE made the detector say
 * COMPLETE.
 */
describe('pageContinuity — an edge ellipsis is a continuation marker', () => {
  const { p45, p46, p47 } = fixtures.ellipsis_marker;

  it('reads a page ending on an appended ellipsis as continuing', () => {
    // p.46 ends `…a conscious awareness of such energy..."` — inside a block
    // quote, so the marker is followed by a closing quotation mark.
    expect(pageContinuity(p46.translation, p46.original).continues_on_next).toBe(true);
    expect(pageContinuity(p47.translation, p47.original).continues_on_next).toBe(true);
  });

  it('reads a page opening on an ellipsis as continued-from', () => {
    expect(pageContinuity(p46.translation, p46.original).continues_from_previous).toBe(true);
  });

  it('leaves a page ending on a bare word alone', () => {
    // p.45 ends "…displeasing to a common nature, but" and always worked. The
    // fix must not be doing the work of the existing rule.
    expect(pageContinuity(p45.translation, p45.original).continues_on_next).toBe(true);
  });

  it('satisfies the reporter\'s invariant across the captured run', () => {
    // For adjacent pages, N.continues_on_next must equal N+1.continues_from_previous.
    // This is the assertion that makes the class visible rather than one page.
    const c45 = pageContinuity(p45.translation, p45.original);
    const c46 = pageContinuity(p46.translation, p46.original);
    const c47 = pageContinuity(p47.translation, p47.original);
    expect(c45.continues_on_next).toBe(c46.continues_from_previous);
    expect(c46.continues_on_next).toBe(c47.continues_from_previous);
  });

  it('still reports a self-contained page as self-contained', () => {
    // Guard against the fix turning into "everything continues". A real page
    // that ends on a full stop with no ellipsis must stay false.
    expect(pageContinuity(self_contained).continues_on_next).toBe(false);
  });
});

/**
 * The case #3723 left open on #3721: a page that ENDS, followed by a note.
 *
 * Fixtures captured from production on 2026-10-11 (see _trailing_note_note in
 * the fixture file) before these assertions were written.
 */
describe('pageContinuity — a note at the foot is not the end of the sentence', () => {
  const { p98, p99 } = fixtures.trailing_note;

  it('the fixture really ends on a note, after a full stop', () => {
    // If a re-translation ever drops the note, the tests below pass for a
    // different reason and stop guarding anything.
    expect(p98.translation.endsWith('</note>')).toBe(true);
    expect(p98.translation).toMatch(/the teachings of Geometry\. <note>[^<]*<\/note>$/);
  });

  it('reads a complete epigram above a translator note as complete', () => {
    const c = pageContinuity(p98.translation, p98.original);
    expect(c.continues_on_next).toBe(false);
    expect(continuityHint(c, 98)).toBeNull();
  });

  it('agrees with the page that follows', () => {
    const c98 = pageContinuity(p98.translation, p98.original);
    const c99 = pageContinuity(p99.translation, p99.original);
    expect(c98.continues_on_next).toBe(c99.continues_from_previous);
  });

  it('still reports a sentence that breaks off above a note', () => {
    // The guard against "a note means the page ended". The note is removed and
    // the words before it are judged; they are not assumed to be a sentence.
    const cut = p98.translation.replace('the teachings of Geometry. <note>', 'the teachings of <note>');
    expect(cut).not.toBe(p98.translation);
    expect(pageContinuity(cut, p98.original).continues_on_next).toBe(true);
  });

  it('keeps the word inside an inline tag, and drops the tag', () => {
    const body = self_contained.replace(/\s+\S+$/, '');
    expect(pageContinuity(`${body} the <term>lapis</term>.`).continues_on_next).toBe(false);
    expect(pageContinuity(`${body} the <term>lapis</term>`).continues_on_next).toBe(true);
  });
});

/**
 * Malformed editorial markup (#3698). The write-time repair postdates a good many
 * served pages, so the reader has to cope with what is stored.
 */
describe('pageContinuity — malformed furniture tags', () => {
  // Captured 2026-10-12, verbatim (see _split_margin_note in the fixture file).
  // Verdicts checked against origin/main before the change: p374 and p667 both
  // returned continues_from_previous: false.
  const { p374, p667 } = fixtures.split_margin;

  it('reads past a split marginal note at the head, to the body below it', () => {
    // "<margin></margin>\nIt also appears\nthat the eidola … foretell\nfuture
    // events.\n</margin>\n\n...and many connections, not a manifest sign"
    // The note opens on a capital; the body opens on the translator's ellipsis.
    expect(pageContinuity(p374.translation, p374.original).continues_from_previous).toBe(true);
    // "<header>…</header>\n\n<margin></margin>\n<unclear>What matter in
    // potentiality is.</unclear>\n</margin>\nthe spiritual receptacle and anchor"
    expect(pageContinuity(p667.translation, p667.original).continues_from_previous).toBe(true);
  });

  // The remaining shapes are built by attaching a broken tag to a real page.
  // What is asserted is that the verdict does not MOVE, never what it is: the
  // page's own words are untouched, so its edges are the same edges.
  const real = pageContinuity(p47);
  const NOTE = 'A gloss in the margin.';

  it('does not let an orphan closer at the foot take the body above it', () => {
    // Paired with the nearest opener, the stray </margin> swallowed everything
    // after the genuine note, and the page was judged on what stood before it.
    const cut = p47.indexOf('\n\n', 400);
    const page = `${p47.slice(0, cut)}\n\n<margin>${NOTE}</margin>${p47.slice(cut)}\n</margin>`;
    expect(pageContinuity(page)).toEqual(real);
    expect(pageContinuity(`${p47}\n</margin>`)).toEqual(real);
  });

  it('does not let an unclosed opener at the head borrow a later closer', () => {
    // The opener never closes; the nearest </margin> is a later note's. Taken as
    // a pair, they hid the opening words and the page was judged from mid-leaf.
    const cut = p47.lastIndexOf('\n\n');
    const later = `${p47.slice(0, cut)}\n\n<margin>${NOTE}</margin>${p47.slice(cut)}`;
    expect(pageContinuity(`<margin>${later}`)).toEqual(real);
  });

  it('drops a stray closer at the head', () => {
    expect(pageContinuity(`</margin>\n${p47}`)).toEqual(real);
  });

  it('strips a note that carries a note of its own, whole', () => {
    // The shape of Solovyov p.67 (69ade9b4bbdf273192a474bc): a footnote with a
    // translator's note inside it. Nearest-opener pairing cut it at the inner one.
    const nested = `<note>A footnote, <note>original: "i.e."</note> which ends in a full stop.</note>`;
    expect(pageContinuity(`${p47}\n\n${nested}`)).toEqual(real);
    expect(pageContinuity(`${nested}\n\n${p47}`)).toEqual(real);
  });

  it('treats a split note at the foot as one note', () => {
    expect(pageContinuity(`${p47}\n\n<margin></margin>\n${NOTE}\n</margin>`)).toEqual(real);
  });
});

describe('pageContinuity — cost', () => {
  it('judges a page of short capital lines in linear time', () => {
    // Herculaneum papyrus transcription, 1,018 characters. The trailing
    // furniture regex backtracked exponentially on it: 53.7 s for this one
    // call, in the request path of get_quote. Checked with the regex restored:
    // this test fails after 53.6 s, and nothing else in the file notices.
    const { p41 } = fixtures.caps_lines;
    const started = performance.now();
    const c = pageContinuity(p41.translation, p41.original);
    expect(performance.now() - started).toBeLessThan(250);
    expect(c.hyphen_split_at_end).toBe(false);
  });
});

// v3#30: a member's report of pages where both flags said "no" above text that
// runs on. Full pages captured from production on 2026-11-13, before these
// assertions were written. Each `it` names the shape; the two controls are
// report lines where the flag was already right and must stay so.
describe('pageContinuity — both flags said no where the text runs on (v3#30)', () => {
  const flags = (p: { translation: string | null; original: string | null }) =>
    pageContinuity(p.translation ?? p.original, p.original);

  it('reads the body above a printed footnote at the foot', () => {
    // Phantasms of the Living II p.13: "…relatives and acquaintances" / "^1 Some of these cases…"
    expect(flags(report30.phantasms_45).continues_on_next).toBe(true);
  });

  it('cuts at the FIRST footnote when the foot carries two', () => {
    // Same book, p.20: "…even if it stood" / "^1 This number is derived thus…" /
    // "^2 Thus it would be…". p.21 opens "alone, would be very great."
    expect(flags(report30.phantasms_52).continues_on_next).toBe(true);
  });

  it("finds the translator's opening ellipsis under an untagged running head", () => {
    // "# ON THE MOTIONS OF THE STAR MARS" / <margin> / "...the hypothesis found"
    expect(flags(report30.kepler_an_158).continues_from_previous).toBe(true);
    // "Pratyabhijñā-Hṛdayam [Sutra 12]" / "...Such performance"; a caseless original
    expect(flags(report30.ksemaraja_38).continues_from_previous).toBe(true);
    // "LIBER SEXTVS. 57" / "[Right Column - Latin Text]" / "A ...fleeing to our"
    expect(flags(report30.plotinus_101).continues_from_previous).toBe(true);
  });

  it('control: a catchword at the foot is not a run-on', () => {
    // Astronomia nova p.114 ends "…136,409." and the catchword "Sed cum" opens a
    // new sentence overleaf. The report read the catchword as a broken sentence.
    expect(flags(report30.kepler_an_158).continues_on_next).toBe(false);
  });

  it('reads a lowercase Latin opening the translation capitalised', () => {
    // Latin: "atque omnem prorsus viam…"; English: margin notes, then "Those who say…"
    expect(flags(report30.plotinus_258).continues_from_previous).toBe(true);
  });

  it('reads an original that ends on a comma where the translation closed the sentence', () => {
    // Greek: "…ταῦτ’ ἀκούοντες," above the apparatus; English: "…when they hear this?"
    expect(flags(report30.burnet_296).continues_on_next).toBe(true);
    // Latin column: "…aſcendet in mentē,"; English: "…but very few use."
    expect(flags(report30.plotinus_101).continues_on_next).toBe(true);
  });

  it('control: a page that ends on a complete sentence in both texts stays clean', () => {
    // Republic 518b-c: "For they do say that, he said." The argument goes on; the sentence does not.
    expect(flags(report30.burnet_293).continues_on_next).toBe(false);
  });
});
