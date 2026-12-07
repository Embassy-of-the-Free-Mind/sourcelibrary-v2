# Dataset dates for #1761

JSON: dataset-dates.json (94 entries: {dataset, work, year_from, year_to, date_source_url, date_quote, note}).

Summary
- CREMMA-Medieval-LAT (11 works): all dated from the repo's data-registry.csv notBefore/notAfter (ranges from exact 1459 to a century).
- HTRomance (13 works): century only (README table, Century column); 16th = 1501-1600, 17th = 1601-1700. Gallica/BnF records were behind a Cloudflare 403, so not refined.
- RASAM (9 works): BULAC BiNA records. 5 dated (417: 1875, 609: 1734, 6: 1756, 9: 1661, 23: 1673 "date incertaine"). MS.ARA.1944, 1946, 1977, 24: not recorded (no Date field).
- Bentham R0 (53 distinct box_folio, union of setA's 20 and the 33 replicate pages): per-folio dates from the UCL Bentham Papers database (benthampapers.ucl.ac.uk). Range 1772-1825. Many are the catalogue's ESTIMATED dates (flagged in note); some are dates written on the page. No dataset-wide fallback was needed. Zenodo 44519 itself records no dates.
- GLOBALISE VOC (20 pages): only 5 page ids survive in the experiment note; dated from the Nationaal Archief 1.04.02 inventory-item title (1684, 1745, 1771, 1791, 1736). The other 15 ids were never committed: not recorded.
- Syriac: ÖNB Cod. Syr. 1 dated 1545 (Zenodo 14714089); Jerusalem SMMJ 36 "approximately 12th - 14th century" (Zenodo 18157525).

Doubts
- VOC dates are volume-level; 3283_0612's own page text is dated 27 March 1770 while the volume is titled 1771.
- RASAM 6 and 9 are composite volumes with one catalogue date.
- Bentham estimates are editorial (watermark/hand/content based), not written dates.
- The Greif city-directory pages in the #6547 replication were not in scope and are not covered.
