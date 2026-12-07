#!/usr/bin/env python3
# PRIOR ART: scripts/batch/cli-ocr-lane.mjs dropPageImages (removes a reader's ws-* folders when a book's turn ends, one
#   lane only, nothing recorded); scripts/workers/disk-steward.sh archive_one (archives a folder whole, images and all);
#   scripts/workers/transcripts-to-r2.py (only SELECTS transcript folders). None keeps a list of what it dropped, and none
#   can rewrite an archive that already exists.
#
# Removes COPIES of library page images from a folder before the disk steward archives it, or from an archive that
# already exists (#1586; Derek 2026-12-03: "those we don't need, just the pointer and the text"). In the three cold
# archives opened on 2026-12-03, 95-99% of the bytes were such copies: 797 GB of R2 cold/ held perhaps 40 GB of text.
#
# A copy is, by name:
#   1. any picture inside a folder named ws-* (cli-ocr.mjs and its siblings put the served page image in a per-page or
#      per-call workspace, ws-<page_id>/<page_id>.jpg or ws-call-<id>/p01.jpg, for the model to open);
#   2. any picture named exactly <24-hex page id>.<jpg|jpeg|png|webp> (lanes fetch a page's image to <dir>/<page_id>.jpg);
#   3. an image embedded in a Claude Code transcript (any .jsonl, matched by the image block itself): the base64 "data" of an image
#      block is emptied and the block gains "stripped": "<bytes> bytes sha256 <hash>". The line stays valid JSON.
# What is NOT a copy and stays: crops, rotations (<id>.r90.jpg), split halves (<id>_1.jpg), restored plates, atlases,
# screenshots, anything else. A picture we made is never named exactly like a page.
# Every dropped picture gets a row in IMAGE-COPIES-DROPPED.tsv at the folder's top (path, bytes, sha256, rule), and that
# file is archived with the rest; each read's own meta.json already records the image URL and sha256 it was sent.
#
#   drop-image-copies.py folder DIR [--dry-run]     prints one JSON summary line
#   drop-image-copies.py stream --summary FILE      tar on stdin -> tar on stdout (wrap with zstd -d / zstd)
import argparse, base64, hashlib, io, json, os, re, sys, tarfile

PIC = re.compile(r'\.(jpe?g|png|webp)$', re.I)
PAGE_ID_PIC = re.compile(r'^[0-9a-f]{24}\.(jpe?g|png|webp)$', re.I)
# The base64 body of an image in a Claude Code transcript. Two shapes are seen: "source":{"type":"base64","data":"…"}
# (the message) and "file":{"base64":"…"} (the Read tool's result). Matched by the image's own first bytes, base64 of
# a JPEG (/9j/), PNG (iVBOR), WebP (UklGR) or GIF (R0lGOD) header, 2,000+ characters long.
B64_IMAGE = re.compile(rb'("(?:data|base64)"\s*:\s*)"((?:/9j/|iVBOR|UklGR|R0lGOD)[A-Za-z0-9+/=]{2000,})"')
MANIFEST = 'IMAGE-COPIES-DROPPED.tsv'


def copy_rule(rel):
    """'ws' / 'page-id' when the path (relative, / separated) names a page-image copy, else None."""
    parts = rel.split('/')
    name = parts[-1]
    if not PIC.search(name): return None
    if any(p.startswith('ws-') for p in parts[:-1]): return 'ws'
    if PAGE_ID_PIC.match(name): return 'page-id'
    return None


def is_transcript(rel):
    # Any .jsonl: the pattern itself is the test (an image block's media_type then 2,000+ base64 characters), and a
    # folder archived from <home>/projects/<F> has no "projects" in its members' paths.
    return rel.endswith('.jsonl')


def strip_transcript(data):
    """(new bytes, [(bytes, sha256)]) with every embedded image's base64 emptied."""
    gone = []
    def sub(m):
        raw = base64.b64decode(m.group(2) + b'=' * (-len(m.group(2)) % 4), validate=False)
        h = hashlib.sha256(raw).hexdigest()
        gone.append((len(raw), h))
        return m.group(1) + b'"", "stripped": "' + f'{len(raw)} bytes sha256 {h}'.encode() + b'"'
    return B64_IMAGE.sub(sub, data), gone


def sha_file(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''): h.update(b)
    return h.hexdigest()


