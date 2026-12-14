'use client';

import { useEffect } from 'react';
import { trackEvent } from '@/lib/track-event';

/**
 * Logs one arrival on /give/thanks. Renders nothing. A reload logs another: count VISITS, not
 * rows. Nothing is kept in the browser to prevent it, because /privacy says we do not.
 */
export default function ThanksArrival({ channel }: { channel: 'naf_donorperfect' | 'efm_stripe' | null }) {
  useEffect(() => {
    trackEvent('give_thanks_view', { surface: 'give_thanks', channel: channel ?? 'unknown' });
  }, [channel]);
  return null;
}
