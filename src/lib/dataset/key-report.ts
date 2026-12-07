/**
 * The weekly API-key report (#828, PR D): what to renew, cap, or write to.
 *
 * Two directions, read together. OPEN: are we turning readers away (callers
 * refused at a page cap, requests waiting for an answer)? HELD: is anyone able
 * to quietly hold a copy (keys with no cap, no expiry, no purpose on record,
 * keys served as many pages as their scope holds)? Counting only one direction
 * would make every limit look like a success.
 *
 * PRIOR ART: scripts/maintenance/api-key-usage-monitor.mjs — a CLI over all keys
 * with no flags for caps, expiry, purpose or scope, and src/app/api/admin/api-keys/usage/route.ts —
 * a daily usage table. Neither can say which keys need a decision; this reuses
 * their query shapes (api_usage + dataset_access_log, key_hash-scoped keys).
 */
import type { Db } from 'mongodb';

export const EXPIRY_WARNING_DAYS = 14;
/** The `endpoint` value dataset_access_log rows carry for the bulk pages door (src/app/api/dataset/v1/pages/route.ts). */
const PAGES_ENDPOINT = '/api/dataset/v1/pages';

/** The fields of an api_keys doc the report reads. purpose and permissions.collections are optional (a sibling PR adds them). */
export interface ReportKey {
  id: string;
  name: string;
  tier: string;
  status: string;
  pages_per_day?: number | null;
  expires_at?: Date | string | null;
  purpose?: string | null;
  collections?: string[] | null;
  last_used_at?: Date | string | null;
  /** All-time pages served: api_usage plus the bulk door (dataset_access_log). */
  pages_served_total: number;
  /** Pages served inside the window, both doors. */
  pages_served_window: number;
  /** Pages served per UTC day (YYYY-MM-DD) inside the window, text routes plus the bulk door (not images). */
  daily_pages?: Record<string, number>;
}

/** Which cap refused a call: text/read routes, the image proxy, or the reader's page routes. */
export type CapKind = 'text' | 'image' | 'reader';

/** One (caller kind, cap, caller) cell of refused calls. caller = user_id (session), ip_hash (anon) or api_key_id (apikey). */
export interface RefusedRow {
  kind: string;
  cap: CapKind;
  caller: string;
  calls: number;
}

export function capOfReason(reason: string | null | undefined): CapKind {
  const r = reason ?? '';
  if (r.startsWith('image')) return 'image';
  if (r.startsWith('reader')) return 'reader';
  return 'text';
}

/** Free (explorer) keys get this many pages a day unless their own pages_per_day is higher. */
export const EXPLORER_DAILY_CAP = 2000;
export const AT_CAP_DAYS_FLAG = 3;
export const SHARE_OF_SCOPE_FLAG = 0.25;

export interface ReportPendingRequest {
  organization: string | null;
  created_at: Date | string;
}

export interface KeyReportInput {
  now: Date;
  days: number;
  keys: ReportKey[];
  /** Live pages in the whole library. */
  library_pages: number;
  /** Live pages in a scope of collection slugs, keyed by scopeKey(). */
  scope_pages: Record<string, number>;
  /** Refused-at-a-cap calls in the window, one row per (identity_kind, cap, caller). */
  refused_rows: RefusedRow[];
  pending_requests: ReportPendingRequest[];
}

export interface RefusedGroup {
  calls: number;
  /** Distinct callers: user_id (session), ip_hash (anon), api_key_id (apikey). */
  callers: number;
  by_cap: Partial<Record<CapKind, { calls: number; callers: number }>>;
}

