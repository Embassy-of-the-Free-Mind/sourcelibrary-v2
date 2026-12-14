import { describe, expect, it } from 'vitest';
import { imprintStatement } from '@/lib/imprint-statement';

// Place and printer strings copied from live records, 2026-12-11.
const pub = (place_published: string, publisher: string) => imprintStatement({ place_published, publisher, published: '1589' }).pub;

describe('imprintStatement', () => {
  it('cuts a title page’s "printed at, by" and keeps the names', () => {
    expect(imprintStatement({ place_of_publication: 'Getruckt zu Basel', publisher: 'durch Conrad Waldkirch', published: '1589' }).source)
      .toBe('the edition Basel: Conrad Waldkirch, 1589');
    expect(pub('En Burgos', 'En Burgos. : Por Martin de Victoria ...')).toBe('Burgos: Martin de Victoria ...');
    expect(pub('Nurenberge', 'impressa per Anthonium koberger')).toBe('Nurenberge: Anthonium koberger');
    expect(pub('', 'gedruckt bey Lorenz Bieling')).toBe('Lorenz Bieling');
    expect(pub('', 'Getruckt durch Christoffel Froschouer')).toBe('Christoffel Froschouer');
    expect(pub('Paris', 'Chez Antoine Dezallier')).toBe('Paris: Antoine Dezallier');
  });

  it('leaves names, and Latin whose name would be left in the wrong case', () => {
    for (const name of ['von Zabern', 'Bei jing da xue', 'Apud Georg. Wolffg. Hammium', 'Typis Theodori Meyer', 'Printed for A. Millar', 'In aedibus Thuriis', 'Drucker des Jordanus (=Georg Husner)']) {
      expect(pub('', name)).toBe(name);
    }
  });

  it('prints nobody where the catalogue says nobody is named', () => {
    for (const none of ['n.n.', 'z.n.', '[s.n.]', '[S.l. : s.n.]', 'Unknown', '']) expect(pub('Leipzig', none)).toBe('Leipzig');
  });

  it('joins several printers, and does not say the place twice', () => {
    expect(pub('', 'Roma: Unione cooperative editrice')).toBe('Roma: Unione cooperative editrice');
    expect(pub('London', 'London, Low')).toBe('London, Low');
    expect(pub('Oppenheim', 'Iohan-Theodori de Bry | Hieronymi Galleri')).toBe('Oppenheim: Iohan-Theodori de Bry and Hieronymi Galleri');
    expect(pub('London', 'London : T. Purfoot')).toBe('London: T. Purfoot');
  });

  // A catalogue match can be another printing; the printer keeps the city recorded with it.
  it.each([
    ['Wilhelm Wessel', { publication_place: 'Frankfurt', place_published: 'Kassel' }, 'Kassel: Wilhelm Wessel'],
    ['Wilhelm Antonius', { publication_place: 'Magdeburg|Hanau', place_published: 'Hanau' }, 'Hanau: Wilhelm Antonius'],
    ['Lazari Zetzners S. Erben', { publication_place: 'Basel', place_of_publication: 'Strasbourg' }, 'Strasbourg: Lazari Zetzners S. Erben'],
    ['Johan Knuber', { publication_place: 'Neustadt an der Weinstrasse', place_published: 'Neustadt' }, 'Neustadt an der Weinstrasse: Johan Knuber'],
    ['Peypus, Friedrich', { publication_place: 'Nürnberg', place_published: 'n.p.' }, 'Nürnberg: Peypus, Friedrich'],
    [undefined, { publication_place: 'London', place_of_publication: 'Marburg' }, 'London'],
  ])('puts %s in the place recorded with the printer', (publisher, places, expected) => {
    expect(imprintStatement({ publisher, ...places, published: '1600' }).pub).toBe(expected);
  });
});
