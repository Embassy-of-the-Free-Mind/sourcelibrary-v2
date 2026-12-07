// PRIOR ART: none — scripts/eval/glossed-layout-1005/ and scripts/eval/route-judge-6740/ searched; job-specific prompt builder / book_checks writer for #1032
import fs from 'node:fs';
const S = process.env.JOB_SCRATCH + '/s2';
const base = fs.readFileSync('scripts/eval/glossed-layout-1005/candidate-ocr-prompt.md', 'utf8');
const ex = JSON.parse(fs.readFileSync(S + '/draw.json', 'utf8')).examples;
const blocks = ex.map((e) => `<example-transcription page="${e.page_number}">\n${fs.readFileSync(`${S}/checked/${e.id}.txt`, 'utf8').trim()}\n</example-transcription>`).join('\n\n');
const block = `**Worked examples from this same book.** Below are the checked transcriptions of TWO OTHER pages of this same book (pages ${ex.map((e) => e.page_number).join(' and ')}), read and then checked name by name and number by number against their scans. Learn their conventions: transcribe the main text and the commentary both in full; keep jurists' names and legal citations abbreviated exactly as printed (do not expand them); write numbers exactly as printed; a printed ¶ stays ¶.

${blocks}

END OF EXAMPLES. Nothing above is on your page.

`;
const at = base.indexOf('**Output contract'); if (at < 0) throw new Error('no Output contract');
fs.writeFileSync(S + '/prompts/X.md', base.slice(0, at) + block + base.slice(at));
console.log('X prompt', (base.slice(0, at) + block + base.slice(at)).length);