export interface KeyReport {
  days: number;
  generated_at: string;
  open: {
    active_keys: number;
    keys_used_in_window: number;
    refused_at_cap: { total: number; by_kind: Record<string, RefusedGroup> };
    /** Free keys that used their whole daily cap on AT_CAP_DAYS_FLAG or more days in the window. */
    free_keys_at_cap: Array<{ name: string; days_at_cap: number }>;
    pending_requests: Array<{ organization: string | null; age_days: number }>;
  };
  held: {
    no_page_cap: string[];
    no_expiry: string[];
    no_purpose: string[];
    expiring_soon: string[];
    /** Keys served at least SHARE_OF_SCOPE_FLAG of the pages their scope holds, largest share first. share 1 = all of it. */
    share_of_scope: Array<{ name: string; served: number; scope_pages: number; share: number }>;
  };
  /** Plain sentences for the admin page, most important first. */
  flags: string[];
}

export function scopeKey(collections: string[] | null | undefined): string {
  return (collections ?? []).filter(Boolean).slice().sort().join(',');
}

const DAY_MS = 24 * 3600 * 1000;
const isExplorer = (k: ReportKey) => k.tier === 'explorer';
const toDate = (v: Date | string | null | undefined) => (v ? new Date(v) : null);
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function buildKeyReport(input: KeyReportInput): KeyReport {
  const { now, days } = input;
  const active = input.keys.filter((k) => k.status === 'active');
  const paid = active.filter((k) => !isExplorer(k));

  const no_page_cap = paid.filter((k) => !(Number(k.pages_per_day) > 0)).map((k) => k.name);
  const no_expiry = paid.filter((k) => !k.expires_at).map((k) => k.name);
  const no_purpose = paid.filter((k) => !(k.purpose && k.purpose.trim())).map((k) => k.name);
  // Includes keys already past their date: those need the same decision, sooner.
  const expiring_soon = active
    .filter((k) => {
      const e = toDate(k.expires_at);
      return e !== null && e.getTime() - now.getTime() <= EXPIRY_WARNING_DAYS * DAY_MS;
    })
    .map((k) => k.name);

  const share_of_scope = active
    .map((k) => {
      const scope = k.collections && k.collections.length ? input.scope_pages[scopeKey(k.collections)] ?? 0 : input.library_pages;
      return { name: k.name, served: k.pages_served_total, scope_pages: scope, share: scope > 0 ? k.pages_served_total / scope : 0 };
    })
    .filter((r) => r.scope_pages > 0 && r.share >= SHARE_OF_SCOPE_FLAG)
    .sort((a, b) => b.share - a.share)
    .map((r) => ({ ...r, share: Math.round(r.share * 1000) / 1000 }));

  // Free keys that used their whole day's allowance on several days of the window.
  const free_keys_at_cap = active
    .filter(isExplorer)
    .map((k) => {
      const cap = Math.max(EXPLORER_DAILY_CAP, Number(k.pages_per_day) || 0);
      const days_at_cap = Object.values(k.daily_pages ?? {}).filter((p) => p >= cap).length;
      return { name: k.name, days_at_cap };
    })
    .filter((r) => r.days_at_cap >= AT_CAP_DAYS_FLAG)
    .sort((a, b) => b.days_at_cap - a.days_at_cap);

  // Refused calls: how many calls AND how many different callers, split by which cap.
  const by_kind: Record<string, RefusedGroup> = {};
  const seen = new Map<string, Set<string>>();
  const mark = (key: string, caller: string) => {
    const s = seen.get(key) ?? new Set<string>();
    s.add(caller);
    seen.set(key, s);
  };
  for (const r of input.refused_rows) {
    const g = (by_kind[r.kind] ??= { calls: 0, callers: 0, by_cap: {} });
    g.calls += r.calls;
    const c = (g.by_cap[r.cap] ??= { calls: 0, callers: 0 });
    c.calls += r.calls;
    mark(`${r.kind}`, r.caller);
    mark(`${r.kind}|${r.cap}`, r.caller);
  }
  for (const [kind, g] of Object.entries(by_kind)) {
    g.callers = seen.get(kind)!.size;
    for (const cap of Object.keys(g.by_cap) as CapKind[]) g.by_cap[cap]!.callers = seen.get(`${kind}|${cap}`)!.size;
  }
  const refusedTotal = Object.values(by_kind).reduce((s, g) => s + g.calls, 0);
  const n = (x: number) => x.toLocaleString('en-US');
  const pending = input.pending_requests
    .map((r) => ({ organization: r.organization, age_days: Math.max(0, Math.floor((now.getTime() - new Date(r.created_at).getTime()) / DAY_MS)) }))
    .sort((a, b) => b.age_days - a.age_days);

  const flags: string[] = [];
  // Too closed first: readers turned away and people waiting.
  if (refusedTotal > 0) {
    const capWords: Record<CapKind, string> = { text: 'text cap', image: 'image cap', reader: 'reader page cap' };
    const split = (g: RefusedGroup) =>
      (Object.keys(capWords) as CapKind[]).filter((c) => g.by_cap[c]).map((c) => `${n(g.by_cap[c]!.callers)} at the ${capWords[c]}`).join(', ');
    const s = by_kind.session;
    const others: string[] = [];
    if (by_kind.anon) others.push(`${n(by_kind.anon.callers)} anonymous ${plural(by_kind.anon.callers, 'address', 'addresses')} (${n(by_kind.anon.calls)} calls)`);
    if (by_kind.apikey) others.push(`${n(by_kind.apikey.callers)} API ${plural(by_kind.apikey.callers, 'key', 'keys')} (${n(by_kind.apikey.calls)} calls)`);
    for (const [k, g] of Object.entries(by_kind)) {
      if (!['session', 'anon', 'apikey'].includes(k)) others.push(`${n(g.callers)} ${k} ${plural(g.callers, 'caller', 'callers')} (${n(g.calls)} calls)`);
    }
    const head = s
      ? `${n(s.calls)} calls from ${n(s.callers)} signed-in ${plural(s.callers, 'account were', 'accounts were')} refused at a page cap in the last ${days} days (${split(s)})`
      : `Calls were refused at a page cap in the last ${days} days`;
    flags.push(`${head}${others.length ? `; ${others.join('; ')}` : ''}.`);
  }
  for (const p of pending.filter((p) => p.age_days >= 7)) {
    flags.push(`A key request from ${p.organization || 'an unnamed requester'} has waited ${p.age_days} days for an answer.`);
  }
  // Too open next.
  for (const r of share_of_scope) {
    const pct = Math.round(r.share * 100);
    flags.push(
      `${r.name} has been served ${n(r.served)} pages, ${pct}% of the ${n(r.scope_pages)} its scope holds.` +
      (r.share >= 1 ? ' The holder could hold a full copy; that does not mean they do.' : ''),
    );
  }
  if (free_keys_at_cap.length) {
    flags.push(
      `${free_keys_at_cap.length} free ${plural(free_keys_at_cap.length, 'key reached', 'keys reached')} their daily cap on ${AT_CAP_DAYS_FLAG} or more of the last ${days} days: ` +
      `${free_keys_at_cap.map((r) => `${r.name} (${r.days_at_cap} days)`).join('; ')}. They may need a larger grant.`,
    );
  }
  // One flag for the three gaps, naming which each key is missing. Most of these keys are free grants, so "partner keys".
  // Worked out per KEY, not per name: one holder can have two keys under one name, and
  // grouping by name printed "(cap, cap, expiry, expiry)" and counted names as keys (#855).
  const gapped = paid
    .map((k) => ({
      name: k.name,
      gaps: [
        !(Number(k.pages_per_day) > 0) && 'cap',
        !k.expires_at && 'expiry',
        !(k.purpose && k.purpose.trim()) && 'purpose',
      ].filter((g): g is string => typeof g === 'string'),
    }))
    .filter((k) => k.gaps.length > 0);
  if (gapped.length) {
    // Keys that share a name and the same gaps print once, with how many they are.
    const entries = new Map<string, { name: string; gaps: string[]; keys: number }>();
    for (const k of gapped) {
      const id = `${k.name}\u0000${k.gaps.join(',')}`;
      const seen = entries.get(id);
      if (seen) seen.keys += 1;
      else entries.set(id, { ...k, keys: 1 });
    }
    flags.push(
      `${gapped.length} partner ${plural(gapped.length, 'key is', 'keys are')} missing a cap, an expiry date or a purpose on record: ` +
      `${[...entries.values()].map((e) => `${e.name}${e.keys > 1 ? `, ${e.keys} keys` : ''} (${e.gaps.join(', ')})`).join('; ')}.`,
    );
  }
  if (expiring_soon.length) flags.push(`Expired or expiring within ${EXPIRY_WARNING_DAYS} days: ${expiring_soon.join(', ')}.`);

  return {
    days,
    generated_at: now.toISOString(),
    open: {
      active_keys: active.length,
      keys_used_in_window: active.filter((k) => k.pages_served_window > 0).length,
      refused_at_cap: { total: refusedTotal, by_kind },
      free_keys_at_cap,
      pending_requests: pending,
    },
    held: { no_page_cap, no_expiry, no_purpose, expiring_soon, share_of_scope },
    flags,
  };
}

