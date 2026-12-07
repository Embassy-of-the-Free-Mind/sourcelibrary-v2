/**
 * PRIOR ART: .claude/docs/music-notation.md (what reads music, measured 2026-09): vision
 * models cannot read staff notation note-for-note, so no stored model output may claim
 * to. That doc assumed the OCR only DESCRIBES music and so does no harm. It does harm:
 * the descriptions state pitches, rhythms and melismas the model guessed (Mattheson,
 * Der vollkommene Capellmeister p.226, reader report 2026-11-17: "an extended melisma
 * (coloratura) on 'Mund und Hand'" over a plainly syllabic example).
 *
 * The stored text is left alone. At render time, any AI note or image description that
 * talks about music notation gets one sentence saying the description cannot be relied
 * on, so a reader goes to the image. When a music-reading model passes the eval harness
 * in music-notation.md, the descriptions get redone and this caveat can go.
 */

export const MUSIC_DESCRIPTION_CAVEAT =
  'AI description: machines cannot yet read music notation reliably, so details of pitch and rhythm may be wrong. Check the page image.';

/**
 * Words that only a description of written music uses. Deliberately narrow: "staff"
 * (a bishop's staff), "score" (twenty) and "notes" (footnotes) are left out; a plain
 * "notation" is mathematical as often as musical, and a bare "musical" also describes
 * a picture of instruments, which a model can see perfectly well.
 */
const MUSIC_VOCABULARY =
  /\b(?:music(?:al)?\s+(?:notation|score|example|staff|staves|stave|fragment|snippet|passage|excerpt|phrase|line|setting)s?|sheet music|(?:bass|treble|alto|tenor|soprano)\s+(?:staff|staves|stave)s?|clefs?|staves|melism\w*|coloratura|neumes?|tablature|semibreves?|minims?|crotchets?|quavers?|(?:eighth|sixteenth|thirty-second|quarter|half|whole)[- ]notes?)\b/i;

export function describesMusicNotation(text: string): boolean {
  return MUSIC_VOCABULARY.test(text);
}

/**
 * Append the caveat inside every `<note>` / `<image-desc>` whose content describes
 * music. Expects normalised spans (balanced, non-nested, as normalizeAnnotationSpans
 * leaves them). Idempotent.
 */
export function addMusicDescriptionCaveat(text: string): string {
  return text.replace(
    /<(note|image-desc)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi,
    (whole, tag: string, attrs: string | undefined, inner: string) => {
      if (inner.includes(MUSIC_DESCRIPTION_CAVEAT) || !describesMusicNotation(inner)) return whole;
      return `<${tag}${attrs ?? ''}>${inner.trimEnd()} (${MUSIC_DESCRIPTION_CAVEAT})</${tag}>`;
    },
  );
}
