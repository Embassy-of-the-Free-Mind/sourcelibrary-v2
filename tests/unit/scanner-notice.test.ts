import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs module
import { holdBlocksMark, matchScannerNotice, noticeBody, planScannerMarks } from '../../scripts/lib/scanner-notice.mjs';

const GOOGLE_EN = `This is a digital copy of a book that was preserved for generations on library shelves before it was carefully scanned by Google as part of a project to make the world's books discoverable online.
It has survived long enough for the copyright to expire and the book to enter the public domain.
Usage guidelines
Google is proud to partner with libraries to digitize public domain materials and make them widely accessible.
About Google Book Search
at http://books.google.com/`;
const GOOGLE_DE = `Dies ist ein digitales Exemplar eines Buches, das seit Generationen in den Regalen der Bibliotheken aufbewahrt wurde, bevor es von Google im Rahmen eines Projekts, mit dem die Bücher dieser Welt online verfügbar gemacht werden sollen, sorgfältig gescannt wurde.
Nutzungsrichtlinien
Google ist stolz, mit Bibliotheken in partnerschaftlicher Zusammenarbeit öffentlich zugängliches Material zu digitalisieren.`;
const GOOGLE_FR = `Ceci est une copie numérique d'un ouvrage conservé depuis des générations dans les rayonnages d'une bibliothèque avant d'être numérisé avec précaution par Google.
Consignes d'utilisation
Google est fier de travailler en partenariat avec des bibliothèques.`;
const GOOGLE_IT = `Si tratta della copia digitale di un libro che per generazioni è stato conservata negli scaffali di una biblioteca prima di essere digitalizzato da Google.
Linee guida per l'utilizzo
Google è orgogliosa di essere il partner delle biblioteche.`;
const GOOGLE_SHORT = 'This is a reproduction of a library book that was digitized by Google as part of an ongoing effort to preserve the information in books and make it universally accessible. https://books.google.com/books?id=abc Google Books';
const IA_SHEET = 'Digitized by the Internet Archive in 2015 with funding from the University of Toronto https://archive.org/details/considerations00dula';
const CORNELL = 'The original of this book is in the Cornell University Library. There are no known copyright restrictions in the United States on the use of the text. http://www.archive.org/details/cu31924029';

describe('matchScannerNotice: the notices themselves', () => {
  it.each([
    ['English', GOOGLE_EN, { kind: 'google', lang: 'en' }],
    ['German', GOOGLE_DE, { kind: 'google', lang: 'de' }],
    ['French', GOOGLE_FR, { kind: 'google', lang: 'fr' }],
    ['Italian', GOOGLE_IT, { kind: 'google', lang: 'it' }],
    ['Google short form', GOOGLE_SHORT, { kind: 'google', lang: 'en-short' }],
    ['Internet Archive sheet', IA_SHEET, { kind: 'internet-archive' }],
    ['Cornell sheet', CORNELL, { kind: 'cornell' }],
  ])('%s', (_name, text, expected) => {
    expect(matchScannerNotice(text)).toEqual(expected);
  });

  it('reads through markup and the model\'s own description of the page', () => {
    expect(matchScannerNotice(`<page-type>text</page-type><meta>a notice</meta>\n# ${GOOGLE_EN}`)).toEqual({ kind: 'google', lang: 'en' });
  });
});

