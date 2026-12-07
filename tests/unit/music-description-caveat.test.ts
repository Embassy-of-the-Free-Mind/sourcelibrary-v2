import { describe, it, expect } from 'vitest';
import { addMusicDescriptionCaveat, describesMusicNotation, MUSIC_DESCRIPTION_CAVEAT } from '@/lib/music-description-caveat';
import { prepareNotesMarkdown } from '@/components/reader/NotesRenderer';

// The stored English of Mattheson, Der vollkommene Capellmeister p.226 (reader report 2026-11-17).
const MATTHESON =
  '<note>A complex musical score for a bass voice (F-clef) in Common time, featuring an extended melisma (coloratura) on the words "Mouth and Hand" and "broken." The melody uses contrary motion and rapid sixteenth-note runs.</note>';

describe('music description caveat', () => {
  it('flags descriptions of written music', () => {
    expect(describesMusicNotation(MATTHESON)).toBe(true);
    expect(describesMusicNotation('Two staves in common time with a C-clef')).toBe(true);
    expect(describesMusicNotation('Square notation with neumes on four lines')).toBe(true);
    expect(describesMusicNotation('A small musical snippet showing a bass staff and a treble staff')).toBe(true);
  });

  it('leaves other descriptions alone', () => {
    for (const t of [
      'A woodcut of a pelican feeding her young',
      'A bishop holding a staff',
      'Mathematical notation for a fraction',
      'See the notes at the end of the chapter',
      'A score of soldiers on horseback',
      'Angels playing musical instruments in the clouds',
    ]) expect(describesMusicNotation(t)).toBe(false);
  });

  it('appends the caveat inside the note, once', () => {
    const once = addMusicDescriptionCaveat(`Body text.\n\n${MATTHESON}\n\nMore text.`);
    expect(once).toContain(`runs. (${MUSIC_DESCRIPTION_CAVEAT})</note>`);
    expect(addMusicDescriptionCaveat(once)).toBe(once);
    expect(once.startsWith('Body text.')).toBe(true);
  });

  it('works on image-desc with attributes and leaves non-music notes untouched', () => {
    const t = '<image-desc size="large">Musical notation on two staves</image-desc> <note>Hermes is Mercury</note>';
    const out = addMusicDescriptionCaveat(t);
    expect(out).toContain(`<image-desc size="large">Musical notation on two staves (${MUSIC_DESCRIPTION_CAVEAT})</image-desc>`);
    expect(out).toContain('<note>Hermes is Mercury</note>');
  });

  it('shows in the reader with notes on, and disappears with notes off', () => {
    const page = `§. 45. Text of the page.\n\n${MATTHESON}`;
    expect(prepareNotesMarkdown(page, { showNotes: true }).processedText).toContain(MUSIC_DESCRIPTION_CAVEAT);
    const off = prepareNotesMarkdown(page, { showNotes: false }).processedText;
    expect(off).not.toContain(MUSIC_DESCRIPTION_CAVEAT);
    expect(off).not.toContain('melisma');
  });

  it('keeps the caveat on a description-only score page', () => {
    const out = prepareNotesMarkdown(MATTHESON, { showNotes: true, pageType: 'musical-score' });
    expect(out.isDescriptionOnly).toBe(true);
    expect(out.processedText).toContain(MUSIC_DESCRIPTION_CAVEAT);
  });
});
