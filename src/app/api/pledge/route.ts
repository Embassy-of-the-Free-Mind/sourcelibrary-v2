import { NextRequest, NextResponse, after } from 'next/server';
import { createHash } from 'crypto';
import { getDb } from '@/lib/mongodb';
import { withAuth } from '@/lib/auth-helpers';
import { guardPublicSubmission } from '@/lib/public-submission-guard';
import { getClientIp } from '@/lib/rate-limit';
import { clientCountry } from '@/lib/client-ip';
import { ntfyFetch } from '@/lib/ntfy';
import { parsePledge, buildPledgeAlert } from '@/lib/pledges';

/**
 * POST: a reader's pledge from /pledge. Stores one row in `pledges` and sends one alert to
 * the phone. No payment is taken and no email is sent to the reader: Derek writes to them
 * himself from /admin/pledges.
 *
 * GET: the list for /admin/pledges. Superadmin only, written out explicitly: tenant roles
 * arrive through `x-tenant-id`, so `admin` would let a partner's admin read Source
 * Library's donors (.claude/docs/invariants/safe-defaults.md).
 */

export async function POST(request: NextRequest) {
  try {
    const limited = await guardPublicSubmission(request, 'pledge');
    if (limited) return limited;

    const body = await request.json().catch(() => null);

    // Honeypot: the form has a field no person can see. A script that fills every input
    // fills it too; it gets the same answer as a real pledge and nothing is stored.
    if (body && typeof body === 'object' && typeof body.website === 'string' && body.website.trim()) {
      return NextResponse.json({ ok: true });
    }

    const parsed = parsePledge(body);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const { pledge } = parsed;

    const db = await getDb();
    await db.collection('pledges').insertOne({
      ...pledge,
      status: 'new',
      country: clientCountry(request.headers) || null,
      // A truncated hash, as for feedback: enough to see one address sending many, no raw IP kept.
      ip_hash: createHash('sha256').update(getClientIp(request)).digest('hex').slice(0, 16),
      created_at: new Date(),
    });

    // After the response, so a slow ntfy never delays the person who just pledged.
    after(async () => {
      try {
        const res = await ntfyFetch({ ...buildPledgeAlert(pledge), signal: AbortSignal.timeout(5000) });
        if (!res.ok) console.error('[pledge] ntfy', res.status);
      } catch (e) {
        console.error('[pledge] ntfy failed:', e);
      }
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[pledge] save failed:', error);
    return NextResponse.json({ error: 'We could not record your pledge. Please try again.' }, { status: 500 });
  }
}

export const GET = withAuth(async () => {
  const db = await getDb();
  const rows = await db
    .collection('pledges')
    .find({}, { projection: { ip_hash: 0 } })
    .sort({ created_at: -1 })
    .limit(500)
    .toArray();
  return NextResponse.json({ pledges: rows.map((r) => ({ ...r, _id: String(r._id) })) });
}, { minRole: 'superadmin' });
