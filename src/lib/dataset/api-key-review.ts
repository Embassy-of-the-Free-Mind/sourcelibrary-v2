/**
 * Approve or deny one pending API key request. Shared by the admin page's route
 * (/api/admin/api-key-requests) and the decision queue (/api/admin/decisions),
 * so a request is reviewed the same way from either door.
 *
 * PRIOR ART: src/app/api/admin/api-key-requests/route.ts — this is its POST
 * body moved here unchanged in effect, plus one fix: the request is claimed
 * with a single conditional update before the key is minted, so two reviewers
 * (the page and the queue) cannot mint two keys for one request.
 */
import { ObjectId, type Db } from 'mongodb';
import { generateApiKey } from './api-keys';
import { DATASET_TIERS, type DatasetTier } from './types';
import { sendApiKeyEmail } from '@/lib/membership-email';
import { DEFAULT_EXPIRY_DAYS, DEFAULT_GRANT_TIER, uncappedGrantRefusal } from './key-grant';

export const KEY_REQUESTS_COLLECTION = 'api_key_requests';

export interface KeyRequestDoc {
  _id: ObjectId;
  name: string;
  email: string;
  organization: string | null;
  use_case: string;
  requested_tier: string;
  /** The terms version agreed to when asking. Absent on requests from before 2026-11-04. */
  terms_version?: string;
  status: 'pending' | 'approving' | 'approved' | 'denied';
  created_at: Date;
}

export type ReviewResult =
  | { ok: true; status: 'denied' }
  | { ok: true; status: 'approved'; key: string; prefix: string; tier: DatasetTier; name: string; email: string; emailed: boolean }
  | { ok: false; code: 400 | 404; error: string };

export async function reviewKeyRequest(
  db: Db,
  requestId: string,
  action: 'approve' | 'deny',
  reviewedBy: string,
  opts: { tier?: DatasetTier; notes?: string | null } = {},
): Promise<ReviewResult> {
  if (!ObjectId.isValid(requestId)) return { ok: false, code: 400, error: 'Invalid request_id' };
  const _id = new ObjectId(requestId);
  const col = db.collection(KEY_REQUESTS_COLLECTION);
  const notes = opts.notes || null;

  if (action === 'deny') {
    const res = await col.updateOne(
      { _id, status: 'pending' },
      { $set: { status: 'denied', reviewed_at: new Date(), reviewed_by: reviewedBy, notes } },
    );
    if (!res.modifiedCount) return { ok: false, code: 404, error: 'Request not found or already reviewed' };
    return { ok: true, status: 'denied' };
  }

  const pending = await col.findOne({ _id, status: 'pending' }) as KeyRequestDoc | null;
  if (!pending) return { ok: false, code: 404, error: 'Request not found or already reviewed' };
  // The reviewer's tier, else the free one. The tier the requester typed is shown to the
  // reviewer and never minted on its own: it used to be, with 'full' as the fallback, so one
  // tap on a request that named no tier made a key with no daily cap (#2223).
  const tier = (opts.tier || DEFAULT_GRANT_TIER) as DatasetTier;
  if (!Object.hasOwn(DATASET_TIERS, tier)) return { ok: false, code: 400, error: `Invalid tier: ${tier}` };
  const purpose = typeof pending.use_case === 'string' ? pending.use_case.trim().slice(0, 500) || undefined : undefined;
  // A reviewer who names a paid tier answers the same rule as the admin route.
  const refusal = uncappedGrantRefusal({ tier, purpose, contact: pending.email });
  if (refusal) return { ok: false, code: 400, error: refusal };

  // Claim before minting: only one reviewer gets past this line per request.
  const claim = await col.updateOne({ _id, status: 'pending' }, { $set: { status: 'approving' } });
  if (!claim.modifiedCount) return { ok: false, code: 404, error: 'Request not found or already reviewed' };

  const name = pending.organization ? `${pending.name} · ${pending.organization}` : pending.name;
  const expiresAt = new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 24 * 3600 * 1000);
  let minted;
  try {
    minted = await generateApiKey(pending.email, tier, name, {
      termsVersion: pending.terms_version,
      // An approved request is a hand-made key, so it expires like one (#828;
      // Derek, 2026-11-24). Before, this button minted a key with no end date.
      expiresAt,
      purpose,
      // Who to write to about this key: the address that asked for it.
      contact: pending.email,
    });
  } catch (e) {
    await col.updateOne({ _id, status: 'approving' }, { $set: { status: 'pending' } });
    throw e;
  }
  await col.updateOne(
    { _id },
    {
      $set: {
        status: 'approved', reviewed_at: new Date(), reviewed_by: reviewedBy,
        approved_tier: tier, api_key_prefix: minted.doc.key_prefix, notes,
      },
    },
  );

  // The plaintext key exists only in this response and the email, so a failed
  // email is reported to the reviewer rather than swallowed.
  let emailed = Boolean(process.env.RESEND_API_KEY);
  if (emailed) {
    await sendApiKeyEmail(pending.email, pending.name, minted.key, DATASET_TIERS[tier].name, expiresAt).catch((err) => {
      console.error('[api-keys] Failed to send key email:', err);
      emailed = false;
    });
  }
  return { ok: true, status: 'approved', key: minted.key, prefix: minted.doc.key_prefix, tier, name, email: pending.email, emailed };
}
