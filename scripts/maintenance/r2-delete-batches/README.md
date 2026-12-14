# R2 delete batches: page-image masters that have left R2 (#1613)

PRIOR ART: none for a delete list. The copy ledgers on main (`/mnt/HC_Volume_105839809/jobs/masters-box-1614/` and
`masters-box2-1818/`) record what was COPIED; `scripts/lib/moved-masters.mjs` records what has LEFT R2 (empty as of
2026-12-08). Looked in scripts/maintenance, scripts/audit, scripts/lib and `git grep -i "delete batch"`.

A batch file here is a PROPOSAL. Nothing in this directory deletes anything, and no batch is deleted without
Derek's word on the batch, on #1613.

## Batch 3 (proposed 2026-12-11, #2230; Derek's word, laptop session 2026-12-11, quoted there)

| | |
|---|---|
| Books | 17,962 hidden books' `archived/<id>/` folders: 3,093 held on `sl-masters-1`, 14,869 on `sl-masters-2` |
| Objects | 3,806,421 |
| Bytes | 3,343,679,830,295 (3.344 TB): 0.678 TB on box 1, 2.666 TB on box 2 |
| R2 saving | about $50.2 a month at $15/TB ($61.9 at the $18.50/TB rate from 2027-03-15) |
| Folder lists | `batch-3-1613-{w1,w2-box1,w2-box2,u3-box1,u3-box2,u4-box1,u4-box2}.folders.jsonl`, same columns as batch 1 |
| Object lists | the same names with `.objects.tsv.gz`, as assets of the GitHub release `r2-delete-batch-3-1613` (this repo); `batch-3-1613.objects.sha256` here pins each one |

**Why seven files, and why the object lists are not in git.** The object lists hold 5.4M objects: the key, size and MD5 of
each is 152 MB gzipped, which every checkout would carry for good, and as one file it is past GitHub's 100 MB limit
and past the longest string node can hold (the tool reads the file as one). So there is one pair of files per run
unit and box. Get them back with
`gh release download r2-delete-batch-3-1613 -D <dir> && (cd <dir> && sha256sum -c <repo>/scripts/maintenance/r2-delete-batches/batch-3-1613.objects.sha256)`;
the same facts are also in the copy ledgers' `.objects` files.

| Unit | Folders | Objects | TB |
|---|---|---|---|
| w1 (10 per box, then the restore proof) | 20 | 6,554 | 0.004 |
| w2 (box 1 + box 2) | 3,676 | 753,843 | 0.669 |
| u3 (box 1 + box 2) | 7,160 | 1,527,229 | 1.334 |
| u4 (box 1 + box 2) | 7,106 | 1,518,795 | 1.337 |

How the folders were chosen (2026-12-11 ~10:10 UTC, Mongo read at run time). Batch 2's rules, without its random draw
and its 0.5 GB floor. From 67,112 folders (9.654 TB) that are `done` on a box, group `hidden*`, prefix `archived/`, not
in batch 1 or 2, these stay on R2, each counted once under the first rule it meets:

| Left on R2 | Folders | TB |
|---|---|---|
| `archive_complete` (next in line for OCR) | 25,727 | 1.674 |
| no `visible` field | 4,499 | 0.648 |
| duplicates (`duplicate_of`, or a `duplicate` hidden reason) | 482 | 0.248 |
| in-flight or other pipeline status (`ocr_complete` 675, `archiving` 337, `loop_quarantine_hold` 8, none 3, `ocr_queued` 1) | 1,024 | 0.065 |
| over 20 GB | 1 | 0.025 |
| sources that may not serve the scan again (`museumsofindia` 945, `vatican` 23) | 968 | 0.012 |
| tier-0 | 66 | 0.002 |
| now visible 2, in `deleted_books` 1 | 3 | 0.001 |
| display image (`pages.photo`, `photo_original`, `thumbnail`) inside the folder | 5,908 | 0.730 |
| **new:** the book's own cover or thumbnail field names the folder | 2,935 | 1.191 |
| **new:** one of the book's own gallery rows names the folder | 106 | 0.035 |
| **new:** named in the app's code or data files (`src/` 101; `public/` map and constellation data 187, added 11:21 UTC) | 288 | 0.098 |
| **new:** named by a collection or a curation draft | 22 | 0.008 |
| one object without a size and MD5 in the copy ledger (`69f332e9876dd827cbc4a516`) | 1 | 0.000 |
| R2 gained pages after the box copied the folder (`6a4a40276720cfc23da44259` 305, `6b057b9c6e5f4d5572c6e285` 18): the box copy is incomplete | 2 | 0.003 |
| **new:** no reading copy: R2 holds nothing under `pages/<id>/`, and the book has no `pages` records (goettingen 3,660, nb_norway 2,132, sbb 757, ia_microfilm 216, ia_language 111, heidelberg 47) | 6,923 | 1.454 |
| **new:** at least one master has no full-size reading copy of the same page under `pages/<id>/` (missing, or under 5 KB) | 195 | 0.116 |

