#!/usr/bin/env node
// Cloudflare Access in front of /admin and /platform on sourcelibrary.org (#1987): a second lock on the staff pages,
// at the edge, before either origin (Vercel or the app box) is asked. The app's own role checks stay as they are.
//
// PRIOR ART: infrastructure/web-box/edge-hostname.sh and edge-rule.sh talk to the Cloudflare API the same way (a
// token from /root/.sl-db/cf.env, dry run by default). Nothing in the repo creates Access applications yet.
//
// What it makes (idempotent: found by name and updated, never duplicated):
//   - a reusable Access policy "sl-staff" (allow): everyone src/lib/auth.ts makes a superadmin, i.e. the platform-level
//     `memberships` superadmins plus PLATFORM_ADMIN_EMAILS (Derek's yes, 2026-12-11: all 9). Emails are never
//     printed: only how many. The list is copied at apply time: after a superadmin is added or removed, run this
//     again (a new one is stopped at the edge until then; a removed one is still refused by the app itself).
//   - a self-hosted Access application "sl-staff-pages" whose destinations are sourcelibrary.org/admin and
//     sourcelibrary.org/platform (each covers its sub-paths), with that policy, a 24 h session, and only the
//     identity providers the account already has. It refuses when the account has none (a login method is a new
//     way in; adding one is a separate decision).
//
//   node --env-file=/root/sourcelibrary/.env.production.local infrastructure/app-box/access-apply.mjs            # dry run
//   node --env-file=/root/sourcelibrary/.env.production.local infrastructure/app-box/access-apply.mjs --apply
//   … --remove    deletes the application (the undo; the policy is left, unused)
//
// The env file above has no PLATFORM_ADMIN_EMAILS (it is set on Vercel): add a second --env-file that does, or the
// policy holds the memberships only and the script says so.
//
// Token: CF_TOKEN in --cf-env (default /root/.sl-db/cf.env) with Account > Access: Apps and Policies > Edit and
// Account > Access: Organizations, Identity Providers, and Groups > Read, plus CF_ZONE. Main's token has
// these (read 2026-12-11).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_NAME = 'sl-staff-pages';
export const POLICY_NAME = 'sl-staff';
export const DESTINATIONS = ['sourcelibrary.org/admin', 'sourcelibrary.org/platform'];

export function staffEmails(raw) {
  const list = String(raw || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (bad.length) throw new Error(`${bad.length} entr${bad.length === 1 ? 'y' : 'ies'} in the staff list ${bad.length === 1 ? 'is' : 'are'} not an email`);
  return [...new Set(list)];
}

// Who the app itself admits to /admin and /platform as superadmin: PLATFORM_ADMIN_EMAILS AND every platform-level
// `memberships` row (tenantId null, role superadmin, active or pending; src/lib/auth.ts jwt callback). The policy is
// built from both (policyEmails), so what is left for this to catch is a row with no usable email: it refuses rather
// than lock that account out. From the env list alone 7 accounts would have been (2026-12-11, #1987).
export function staffLeftOut(policyEmails, membershipEmails) {
  const inPolicy = new Set(policyEmails.map((e) => e.toLowerCase()));
  // A superadmin row with no email cannot be put in an email policy: count it as left out, never skip it.
  const norm = membershipEmails.map((e) => String(e ?? '').trim().toLowerCase());
  const blank = norm.filter((e) => !e).length;
  return [...[...new Set(norm.filter(Boolean))].filter((e) => !inPolicy.has(e)), ...Array(blank).fill('(no email)')];
}

/** The policy's emails: the env list and the membership superadmins, each once. A blank row is left to staffLeftOut(). */
export function policyEmails(envRaw, membershipEmails) {
  const fromRows = membershipEmails.map((e) => String(e ?? '').trim()).filter(Boolean).join(',');
  return [...new Set([...staffEmails(envRaw), ...staffEmails(fromRows)])];
}

async function platformSuperadminEmails() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI missing: cannot check memberships for staff the policy would leave out');
  const { MongoClient } = await import('mongodb');
  const c = await MongoClient.connect(process.env.MONGODB_URI);
  try {
    const rows = await c.db(process.env.MONGODB_DB || 'bookstore').collection('memberships')
      .find({ tenantId: null, role: 'superadmin', status: { $in: ['active', 'pending'] } }, { projection: { email: 1 } }).toArray();
    return rows.map((r) => r.email);
  } finally {
    await c.close();
  }
}

export function policyBody(emails) {
  return { name: POLICY_NAME, decision: 'allow', include: emails.map((email) => ({ email: { email } })), session_duration: '24h' };
}

