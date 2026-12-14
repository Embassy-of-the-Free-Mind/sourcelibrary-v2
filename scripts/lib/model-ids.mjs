// PRIOR ART: scripts/lib/claude-cli.mjs resolvedModel() — picks the answering id out of ONE call; this names the ids of a
// row that covers many calls. scripts/lib/write-provenance.mjs — page writes only.
import { resolvedModel } from './claude-cli.mjs';

/**
 * The model id(s) behind a record built from several calls (#1965): the ids the calls' answers carried, joined if they
 * disagree, or null when none carried one. Never fill the null with a constant typed into the caller.
 */
export const answeredIds = (ids) => [...new Set([...ids].filter(Boolean))].sort().join(' + ') || null;

/**
 * A `claude -p --output-format json` reply: its text and the id that wrote it. Output that is not the envelope (a limit
 * notice, a crash) is returned as the text, so a caller's own checks on it still see it.
 */
export function cliReply(stdout) {
  const raw = String(stdout ?? '');
  try {
    const e = JSON.parse(raw);
    if (typeof e?.result === 'string') return { text: e.result, model: resolvedModel(e.modelUsage) };
  } catch { /* not JSON */ }
  return { text: raw, model: null };
}

/**
 * The fields that sit beside a `model` holding the id ASKED for, where other code queries `model` (#1965): the version
 * the Gemini answer carried, or the request again, said to be so. Always both, so a rewrite leaves no stale version.
 */
export const versionFields = (requested, version) => (version
  ? { model_version: version, model_version_source: 'response' }
  : { model_version: requested, model_version_source: 'requested' });
