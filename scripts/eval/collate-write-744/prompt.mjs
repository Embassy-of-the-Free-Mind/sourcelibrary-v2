// PRIOR ART: cloudlayer /root/jobs/collate-734/scripts/arms.mjs (the pilot) held these strings inline; moved here so run.mjs and check.mjs send the same text.
// The #734 pilot's reader prompts (arms.mjs), unchanged: the image sentence and the collation instruction.
export const IMAGES = `\n\n**This call: one page.** The file ./page.jpg in this folder is one page of a manuscript; ./crop1.jpg, ./crop2.jpg and ./crop3.jpg are the top, middle and bottom of the SAME page, enlarged so the hand can be read (they overlap). Open all four with the Read tool. Transcribe the page completely, once, in reading order, in the format above (do not transcribe the overlap twice). Output only the transcription, no commentary.\n`;
// The pilot's collate instruction, word for word (arms.mjs COLLATE).
export const COLLATE = (ed, label) => `\n\n**Collation (this call).** This leaf is believed to carry a known text. Below is the text of an open edition of that passage (EDITION), with some text before and after it. The edition is ANOTHER witness, not this leaf: manuscripts differ from it in spelling, abbreviations, word order, additions and omissions; the leaf may begin and end anywhere inside it, or carry a different passage altogether.
Rules:
1. Transcribe exactly what THIS leaf shows, from the image. Every word you write must be a word you read on the leaf.
2. Where the leaf differs from the edition, write the leaf's reading, not the edition's.
3. Where you cannot read the leaf, write [illegible]. Never fill a gap, a damaged word or a hard word from the edition.
4. Do not transcribe edition text that is not on the leaf: the text before and after is there only to help you find your place.
5. If the leaf does not carry the edition's passage at all, say so (below) and transcribe the leaf from the image alone.
Text on the leaf that the edition does not have (a commentary, a translation column, a rubric, a piyyut, marginalia) is transcribed from the image as usual.

After the transcription, write a line \`===== VARIANTS =====\` and then EITHER the single line \`EDITION DOES NOT MATCH THIS LEAF\` OR one line per substantive difference: \`leaf: <the leaf's reading> | edition: <the edition's reading>\` (an addition or omission is written with — on the empty side). Differences of spelling only (plene / defective, abbreviation, final forms) may be grouped on one last line: \`spelling: …\`. If there are none, write \`no variants\`.

EDITION (${label}):
"""
${ed}
"""
`;
export const labelOf = (meta) => meta.map((m) => `${m.ref}, Sefaria version "${m.version}"`).join(' + ');
