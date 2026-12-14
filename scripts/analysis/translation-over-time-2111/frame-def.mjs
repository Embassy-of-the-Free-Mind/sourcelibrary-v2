// Shared definitions for #2111's recall frame: pre-1800 authors who wrote in a language other than English, by group.
// PRIOR ART: none — new for #2111 (recall-frame.mjs and recall-sample.mjs read it).
export const GROUPS = {
  latin: ['Cicero', 'Ovid', 'Virgil', 'Horace', 'Seneca', 'Tacitus', 'Augustine', 'Boethius', 'Erasmus', 'Grotius', 'Agrippa'],
  greek: ['Plato', 'Aristotle', 'Homer', 'Plutarch', 'Josephus', 'Epictetus', 'Xenophon', 'Thucydides', 'Euripides', 'Sophocles'],
  french: ['Montaigne', 'Rabelais', 'Moliere', 'Voltaire', 'Rousseau', 'Fenelon', 'Pascal', 'Descartes', 'Racine', '"La Fontaine"'],
  german: ['Luther', 'Boehme', 'Paracelsus', 'Kepler', 'Lessing', 'Klopstock', 'Gellert', 'Wieland'],
  italian: ['Dante', 'Petrarca', 'Machiavelli', 'Boccaccio', 'Tasso', 'Ariosto', 'Galilei', 'Guicciardini'],
  spanish: ['Cervantes', '"Lope de Vega"', 'Calderon', 'Quevedo', 'Gracian', '"Teresa of Avila"'],
  chinese: ['Confucius', 'Laozi', 'Mencius', 'Zhuangzi', '"Sun Tzu"'],
  arabic_persian: ['Avicenna', 'Averroes', 'Hafiz', 'Rumi', '"Omar Khayyam"', 'Saadi'],
  hebrew: ['Maimonides', 'Nahmanides', '"Judah Halevi"', 'Rashi'],
  sanskrit: ['Kalidasa', 'Valmiki', 'Bhartrhari', 'Sankaracarya'],
};
export const SIGNALS = {
  S1_kw_translated: 'kw:translated',
  S2_su_translations_into_english: 'su:"Translations into English"',
  // Eight OR terms (with "done into" and "made English") came back with no count at all (2026-12-10); six work.
  S3_wide: '(kw:translated OR kw:translation OR kw:translations OR kw:englished OR kw:rendered OR kw:"into English")',
};
export const ERAS = ['1500-1599', '1600-1699', '1700-1799', '1800-1849', '1850-1899', '1900-1949', '1950-1999', '2000-2026'];
