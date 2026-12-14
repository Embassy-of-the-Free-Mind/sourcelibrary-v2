import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { supabaseAdmin } from '@/lib/supabase';
import { isValidRating, isValidVolunteerId, QUEUE_KEYS } from '@/lib/review-queue';
import { guardPublicSubmission, jsonFitsWithin } from '@/lib/public-submission-guard';

export const maxDuration = 5;

const ALLOWED_QUEUES = new Set<string>(QUEUE_KEYS);
const MAX_NOTE_LENGTH = 4000;
// The largest honest `detail` is a review shift's: twelve findings of up to 800
// characters and a dozen short fields, about 11,000 characters serialised.
const MAX_DETAIL_CHARS = 32_000;

/**
 * A book-run review of a test page (#6682) judged the planted English, not the page: the row
 * says so (`control_plant_id`), so nothing reads it as evidence about the real page. The lookup
 * failing leaves the row untagged; book-run-plant-catch.mjs re-joins by hash, so it can be
 * recovered.
 */
async function tagTestPage(detail: unknown, itemId: string, volunteerId: string): Promise<unknown> {
  const d = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null;
  const tv = d?.text_version as { translation?: unknown } | undefined;
  if (!d || typeof tv?.translation !== 'string') return detail;
  try {
    const db = await getReadDb();
    const plant = await db.collection('review_plants').findOne(
      { page_id: itemId.split(':').slice(2).join(':'), volunteer_id: volunteerId, planted_hash: tv.translation },
      { projection: { id: 1 } },
    );
    return plant ? { ...d, control_plant_id: plant.id } : detail;
  } catch (err) {
    console.error('[review/submit] plant lookup failed:', err);
    return detail;
  }
}

/**
 * POST /api/review/submit
 *
 * Body: { queue, item_id, rating?, note?, detail?, volunteer_id, volunteer_label? }
 *
 * Records one volunteer judgment. Anonymous (no auth), limited per address by
 * the shared public-submission guard. volunteer_id is the per-browser uuid the
 * client generates.
 *
 * `rating` and `note` are independently optional, but a submission must carry
 * at least one. A note WITHOUT a rating is deliberate and valid: a volunteer
 * who can't honestly pick any button still needs somewhere to say why, and
 * pushing them into a button to satisfy a NOT NULL would corrupt the very
 * distribution the buttons exist to measure.
 */
export async function POST(request: NextRequest) {
  const limited = await guardPublicSubmission(request, 'review-submit');
  if (limited) return limited;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }

  const queue = String(body.queue ?? '').trim();
  const itemId = String(body.item_id ?? '').trim();
  const volunteerId = String(body.volunteer_id ?? '').trim();
  const volunteerLabel = body.volunteer_label ? String(body.volunteer_label).slice(0, 80) : null;
  const detail = body.detail ?? null;

  const rawRating = body.rating == null ? '' : String(body.rating).trim();
  const rating = rawRating === '' ? null : rawRating;

  const rawNote = body.note == null ? '' : String(body.note);
  const note = rawNote.trim() === '' ? null : rawNote.trim().slice(0, MAX_NOTE_LENGTH);

  if (!ALLOWED_QUEUES.has(queue)) {
    return NextResponse.json({ error: 'unknown queue' }, { status: 400 });
  }
  if (!itemId || itemId.length > 200) {
    return NextResponse.json({ error: 'invalid item_id' }, { status: 400 });
  }
  if (rating !== null && !isValidRating(queue, rating)) {
    return NextResponse.json({ error: 'invalid rating for this queue' }, { status: 400 });
  }
  if (rating === null && note === null) {
    return NextResponse.json({ error: 'a rating or a note is required' }, { status: 400 });
  }
  if (!isValidVolunteerId(volunteerId)) {
    return NextResponse.json({ error: 'invalid volunteer_id' }, { status: 400 });
  }
  if (!jsonFitsWithin(detail, MAX_DETAIL_CHARS)) {
    return NextResponse.json({ error: 'detail too large' }, { status: 400 });
  }

  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'supabase admin not configured' }, { status: 500 });
  }

  const ua = request.headers.get('user-agent')?.slice(0, 240) ?? null;

  const row = {
    queue,
    item_id: itemId,
    rating,
    note,
    detail: queue === 'book-run' ? await tagTestPage(detail, itemId, volunteerId) : detail,
    volunteer_id: volunteerId,
    volunteer_label: volunteerLabel,
    user_agent: ua,
  };

  const { error } = await supabaseAdmin.from('volunteer_ratings').insert(row);

  if (error) {
    console.error('[review/submit] insert failed:', error);
    return NextResponse.json({ error: 'insert failed' }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