The last two rules came from a check on 2026-12-11 15:40 UTC. #2230 promises that the reading copy under `pages/<id>/`
stays on R2; for 6,923 books there is none, so their master is all R2 holds. Every folder still on the list has, for
each master, a `pages/<id>/` image of the same page number, over 5 KB, thumbnails not counted. (Batches 1 and 2 took 263
books without one, 0.300 TB; batch 2's section says so for its 210.)

The four rules about names came from a finding on 2026-12-11: batch 2 had taken two masters that public pages draw, the hero of
`/collections/chinese-technology` and a stored featured image of `/collections/apocrypha`. Batches 1 and 2 checked other
books' *pages*, not collections or the app's own files. Nine more were thumbnails on
`/research/atlas` (`src/data/book-constellation.json`). All eleven were restored the same day and are `withdrawn` in their
batch's ledger, so a rerun leaves them on R2: from batch 1 `6953ab3677f38f6761bd6ab2`, `6990694d2f82e0fda48068c9`,
`6991ec07e93551dd846a7e2c`, `69ad74d7059a2da73406022d`; from batch 2 `6992c88d4f3a879124230200`,
`699246d2bc722ec0ee8144e6`, `6953e36a77f38f6761becbcd`, `6955831757e3b773024f76ae`, `6990541238e1fdee57b36a6e`,
`69935b2b8e28d8f4c5d3c6f6`, `69ad71283a5edee98088eaf6`. The 2,935 cover folders
can follow once those covers are copied to `pages/` or `thumbnails/` and the field is repointed.

The cross-book pass over `pages` was repeated: 15,044 pages point into another book's `archived/` path, none inside a
batch folder. Kept statuses: held 17,044, needs_attention 891, complete 13,
parked 11, failed 3. Providers: internet_archive 16,455, mdz 435, heidelberg 417, bdrc 224, e-rara 164, bl 119,
others 148. 16,289 folders are under 0.5 GB.

Dry run 2026-12-11 10:32–10:52 UTC (reads only): 2 of 25,269 failed on their R2 fingerprint (the two folders with late pages
in the table) and were taken off the list; the other 25,267 would be deleted, 0 refused, every R2 listing with its
copy-time fingerprint. The 187 `public/` folders and the 7,118 without a full reading copy came off after that, and w1 was
refilled to 20 and dry-run again with the boxes hashed (20 of 20), so the object lists of w2, u3 and u4 still carry
keys of folders that are not in the folder lists; the tool deletes only folders the folder list names. Delete, restore and read-back as for batch 1
(below), with the unit's file names; each file has its own ledger (`…/jobs/r2-delete/batch-3-1613-<unit>.ledger.jsonl`).

## Batch 2 (2026-12-10; Derek's word: "do it", when he dispatched job r2-copy-batch2-1613 for the batch-1 job's proposal, hidden books only)

| | |
|---|---|
| Books | 1,074 hidden books' `archived/<id>/` folders: 589 held on `sl-masters-1`, 485 on `sl-masters-2` |
| Objects | 776,177 |
| Bytes | 1,179,731,539,440 (1.180 TB): 0.5796 TB on box 1, 0.6001 TB on box 2 |
| R2 saving | about $17.7 a month at $15/TB (Standard; $21.8 at the $18.50/TB rate from 2027-03-15) |
| Files | `batch-2-1613.folders.jsonl`, `batch-2-1613.objects.tsv.gz` (same columns as batch 1; the MD5 is the one the box computed over its own copy at copy time, from the copy ledgers' `.objects` files) |

How the folders were chosen (seed 16132, 2026-12-10 ~23:20 UTC, Mongo read at run time):
- Last ledger line per folder is `done` on a box, group `hidden*`, prefix `archived/`, not in batch 1: 68,186 folders, 10.83 TB.
- Exactly one `books` record (by `id` or `_id`), `visible: false` (a missing `visible` is left out: 4,494 folders),
  provider not tier-0 (66 left out), id not in `deleted_books` (6 left out): 63,619 folders, 10.18 TB.
- Pipeline status `held`, `needs_attention`, `complete`, `failed` or `parked` (left out: `archive_complete`, which is
  next in line for OCR, and every in-flight status); provider not `museumsofindia`, `vatican`, `idp_dunhuang` (sources
  that may not serve the scan again); not `duplicate_of` and no `duplicate` hidden reason; folder 0.5–20 GB.
- No page of another book points into the folder: a pass over all 36.7M `pages` (`photo`, `archived_photo`,
  `photo_original` naming an `archived/` path that is not the page's own book) found 15,044 such pages, all legacy flat
  keys (`archived/<id>-NNNN.jpg`), none inside a batch folder.
- Random draw per box up to 0.6 TB each, sized to the box hashing rate measured on batch 1 (about 19 MB/s per box
  under the tool's one-connection box lock), so the batch's box check takes about 9 hours.
- Then 19 books left out whose display image (`pages.photo` / `photo_original`) is inside their own `archived/<id>/`
  folder: if one were made visible before the relay serves moved masters (#1977), it would show no image (an
  independent read, 2026-12-10). 210 of the books have no `pages` records at all.
- Kept statuses: held 701, needs_attention 365, complete 5, parked 2, failed 1. Providers: internet_archive 713,
  nb_norway 78, goettingen 64, heidelberg 51, mdz 39, e-rara 31, sbb 29, ia_microfilm 26, bdrc 24, others 19.

Dry run 2026-12-10 23:34 UTC (reads only): 1,074 of 1,074 would be deleted, 0 refused; every R2 listing has its
copy-time fingerprint. Delete, restore and read-back as for batch 1 (below), with `batch-2-1613` in the file names.

## Batch 1 (proposed 2026-12-08, deleted 2026-12-08: 298 folders, 172,301 objects, 0.2115 TB)

| | |
|---|---|
| Books | 298 hidden books' `archived/<id>/` folders, 149 held on `sl-masters-1`, 149 on `sl-masters-2` |
| Objects | 172,301 |
| Bytes | 211,502,581,671 (0.2115 TB) |
| R2 saving | about $3.17 a month (R2 Standard $0.015/GB-month) |
| Files | `batch-1-1613.folders.jsonl` (one line per folder: unit, box, objects, bytes, fingerprint, book, provider, pipeline status); `batch-1-1613.objects.tsv.gz` (one line per object: key, size, MD5 the box computed over its own copy, box) |

How the folders were chosen (seed 1613, reproducible from the ledgers):
- Last ledger line per folder is `done` on a box; group `hidden`, `hidden-e2` or `hidden-r2only`; prefix `archived/`.
- Exactly one `books` record answers to the folder id (by `id` or `_id`), it is `visible: false`, its
  `image_source.provider` is not tier-0 (`bph`, `cmc_kloss`, `allard_pierson`), and the id is not in `deleted_books`.
- Folder between 0.3 and 2.5 GB; 150 drawn at random per box; 2 dropped whose pipeline status was not terminal
  (`archiving`, `ocr_complete`). Kept statuses: held 184, needs_attention 62, archive_complete 43, complete 5,
  failed 3, parked 1. Providers: internet_archive 192 (Internet Archive holds a copy too), nb_norway 24, mdz 14,
  goettingen 14, heidelberg 13, e-rara 12, others 19.

Checked 2026-12-08 15:20–15:40 UTC, `copy-r2-to-storage-box.mjs --verify` on each box (reads only):
every folder re-listed on R2 had the ledger's fingerprint (nothing written on R2 since the box copy), every object
was on the box with R2's size and the box's own `md5sum` equal to R2's ETag (or to the MD5 of R2's bytes for a
multipart object), and two objects per folder were downloaded from the box and from R2 with equal SHA-256
(600 read-backs). 300 folders, 0 failures; the 298 here are those 300 less the 2 above.

## Before deleting (gates)

1. `scripts/lib/moved-masters.mjs` `STORES` names `sl-masters-1` and `sl-masters-2`, not e2 (#1978; e2 is cancelled,
   #1832). 149 folders here are only on box 2.
2. The delete tool is `scripts/maintenance/r2-delete-moved-masters.mjs` (#1976). Its contract is in `moved-masters.mjs`: per folder, re-list R2 and require
   the fingerprint in `batch-1-1613.folders.jsonl`; write the marker `moved-masters/archived/<id>.json`
   (If-None-Match: \*) naming the box; read it back; wait `MOVE_SETTLE_MS` (15 min); then delete exactly the keys
   listed for that folder. It takes the #1694 box lock for any box call.
3. Re-run the verify above on the day (it reads only).

## Delete (after Derek's yes; the tool from gate 2)

```
node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/r2-delete-moved-masters.mjs \
  --batch scripts/maintenance/r2-delete-batches/batch-1-1613.folders.jsonl \
  --objects scripts/maintenance/r2-delete-batches/batch-1-1613.objects.tsv.gz \
  --apply --batch-approved-by "<who, where>"
```
Without `--apply` it is a dry run (refusals from Mongo, R2 re-listed against each fingerprint; `--check-box` also
hashes on the boxes). A rerun resumes from its ledger (`/mnt/HC_Volume_105839809/jobs/r2-delete/batch-1-1613.ledger.jsonl`).
A folder that was marked and then stopped (its R2 listing or box copy changed) keeps its marker, so master-freeze
refuses writes into it while R2 still holds it whole; `restore` (below) removes such a marker once R2 is checked.
Its effect is the same as, per folder after its marker has settled:
```
zcat batch-1-1613.objects.tsv.gz | awk -F'\t' '$1 ~ "^archived/<id>/"{print $1}' > keys.txt
rclone delete r2:sourcelibrary --files-from keys.txt     # never without the marker first
```

## Restore (from the box that holds the folder; on main, which has both box accounts)

With the tool, per folder: copy back from its box (`rclone copy --immutable`, never overwriting what R2 holds), check
each object on R2 by size and MD5, and only then remove the marker:
```
node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/r2-delete-moved-masters.mjs restore \
  --objects scripts/maintenance/r2-delete-batches/batch-1-1613.objects.tsv.gz --units archived/<id>/[,…] --apply
```
Add `--keep "<why>"` when the folder must stay on R2 (a public page draws it). Without it the ledger says `restored`, and
the next run of the batch, a unit restart included, deletes the folder again. With it the ledger says `withdrawn`, and no
run on that ledger touches the folder. Pass `--ledger <the unit's ledger>` if the batch file was renamed.

By hand, the same in bulk:
```
zcat batch-1-1613.objects.tsv.gz | awk -F'\t' '$4=="sl-masters-1"{print $1}' > box1.txt
zcat batch-1-1613.objects.tsv.gz | awk -F'\t' '$4=="sl-masters-2"{print $1}' > box2.txt
/mnt/HC_Volume_105839809/jobs/masters-box-1614/bin/rc.sh  copy sbox:r2 r2:sourcelibrary --files-from box1.txt --no-traverse --immutable --checksum
/mnt/HC_Volume_105839809/jobs/masters-box2-1818/bin/rc.sh copy sbox:r2 r2:sourcelibrary --files-from box2.txt --no-traverse --immutable --checksum
```
`--no-traverse` is load-bearing: without it rclone lists R2's whole `archived/` first and copies nothing for
hours (#1976). Then delete the folders' `moved-masters/archived/<id>.json` markers, and purge `images.sourcelibrary.org/archived/<id>/*`
from the CDN if a 404 was cached. A restored object gets a new ETag only if it is multipart on R2; the MD5 column
here is what to compare.

## Who reads a folder after it leaves R2

- Readers: nobody outside. These books are hidden; an admin opening one sees no zoom image until the Storage Box
  relay is hosted (#1966, `workers/archived-fallback` → `scripts/workers/master-relay.mjs`).
- Our boxes (OCR, sweeps): `scripts/lib/master-read.mjs` — R2 miss → marker says moved → `sl-masters-1` / `sl-masters-2`
  (main: its copy accounts; gex45, l7a, cloudlayer: the read-only sub-accounts, #1637). Check one:
  `node --env-file=… scripts/lib/master-read.mjs read archived/<id>/<n>.jpg`.
- Writers: `master-freeze` refuses a write into a moved folder, so a deleted master is not quietly re-created.
