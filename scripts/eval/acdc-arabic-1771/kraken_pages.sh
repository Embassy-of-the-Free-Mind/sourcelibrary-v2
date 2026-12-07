#!/bin/bash
# PRIOR ART: scripts/eval/greek-ms-kraken-5619.sh (Kraken over every page of five books, checkpointed, nice'd) and
# OpenITI/acdc_train bin/batkraken.sh (ACDC's batch Kraken call: segment -bl, ocr, --base-dir R); neither fetches our
# archived images or caps image size. This does both, on CPU, two workers (#1771).
#
# Kraken over the matched pages of the ACDC pilot (#1771). CPU only: `-d cpu` is required, Kraken's default device is
# "auto" and takes the shared gex45 card (the first run did, unnoticed, until vLLM grew and 84 pages failed with CUDA OOM).
#   [WORKERS=2] kraken_pages.sh <pages.jsonl> <outdir> <model.mlmodel>   (a second launcher on the reversed list may share outdir)
# pages.jsonl rows need {id, img}. Writes <outdir>/img/<id>.jpg (long side <= 2400 px) and <outdir>/alto/<id>.xml.
# Resumable: a page with an ALTO file is skipped. Two workers x 3 threads, about 2 GB RAM each, nice 10.
set -u
PAGES=$1; OUT=$2; MODEL=$3
KR=/root/bench/kraken/bin/kraken; PY=/root/bench/kraken/bin/python
mkdir -p "$OUT/img" "$OUT/alto" "$OUT/log"
one() {
  id=$1; img=$2
  [ -s "$OUT/alto/$id.xml" ] && return 0
  if [ ! -s "$OUT/img/$id.jpg" ]; then
    curl -sfL --retry 3 -o "$OUT/img/$id.orig" "$img" || { echo "$id fetch-failed" >> "$OUT/log/failed.txt"; return 0; }
    $PY -c "import sys;from PIL import Image;im=Image.open(sys.argv[1]).convert('RGB');im.thumbnail((2400,2400));im.save(sys.argv[2],quality=92)" \
      "$OUT/img/$id.orig" "$OUT/img/$id.jpg" && rm -f "$OUT/img/$id.orig"
  fi
  OMP_NUM_THREADS=3 timeout 900 nice -n 10 $KR -d cpu -i "$OUT/img/$id.jpg" "$OUT/alto/$id.tmp" -a --threads 3 \
    segment -bl -d horizontal-rl ocr -m "$MODEL" --base-dir R > "$OUT/log/$id.log" 2>&1 \
    && mv "$OUT/alto/$id.tmp" "$OUT/alto/$id.xml" && rm -f "$OUT/log/$id.log" \
    || echo "$id kraken-failed" >> "$OUT/log/failed.txt"
}
export -f one; export OUT MODEL KR PY
python3 -c "import json,sys
for l in open(sys.argv[1]):
    r=json.loads(l); print(r['id'], r['img'])" "$PAGES" | xargs -P "${WORKERS:-2}" -n 2 bash -c 'one "$0" "$1"'
echo "done $(ls "$OUT/alto" | grep -c '\.xml$') alto"
