import type { Metadata } from 'next';
import registry from '../../../../infrastructure/data-registry.json';
import { dataMap, getDataRegistryTruth, type Registry } from '@/lib/data-map';
import DataMap from './DataMap';
import SystemMapFlow from './SystemMapFlow';

/**
 * /admin/system-map — one map of the system (#5501), now with the data on top (v3 #716).
 *
 * The data part is generated: every collection and table in infrastructure/data-registry.json, sized from the daily
 * check's snapshot (ops_reports `data-registry:truth`, scripts/maintenance/data-registry-check.mjs). The page reads
 * that one document and never asks either database what it holds. The service diagram below it is the hand-drawn
 * one from April, kept as it was.
 * force-dynamic: a failed read renders the registry's own sizes for this request, never a cached page.
 * Gate: the admin layout's requireAdmin(); /platform/admin/system-map redirects here.
 */
export const metadata: Metadata = {
  title: 'System map',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function SystemMapPage() {
  const now = new Date();
  let truth: Record<string, unknown> | null = null;
  let readError: string | null = null;
  try { truth = await getDataRegistryTruth(); } catch (e) { readError = e instanceof Error ? e.message : String(e); }
  const m = dataMap(registry as unknown as Registry, truth, now);
  return (
    <main className="grid gap-8">
      <div className="max-w-6xl w-full mx-auto px-4 py-6 grid gap-2">
        {readError && <p className="text-sm text-red-700">Could not read the daily check&apos;s result ({readError}); sizes below are the registry&apos;s own.</p>}
        <DataMap m={m} />
      </div>
      <section className="grid gap-2">
        <h2 className="max-w-6xl w-full mx-auto px-4 text-xs uppercase tracking-wider text-stone-500">Services</h2>
        <SystemMapFlow />
      </section>
    </main>
  );
}
