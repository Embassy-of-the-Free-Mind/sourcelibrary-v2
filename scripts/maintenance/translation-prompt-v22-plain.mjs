#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/translation-prompt-v21-life-words.mjs (insert a prompt row non-default, built in memory
// from v13 by anchored edits, refusing a base that is not v13 by hash). Same shape; this one never promotes: PLAIN is
// chosen per engine and book by scripts/lib/plain-translation.mjs promptArmFor, and the DB default stays v21.
/**
 * Seed translation prompt v22 "Plain Translation" = buildV21(plainPrompt(v13)) (#1434 step 3, v2#7499, v2#7965).
 *
 *   node --env-file=.env.production.local scripts/maintenance/translation-prompt-v22-plain.mjs           # dry run
 *   node --env-file=.env.production.local scripts/maintenance/translation-prompt-v22-plain.mjs --apply   # insert, is_default:false
 *
 * --apply inserts the row is_default:false and touches no other row. A row already there with the same text is left as
 * it is; one with different text is refused (bump the version instead). Rollback: TRANSLATION_PROMPT_ARM=default on the
 * lane, or revert the reader change; the row itself is inert while nothing names it.
 */
import { MongoClient } from 'mongodb';
import { createHash } from 'crypto';
import { buildPlainV22, PLAIN_PROMPT_NAME, PLAIN_PROMPT_VERSION, V13_HASH } from '../lib/plain-translation.mjs';

const APPLY = process.argv.includes('--apply');
const hash = (s) => createHash('md5').update(s).digest('hex');
const NOTES = 'PLAIN (translation only: no notes, terms, summary, keywords or meta; v2#6728 edits of v13) + v21\'s life-words block (buildV21). Measured: scripts/eval/experiments/2026-10-27-prompt-bench-7499.md (PLAIN +0.24..+0.26 on lite, 3.8 Flash and Opus; omission pages halved). Its notes come from the notes step (scripts/lib/notes-step.mjs, notes-step/v3, v2#7965). Used per engine and book by scripts/lib/plain-translation.mjs promptArmFor; never the DB default (#1434).';

if (!process.env.MONGODB_URI) { console.error('MONGODB_URI not set'); process.exit(1); }
const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
const col = c.db('bookstore').collection('prompts');
try {
  const base = await col.findOne({ type: 'translation', name: 'Standard Translation', version: 13 });
  if (!base) throw new Error('translation v13 not found');
  if (hash(base.content) !== V13_HASH) throw new Error(`v13 text is not ${V13_HASH.slice(0, 8)}`);
  const content = buildPlainV22(base.content);
  console.log(`=== translation v13 (${base.content.length} chars) -> ${PLAIN_PROMPT_NAME} v${PLAIN_PROMPT_VERSION} (${content.length} chars, ${hash(content)}) ===`);
  const existing = await col.findOne({ type: 'translation', version: PLAIN_PROMPT_VERSION });
  if (existing) {
    if (existing.name === PLAIN_PROMPT_NAME && existing.content === content) { console.log(`v${PLAIN_PROMPT_VERSION} already seeded with this text (${existing._id}); nothing to do`); process.exit(0); }
    throw new Error(`a translation v${PLAIN_PROMPT_VERSION} row exists with other text or name (${existing.name}, ${existing._id}): refusing`);
  }
  if (!APPLY) { console.log(content); console.log('\n(dry run; add --apply to insert it non-default)'); process.exit(0); }
  const row = { type: 'translation', name: PLAIN_PROMPT_NAME, version: PLAIN_PROMPT_VERSION, content, content_hash: hash(content), is_default: false, notes: NOTES, created_at: new Date(), created_by: 'scripts/maintenance/translation-prompt-v22-plain.mjs (#1434)' };
  const r = await col.insertOne(row);
  console.log(`inserted ${PLAIN_PROMPT_NAME} v${PLAIN_PROMPT_VERSION} ${r.insertedId}, is_default:false`);
} finally {
  await c.close();
}
