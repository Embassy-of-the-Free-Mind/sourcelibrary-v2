import { NextRequest, NextResponse } from 'next/server';
import { withAdminAuth } from '@/lib/auth-helpers';
import { getDb } from '@/lib/mongodb';
import { loadKeyReport } from '@/lib/dataset/key-report';

/**
 * GET /api/admin/api-keys/report?days=7 — what to renew, cap, or write to (#828).
 *
 * Admin session, or `Authorization: Bearer $CRON_SECRET` (withAdminAuth accepts
 * both) so the weekly digest can read it.
 */
export const maxDuration = 120;

export const GET = withAdminAuth(async (request: NextRequest) => {
  const days = Math.min(Math.max(Number(new URL(request.url).searchParams.get('days')) || 7, 1), 90);
  const db = await getDb();
  return NextResponse.json(await loadKeyReport(db, { days }));
});