describe('matchScannerNotice: near misses stay in the book', () => {
  it.each([
    ['a preface quoting the opening sentence', 'In his preface the editor remarks that "this is a digital copy of a book that was preserved for generations on library shelves" is the phrase Google prints, and goes on to discuss the history of the library at length.'],
    ['the watermark on every leaf of a Google scan', 'CHAPTER IV. Of the Sympathy of Metals. Digitized by Google'],
    ['a library stamp page', 'Bibliotheca Regia Monacensis. Bayerische Staatsbibliothek München. Digitized by Google'],
    ['an acknowledgement of funding', 'This edition was prepared with funding from the National Endowment for the Humanities, to whom the editors are grateful.'],
    ['a HathiTrust header', 'Generated on 2021-03-01 GMT / Public Domain in the United States, Google-digitized / http://www.hathitrust.org/access_use#pd-us-google'],
    ['an Internet Archive credit above real text', `Digitized by the Internet Archive in 2015 with funding from the University of Toronto https://archive.org/details/x ${'Of the nature of the philosophers stone and the works of the ancient masters. '.repeat(4)}`],
    ['a page far longer than any notice', `${GOOGLE_EN} ${'The text of the book continues here at great length. '.repeat(150)}`],
  ])('%s', (_name, text) => {
    expect(matchScannerNotice(text)).toBeNull();
  });

  it('answers null for a page with no text', () => {
    expect(matchScannerNotice(null)).toBeNull();
    expect(noticeBody(undefined)).toBe('');
  });
});

// Transcriptions as stored on real pages (v3#1203): jstor-1767782 p1, the Septuagint and Loeb 168 sheets, Patrologia Graeca 52 p1, Stoll p1.
const JSTOR = `<image-desc size="small" type="symbol">JSTOR logo</image-desc>
Early Journal Content on JSTOR, Free to Anyone in the World
This article is one of nearly 500,000 scholarly works digitized and made freely available to everyone in the world by JSTOR.
Known as the Early Journal Content, this set of works include research articles, news, letters, and other writings published in more than 200 of the oldest leading academic journals. The works date from the mid-seventeenth to the early twentieth centuries.
We encourage people to read and share the Early Journal Content openly and to tell others that this resource exists. People may post this content online or redistribute in any way for non-commercial purposes.
Read more about Early Journal Content at http://about.jstor.org/participate-jstor/individuals/early-journal-content.
JSTOR is a digital library of academic journals, books, and primary source objects. JSTOR helps people discover, use, and build upon a wide range of content through a powerful research and teaching platform, and preserves this content for future generations. JSTOR is part of ITHAKA, a not-for-profit organization that also includes Ithaka S+R and Portico. For more information about JSTOR, please contact support@jstor.org.
<page-type>text</page-type>`;
const MICROSOFT = 'English Digitized for Microsoft Corporation by the Internet Archive in 2008. From University of Toronto. May be used for non-commercial, personal, research, or educational purposes, or any fair use. May not be indexed in a commercial service.';
const GOOGLE_SHORT_NO_LINK = '--- This is a reproduction of a library book that was digitized by Google as part of an ongoing effort to preserve the information in books and make it universally accessible.';
const GOOGLE_HEADINGS = 'Usage guidelines About Google Book Search http://books.google.com/';

describe('matchScannerNotice: sheets added in v3#1203', () => {
  it.each([
    ['JSTOR Early Journal Content sheet', JSTOR, { kind: 'jstor' }],
    ['Internet Archive sheet for Microsoft scans', MICROSOFT, { kind: 'internet-archive', lang: 'microsoft' }],
    ['Google short form without its link', GOOGLE_SHORT_NO_LINK, { kind: 'google', lang: 'en-short' }],
    ['Google notice read as its two headings', GOOGLE_HEADINGS, { kind: 'google', lang: 'en-headings' }],
    ['the headings without the link', 'Usage guidelines About Google Book Search', { kind: 'google', lang: 'en-headings' }],
  ])('%s', (_name, text, expected) => {
    expect(matchScannerNotice(text)).toEqual(expected);
  });
});