/** Live-library page count for books in any of the given collections (all live books if none). */
async function livePages(db: Db, collections?: string[]): Promise<number> {
  const match: Record<string, unknown> = { visible: true, pages_count: { $gt: 0 } };
  if (collections?.length) match.collections = { $in: collections };
  const r = await db.collection('books')
    .aggregate([{ $match: match }, { $group: { _id: null, n: { $sum: '$pages_count' } } }], { maxTimeMS: 60000 })
    .toArray();
  return r[0]?.n ?? 0;
}

export async function loadKeyReport(db: Db, { days }: { days: number }): Promise<KeyReport> {
  const now = new Date();
  const since = new Date(now.getTime() - days * DAY_MS);

  // api_keys is shared with editor-auth keys (plaintext `key`, no tier); dataset keys carry key_hash.
  const docs = await db.collection('api_keys')
    .find({ key_hash: { $exists: true } })
    .project({ key_hash: 0 })
    .toArray();
  const active = docs.filter((d) => d.status === 'active');
  const ids = active.map((d) => String(d._id));
  const idsAny = [...ids, ...active.map((d) => d._id)];

  // Pages served per key: the content API log plus the bulk door (logged only in dataset_access_log).
  const totals = new Map<string, { all: number; win: number }>();
  const add = (id: unknown, all: number, win: number) => {
    const k = String(id);
    const t = totals.get(k) ?? { all: 0, win: 0 };
    t.all += all; t.win += win;
    totals.set(k, t);
  };
  const usage = await db.collection('api_usage').aggregate([
    { $match: { api_key_id: { $in: ids } } },
    { $group: { _id: '$api_key_id', all: { $sum: '$pages_served' }, win: { $sum: { $cond: [{ $gte: ['$ts', since] }, '$pages_served', 0] } } } },
  ], { maxTimeMS: 120000 }).toArray();
  for (const r of usage) add(r._id, r.all ?? 0, r.win ?? 0);
  const bulk = await db.collection('dataset_access_log').aggregate([
    // Only the pages door: the books listing also logs here, and its records_returned counts metadata records, not pages.
    { $match: { api_key_id: { $in: idsAny }, endpoint: PAGES_ENDPOINT } },
    { $group: { _id: '$api_key_id', all: { $sum: '$records_returned' }, win: { $sum: { $cond: [{ $gte: ['$timestamp', since] }, '$records_returned', 0] } } } },
  ], { maxTimeMS: 120000 }).toArray();
  for (const r of bulk) add(r._id, r.all ?? 0, r.win ?? 0);

  // Pages per key per UTC day inside the window (text routes + bulk door, not images), for the "reached the daily cap" count.
  const daily = new Map<string, Record<string, number>>();
  const addDay = (id: unknown, day: string, pages: number) => {
    const m = daily.get(String(id)) ?? {};
    m[day] = (m[day] ?? 0) + (pages ?? 0);
    daily.set(String(id), m);
  };
  const dayOf = (f: string) => ({ $dateToString: { format: '%Y-%m-%d', date: f, timezone: 'UTC' } });
  const usageDaily = await db.collection('api_usage').aggregate([
    { $match: { api_key_id: { $in: ids }, ts: { $gte: since }, route: { $ne: 'image' } } },
    { $group: { _id: { k: '$api_key_id', d: dayOf('$ts') }, p: { $sum: '$pages_served' } } },
  ], { maxTimeMS: 60000 }).toArray();
  for (const r of usageDaily) addDay(r._id.k, r._id.d, r.p);
  const bulkDaily = await db.collection('dataset_access_log').aggregate([
    // Pages door only (the books listing counts metadata records, not pages).
    { $match: { api_key_id: { $in: idsAny }, timestamp: { $gte: since }, endpoint: PAGES_ENDPOINT } },
    { $group: { _id: { k: '$api_key_id', d: dayOf('$timestamp') }, p: { $sum: '$records_returned' } } },
  ], { maxTimeMS: 60000 }).toArray();
  for (const r of bulkDaily) addDay(r._id.k, r._id.d, r.p);

  const keys: ReportKey[] = docs.map((d) => ({
    daily_pages: daily.get(String(d._id)),
    id: String(d._id),
    name: d.name ?? '(unnamed)',
    tier: d.tier ?? '',
    status: d.status ?? '',
    pages_per_day: d.rate_limit?.pages_per_day ?? null,
    expires_at: d.expires_at ?? null,
    purpose: d.purpose ?? null,
    collections: Array.isArray(d.permissions?.collections) ? d.permissions.collections : null,
    last_used_at: d.last_used_at ?? null,
    pages_served_total: totals.get(String(d._id))?.all ?? 0,
    pages_served_window: totals.get(String(d._id))?.win ?? 0,
  }));

  // Scope sizes: one aggregate per distinct collection set among active keys.
  const library_pages = await livePages(db);
  const scope_pages: Record<string, number> = {};
  for (const k of keys.filter((k) => k.status === 'active' && k.collections?.length)) {
    const sk = scopeKey(k.collections);
    if (!(sk in scope_pages)) scope_pages[sk] = await livePages(db, k.collections!);
  }

  // Calls refused at a page cap, by who was calling. Every budget refusal reason
  // contains "budget" (page_budget, daily_page_budget, image_budget_*, read_page_budget).
  const refused = await db.collection('api_usage').aggregate([
    { $match: { ts: { $gte: since }, status: 429, reason: { $regex: 'budget' } } },
    { $group: {
        _id: {
          kind: '$identity_kind',
          reason: '$reason',
          // The strongest identifier we have for each kind of caller (see getPagesServedLast24h).
          caller: { $switch: { branches: [
            { case: { $eq: ['$identity_kind', 'apikey'] }, then: '$api_key_id' },
            { case: { $eq: ['$identity_kind', 'session'] }, then: '$user_id' },
          ], default: '$ip_hash' } },
        },
        n: { $sum: 1 },
    } },
  ], { maxTimeMS: 60000 }).toArray();
  const refused_rows: RefusedRow[] = refused.map((r) => ({
    kind: String(r._id.kind ?? 'unknown'),
    cap: capOfReason(r._id.reason),
    caller: String(r._id.caller ?? 'unknown'),
    calls: r.n,
  }));

  const pending = await db.collection('api_key_requests')
    .find({ status: 'pending' })
    .project({ organization: 1, created_at: 1 })
    .toArray();

  return buildKeyReport({
    now, days, keys, library_pages, scope_pages, refused_rows,
    pending_requests: pending.map((p) => ({ organization: p.organization ?? null, created_at: p.created_at })),
  });
}
