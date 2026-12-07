import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs helper
import { titlePageTranslator } from '../../scripts/lib/facing-translation.mjs';

// #1256 follow-up (c): loeb-facing-census.mjs credits the translator its title page names, never prior_translation.
// The title pages below are real reads of Loeb title pages (2026-11), shapes kept.
const page = (n: number, data: string) => ({ page_number: n, ocr: { data } });

describe('titlePageTranslator', () => {
  it('reads the name on the line after the credit, without degrees or posts', () => {
    expect(titlePageTranslator([page(9, '# AESCHYLUS\n\n### WITH AN ENGLISH TRANSLATION BY\n### HERBERT WEIR SMYTH, P<small>H</small>.D.\n->ELIOT PROFESSOR OF GREEK LITERATURE IN HARVARD UNIVERSITY<-')])).toBe('Herbert Weir Smyth');
    expect(titlePageTranslator([page(7, "# DIO'S ROMAN HISTORY\n\n->WITH AN ENGLISH TRANSLATION BY<-\n\n## EARNEST CARY, Ph.D.\n\n->ON THE BASIS OF THE VERSION OF<-")])).toBe('Earnest Cary');
    expect(titlePageTranslator([page(8, '->WITH AN ENGLISH TRANSLATION BY<-\n->**SIR ARTHUR HORT, BART., M.A.**<-')])).toBe('Sir Arthur Hort');
    expect(titlePageTranslator([page(8, '->WITH AN ENGLISH TRANSLATION BY<-\n->WILMER CAVE WRIGHT, Ph.D. <insert>A</insert><-')])).toBe('Wilmer Cave Wright');
  });
  it('reads the name on the same line, and keeps initials and particles', () => {
    expect(titlePageTranslator([page(8, '## WITH AN ENGLISH TRANSLATION BY ARTHUR S. WAY, D.Lit.\n\n### IN FOUR VOLUMES')])).toBe('Arthur S. Way');
    expect(titlePageTranslator([page(5, '->WITH AN ENGLISH TRANSLATION BY<-\n->H. ST. J. THACKERAY, M.A.<-')])).toBe('H. St. J. Thackeray');
    expect(titlePageTranslator([page(6, '->WITH AN ENGLISH TRANSLATION BY<-\n### DR. E. T. WITHINGTON')])).toBe('E. T. Withington');
  });
  it('reads a half-title that sets "Translated by" alone on its line', () => {
    expect(titlePageTranslator([page(3, '->*Translated by*<-\n\n## HORACE WHITE\n\n---')])).toBe('Horace White');
  });
  it('does not take a "translated by" from an introduction, a list of hands, or a leaf past the front matter', () => {
    expect(titlePageTranslator([page(20, 'Hertlein, 1902 (translated by Letta-Visconti-Arese, London, 1906). Bidez and Cumont')])).toBeNull();
    expect(titlePageTranslator([page(12, 'accordingly\ntranslated by the following members : J. C. Austin,\nE. C. Baldwin, H. J. Barton')])).toBeNull();
    expect(titlePageTranslator([page(40, '->WITH AN ENGLISH TRANSLATION BY<-\n->A. D. GODLEY<-')])).toBeNull();
    expect(titlePageTranslator([page(8, '->WITH AN ENGLISH TRANSLATION BY<-\n\n->IN FOUR VOLUMES<-')])).toBeNull();
    expect(titlePageTranslator([])).toBeNull();
  });
  it('takes the first title page in leaf order', () => {
    expect(titlePageTranslator([page(12, '->WITH AN ENGLISH TRANSLATION BY<-\n->KIRSOPP LAKE<-'), page(4, '->WITH AN ENGLISH TRANSLATION BY<-\n->A. T. MURRAY<-')])).toBe('A. T. Murray');
  });
});
