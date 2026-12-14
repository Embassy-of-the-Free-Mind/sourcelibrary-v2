import { NextRequest, NextResponse } from 'next/server';
import { withAdminAuth } from '@/lib/auth-helpers';
import { generateApiKey, keyIdFilter } from '@/lib/dataset/api-keys';
import { DatasetTier, DATASET_TIERS } from '@/lib/dataset/types';
import { getDb } from '@/lib/mongodb';
import { DEFAULT_EXPIRY_DAYS, parseGrantFields, uncappedGrantRefusal } from '@/lib/dataset/key-grant';

/**
 * GET /api/admin/api-keys — List all API keys (admin view)
 *
 * Query params:
 *   ?user_id=... — filter by user
 *   ?status=active|revoked — filter by status
 */
export const GET = withAdminAuth(async (request: NextRequest) => {
  const db = await getDb();
  const url = new URL(request.url);
  const userId = url.searchParams.get('user_id');
  const status = url.searchParams.get('status');

  const filter: Record<string, any> = {};
  if (userId) filter.user_id = userId;
  if (status) filter.status = status;

  const keys = await db.collection('api_keys')
    .find(filter)
    .project({ key_hash: 0 })
    .sort({ created_at: -1 })
    .toArray();

  return NextResponse.json({ keys, count: keys.length });
});

/**
 * POST /api/admin/api-keys — Mint an API key for a partner
 *
 * Body: {
 *   name: string,          // e.g. "Paul Dijstelberge — Embassy of the Free Mind"
 *   user_id: string,       // identifier for the partner (email or slug)
 *   tier: DatasetTier,     // "explorer" | "language" | "domain" | "full" | "enterprise"
 *   languages?: string[],  // for "language" tier — which languages
 *   clusters?: string[],   // for "domain" tier — which clusters
 *   pages_per_day?: number,   // this key's own daily page cap (omit = the tier's; paid tiers have none)
 *   expires_in_days?: number, // default 90; 0 = no expiry, and say why in `purpose`
 *   purpose?: string,         // what the key was granted for, in a sentence
 *   contact?: string,         // who to write to about it
 * }
 *
 * A hand-made key expires in 90 days unless told otherwise (#828): every partner
 * key made before that had no cap and no expiry, so nothing ever brought the
 * grant back for a second look.
 */
export const POST = withAdminAuth(async (request: NextRequest) => {
  const body = await request.json();
  const { name, user_id, tier, languages, clusters, clean_images, purpose, contact } = body;
  const grant = parseGrantFields(body, { defaultExpiryDays: DEFAULT_EXPIRY_DAYS });
  if ('error' in grant) return NextResponse.json({ error: grant.error }, { status: 400 });
  const scope = await parseCollections(body.collections);
  if ('error' in scope) return NextResponse.json({ error: scope.error }, { status: 400 });

  if (!name || !user_id) {
    return NextResponse.json(
      { error: 'name and user_id are required' },
      { status: 400 }
    );
  }

  // No default: a paid tier has no daily cap, so it is never what an omitted field means (#2223).
  if (typeof tier !== 'string' || !Object.hasOwn(DATASET_TIERS, tier)) {
    return NextResponse.json(
      { error: `tier is required. Valid: ${Object.keys(DATASET_TIERS).join(', ')}` },
      { status: 400 }
    );
  }
  const selectedTier = tier as DatasetTier;
  const refusal = uncappedGrantRefusal({
    tier: selectedTier, pagesPerDay: grant.pagesPerDay,
    purpose: typeof purpose === 'string' ? purpose : undefined,
    contact: typeof contact === 'string' ? contact : undefined,
  });
  if (refusal) return NextResponse.json({ error: refusal }, { status: 400 });

  const { key, doc } = await generateApiKey(user_id, selectedTier, name, {
    languages,
    clusters,
    cleanImages: clean_images === true,
    pagesPerDay: grant.pagesPerDay,
    expiresAt: grant.expiresAt ?? null,
    purpose: typeof purpose === 'string' ? purpose.trim() || undefined : undefined,
    contact: typeof contact === 'string' ? contact.trim() || undefined : undefined,
    collections: scope.collections ?? undefined,
  });

  return NextResponse.json({
    key, // Only shown once — save it now
    id: doc._id,
    prefix: doc.key_prefix,
    name: doc.name,
    user_id: doc.user_id,
    tier: doc.tier,
    permissions: doc.permissions,
    rate_limit: doc.rate_limit,
    expires_at: doc.expires_at,
    purpose: doc.purpose ?? null,
    collections: doc.permissions.collections ?? null,
    scope: scope.size ?? null,
    created_at: doc.created_at,
    message: 'Save this key. It will not be shown again.',
  }, { status: 201 });
});

