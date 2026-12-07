/**
 * Sign-off-gated purge of duplicate artwork records (#2209).
 *
 * SOFT-DELETES (recoverable) the non-keeper of each confirmed duplicate pair,
 * mirroring the canonical delete path in src/app/api/books/[id]/route.ts:
 * archive the full doc + any pages to `deleted_books`, then remove from the live
 * collections. Every removed record is restorable via POST /api/books/restore/{id}.
 *
 * Input: the two READ-ONLY reports from the dedup detectors —
 *   scripts/output/artwork-exact-duplicates.json        (HIGH: commons_sha1)
 *   scripts/output/artwork-dedup-clip-confirmed.json     (CLIP verdict=confirmed)
 *
 * SAFETY (Data Protection CRITICAL — artworks are never batch-deleted casually):
 *   • DRY-RUN by default. Nothing is deleted without --apply.
 *   • HIDDEN-ONLY by default. Visible dups (the 2 public pairs) are skipped
 *     unless --include-visible is passed, and are always listed individually.
 *   • Keeper is NEVER deleted, and re-verified to still exist at apply-time.
 *   • Each removable id is RE-VERIFIED live before deletion:
 *       - still exists, is content_type:'artwork', and (unless --include-visible)
 *         still visible:false;
 *       - for the sha1 tier, still shares commons_sha1 with its keeper (guards a
 *         stale report — the identity is re-confirmed against current data);
 *       - keeper still present. Any failure → skip that record, don't delete.
 *   • Prints BOTH the candidate count and the post-verify actual count.
 *   • Writes a manifest of everything deleted (id, keeper, reason) before acting.
 *
 * Usage:
 *   set -a; source .env.production.local; set +a
 *   node scripts/maintenance/purge-artwork-duplicates.mjs            # dry-run, both tiers, hidden-only
 *   node scripts/maintenance/purge-artwork-duplicates.mjs --sha1-only
 *   node scripts/maintenance/purge-artwork-duplicates.mjs --clip-only
 *   node scripts/maintenance/purge-artwork-duplicates.mjs --apply    # DELETE (soft, recoverable)
 *   node scripts/maintenance/purge-artwork-duplicates.mjs --apply --include-visible --limit=2
 */
import { MongoClient } from 'mongodb';
import { readFileSync, writeFileSync } from 'fs';
import { deleteBookArchived } from '../lib/delete-book.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';

const APPLY = process.argv.includes('--apply');
const SHA1_ONLY = process.argv.includes('--sha1-only');
const CLIP_ONLY = process.argv.includes('--clip-only');
const INCLUDE_VISIBLE = process.argv.includes('--include-visible');
const LIMIT = Number((process.argv.find(a => a.startsWith('--limit=')) || '').split('=')[1]) || 0;

const SHA1_REPORT = 'scripts/output/artwork-exact-duplicates.json';
const CLIP_REPORT = 'scripts/output/artwork-dedup-clip-confirmed.json';
const MANIFEST = 'scripts/output/artwork-purge-manifest.json';

function loadCandidates() {
  const cands = new Map(); // removableId -> { id, keeper, reason, tier }
  if (!CLIP_ONLY) {
    const rep = JSON.parse(readFileSync(SHA1_REPORT, 'utf8'));
    for (const g of rep.groups.filter(g => g.tier === 'high')) {
      for (const r of g.remove) {
        cands.set(r.id, { id: r.id, keeper: g.keeper.id, reason: 'commons_sha1 byte-identical', tier: 'sha1' });
      }
    }
  }
  if (!SHA1_ONLY) {
    const rep = JSON.parse(readFileSync(CLIP_REPORT, 'utf8'));
    for (const g of rep.groups) {
      for (const p of g.pairs) {
        if (p.verdict !== 'confirmed') continue;
        // sha1 wins if a record is somehow in both — don't downgrade the reason.
        if (!cands.has(p.id)) {
          cands.set(p.id, { id: p.id, keeper: g.keeper, reason: `CLIP confirmed (${p.similarity})`, tier: 'clip' });
        }
      }
    }
  }
  return [...cands.values()];
}

// A slug the Commons importer mangled: a Wikidata QS fragment glued on, or a numeric collision suffix.
const JUNK_SLUG = /(?:label|title)-?qs|qsp\d|qsl[a-z]{2}|-\d+$/;
const slugScore = (d) => (d?.slug && !JUNK_SLUG.test(d.slug) ? 1 : 0);
const commonsFile = (d) => String(d?.source_ids?.commons || d?.commons_page_title || '')
  .replace(/^File:/, '').replace(/_/g, ' ').trim();

