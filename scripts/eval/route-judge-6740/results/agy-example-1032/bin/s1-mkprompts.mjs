// PRIOR ART: none — scripts/eval/glossed-layout-1005/ and scripts/eval/route-judge-6740/ searched; job-specific prompt builder / book_checks writer for #1032
import fs from 'node:fs';
const D = process.env.JOB_SCRATCH + '/s1';
const live = fs.readFileSync(D + '/live-prompt.template.txt', 'utf8');
const p5 = fs.readFileSync(D + '/p5.stored.txt', 'utf8').trim();
const conv = `Learn its conventions: transcribe the main text and the commentary both in full; keep jurists' names and legal citations abbreviated exactly as printed (do not expand them); write numbers exactly as printed; a printed ¶ stays ¶.`;
const blockF = `

**Worked example from this same book.** Below is the checked transcription of ANOTHER page of this same book (page 5), corrected against its scan by eye. ${conv} Nothing in it is on the page you are reading: do not copy any of its words, names or citations into your transcription; transcribe only what your page prints.

<example-transcription page="5">
${p5}
</example-transcription>
`;
fs.writeFileSync(D + '/prompts/F.md', live.trimEnd() + blockF);
// G: as F, and the example page's image attached too
const blockG = blockF.replace('corrected against its scan by eye.', "corrected against its scan by eye. The scan of that example page is the file ./example.jpg in this directory: open it with read_file FIRST and compare it with the transcription below, to see how this book's type, abbreviations and layout were read. It is NOT the page to transcribe. Then open the page image named at the end of this prompt and transcribe that page only.");
fs.writeFileSync(D + '/prompts/G.md', live.trimEnd() + blockG);
// F2: excerpt (~60 printed lines from the middle: one commentary block and the start of the next main-text block), BEFORE the rules
const lines = p5.split('\n');
const l14 = lines[13]; let cut = l14.slice(0, 2000); cut = cut.slice(0, cut.lastIndexOf('. ') + 1);
const excerpt = lines[11] + '\n\n' + cut;
fs.writeFileSync(D + '/p5.excerpt.txt', excerpt);
const blockF2 = `**Worked example from this same book (an excerpt).** Below is part of the checked transcription of ANOTHER page of this same book (page 5), corrected against its scan by eye: a block of commentary, then part of the main text. ${conv} In this type the numeral x can look like r; a roman numeral never contains r.

<example-transcription page="5" excerpt="middle">
${excerpt}
</example-transcription>

END OF EXAMPLE. Nothing above is on your page.

`;
const at = live.indexOf('**Output contract');
if (at < 0) throw new Error('no Output contract heading');
fs.writeFileSync(D + '/prompts/F2.md', live.slice(0, at) + blockF2 + live.slice(at));
for (const a of ['F', 'F2', 'G']) { const t = fs.readFileSync(`${D}/prompts/${a}.md`, 'utf8'); console.log(a, t.length, t.includes('{language_instruction}')); }
console.log('excerpt chars', excerpt.length, 'words', excerpt.split(/\s+/).length);
