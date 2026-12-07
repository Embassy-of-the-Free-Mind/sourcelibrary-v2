#!/usr/bin/env python3
"""Assemble the #1310 frame files and manifest.json under scripts/analysis/eval-data/catalog-frames-1310/.

PRIOR ART: scripts/analysis/siku-census-784/ (wrote the Zongmu frame this reuses) and
scripts/works-catalog/ingest-openiti.mjs (reads the same OpenITI metadata into the works tables;
this writes files only, no store).

Inputs (raw downloads stay on the box, never committed):
  /root/data/catalog-frames/{nijl,openiti,kashf,mingshi,gal}/ and $JOB_SCRATCH/parsed/*.json
  NIJL frame jsonl.gz from nijl-analyze.py frame; NIJL stats JSON from nijl-analyze.py stats.

  python3 -I build-frames.py NIJL_FRAME.jsonl.gz NIJL_STATS.json PARSED_DIR OUT_DIR
"""
import gzip, json, os, sys, collections

RAW = "/root/data/catalog-frames"
FETCHED = "2026-11-28"


def size(*paths):
    t = 0
    for p in paths:
        if os.path.isdir(p):
            for dp, _, fs in os.walk(p):
                t += sum(os.path.getsize(os.path.join(dp, f)) for f in fs)
        elif os.path.exists(p):
            t += os.path.getsize(p)
    return t


def write_gz_jsonl(rows, path):
    with gzip.open(path, "wt") as g:
        for r in rows:
            g.write(json.dumps(r, ensure_ascii=False) + "\n")
    return os.path.getsize(path)