export function appBody(policyId, idps) {
  return {
    name: APP_NAME,
    type: 'self_hosted',
    domain: DESTINATIONS[0],
    destinations: DESTINATIONS.map((uri) => ({ type: 'public', uri })),
    session_duration: '24h',
    allowed_idps: idps,
    auto_redirect_to_identity: idps.length === 1,
    app_launcher_visible: false,
    // The admin pages call their own /api routes from the browser; Access's cookie rides on those as on the page.
    same_site_cookie_attribute: 'lax',
    http_only_cookie_attribute: true,
    policies: [{ id: policyId, precedence: 1 }],
  };
}

function readEnvFile(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--apply') ? 'apply' : args.includes('--remove') ? 'remove' : 'dry';
  const i = args.indexOf('--cf-env');
  const cfEnv = readEnvFile(i >= 0 ? args[i + 1] : '/root/.sl-db/cf.env');
  if (!cfEnv.CF_TOKEN || !cfEnv.CF_ZONE) throw new Error('CF_TOKEN / CF_ZONE missing in the cf env file');
  const api = async (method, p, body) => {
    const r = await fetch(`https://api.cloudflare.com/client/v4${p}`, {
      method, headers: { Authorization: `Bearer ${cfEnv.CF_TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error(`${method} ${p.replace(/[0-9a-f]{32}/g, '<id>')}: HTTP ${r.status} ${JSON.stringify(j.errors || []).slice(0, 300)}`);
    return j.result;
  };
  const acc = (await api('GET', `/zones/${cfEnv.CF_ZONE}`)).account.id;
  const apps = await api('GET', `/accounts/${acc}/access/apps`);
  const app = (apps || []).find((a) => a.name === APP_NAME);

  if (mode === 'remove') {
    if (!app) { console.log(`no application named ${APP_NAME}; nothing to remove`); return; }
    await api('DELETE', `/accounts/${acc}/access/apps/${app.id}`);
    console.log(`removed ${APP_NAME}: /admin and /platform are reached as before (the app's own checks only)`);
    return;
  }

  const rows = await platformSuperadminEmails();
  // Memberships is where superadmins are kept: an empty read is a wrong database, not a library with no staff.
  if (!rows.length) throw new Error('no platform superadmin in memberships: refusing to build a policy from the env list alone');
  const emails = policyEmails(process.env.PLATFORM_ADMIN_EMAILS, rows);
  const leftOut = staffLeftOut(emails, rows);
  if (leftOut.length) throw new Error(`${leftOut.length} platform superadmin row${leftOut.length === 1 ? '' : 's'} in memberships with no email: the policy would lock ${leftOut.length === 1 ? 'that account' : 'them'} out of /admin and /platform. Fix the row first (#1987)`);
  console.log(`superadmins: ${rows.length} in memberships, ${staffEmails(process.env.PLATFORM_ADMIN_EMAILS).length} in PLATFORM_ADMIN_EMAILS, ${emails.length} in all`);
  const idps = ((await api('GET', `/accounts/${acc}/access/identity_providers`)) || []).map((p) => ({ id: p.id, type: p.type }));
  if (!idps.length) throw new Error('the account has no Access identity provider; add one (one-time PIN or Google) first: that is its own decision');
  const policies = await api('GET', `/accounts/${acc}/access/policies`);
  const policy = (policies || []).find((p) => p.name === POLICY_NAME);

  console.log(`policy ${POLICY_NAME}: ${policy ? 'update' : 'create'} (allow ${emails.length} staff email${emails.length === 1 ? '' : 's'})`);
  console.log(`application ${APP_NAME}: ${app ? 'update' : 'create'}, destinations ${DESTINATIONS.join(' ')}, identity providers ${idps.map((p) => p.type).join(' ')}`);
  if (mode === 'dry') { console.log('dry run: nothing changed (--apply to make it)'); return; }

  const pol = policy ? await api('PUT', `/accounts/${acc}/access/policies/${policy.id}`, policyBody(emails))
    : await api('POST', `/accounts/${acc}/access/policies`, policyBody(emails));
  const body = appBody(pol.id, idps.map((p) => p.id));
  if (app) await api('PUT', `/accounts/${acc}/access/apps/${app.id}`, body);
  else await api('POST', `/accounts/${acc}/access/apps`, body);
  console.log(`done. Check: curl -sI https://sourcelibrary.org/admin answers 302 to the Access login; the undo is --remove`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`access-apply: ${e.message}`); process.exit(1); });
}
