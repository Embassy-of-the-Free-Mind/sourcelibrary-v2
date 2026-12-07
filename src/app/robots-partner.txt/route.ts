/**
 * robots.txt for the partner hosts (bph, bhutan): next.config.ts rewrites their
 * /robots.txt here. It is the main file without the single-page closure of #1109,
 * which leaves partner hosts alone (#620). The policy is in src/lib/robots-txt.ts.
 */
import { robotsTxtResponse } from '@/lib/robots-txt';

export const dynamic = 'force-static';

export function GET(): Response {
  return robotsTxtResponse('partner');
}