def main(nijl_frame, nijl_stats, parsed, out):
    os.makedirs(out, exist_ok=True)
    man = {"issue": 1310, "part_of": 954, "generated_by": "scripts/analysis/catalog-frames-1310/build-frames.py",
           "note": "Raw downloads live on gex45 under /root/data/catalog-frames/<source>/ and are not committed.",
           "sources": []}
    S = man["sources"]

    # 1 NIJL
    ns = json.load(open(nijl_stats))
    keep = ["id", "title", "author", "year_raw", "date_kind", "year_ce", "year_lo", "year_hi", "date_basis",
            "genre", "shubetsu", "kokusho", "n_editions", "printed", "manuscript"]
    with gzip.open(nijl_frame, "rt") as src, gzip.open(f"{out}/nijl-kokusho-works.jsonl.gz", "wt") as g:
        for line in src:
            r = json.loads(line)
            g.write(json.dumps({k: r[k] for k in keep if r[k] not in (None, [], "")}, ensure_ascii=False,
                               separators=(",", ":")) + "\n")
    S.append({
        "source": "nijl-kokusho", "name": "国書データベース (NIJL Kokusho Database), work (著作) records",
        "url": "https://kokusho.nijl.ac.jp/api/workAdvanceSearch?searchkbn=advance&keyword=&page=N ; /api/workDetail/{wid}",
        "terms": "https://kokusho.nijl.ac.jp/page/terms.html §6: NIJL bibliographic and authority data (著作・著者) 'ご自由にお使いいただけます' (free to use); credit 国書データベース. No login; robots allow all.",
        "licence": "free use with credit (NIJL terms §6)", "date_fetched": FETCHED,
        "bytes_raw": size(f"{RAW}/nijl"), "records": ns["works"], "unit": "work (著作), with held editions/copies attached",
        "fields_present": ["wid", "name", "kokusho (in 国書総目録 K/S/N)", "keyword (genre)", "year (era string)",
                           "shubetsu (J 和書 / C 漢籍 / A other)", "bibliocount", "author list", "kansha (刊 printed / 写 manuscript per held copy)",
                           "bshubetsu", "detail: bibliolist[] with syear/eyear CE, collection, kansha"],
        "frame_file": "nijl-kokusho-works.jsonl.gz", "stats": ns,
    })

    # 2a Siku
    z = json.load(open("scripts/analysis/eval-data/siku-census-784/zongmu-frame.json"))["works"]
    cm = [r for r in z if r["cunmu"]]
    S.append({
        "source": "siku-zongmu", "name": "四庫全書總目提要, copied (著錄) and 存目 entries",
        "url": "zh.wikisource (see scripts/analysis/siku-census-784/)", "licence": "public-domain text; Wikisource CC BY-SA",
        "date_fetched": "2026 (#784; reused, not refetched)", "records": len(z), "records_cunmu": len(cm),
        "unit": "work (one 提要 per title)",
        "fields_present": ["title", "juan_count", "author", "dynasty", "dynasty_group", "part (部)", "class (類)", "cunmu", "source_copy"],
        "frame_file": "../siku-census-784/zongmu-frame.json (already committed)",
        "stats": {"dated_by_dynasty_pct_all": round(100 * sum(r["dynasty_group"] != "unknown" for r in z) / len(z), 1),
                  "dated_by_dynasty_pct_cunmu": round(100 * sum(r["dynasty_group"] != "unknown" for r in cm) / len(cm), 1),
                  "ming_all": sum(r["dynasty_group"] == "Ming" for r in z),
                  "ming_cunmu": sum(r["dynasty_group"] == "Ming" for r in cm),
                  "dynasty_group_all": dict(collections.Counter(r["dynasty_group"] for r in z))},
    })

    # 2b Mingshi
    ms = json.load(open(f"{parsed}/mingshi.json"))
    write_gz_jsonl(ms["works"], f"{out}/mingshi-yiwenzhi.jsonl.gz")
    S.append({
        "source": "mingshi-yiwenzhi", "name": "明史·藝文志 (juan 96-99)",
        "url": "https://zh.wikisource.org/wiki/明史/卷96 .. 卷99 (action=raw)",
        "licence": "public-domain text (1739); Wikisource transcription CC BY-SA 4.0", "date_fetched": FETCHED,
        "bytes_raw": size(f"{RAW}/mingshi"), "records": ms["n_titles_parsed"], "records_stated_by_classes": ms["n_stated_by_classes"],
        "unit": "work (title with juan count and author)", "fields_present": ["title", "juan_count", "author", "part", "class", "dynasty (all 明)"],
        "frame_file": "mingshi-yiwenzhi.jsonl.gz", "class_checks": ms["class_checks"],
    })

    # 2c NLC / Zongmu (terms only)
    S.append({"source": "nlc-guji-pucha", "name": "全国古籍普查登记基本数据库 (NLC national census of ancient books)",
              "url": "http://202.96.31.78/xlsworkbench/publish", "licence": "no terms page found; search interface only, no export",
              "date_fetched": FETCHED, "records": 991408, "records_note": "991,408 records / 9,498,068 册 from 341 institutions (site banner, 2026-04-22)",
              "unit": "holding (copy in an institution)", "frame_file": None})
    S.append({"source": "zhongguo-guji-zongmu", "name": "中國古籍總目 (Zhonghua / Shanghai guji, 2009-13)",
              "url": None, "licence": "copyrighted print; no open data release found", "records": None, "frame_file": None})

    # 3a OpenITI
    bm = json.load(open(f"{RAW}/openiti/OpenITI_Github_clone_all_book_meta.json"))
    orows = [{"id": u, "death_ah": int(u[:4]), "author_uri": u.split(".")[0], "title_lat": (v.get("title_lat") or [None])[0],
              "title_ar": (v.get("title_ar") or [None])[0], "gal_tags": [t for t in v.get("genre_tags", []) if t.startswith("GAL@")],
              "n_versions": len(v.get("versions", []))} for u, v in bm.items()]
    write_gz_jsonl(orows, f"{out}/openiti-works.jsonl.gz")
    S.append({"source": "openiti", "name": "OpenITI corpus metadata (kitab-metadata-automation all_book_meta)",
              "url": "https://github.com/OpenITI/kitab-metadata-automation/tree/master/output ; Zenodo release 2025.1.9",
              "licence": "CC BY-NC-SA 4.0", "date_fetched": FETCHED, "bytes_raw": size(f"{RAW}/openiti"),
              "records": len(orows), "unit": "work (URI), digitised texts only",
              "fields_present": ["uri (author death AH + author + title)", "title_ar", "title_lat", "genre_tags", "versions", "relations"],
              "frame_file": "openiti-works.jsonl.gz",
              "stats": {"death_803_1112_ah": sum(803 <= r["death_ah"] <= 1112 for r in orows),
                        "with_gal_tag": sum(bool(r["gal_tags"]) for r in orows),
                        "june_works_catalog_note": "scripts/works-catalog/ingest-openiti.mjs read the same all_book_meta.json (~8.9K works) in June"}})

    # 3b Kashf
    k = json.load(open(f"{parsed}/kashf.json"))
    write_gz_jsonl(k["entries"], f"{out}/kashf-zunun-entries.jsonl.gz")
    S.append({"source": "kashf-al-zunun", "name": "Kâtib Çelebi, Kashf al-ẓunūn (OpenITI 1067HajjiKhalifa.KashfZunun.JK000468-ara1)",
              "url": "https://raw.githubusercontent.com/OpenITI/1075AH/master/data/1067HajjiKhalifa/1067HajjiKhalifa.KashfZunun/1067HajjiKhalifa.KashfZunun.JK000468-ara1",
              "licence": k["licence"], "date_fetched": FETCHED, "bytes_raw": size(f"{RAW}/kashf"), "records": k["summary"]["entries"],
              "unit": "headword (a work; commentaries listed inside, not split)",
              "fields_present": ["title (headword)", "death_ah (first المتوفى سنة N)", "any_year_ah", "commentary_mentions"],
              "frame_file": "kashf-zunun-entries.jsonl.gz", "stats": k["summary"],
              "flugel": "Lexicon bibliographicum (1835-58, 7 vols) on IA: lexiconbibliogr00-08elgoog, 00flgoog (Google scans, NOT_IN_COPYRIGHT), dli.ministry.02461/02462/03756; vol 6 entry numbers end ~14,997"})

    # 3c GAL
    S.append({"source": "brockelmann-gal-1898", "name": "Brockelmann, Geschichte der arabischen Litteratur (1898-1902)",
              "url": "https://archive.org/details/geschichtederar01brocgoog", "licence": "public domain",
              "date_fetched": FETCHED, "bytes_raw": size(f"{RAW}/gal"), "records": None,
              "unit": "author with numbered works", "frame_file": None,
              "feasibility": json.load(open(f"{RAW}/gal/feasibility.json")),
              "supplements": "Supplementbände 1937-42 (Brill): in copyright; DLI scans exist on IA; terms only, not fetched"})

    # 4 Sanskrit
    S.append({"source": "pandit", "name": "PANDiT (panditproject.org)", "url": "https://www.panditproject.org/",
              "licence": "CC BY-NC-SA (site)", "access": "Cloudflare 403 to scripted fetch (3 URLs); export needs an authenticated browser session (scripts/works-catalog/README.md). STOP per brief: login.",
              "records": None, "frame_file": None})
    S.append({"source": "ncc-madras", "name": "New Catalogus Catalogorum (Univ. of Madras, 1949-)",
              "url": "https://archive.org/search?query=New+Catalogus+Catalogorum",
              "licence": "© University of Madras / NMM (IA uploads by users, labelled CC0 by uploaders)",
              "access": "vols 1-38 on IA; vol 38 (2015) reaches samāṃsaśrāddhanirṇaya–sārahālāhala; ~42 vols by 2019", "records": None, "frame_file": None})
    S.append({"source": "cess-pingree", "name": "Pingree, Census of the Exact Sciences in Sanskrit, Series A vols 1-5 (APS 1970-94)",
              "url": "https://archive.org/details/PingreeCESS", "licence": "CC BY-NC-ND 3.0 (IA upload); also NYU ISAW AWDL",
              "access": "authors a..v; ś ṣ s h never published; subject-selected (jyotiḥśāstra)", "records": None, "frame_file": None})

    json.dump(man, open(f"{out}/manifest.json", "w"), ensure_ascii=False, indent=1)
    for f in sorted(os.listdir(out)):
        print(f, os.path.getsize(f"{out}/{f}"))


if __name__ == "__main__":
    main(*sys.argv[1:5])
