// PRIOR ART: none — the #734 pilot hand-wrote one final.json of refs per page (cloudlayer /root/jobs/collate-734/inputs); this names whole works per book.
// The books of the #744 run and the Sefaria work each is collated against.
const ZOHAR_PARTS = ['Introduction', 'Bereshit', 'Noach', 'Lech Lecha', 'Vayera', 'Chayei Sara', 'Toldot', 'Vayetzei', 'Vayishlach', 'Vayeshev', 'Miketz', 'Vayigash', 'Vayechi', 'Shemot', 'Vaera', 'Bo', 'Beshalach', 'Yitro', 'Mishpatim', 'Terumah', 'Sifra DiTzniuta', 'Tetzaveh', 'Ki Tisa', 'Vayakhel', 'Pekudei', 'Vayikra', 'Tzav', 'Shmini', 'Tazria', 'Metzora', 'Achrei Mot', 'Kedoshim', 'Emor', 'Behar', 'Bechukotai', 'Bamidbar', 'Nasso', 'Idra Rabba', "Beha'alotcha", "Sh'lach", 'Korach', 'Chukat', 'Balak', 'Pinchas', 'Matot', 'Vaetchanan', 'Eikev', 'Shoftim', 'Ki Teitzei', 'Vayeilech', "Ha'Azinu", 'Idra Zuta']
  .map((p) => ({ ref: `Zohar, ${p}` }));
const PROPHETS = ['Joshua', 'Judges', 'I Samuel', 'II Samuel', 'I Kings', 'II Kings', 'Isaiah', 'Jeremiah', 'Ezekiel', 'Hosea', 'Joel', 'Amos', 'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi'];
export const WORKS = {
  zohar: { kind: 'prose', parts: ZOHAR_PARTS },
  mishlei: { kind: 'prose', parts: [{ ref: 'Midrash Mishlei' }] },
  prophets_targum: { kind: 'verse', books: PROPHETS, targum: (b) => `Targum Jonathan on ${b}` },
};
// Order = the order the run reads them (smallest first; the held Gaster book before the big Bodleian Zohar).
export const BOOKS = [
  { id: '6ac4e660a52c37382789a0a9', short: 'midrash-mishlei-vat92', work: 'mishlei', title: 'Midrash Proverbs (Vat.ebr.92)' },
  { id: '69c1bb158522835be845cbfe', short: 'gaster-731', work: 'prophets_targum', title: 'Hafṭarot and the Aramaic Targumim to the Prophets (Gaster 731)' },
  { id: '6abe46ae932f450af8d09094', short: 'zohar-neofiti23', work: 'zohar', title: 'Zohar (Neofiti.23)' },
  { id: '6ac4ee3601a80410b96e30e2', short: 'zohar-vat186', work: 'zohar', title: 'Extracts from Zohar (Vat.ebr.186)' },
  { id: '6ac4ee5301a80410b96e5403', short: 'zohar-vat207', work: 'zohar', title: 'Zohar (Vat.ebr.207.pt.1)' },
  { id: '69b3e677304c1c6b3950b41f', short: 'zohar-bodl-gen-ex', work: 'zohar', title: 'Zohar on Genesis-Exodus (Bodleian)' },
];
