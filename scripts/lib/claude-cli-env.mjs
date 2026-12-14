// Environment for spawning `claude -p` on the SUBSCRIPTION: an ALLOWLIST, not a strip (#636).
// PRIOR ART: claudeEnv() in scripts/batch/claude-ocr.mjs and its copies (a denylist of ANTHROPIC_*, CLAUDE_CODE_USE_*,
// OPENROUTER*), and scripts/ft-search/search-one.sh (`env -i HOME PATH USER LANG CLAUDE_CONFIG_DIR`), which already ran
// the CLI on an allowlist; this is the shared JS copy of that shape.
//
// Why an allowlist. These children read page images and page text, and a line printed on a scanned leaf is input the
// model sees. The parent runs under `node --env-file=.env.production.local`, so a denylist handed the reader every other
// production variable (MONGODB_URI, R2 and Gemini keys, ...). The reader has no shell, but nothing it is given can leak
// if it is never given it. And `claude -p` prefers an API key over the subscription login: an inherited
// ANTHROPIC_API_KEY sends every call to the paid API, or fails "Invalid API key" when the key is dead (#6553, #7761).
//
// What is on the list, and why (job box, 2026-11-20: with PATH alone `claude -p` still answered; the rest are kept
// for the reasons given, not because a run failed without them):
//   PATH              the CLI and the node it runs on are found by PATH; nothing runs without it.
//   HOME              where the subscription login lives (~/.claude, ~/.claude.json) when CLAUDE_CONFIG_DIR is unset.
//   CLAUDE_CONFIG_DIR a box or job running under a second login (/root/.claude-milo, ~/.claude-team): without it the
//                     child silently switches to the default account, and model-limits.mjs (which reads the same
//                     variable) meters the wrong one.
//   USER              macOS keeps the subscription login in the Keychain, which the CLI looks up by USER: without
//                     it every call on a Mac answers "Not logged in" (2026-12-11, security@ laptop run; boxes keep
//                     .credentials.json and never needed it). A user name, no secret.
//   LANG              the locale of what the child prints back (page text in every script); search-one.sh passes it too.
//   TMPDIR            job boxes point it at the scratch disk; without it the child writes temp files to /tmp on the
//                     small shared root disk (#6223).
//   CLAUDE_PACE_OFF, CLAUDE_PACE_DIR, CLAUDE_PACE_METER, PACE_MIN_SLOTS, PACE_MAX_SLOTS
//                     the operator's switches for the box's pace guard (scripts/workers/claude-pace-guard.sh, which IS
//                     `claude` on a job box). They hold no secret. Without them `CLAUDE_PACE_OFF=1 node <reader>` is
//                     silently ignored and each call waits for a slot again (the 9-minute holds of #7835).
//                     CLAUDE_PACE_AGENT is NOT here: it marks a job's main session, and a reader is not one.
// Anything else a caller truly needs goes in `extra`, by name, in the call: e.g. { DISABLE_AUTOUPDATER: '1' }.
export const CLAUDE_CHILD_ENV_ALLOW = Object.freeze(['PATH', 'HOME', 'USER', 'CLAUDE_CONFIG_DIR', 'LANG', 'TMPDIR',
  'CLAUDE_PACE_OFF', 'CLAUDE_PACE_DIR', 'CLAUDE_PACE_METER', 'PACE_MIN_SLOTS', 'PACE_MAX_SLOTS']);

/** The env for a `claude -p` child: only the allowlisted names from `env`, plus `extra` (set explicitly by the caller). */
export function claudeSubscriptionEnv(env = process.env, extra = {}) {
  const e = {};
  for (const k of CLAUDE_CHILD_ENV_ALLOW) if (env[k] != null && env[k] !== '') e[k] = env[k];
  for (const [k, v] of Object.entries(extra || {})) {
    if (/^ANTHROPIC_|^CLAUDE_CODE_USE_|^OPENROUTER/.test(k)) throw new Error(`claudeSubscriptionEnv: ${k} would move the child off the subscription login`);
    if (v != null) e[k] = String(v);
  }
  return e;
}

/** The same, under the name the reader scripts used for their local copy. */
export const claudeEnv = (extra) => claudeSubscriptionEnv(process.env, extra);