describe('matchScannerNotice: real pages that name Google, JSTOR, Microsoft or a library stay in the book', () => {
  it.each([
    ['a title page with the Microsoft watermark (Loeb 168 p5)', 'XENOPHON MEMORABILIA OECONOMICUS TRANSLATED BY E. C. MARCHANT HARVARD UNIVERSITY PRESS CAMBRIDGE, MASSACHUSETTS LONDON, ENGLAND Digitized by Microsoft ®'],
    ['a title page that names the library and Google', 'A HISTORY OF THE BODLEIAN LIBRARY, WITH AN ACCOUNT OF ITS BENEFACTORS FROM BODLEY TO THE GOOGLE BOOKS PROJECT. OXFORD: AT THE CLARENDON PRESS. MDCCCXC. Usage guidelines for readers are printed overleaf.'],
    ['a library bookplate (Patrologia Graeca 52 p2)', 'Harvard Divinity School Andover-Harvard Theological Library ---'],
    ['a reader\'s card from the holding library', 'This book is fragile. Please handle with care and do not photocopy. Duplicate pages can be obtained from the microfilm version available here at Tozzer.'],
    ['a model\'s summary of the notice instead of its words', 'Google books introductory notice (3 paragraphs), not transcribed. Usage guidelines text with four bulleted requests, not transcribed. About Google Book Search paragraph, not transcribed, with the address of the project and a request.'],
    ['an essay quoting the JSTOR sheet', `Early Journal Content on JSTOR, Free to Anyone in the World: as its sheet puts it, "this article is one of nearly 500,000 scholarly works digitized and made freely available". ${'The essay then turns to the history of the Philosophical Transactions and its readers. '.repeat(25)}`],
    ['the Microsoft sheet above a real title page', `${MICROSOFT} THE OLD TESTAMENT IN GREEK ACCORDING TO THE TEXT OF CODEX VATICANUS, SUPPLEMENTED FROM OTHER UNCIAL MANUSCRIPTS, WITH A CRITICAL APPARATUS CONTAINING THE VARIANTS OF THE CHIEF ANCIENT AUTHORITIES. CAMBRIDGE: AT THE UNIVERSITY PRESS. 1906.`],
    ['the Google short sentence above a real title page', `${GOOGLE_SHORT_NO_LINK} PATROLOGIAE CURSUS COMPLETUS, SERIES GRAECA, ACCURANTE J.-P. MIGNE, TOMUS LII. S. JOANNES CHRYSOSTOMUS. PARISIIS, 1862.`],
  ])('%s', (_name, text) => {
    expect(matchScannerNotice(text)).toBeNull();
  });
});

describe('planScannerMarks', () => {
  const row = (over: object) => ({ id: 'p1', page_number: 1, page_type: 'text', len: GOOGLE_EN.length, text: GOOGLE_EN, ...over });

  it('marks a notice, and counts one already hidden without marking it again', () => {
    const plan = planScannerMarks([row({}), row({ id: 'p2', page_type: 'digitizer-insert' })]);
    expect(plan.marks.map((m: { row: { id: string } }) => m.row.id)).toEqual(['p1']);
    expect(plan.alreadyHidden).toBe(1);
  });

  it('never overrides a person\'s page type', () => {
    const plan = planScannerMarks([row({ provenance: { source: 'manual' } })]);
    expect(plan.marks).toEqual([]);
    expect(plan.manual).toBe(1);
  });

  it('marks an unread page only when it was opened by eye', () => {
    const unread = row({ text: null, len: 0 });
    expect(planScannerMarks([unread]).marks).toEqual([]);
    expect(planScannerMarks([unread], { byEyePageIds: new Set(['p1']) }).marks[0].hit).toEqual({ kind: 'google', lang: 'unread-by-eye' });
  });
});

describe('holdBlocksMark', () => {
  const held = (reason: string) => ({ pipeline_auto: { hold: { reason } } });

  it('leaves a containment hold alone, and passes a book only waiting to be read', () => {
    expect(holdBlocksMark(held('ia-wrong-leaf-4790'))).toBe(true);
    expect(holdBlocksMark(held('scans-only-publish-7270'))).toBe(false);
    expect(holdBlocksMark({})).toBe(false);
  });
});
