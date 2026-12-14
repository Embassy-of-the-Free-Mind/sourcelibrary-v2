/**
 * POST /api/admin/work-record: save a work record (src/lib/work-record.ts) from a signed-in
 * superadmin session. The record is built outside the repo (it holds unreleased work), so it is
 * pushed here rather than committed. Writes the one ops_reports document `work-record:<person>`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withSuperadminAuth } from '@/lib/auth-helpers';
import { getDb } from '@/lib/mongodb';
import { WORK_RECORD_TYPE, type WorkRecord } from '@/lib/work-record';

export const dynamic = 'force-dynamic';

const PEOPLE = new Set(['laura']);

export const POST = withSuperadminAuth(async (request: NextRequest) => {
  const body = await request.json().catch(() => null) as { person?: string; record?: WorkRecord } | null;
  const person = body?.person ?? '';
  const record = body?.record;
  if (!PEOPLE.has(person)) return NextResponse.json({ error: 'unknown person' }, { status: 400 });
  if (!record || typeof record.name !== 'string' || !Array.isArray(record.items) || !Array.isArray(record.prs)) {
    return NextResponse.json({ error: 'not a work record' }, { status: 400 });
  }
  const db = await getDb();
  await db.collection<{ _id: string }>('ops_reports').updateOne(
    { _id: `${WORK_RECORD_TYPE}:${person}` },
    { $set: { type: WORK_RECORD_TYPE, record, pushed_at: new Date() } },
    { upsert: true },
  );
  return NextResponse.json({ ok: true, items: record.items.length });
});
