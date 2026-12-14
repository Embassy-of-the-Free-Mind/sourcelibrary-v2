/**
 * Every admin page, in one list, grouped by what Derek is doing when he opens it.
 * The account menu (src/components/layout/UserMenu.tsx) shows the links marked
 * `menu`; the admin bar (src/app/admin/AdminNav.tsx) shows them all. One list,
 * so a new page cannot again land in one nav and be missing from the other
 * (the decision queue shipped in PlatformNav only, #6258; API Keys left the
 * account menu in #5885 and had no other door from it).
 *
 * PRIOR ART: src/app/admin/AdminNav.tsx `adminLinks` (the flat list this
 * replaces) and the hand-written admin block in UserMenu.tsx; PlatformNav.tsx
 * keeps its own list because /platform is the tenant console, not these pages.
 */

/**
 * admin      — the /admin layout's requireAdmin.
 * superadmin — pages behind requireSuperAdmin (the /platform layout).
 * spend      — the allow-listed spend report (#5225): the admin bar shows it when
 *              the server says this viewer may see it; the menu approximates with
 *              superadmin, the accounts that list is minted from.
 */
export type AdminGate = 'admin' | 'superadmin' | 'spend';

export interface AdminLink {
  href: string;
  label: string;
  gate?: AdminGate;
  /** Also in the account menu: the pages opened most days. */
  menu?: boolean;
  /** Active only on this exact path (the dashboard, whose path prefixes every other). */
  exact?: boolean;
}

export interface AdminSection {
  label: string;
  links: AdminLink[];
}

/**
 * The error zoo (page judgments by language and half-century; experiment 2026-11-11-error-zoo-v2-all-labels-6420),
 * on the site since #244 step 2. Its quoted specimens stay in the claude.ai artifact the page links to.
 */
export const ERROR_ZOO_URL = '/admin/quality/error-zoo';

/**
 * The quality loop's steps with the question each page answers (#244), for the line of links at the top of
 * /admin/quality and /admin/router. Same order as the Quality section.
 */
export const QUALITY_LOOP: { href: string; label: string; question: string; gate?: AdminGate }[] = [
  { href: '/admin/quality', label: 'Quality', question: 'is the served text good, and improving?' },
  { href: '/admin/quality/sample', label: 'Sample', question: 'what share of readable books has a page to fix, by language, hand and era, week on week?' },
  { href: ERROR_ZOO_URL, label: 'Error zoo', question: 'where is it worst, by language and period?' },
  { href: '/admin/router', label: 'Router', question: 'which route each kind of page gets, and how every tested route scored' },
  { href: '/quality/record#experiments', label: 'Experiments', question: 'every test and what it concluded' },
];

