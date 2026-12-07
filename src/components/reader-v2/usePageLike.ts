'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { likes as likesApi } from '@/lib/api-client';
import { useIdentity } from '@/hooks/useIdentity';

/**
 * The reader's heart: one click likes the page, a second click unlikes it.
 *
 * It used to open a "Save" drawer with a sign-in nudge and two rows (page,
 * book), so a click on the heart liked nothing. Derek, 2026-11-25: "When you
 * click the heart it should turn red. That's it." The like works anonymously
 * (useIdentity mints a visitor id), liking a page also likes its book
 * server-side, and /favorites still lists everything liked.
 *
 * Optimistic: the heart turns red at once and reverts if the API fails.
 */
export function usePageLike(pageId: string | undefined) {
  const identity = useIdentity();
  const [liked, setLiked] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    // A new page starts empty until its own status arrives, not with the last page's heart.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLiked(false);
    if (!pageId || identity.loading || !identity.id) return;
    let cancelled = false;
    likesApi.getStatus(JSON.stringify([{ type: 'page', id: pageId }]), identity.id)
      .then(data => {
        if (!cancelled) setLiked(Boolean(data.results?.[`page:${pageId}`]?.liked));
      })
      .catch(() => { /* the heart starts empty; a click still works */ });
    return () => { cancelled = true; };
  }, [pageId, identity.id, identity.loading]);

  const toggle = useCallback(() => {
    if (!pageId || !identity.id || busy.current) return;
    busy.current = true;
    const before = liked;
    setLiked(!before);
    likesApi.toggle('page', pageId, identity.id)
      .then(res => setLiked(res.liked))
      .catch(() => setLiked(before))
      .finally(() => { busy.current = false; });
  }, [pageId, identity.id, liked]);

  return { liked, toggle };
}
