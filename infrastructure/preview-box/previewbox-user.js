// The preview box's database login (#1988): role slPreviewBox (`find` on the reader collections, NO write at all)
// and user `previewbox`, pinned like `webbox`. Run on its own, not through users.js: users.js applies every role it
// defines, and with it the #1609 narrowing of slWebBox, which has its own measure-first procedure
// (infrastructure/web-box/README.md, "Database: read scope"). This file touches slPreviewBox and previewbox only.
//
// PRIOR ART: infrastructure/mongo-selfhost/listener/users.js — the per-kind users and their pinning; this reads its
// generated webBoxReads list (the reader collections, from the data registry) instead of keeping a copy.
//
// Creating the login is Derek's word (#1988). Run on a member as admin against the primary, from the repo's
// infrastructure/ folder (or set USERS_JS to users.js's path), with the members' private addresses as for users.js
// and the password at /etc/sl-mongo/previewbox.pw (openssl rand -hex 24; mode 600; never printed):
//   mongosh "mongodb://<seed list>/?replicaSet=rs0&authSource=admin" --eval "<admin auth>" \
//     --eval "const PIPELINE_SERVER_ADDRESSES='...'" --file preview-box/previewbox-user.js
// Undo: db.getSiblingDB('admin').dropUser('previewbox'); db.getSiblingDB('admin').dropRole('slPreviewBox').
// Removing the password file alone does not revoke the login.
const a = db.getSiblingDB('admin');
const usersJs = typeof USERS_JS === 'string' ? USERS_JS : 'mongo-selfhost/listener/users.js';
const block = fs.readFileSync(usersJs, 'utf8').match(/const webBoxReads = (\[[^\]]*\]);/);
if (!block) throw new Error(`no webBoxReads list in ${usersJs}`);
const reads = new Function(`return ${block[1]};`)();
if (!reads.length) throw new Error('webBoxReads is empty');
const previewBoxRolePrivileges = [...reads].sort().map((collection) => ({ resource: { db: 'bookstore', collection }, actions: ['find'] }));
const servers = (typeof PIPELINE_SERVER_ADDRESSES === 'string' ? PIPELINE_SERVER_ADDRESSES : '').split(',').map((s) => s.trim()).filter(Boolean);
if (!servers.length) throw new Error('PIPELINE_SERVER_ADDRESSES is empty: previewbox must be pinned like webbox');
const pwFile = '/etc/sl-mongo/previewbox.pw';
if (!fs.existsSync(pwFile)) throw new Error(`no ${pwFile}: write it first (that is the decision to grant the login)`);
const pwd = fs.readFileSync(pwFile, 'utf8').trim();

if (a.getRole('slPreviewBox')) a.updateRole('slPreviewBox', { roles: [], privileges: previewBoxRolePrivileges });
else a.createRole({ role: 'slPreviewBox', roles: [], privileges: previewBoxRolePrivileges });
const spec = { roles: [{ role: 'slPreviewBox', db: 'admin' }], authenticationRestrictions: [{ serverAddress: servers }] };
if (a.getUser('previewbox')) a.updateUser('previewbox', { pwd, ...spec });
else a.createUser({ user: 'previewbox', pwd, mechanisms: ['SCRAM-SHA-256'], ...spec });
print('role slPreviewBox:', previewBoxRolePrivileges.length, 'collections, find only; user previewbox pinned to', servers.length, 'server addresses');