/**
 * PATCH /api/admin/api-keys — Change a key's name or its grant
 *
 * Body: { key_id: string, name?, pages_per_day?, expires_in_days?, expires_at?, purpose?, contact? }
 *   pages_per_day: 0 removes the key's own cap (it falls back to its tier's).
 *   expires_in_days: 0 or expires_at: null removes the expiry.
 */
export const PATCH = withAdminAuth(async (request: NextRequest) => {
  const body = await request.json();
  if (!body.key_id) {
    return NextResponse.json({ error: 'key_id is required' }, { status: 400 });
  }
  const grant = parseGrantFields(body, {});
  if ('error' in grant) return NextResponse.json({ error: grant.error }, { status: 400 });

  const set: Record<string, unknown> = {};
  if (typeof body.name === 'string' && body.name.trim()) set.name = body.name.trim();
  if (typeof body.purpose === 'string') set.purpose = body.purpose.trim();
  if (typeof body.contact === 'string') set.contact = body.contact.trim();
  if (grant.pagesPerDay !== undefined) set['rate_limit.pages_per_day'] = grant.pagesPerDay;
  if (grant.expiresAt !== undefined) set.expires_at = grant.expiresAt;
  // collections: null lifts the scope (the key covers every book again).
  const scope = await parseCollections(body.collections);
  if ('error' in scope) return NextResponse.json({ error: scope.error }, { status: 400 });
  const unset: Record<string, ''> = {};
  if (scope.collections) set['permissions.collections'] = scope.collections;
  else if (body.collections === null) unset['permissions.collections'] = '';
  if (Object.keys(set).length === 0 && Object.keys(unset).length === 0) {
    return NextResponse.json({ error: 'Nothing to change: send name, pages_per_day, expires_in_days, expires_at, purpose, contact or collections' }, { status: 400 });
  }
  if (Object.keys(set).some((k) => k !== 'name') || Object.keys(unset).length) set.grant_changed_at = new Date();

  const db = await getDb();
  // keyIdFilter: ids are ObjectIds, and the string from the request body matched
  // nothing, so rename and revoke answered "Key not found" for every real key.
  const result = await db.collection('api_keys').updateOne(
    keyIdFilter(String(body.key_id)),
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
  );

  if (result.matchedCount === 0) {
    return NextResponse.json({ error: 'Key not found' }, { status: 404 });
  }

  return NextResponse.json({ updated: true, changed: [...Object.keys(set), ...Object.keys(unset)], ...(scope.size ? { scope: scope.size } : {}) });
});

/**
 * DELETE /api/admin/api-keys — Revoke any API key (admin override)
 *
 * Body: { key_id: string }
 */
export const DELETE = withAdminAuth(async (request: NextRequest) => {
  const body = await request.json();
  if (!body.key_id) {
    return NextResponse.json({ error: 'key_id required' }, { status: 400 });
  }

  const db = await getDb();
  const result = await db.collection('api_keys').updateOne(
    keyIdFilter(String(body.key_id)),
    { $set: { status: 'revoked' } }
  );

  if (result.modifiedCount === 0) {
    return NextResponse.json(
      { error: 'Key not found or already revoked' },
      { status: 404 }
    );
  }

  return NextResponse.json({ revoked: true });
});

/**
 * The collection scope from a request body. Every slug must be a collection
 * that exists and holds live books: a misspelt slug would mint a key that reads
 * nothing, and an empty scope reads as "broken", not "limited". Answers with the
 * scope's size, so whoever grants it sees what they granted.
 */
async function parseCollections(
  raw: unknown,
): Promise<{ collections?: string[]; size?: { books: number; pages: number } } | { error: string }> {
  if (raw === undefined || raw === null) return {};
  if (!Array.isArray(raw) || raw.length === 0 || raw.some((s) => typeof s !== 'string' || !s.trim())) {
    return { error: 'collections must be a non-empty list of collection slugs, or null to lift the scope' };
  }
  const slugs = [...new Set((raw as string[]).map((s) => s.trim()))];
  const db = await getDb();
  const known = await db.collection('collections').find({ slug: { $in: slugs } }).project({ _id: 0, slug: 1 }).toArray();
  const missing = slugs.filter((s) => !known.some((k) => k.slug === s));
  if (missing.length) return { error: `No such collection: ${missing.join(', ')}` };
  const [size] = await db.collection('books').aggregate([
    { $match: { visible: true, pages_count: { $gt: 0 }, collections: { $in: slugs } } },
    { $group: { _id: null, books: { $sum: 1 }, pages: { $sum: '$pages_count' } } },
  ], { maxTimeMS: 20000 }).toArray();
  if (!size?.books) return { error: `These collections hold no live books: ${slugs.join(', ')}` };
  return { collections: slugs, size: { books: size.books, pages: size.pages } };
}
