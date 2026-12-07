import { NextRequest, NextResponse, after } from 'next/server';
import { ntfyFetch } from '@/lib/ntfy';
import { getDb } from '@/lib/mongodb';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';

/**
 * POST /api/research-access — Public endpoint for academic access applications
 *
 * Body: { name, email, institution, role, research_area, intended_use, access_needs }
 */
export async function POST(request: NextRequest) {
  const rl = checkRateLimit({ name: 'research-access', limit: 3, windowSeconds: 3600 }, getClientIp(request));
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } });
  }

  const body = await request.json();
  const { name, email, institution, role, research_area, intended_use, access_needs } = body;

  if (!name || !email || !research_area || !intended_use) {
    return NextResponse.json(
      { error: 'name, email, research_area, and intended_use are required' },
      { status: 400 },
    );
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json(
      { error: 'Invalid email address' },
      { status: 400 },
    );
  }

  const db = await getDb();

  // Check for existing pending application from same email
  const existing = await db.collection('research_access_requests').findOne({
    email: email.toLowerCase(),
    status: 'pending',
  });
  if (existing) {
    return NextResponse.json(
      { error: 'You already have a pending application. We\'ll be in touch.' },
      { status: 409 },
    );
  }

  const doc = {
    name,
    email: email.toLowerCase(),
    institution: institution || null,
    role: role || null,
    research_area,
    intended_use,
    access_needs: Array.isArray(access_needs) ? access_needs : [],
    status: 'pending' as const,
    created_at: new Date(),
    reviewed_at: null,
    reviewed_by: null,
    notes: null,
  };

  await db.collection('research_access_requests').insertOne(doc);

  // Nothing else surfaces these rows (no admin page), and the form promises a reply
  // "within a few days": the first one waited six days unseen (2026-11-13 to 11-19).
  // So each application rings the alarm topic (token-protected, #444), with the
  // applicant's email, since that is how the reply is sent. After the response.
  const alert = async () => {
    try {
      const needs = doc.access_needs.length ? doc.access_needs.join(', ') : 'none ticked';
      const text = String(intended_use);
      await ntfyFetch({
        headers: { Title: 'Research access application', Priority: 'high', Tags: 'mortar_board', Click: 'mailto:' + doc.email },
        body: `${name} <${doc.email}>${institution ? `, ${institution}` : ''}\nWants: ${needs}\nArea: ${String(research_area).slice(0, 200)}\n\n${text.length > 400 ? text.slice(0, 400) + '…' : text}\n\nForm promises a reply within a few days. Row: research_access_requests`,
        signal: AbortSignal.timeout(5000),
      });
    } catch (e) {
      console.error('[research-access] ntfy failed:', e);
    }
  };
  try { after(alert); } catch { void alert(); }

  return NextResponse.json({
    message: 'Application received. We\'ll review it and get back to you within a few days.',
    status: 'pending',
  }, { status: 201 });
}
