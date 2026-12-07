/**
 * Librarian tools that throw: what is recorded, and when it counts as broken.
 *
 * A thrown tool does not stop the answer (the agent loop catches it and the
 * model answers from the other tools), so a reader sees a thinner answer and
 * nothing else shows it. The catalogue tool threw on 116 of 193 calls from 8
 * to 24 Nov 2026 and was found by counting `toolCalls.failed` by hand; by then
 * the function log that held the reason had expired (v3#1089).
 *
 * No imports: the health route reads this without loading the Librarian.
 *
 * PRIOR ART: src/lib/embassy/librarian.ts toolCallRecord() stores `failed` per
 * call but not why, and nothing reads it; src/app/api/admin/health/route.ts
 * counts embassy_errors rows by kind, which a thrown tool never wrote.
 */

/**
 * Why a tool threw, as an `embassy_errors` row. Argument names are kept, not
 * their values: a value can be a reader's own words.
 */
export function toolErrorRow(name: string, args: Record<string, unknown>, err: unknown, threadId?: string) {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return {
    kind: 'tool_error' as const,
    tool: name,
    message: message.slice(0, 500),
    argNames: Object.keys(args).sort(),
    threadId: threadId ?? null,
    createdAt: new Date(),
  };
}

/**
 * Tools failing for readers: at least 5 calls in the window and at least 3 in
 * 10 of them thrown. One thrown call on a quiet day is not a broken tool.
 */
export const TOOL_FAILURE_MIN_CALLS = 5;
export const TOOL_FAILURE_MIN_SHARE = 0.3;

export interface ToolCallCount { name: string; calls: number; failed: number }

export function failingTools(rows: ToolCallCount[]): ToolCallCount[] {
  return rows
    .filter(r => r.calls >= TOOL_FAILURE_MIN_CALLS && r.failed / r.calls >= TOOL_FAILURE_MIN_SHARE)
    .sort((x, y) => y.failed - x.failed);
}
