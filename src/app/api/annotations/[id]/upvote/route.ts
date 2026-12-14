import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import crypto from 'crypto';
import { getClientIp } from '@/lib/rate-limit';

// One vote per network address. The address is the trusted one (getClientIp:
// what the CDN reports, not a header the caller can write), hashed for privacy.
function getAnonymousId(request: NextRequest): string {
  return crypto.createHash('sha256').update(getClientIp(request)).digest('hex').slice(0, 16);
}

// POST /api/annotations/[id]/upvote - Toggle upvote on an annotation
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    // The voter is never taken from the request body: a caller who can name
    // the voter can vote as many times as it can invent names.
    const userId = getAnonymousId(request);

    const db = await getDb();
    const annotations = db.collection<{ id: string; upvotes: number; upvoted_by?: string[] }>('annotations');

    const annotation = await annotations.findOne({ id });

    if (!annotation) {
      return NextResponse.json(
        { error: 'Annotation not found' },
        { status: 404 }
      );
    }

    const upvotedBy: string[] = annotation.upvoted_by || [];
    const hasUpvoted = upvotedBy.includes(userId);

    if (hasUpvoted) {
      // Remove upvote
      await annotations.updateOne(
        { id },
        {
          $inc: { upvotes: -1 },
          $pull: { upvoted_by: userId },
        }
      );
      return NextResponse.json({
        upvoted: false,
        upvotes: annotation.upvotes - 1,
      });
    } else {
      // Add upvote
      await annotations.updateOne(
        { id },
        {
          $inc: { upvotes: 1 },
          $push: { upvoted_by: userId },
        }
      );
      return NextResponse.json({
        upvoted: true,
        upvotes: annotation.upvotes + 1,
      });
    }
  } catch (error) {
    console.error('Error toggling upvote:', error);
    return NextResponse.json(
      { error: 'Failed to toggle upvote' },
      { status: 500 }
    );
  }
}
