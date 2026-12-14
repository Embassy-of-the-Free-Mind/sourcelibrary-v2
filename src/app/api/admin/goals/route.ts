/**
 * POST /api/admin/goals: save a goals proposal (src/lib/goals-doc.ts) from a signed-in superadmin
 * session. Writes the one ops_reports document `goals:<id>`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withSuperadminAuth } from '@/lib/auth-helpers';
import { getDb } from '@/lib/mongodb';
import { GOALS_TYPE, type GoalsDoc } from '@/lib/goals-doc';

export const dynamic = 'force-dynamic';

const IDS = new Set(['laura-2027']);

export const POST = withSuperadminAuth(async (request: NextRequest) => {
  const body = await request.json().catch(() => null) as { id?: string; doc?: GoalsDoc } | null;
  const id = body?.id ?? '';
  const doc = body?.doc;
  if (!IDS.has(id)) return NextResponse.json({ error: 'unknown goals id' }, { status: 400 });
  if (!doc || typeof doc.title !== 'string' || !Array.isArray(doc.goals)) {
    return NextResponse.json({ error: 'not a goals document' }, { status: 400 });
  }
  const db = await getDb();
  await db.collection<{ _id: string }>('ops_reports').updateOne(
    { _id: `${GOALS_TYPE}:${id}` },
    { $set: { type: GOALS_TYPE, doc, pushed_at: new Date() } },
    { upsert: true },
  );
  return NextResponse.json({ ok: true, goals: doc.goals.length });
});