export const ADMIN_SECTIONS: AdminSection[] = [
  {
    // What is waiting and where things stand: shown flat, never in a dropdown.
    label: 'Today',
    links: [
      { href: '/platform/admin/decisions', label: 'Decisions', gate: 'superadmin', menu: true },
      { href: '/admin', label: 'Dashboard', exact: true, menu: true },
      { href: '/admin/work', label: 'Work in flight', menu: true },
      { href: '/admin/spend', label: 'Spend', gate: 'spend', menu: true },
      { href: '/admin/tokens', label: 'Tokens', gate: 'spend' },
      { href: '/admin/errors', label: 'Errors' },
    ],
  },
  {
    label: 'People',
    links: [
      { href: '/admin/introductions', label: 'Introductions', menu: true },
      { href: '/feedback', label: 'Feedback', menu: true },
      // Promises made on /pledge, each waiting for a letter. Superadmin: the list is donors' names.
      { href: '/admin/pledges', label: 'Pledges', gate: 'superadmin' },
      { href: '/admin/api-keys', label: 'API keys', menu: true },
      { href: '/admin/shared-findings', label: 'Shared findings' },
      { href: '/admin/users', label: 'Users' },
      { href: '/admin/members', label: 'Members' },
      // Signed-in accounts by pages read, with automated-looking ones flagged (v3#1467).
      { href: '/admin/readers', label: 'Readers', menu: true },
      { href: '/admin/lauras-work', label: "Laura's work" },
      { href: '/admin/lauras-2027-goals', label: "Laura's 2027 goals" },
      // Derek's look back over recent weeks; it covers private work, so superadmin only.
      { href: '/admin/retro', label: 'Retrospective', gate: 'superadmin' },
    ],
  },
  {
    label: 'Library',
    links: [
      { href: '/admin/canon', label: 'Canon' },
      { href: '/research/canon-gap', label: 'Open Canons' },
      { href: '/curation/identity-review', label: 'Identity review' },
      { href: '/admin/collections', label: 'Collections' },
      { href: '/admin/collection-proposals', label: 'Proposals' },
      { href: '/admin/duplicates', label: 'Duplicates' },
      { href: '/admin/holdings', label: 'Holdings check' },
      { href: '/admin/catalog-coverage', label: 'Catalogue' },
      { href: '/admin/r2-coverage', label: 'R2 storage' },
      { href: '/admin/knowledge-graph', label: 'Knowledge graph' },
      { href: '/admin/page-cleanup', label: 'Page cleanup' },
    ],
  },
  {
    label: 'Pipeline',
    links: [
      { href: '/admin/pipeline', label: 'Pipeline' },
      { href: '/admin/pipeline/now', label: 'Pipeline now' },
      { href: '/admin/processing', label: 'Processing' },
      { href: '/admin/scan-evaluation', label: 'Scan review' },
      { href: '/admin/realtime', label: 'Realtime' },
      { href: '/admin/bots', label: 'Bots' },
      { href: '/admin/visitors', label: 'Who visits' },
      { href: '/admin/system-map', label: 'System map' },
    ],
  },
  {
    // The quality loop, in its order (#244): what readers get → where it is worst → which route fixes that kind
    // of page → the evidence behind each route. QUALITY_LOOP above says what question each one answers.
    label: 'Quality',
    links: [
      { href: '/admin/quality', label: 'Quality' },
      { href: '/admin/quality/sample', label: 'Quality sample' },
      { href: '/quality', label: 'Quality Center (public)' },
      { href: ERROR_ZOO_URL, label: 'Error zoo' },
      { href: '/admin/router', label: 'Router' },
      { href: '/admin/router/method', label: 'How the router decides' },
      { href: '/admin/router/models', label: 'Models: price and quality' },
      { href: '/quality/record#experiments', label: 'Experiments' },
      { href: '/platform/admin/quality-methods', label: 'Quality methods (2026-10-11)', gate: 'superadmin' },
      { href: '/platform/admin/ocr-evidence/read-surface', label: 'Read settings surface (#6740)', gate: 'superadmin' },
    ],
  },
  {
    label: 'Readers & reach',
    links: [
      { href: '/admin/traffic', label: 'Traffic', menu: true },
      { href: '/admin/book-use', label: 'Book use (COUNTER)' },
      { href: '/analytics', label: 'Analytics', menu: true },
      { href: '/about/progress', label: 'Progress' },
      { href: '/admin/outreach', label: 'Outreach' },
      // What social media sent us each week, and the numbers a caption may quote (#1225).
      // Under /analytics so inner-circle members (the social team) can open it, not only admins.
      { href: '/analytics/social', label: 'Social desk', menu: true },
      { href: '/admin/social', label: 'X poster (retired)' },
      { href: '/admin/marketing', label: 'Marketing' },
      { href: '/admin/email', label: 'Email' },
    ],
  },
];

/**
 * Admin pages deliberately left out of the list above, each with the door that
 * reaches it. tests/unit/admin-links.test.ts fails on an /admin page in neither
 * list, so a new page gets a link or a stated reason, never silence.
 */
export const UNLISTED_ADMIN_PAGES: Record<string, string> = {
  '/admin/book-collections': 'edited from /admin/collections',
  '/admin/covers': 'concept covers, never applied to a book; reached by URL on purpose',
  '/admin/feedback': 'the triage view /feedback links to',
  '/admin/identity-review': 'redirects to /curation/identity-review',
  '/admin/laura': 'redirects to /admin/lauras-work',
};

export interface AdminViewer {
  role: string | undefined;
  /** Only the admin bar knows this (server-resolved); the menu passes undefined. */
  canSeeSpend?: boolean;
}

export function canSee(link: AdminLink, v: AdminViewer): boolean {
  const isAdmin = v.role === 'admin' || v.role === 'superadmin';
  if (!isAdmin) return false;
  if (link.gate === 'superadmin') return v.role === 'superadmin';
  if (link.gate === 'spend') return v.canSeeSpend ?? v.role === 'superadmin';
  return true;
}

/** The sections this viewer may see, empty sections dropped. */
export function adminSectionsFor(v: AdminViewer): AdminSection[] {
  return ADMIN_SECTIONS
    .map((s) => ({ ...s, links: s.links.filter((l) => canSee(l, v)) }))
    .filter((s) => s.links.length > 0);
}

/** The account menu's admin links, in section order. */
export function adminMenuLinks(v: AdminViewer): AdminLink[] {
  return adminSectionsFor(v).flatMap((s) => s.links.filter((l) => l.menu));
}