async function main() {
  const candidates = loadCandidates();
  console.log(`Candidates loaded: ${candidates.length} (sha1${CLIP_ONLY ? ' skipped' : ''}, clip${SHA1_ONLY ? ' skipped' : ''})`);

  const mc = new MongoClient(process.env.MONGODB_URI);
  await mc.connect();
  const db = mc.db('bookstore');
  const books = db.collection('books');
  const PROJ = { _id: 1, id: 1, slug: 1, title: 1, visible: 1, content_type: 1, commons_sha1: 1, source_ids: 1,
    commons_page_title: 1, image_upgrade_source: 1, collections: 1, art_collection_rank: 1, enrichment: 1 };

  // Group by the detector's keeper, so a group of N gets ONE keeper chosen over all N members.
  const byGroup = new Map();
  for (const c of candidates) {
    if (c.id === c.keeper) continue;
    if (!byGroup.has(c.keeper)) byGroup.set(c.keeper, []);
    byGroup.get(c.keeper).push(c);
  }

  const plan = []; // { keeper, dups: [...], merge }
  const skipped = { missing: 0, keeper_missing: 0, visible: 0, not_artwork: 0, sha1_mismatch: 0, image_upgraded: 0, files_differ: 0 };
  for (const [keeperId, members] of byGroup) {
    const keeper0 = await books.findOne({ id: keeperId }, { projection: PROJ });
    if (!keeper0) { skipped.keeper_missing += members.length; continue; } // never orphan a pair
    const dups = [];
    for (const c of members) {
      const dup = await books.findOne({ id: c.id }, { projection: PROJ });
      if (!dup) { skipped.missing++; continue; }
      if (dup.content_type !== 'artwork') { skipped.not_artwork++; continue; }
      if (!INCLUDE_VISIBLE && dup.visible === true) { skipped.visible++; continue; }
      if (c.tier === 'sha1') {
        if (!dup.commons_sha1 || dup.commons_sha1 !== keeper0.commons_sha1) { skipped.sha1_mismatch++; continue; }
        // A swapped-in image keeps its OLD sha1 (handoff 2026-08-10-artwork-source-ids): sha1 equality
        // proves nothing once either side was upgraded, or when they name different Commons files.
        if (dup.image_upgrade_source || keeper0.image_upgrade_source) { skipped.image_upgraded++; continue; }
        if (commonsFile(dup) && commonsFile(keeper0) && commonsFile(dup) !== commonsFile(keeper0)) { skipped.files_differ++; continue; }
      }
      dups.push({ ...c, doc: dup });
    }
    if (!dups.length) continue;
    // Keeper over the whole verified group: visible first, then a clean slug, then the detector's pick.
    const all = [{ doc: keeper0, detector: true }, ...dups.map((d) => ({ doc: d.doc, detector: false, c: d }))];
    all.sort((a, b) => (b.doc.visible === true) - (a.doc.visible === true) || slugScore(b.doc) - slugScore(a.doc) || b.detector - a.detector);
    const keeper = all[0].doc;
    const removes = all.slice(1).map((x) => ({ doc: x.doc, reason: x.c?.reason || dups[0].reason, tier: x.c?.tier || dups[0].tier }));
    // What the keeper gains, so a deletion loses no collection, source id or label.
    const collections = [...new Set(removes.flatMap((r) => r.doc.collections || []))].filter((x) => !(keeper.collections || []).includes(x));
    const sourceIds = {};
    for (const r of removes) for (const [k, v] of Object.entries(r.doc.source_ids || {})) if (keeper.source_ids?.[k] == null && sourceIds[k] == null) sourceIds[k] = v;
    const ranks = {};
    for (const r of removes) for (const [k, v] of Object.entries(r.doc.art_collection_rank || {})) if (keeper.art_collection_rank?.[k] == null && ranks[k] == null) ranks[k] = v;
    const enrichment = !keeper.enrichment && removes.find((r) => r.doc.enrichment)?.doc.enrichment;
    plan.push({ keeper, removes, merge: { collections, sourceIds, ranks, enrichment: enrichment || null } });
  }

  const finalPlan = LIMIT ? plan.slice(0, LIMIT) : plan;
  const removals = finalPlan.flatMap((p) => p.removes.map((r) => ({ ...r, keeper: p.keeper })));
  const visibleCount = removals.filter((r) => r.doc.visible === true).length;
  const swapped = finalPlan.filter((p) => !candidates.some((c) => c.keeper === p.keeper.id)).length;

  console.log(`\n── Purge plan (${APPLY ? 'APPLY' : 'DRY-RUN'}) ─────────────────────`);
  console.log(`Candidates:           ${candidates.length}`);
  console.log(`Skipped on re-verify: ${JSON.stringify(skipped)}`);
  console.log(`Groups:               ${finalPlan.length} (keeper changed to a visible/clean-slug member in ${swapped})`);
  console.log(`Will soft-delete:     ${removals.length}  (${visibleCount} currently visible)`);
  console.log(`Keepers gaining collections: ${finalPlan.filter((p) => p.merge.collections.length).length}, source ids: ${finalPlan.filter((p) => Object.keys(p.merge.sourceIds).length).length}, enrichment: ${finalPlan.filter((p) => p.merge.enrichment).length}`);
  for (const p of finalPlan.filter((x) => x.removes.some((r) => r.doc.visible)).slice(0, 5)) {
    console.log(`  keep ${p.keeper.slug}  ←  ${p.removes.map((r) => r.doc.slug).join(', ')}`);
  }

  // Always write the manifest (what would/did happen) before touching data.
  writeFileSync(MANIFEST, JSON.stringify({
    apply: APPLY, generated: 'purge-artwork-duplicates', include_visible: INCLUDE_VISIBLE,
    count: removals.length, visible_count: visibleCount,
    groups: finalPlan.map((p) => ({ keeper: p.keeper.id, keeper_slug: p.keeper.slug, merge: { ...p.merge, enrichment: !!p.merge.enrichment },
      removed: p.removes.map((r) => ({ id: r.doc.id, slug: r.doc.slug, title: r.doc.title, reason: r.reason, tier: r.tier, was_visible: r.doc.visible === true })) })),
  }, null, 2));
  console.log(`Manifest → ${MANIFEST}`);

  if (!APPLY) {
    console.log(`\nDRY-RUN — no deletions. Re-run with --apply to soft-delete (recoverable via /api/books/restore/{id}).`);
    await mc.close();
    return;
  }

  let done = 0;
  for (const p of finalPlan) {
    // 1. Merge onto the keeper first: if the merge fails, nothing is deleted.
    const set = {};
    for (const [k, v] of Object.entries(p.merge.sourceIds)) set[`source_ids.${k}`] = v;
    for (const [k, v] of Object.entries(p.merge.ranks)) set[`art_collection_rank.${k}`] = v;
    if (p.merge.enrichment) set.enrichment = p.merge.enrichment;
    if (p.keeper.visible !== true && p.removes.some((r) => r.doc.visible === true)) set.visible = true; // never hide the work itself
    const update = {};
    if (Object.keys(set).length) update.$set = set;
    if (p.merge.collections.length) update.$addToSet = { collections: { $each: p.merge.collections } };
    if (Object.keys(update).length) await books.updateOne({ _id: p.keeper._id }, update);
    await recordSweepAction(db, { sweep: 'artwork-dedup-1344', book_id: p.keeper.id, action: 'dedup-keeper-merged',
      detail: { removed: p.removes.map((r) => r.doc.id), merged: { ...p.merge, enrichment: !!p.merge.enrichment } } });
    // 2. Archive-then-delete each duplicate. `deleted_reason` (with "dedup … keeper <id>") is what
    //    findDeletedDuplicateKeeper() reads to redirect the old URL; the helper itself writes `deletion_reason`.
    for (const r of p.removes) {
      const reason = `artwork dedup (#2209, #1344): ${r.reason}; keeper ${p.keeper.id}`;
      const res = await deleteBookArchived(db, r.doc.id, reason, { stamp: { deleted_reason: reason } });
      if (res) done++;
    }
    if (done % 50 < p.removes.length) console.log(`  soft-deleted ${done}/${removals.length}`);
  }
  console.log(`\nDone. Soft-deleted ${done} duplicate artworks (recoverable). Manifest at ${MANIFEST}.`);
  await mc.close();
}

main().catch(e => { console.error(e); process.exit(1); });
