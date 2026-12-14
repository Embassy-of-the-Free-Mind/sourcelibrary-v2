#!/usr/bin/env node
/**
 * match-passage: is this English passage one of OUR translations, and which page? (#8150 slice 9)
 *
 * PRIOR ART: src/lib/passage-match.ts. The matcher moved there in #2208 so the staff-only branch of
 * /api/decode can call it; this file keeps the CLI and the exports the eval scripts import.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/audit/match-passage.mjs < passage.txt
 *   import { matchPassage } from './match-passage.mjs'   // (db, text) -> verdict
 */
import { MongoClient } from 'mongodb';
import { pathToFileURL } from 'url';

export {
  SHINGLE, PROBE_WORDS, MAX_PROBES, MIN_CONTAINMENT, MIN_SHINGLES, words, shingles, matchPassage,
} from '../../src/lib/passage-match.ts';
import { matchPassage } from '../../src/lib/passage-match.ts';

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const client = await MongoClient.connect(process.env.MONGODB_URI);
  try {
    console.log(JSON.stringify(await matchPassage(client.db(process.env.MONGODB_DB || 'bookstore'), Buffer.concat(chunks).toString('utf8')), null, 2));
  } finally { await client.close(); }
}
