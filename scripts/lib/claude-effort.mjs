// PRIOR ART: scripts/lib/claude-cli.mjs — the clean call, which re-exports these; the OCR reader and the translator spawn
// the CLI themselves and must not import claude-cli.mjs just for this (tests/unit/claude-cli-calls.test.ts reads that
// import as "uses the clean call"). Searched scripts/lib for effort/--effort: none.
//
// Effort is pinned on every call (#2151). Without `--effort` the CLI takes a default from a model catalogue served by
// Anthropic, which can change with no change here, and the envelope does not say which level ran: a result could move
// and nothing would record why. The pin is the level the CLI applied with no flag on 2026-12-10 (CLI 2.1.331): `medium`
// for opus, sonnet, haiku and fable alike, read from the CLI's own `get_settings` control request (`applied.effort`,
// --input-format stream-json), so pinning changed no route. CLAUDE_CLI_EFFORT overrides it for a run; a caller's own
// `--effort` (or `--effort=<level>`) in extraArgs wins. Whatever ran is recorded with the call (usage log, page meta).
export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const CLAUDE_EFFORT_DEFAULT = 'medium';
export function claudeEffort(env = process.env) {
  const v = (env.CLAUDE_CLI_EFFORT || CLAUDE_EFFORT_DEFAULT).trim().toLowerCase();
  if (!CLAUDE_EFFORT_LEVELS.includes(v)) throw new Error(`CLAUDE_CLI_EFFORT=${v} is not one of ${CLAUDE_EFFORT_LEVELS.join(', ')}`);
  return v;
}
/** The effort a call ran at: the `--effort` in its args, else the pinned level. */
export function effortOf(args = [], env = process.env) {
  for (let i = args.length - 1; i >= 0; i--) {
    if (args[i] === '--effort' && args[i + 1]) return args[i + 1];
    if (typeof args[i] === 'string' && args[i].startsWith('--effort=')) return args[i].slice('--effort='.length);
  }
  return claudeEffort(env);
}
const hasEffort = (args) => args.some((a) => a === '--effort' || (typeof a === 'string' && a.startsWith('--effort=')));
/** A level a caller passes in code must be a real one: a typo would otherwise run at the CLI default unrecorded. */
export function checkEffort(level) {
  if (!CLAUDE_EFFORT_LEVELS.includes(level)) throw new Error(`effort ${level} is not one of ${CLAUDE_EFFORT_LEVELS.join(', ')}`);
  return level;
}
/** `['--effort', level]` unless the args already carry one. */
export { hasEffort };
export function effortArgs(args = [], env = process.env) {
  return hasEffort(args) ? [] : ['--effort', claudeEffort(env)];
}