def run_folder(root, dry):
    rows, stats = [], {'folder': root, 'dropped': 0, 'dropped_bytes': 0, 'transcripts': 0, 'transcript_images': 0, 'transcript_bytes': 0, 'dry_run': dry}
    for d, ds, fs in os.walk(root):
        for n in fs:
            p = os.path.join(d, n); rel = os.path.relpath(p, root).replace(os.sep, '/')
            if os.path.islink(p) or rel == MANIFEST: continue
            rule = copy_rule(rel)
            if rule:
                size = os.path.getsize(p)
                rows.append((rel, size, sha_file(p), rule))
                stats['dropped'] += 1; stats['dropped_bytes'] += size
                if not dry: os.remove(p)
            elif is_transcript(rel):
                with open(p, 'rb') as f: data = f.read()
                new, gone = strip_transcript(data)
                if not gone: continue
                stats['transcripts'] += 1; stats['transcript_images'] += len(gone); stats['transcript_bytes'] += len(data) - len(new)
                rows += [(rel, b, h, 'transcript-image') for b, h in gone]
                if not dry:
                    st = os.stat(p); tmp = p + '.stripping'
                    with open(tmp, 'wb') as f: f.write(new)
                    os.replace(tmp, p)
                    os.utime(p, ns=(st.st_atime_ns, st.st_mtime_ns))   # an archive candidate is chosen by its last write
    if rows and not dry:
        mp = os.path.join(root, MANIFEST)
        new = not os.path.exists(mp)
        with open(mp, 'a') as f:
            if new: f.write('path\tbytes\tsha256\trule\n')
            for r in rows: f.write('\t'.join(map(str, r)) + '\n')
    print(json.dumps(stats))


def run_stream(summary):
    """Copies a tar stream member by member, leaving out the copies; appends the manifest under the archive's top folder."""
    src = tarfile.open(fileobj=sys.stdin.buffer, mode='r|')
    dst = tarfile.open(fileobj=sys.stdout.buffer, mode='w|', format=tarfile.PAX_FORMAT)
    rows, top = [], None
    stats = {'members_in': 0, 'members_out': 0, 'dropped': 0, 'dropped_bytes': 0, 'transcripts': 0, 'transcript_images': 0, 'transcript_bytes': 0}
    for m in src:
        stats['members_in'] += 1
        name = m.name[2:] if m.name.startswith('./') else m.name
        if top is None and '/' not in name.rstrip('/'): top = m.name.rstrip('/')
        if m.isfile():
            # The archive's members are ./<folder>/…; the rules read the path inside the folder.
            rel = name.split('/', 1)[1] if '/' in name else name
            rule = copy_rule(rel)
            if rule:
                h = hashlib.sha256()
                f = src.extractfile(m)
                for b in iter(lambda: f.read(1 << 20), b''): h.update(b)
                rows.append((rel, m.size, h.hexdigest(), rule)); stats['dropped'] += 1; stats['dropped_bytes'] += m.size
                continue
            if is_transcript(rel):
                data = src.extractfile(m).read()
                new, gone = strip_transcript(data)
                if gone:
                    stats['transcripts'] += 1; stats['transcript_images'] += len(gone); stats['transcript_bytes'] += len(data) - len(new)
                    rows += [(rel, b, h, 'transcript-image') for b, h in gone]
                m.size = len(new)
                dst.addfile(m, io.BytesIO(new)); stats['members_out'] += 1
                continue
            dst.addfile(m, src.extractfile(m))
        else:
            dst.addfile(m)
        stats['members_out'] += 1
    if rows:
        body = ('path\tbytes\tsha256\trule\n' + ''.join('\t'.join(map(str, r)) + '\n' for r in rows)).encode()
        ti = tarfile.TarInfo(f"{top or '.'}/{MANIFEST}"); ti.size = len(body); ti.mode = 0o644
        dst.addfile(ti, io.BytesIO(body)); stats['members_out'] += 1
    dst.close()
    sys.stdout.buffer.flush()
    with open(summary, 'w') as f: json.dump(stats, f)


def main():
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest='mode', required=True)
    a = sp.add_parser('folder'); a.add_argument('dir'); a.add_argument('--dry-run', action='store_true')
    b = sp.add_parser('stream'); b.add_argument('--summary', required=True)
    args = ap.parse_args()
    if args.mode == 'folder': run_folder(os.path.abspath(args.dir), args.dry_run)
    else: run_stream(args.summary)


if __name__ == '__main__':
    main()
