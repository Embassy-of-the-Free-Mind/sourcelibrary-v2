'use client';

import { useContext, useEffect, useMemo, useState } from 'react';
import { SessionContext, SessionProvider } from 'next-auth/react';
import { SiteModeProvider } from './SiteModeProvider';
import { SiteModeConfig } from '@/lib/site-mode';
import { markerSaysSignedOut } from '@/lib/auth-marker';
import ErrorReporter from './ErrorReporter';
import MigrateOnSignIn from '@/components/auth/MigrateOnSignIn';
import WelcomeGate from '@/components/auth/WelcomeGate';
import ReaderNotes from '@/components/auth/ReaderNotes';

interface ProvidersProps {
  children: React.ReactNode;
  siteMode?: SiteModeConfig;
}

type SessionValue = NonNullable<React.ContextType<typeof SessionContext>>;

/**
 * While the page hydrates, children see the session as "loading", exactly as the
 * server rendered them. Only used when the provider starts as signed out (below):
 * the provider then says "unauthenticated" at once, and a component that renders
 * differently for the two states would not match the server's HTML.
 */
function HydrateAsLoading({ active, children }: { active: boolean; children: React.ReactNode }) {
  const upstream = useContext(SessionContext);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const value = useMemo<SessionValue | undefined>(
    // `data: undefined`, as the provider holds it while it loads on the server.
    () => (!active || hydrated || !upstream ? upstream : { ...upstream, data: undefined, status: 'loading' } as unknown as SessionValue),
    [active, hydrated, upstream],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export default function Providers({ children, siteMode }: ProvidersProps) {
  // The signed-out marker (#1802, src/lib/auth-marker.ts). When the server has said
  // this browser is signed out, the provider starts with no session and does not ask
  // /api/auth/session (two calls a page view: the ask and next-auth's own echo of it).
  // In every other case — no marker, a `1`, the server render — it asks as before.
  // A sign-in in another tab still reaches this one: the provider fetches on
  // next-auth's broadcast whatever it started with.
  const [knownSignedOut] = useState(
    () => typeof document !== 'undefined' && markerSaysSignedOut(document.cookie),
  );
  const content = (
    <SiteModeProvider initialMode={siteMode}>
      <ErrorReporter>
        <MigrateOnSignIn />
        <WelcomeGate />
        <ReaderNotes />
        {children}
      </ErrorReporter>
    </SiteModeProvider>
  );
  return (
    <SessionProvider
      refetchOnWindowFocus={false}
      refetchInterval={0}
      session={knownSignedOut ? null : undefined}
    >
      <HydrateAsLoading active={knownSignedOut}>{content}</HydrateAsLoading>
    </SessionProvider>
  );
}
