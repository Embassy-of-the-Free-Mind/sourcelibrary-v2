/**
 * robots.txt for sourcelibrary.org. The policy, and why, is in src/lib/robots-txt.ts.
 * Partner hosts (bph, bhutan) are rewritten to /robots-partner.txt in next.config.ts.
 */
import { robotsTxtResponse } from '@/lib/robots-txt';

export const dynamic = 'force-static';

export function GET(): Response {
  return robotsTxtResponse('main');
}
