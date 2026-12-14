#!/usr/bin/env node
// Step 1 of #2111: named positive controls — known English translations that the translation signal must find.
// Each control is an identity query (author + title words, English, a tight date range); the control is FOUND by a
// signal if (identity AND signal) returns at least one record. Counts only.
// PRIOR ART: the #2094 controls (Boethius, Kepler, Agrippa, Paracelsus, Erasmus: work-level, in a work search, not a
// signal) — these test the decade-count signal instead.
import fs from 'node:fs';
import { brief, calls } from './wc.mjs';
export const CONTROLS = [
  ['Everard, Pymander 1650 (Greek)', 'au:Hermes AND ti:Pymander', '1649-1651'],
  ['Jowett, Dialogues of Plato 1871 (Greek)', 'au:Plato AND ti:dialogues AND kw:Jowett', '1871-1871'],
  ['Legge, Chinese Classics 1861 (Chinese)', 'kw:Legge AND ti:"Chinese classics"', '1861-1872'],
  ['Waite, Hermetic writings of Paracelsus 1894 (German/Latin)', 'au:Paracelsus AND ti:hermetic', '1894-1894'],
  ['Golding, Ovid Metamorphoses 1567 (Latin)', 'au:Ovid AND kw:Golding', '1565-1567'],
  ['North, Plutarch Lives 1579 (Greek)', 'au:Plutarch AND kw:North AND ti:lives', '1579-1579'],
  ['Florio, Montaigne Essays 1603 (French)', 'au:Montaigne AND kw:Florio', '1603-1603'],
  ['Shelton, Don Quixote 1612 (Spanish)', 'au:Cervantes AND kw:Shelton', '1612-1620'],
  ['Urquhart, Rabelais 1653 (French)', 'au:Rabelais AND kw:Urquhart', '1653-1653'],
  ['Sale, Koran 1734 (Arabic)', 'kw:Sale AND ti:Koran', '1734-1734'],
  ['Wilkins, Bhagvat-geeta 1785 (Sanskrit)', 'kw:Wilkins AND ti:geeta', '1785-1785'],
  ['Carlyle, Wilhelm Meister 1824 (German)', 'au:Goethe AND kw:Carlyle AND ti:Meister', '1824-1824'],
  ['Burton, Arabian Nights 1885 (Arabic)', 'kw:Burton AND ti:nights', '1885-1888'],
  ['Waley, Analects 1938 (Chinese)', 'au:Confucius AND kw:Waley', '1938-1938'],
  ['Copenhaver, Hermetica 1992 (Greek)', 'kw:Copenhaver AND ti:Hermetica', '1992-1992'],
  ['Fagles, Iliad 1990 (Greek)', 'au:Homer AND kw:Fagles AND ti:Iliad', '1990-1990'],
  ['Allen & Hankins, Ficino Platonic Theology 2001 (Latin)', 'au:Ficino AND ti:"Platonic theology"', '2001-2006'],
  ['Mandelbaum, Dante Inferno 1980 (Italian)', 'au:Dante AND kw:Mandelbaum', '1980-1982'],
];
const SIGNALS = { S1_kw_translated: 'kw:translated', S2_su: 'su:"Translations into English"' };
const out = process.argv[process.argv.indexOf('--out') + 1];
const rows = [];
for (const [name, q, dates] of CONTROLS) {
  const base = { inLanguage: 'eng', datePublished: dates, limit: 1 };
  const row = { name, q, dates, id: (await brief({ ...base, q })).numberOfRecords ?? null };
  for (const [s, sq] of Object.entries(SIGNALS)) row[s] = (await brief({ ...base, q: `(${q}) AND ${sq}` })).numberOfRecords ?? null;
  rows.push(row); console.log(JSON.stringify(row));
}
fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), calls, rows }, null, 1));
