import { NextRequest, NextResponse } from 'next/server';
import { after } from 'next/server';
import { auth } from '@/lib/auth';
import { getDb } from '@/lib/mongodb';
import { ObjectId, type Db } from 'mongodb';
import { streamAgenticResponse, type LibrarianStep, type SourceCard, type ToolCallRecord } from '@/lib/embassy/librarian';
import { applyCitationFixes, applyGroundingEdits, applyImageRemovals, applyLinkRemovals, type CitationFix } from '@/lib/embassy/citation-fixes';
import { stripOffsiteMarkdown } from '@/lib/embassy/allowed-urls';
import { checkRateLimitShared, getClientIp } from '@/lib/rate-limit';
import { isBareGreeting, greetingReply, isKeepalivePing, pingReply, duplicateReply, sameMessage } from '@/lib/embassy/greeting';
import { findReplayableAnswer, firstMessageKey, type ReplayableAnswer } from '@/lib/embassy/replay-cache';
import { chatRequestSchema, type ChatRequest } from '@/lib/embassy/chat-request';
import { threadVisibility } from '@/lib/embassy/thread-visibility';
import { toUserId } from '@/lib/user-id';
import { noteOidcToken } from '@/lib/search/question-search';

export const dynamic = 'force-dynamic';
// 120s was killing real research turns mid-stream: the agentic loop routinely
// runs 4–9 tool calls and embassy_errors logged daily timeout_warning rows at
// 110s elapsed. The killed function severs the SSE stream and the client shows
// "The Librarian seems to be away." 300 matches our other long-running routes.
export const maxDuration = 300;

/** Anonymous Librarian turns per UTC day, across all IPs. See the gate below. */
const ANON_DAILY_CEILING = Number(process.env.LIBRARIAN_ANON_DAILY_CEILING) || 500;


/**
 * POST /api/embassy/chat — Send a message to the Librarian.
 * Creates or continues a thread. Returns the AI response as structured SSE events.
 *
 * SSE event types:
 *   threadId   — thread identifier (sent first)
 *   allowed_urls — addresses this turn's tools returned (v3#636), sent before
 *                    the first chunk and again with each round's additions;
 *                    clients render an off-site image or link only if it is
 *                    exactly on this list
 *   thinking   — Librarian's reasoning before searching
 *   tool_call  — search step starting (name + query)
 *   tool_result — search step completed (name + summary + found count)
 *   choices    — branching options for the user to select
 *   chunk      — response text chunk
 *   sources    — source cards array
 *   citation_fixes — broken book links repaired post-verification; clients
 *                    apply these rewrites to the streamed text
 *   image_removals — fabricated image embeds; clients strip them from the
 *                    streamed text
 *   link_removals — dead author, artwork and collection links; clients unlink
 *                    them in the streamed text and keep the words
 *   grounding_edits — span rewrites from the grounding pass (#5904): dropped
 *                    unsupported sentences, unquoted paraphrases, attached
 *                    page citations, corrected captions. Sent BEFORE
 *                    citation_fixes / image_removals; clients apply in order
 *   done       — stream complete
 *   error      — something went wrong
 */
/**
 * The anonymous gates, in their original order: the per-IP limit first, so a
 * visitor already over it never spends a slot of the global ceiling. Returns
 * the 429 to send, or null when the turn may go ahead.
 */
async function anonymousGate(request: NextRequest): Promise<NextResponse | null> {
  // Shared (Mongo-backed) counter, not the in-memory one: the in-memory
  // limiter is private to each Vercel instance, so a steady low-rate hitter
  // fanned across lambdas never trips it — a bot opened 3,106 threads in a
  // week that way, each a full Gemini turn (#4704). Falls back to in-memory
  // only when Mongo is slow or down.
  const rl = await checkRateLimitShared(
    { name: 'librarian-chat', limit: 5, windowSeconds: 3600 },
    getClientIp(request),
  );
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: 'You\'ve used your 5 free questions this hour. Sign in (free) to keep talking with the Librarian.',
        code: 'SIGNIN_REQUIRED',
      },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }
  // Global daily ceiling on ANONYMOUS turns, all IPs together — a per-IP cap
  // is worthless against rotation. Baseline anonymous traffic is a few dozen
  // turns a day; a ceiling ~10x that never touches real visitors, and when it
  // does trip the door stays open via free sign-in.
  const ceiling = await checkRateLimitShared(
    { name: 'librarian-chat-anon-global', limit: ANON_DAILY_CEILING, windowSeconds: 86400 },
    'all',
  );
  if (!ceiling.allowed) {
    return NextResponse.json(
      {
        error: 'The Librarian\'s free desk is fully booked for today. Sign in (free) to keep talking.',
        code: 'SIGNIN_REQUIRED',
      },
      { status: 429, headers: { 'Retry-After': String(ceiling.retryAfter) } },
    );
  }
  return null;
}

export async function POST(request: NextRequest) {
  // The find_passages tool's re-ranker authenticates with this deployment's
  // OIDC token; Vercel puts it on every request (#6875). Off Vercel there is no
  // header and the re-ranker uses AI_GATEWAY_API_KEY instead (#1446).
  noteOidcToken(request.headers.get('x-vercel-oidc-token'));
  // Everything before the model call used to run one step after another,
  // about 1.0 s before the reader saw a thread id (#6904). It now runs in
  // parallel wherever the steps are independent. Two orderings are kept on
  // purpose: the rate limits finish before any write and before the model is
  // called, and the thread and message writes wait for the ownership check.
  //
  // The Librarian is open to everyone — no login required. Signed-in users get
  // their threads tied to their account; anonymous visitors get ephemeral
  // public threads. We rate-limit anonymous traffic per-IP because this is an
  // expensive agentic endpoint (multiple tool calls, up to maxDuration each).
  const bodyPromise = request.json().then(
    (value: unknown) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const [session, db] = await Promise.all([auth(), getDb()]);
  const userId = session?.user?.id ?? null;

  const gatePromise = userId ? Promise.resolve(null) : anonymousGate(request);
  const body = await bodyPromise;
  const parsed = body.ok ? chatRequestSchema.safeParse(body.value) : null;

  const now = new Date();
  // Read-only lookups start alongside the rate limits; none of them writes,
  // and their results are used only after the gate has passed.
  const lookups = parsed?.success ? startLookups(db, userId, parsed.data, now) : null;
  lookups?.catch(() => { /* surfaced by the await below, or moot after a 429 */ });

  const denied = await gatePromise;
  if (denied) return denied;

  // No parse result only when the body was not JSON: throw as before.
  if (!parsed) throw body.ok ? new Error('unparsed request body') : body.error;
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    const raw = (body.ok ? body.value : null) as { message?: unknown; history?: unknown } | null;
    // The client renders `error` verbatim as the Librarian's reply, so it must
    // read like a sentence, not a status code. Surface the first real issue.
    const firstIssue = parsed.error.issues[0]?.message;
    const friendly = firstIssue && firstIssue !== 'Required'
      ? firstIssue
      : 'I couldn\'t read that request. Please refresh the page and try again.';
    try {
      await db.collection('embassy_errors').insertOne({
        kind: 'invalid_request',
        fieldErrors,
        messagePreview: typeof raw?.message === 'string' ? raw.message.slice(0, 500) : null,
        messageLength: typeof raw?.message === 'string' ? raw.message.length : null,
        historyLength: Array.isArray(raw?.history) ? raw.history.length : null,
        createdAt: new Date(),
      });
    } catch { /* best effort */ }
    return NextResponse.json(
      { error: friendly, details: fieldErrors },
      { status: 400 },
    );
  }

  const { threadId, message, history = [], visibility, stream = false, collection = null, lang } = parsed.data;
  const { user, replay, thread, lastTwo, bareGreeting, keepalive } = await lookups!;
  const displayName = user?.membership?.profile?.displayName || user?.name || 'A visitor';

  let activeThreadId: string;
  // Set below for an existing thread whose last completed turn had this exact
  // message: a retry loop or a re-posting client. The earlier answer stands.
  let duplicateOfLast = false;

  if (threadId) {
    // Continue existing thread — verify ownership. Signed-in users may only
    // continue their own threads; anonymous visitors may only continue
    // anonymous (creatorId: null) threads, so they can't append to a
    // logged-in user's conversation.
    if (!thread) {
      return NextResponse.json({ error: 'Thread not found' }, { status: 404 });
    }
    activeThreadId = threadId;

    // Only when the previous turn completed (an AI message follows the last
    // human one) — a resend after a timeout still runs.
    duplicateOfLast =
      !!lastTwo &&
      lastTwo.length === 2 &&
      lastTwo[0].authorType === 'ai' &&
      lastTwo[1].authorType === 'human' &&
      typeof lastTwo[1].content === 'string' &&
      sameMessage(lastTwo[1].content, message);

    // Apply the listing toggle to a conversation already under way. It used to
    // be read only in the create branch below, so a reader who turned listing
    // off after saying something personal was silently ignored — the one
    // moment the control most needs to work.
    const desired = threadVisibility(userId, visibility === 'public');
    await Promise.all([
      thread.visibility !== desired
        ? db.collection('embassy_threads').updateOne(
            { _id: new ObjectId(threadId) },
            { $set: { visibility: desired } },
          )
        : null,
      db.collection('embassy_messages').insertOne({
        threadId: new ObjectId(threadId),
        authorType: 'human',
        authorId: userId,
        authorName: displayName,
        content: message,
        createdAt: now,
      }),
    ]);
  } else {
    // Listed by default for everyone, signed in or not — no name travels with
    // it (see lib/embassy/thread-visibility). Opting out lands on 'private'
    // for a signed-in reader and 'unlisted' for an anonymous one, which keeps
    // the conversation reachable by id so they can get back to it.
    // The id is minted here so the thread and its first message are written
    // together rather than one after the other.
    const newThreadId = new ObjectId();
    await Promise.all([
      db.collection('embassy_threads').insertOne({
        _id: newThreadId,
        type: 'chat',
        title: message.slice(0, 120),
        firstMessageKey: firstMessageKey(message),
        creatorId: userId,
        creatorName: displayName,
        visibility: bareGreeting || keepalive || replay ? 'unlisted' : threadVisibility(userId, visibility === 'public'),
        aiEnabled: true,
        lang,
        messageCount: 0,
        createdAt: now,
        lastMessageAt: now,
      }),
      db.collection('embassy_messages').insertOne({
        threadId: newThreadId,
        authorType: 'human',
        authorId: userId,
        authorName: displayName,
        content: message,
        createdAt: now,
      }),
    ]);
    activeThreadId = newThreadId.toString();
  }

  // Collect full text + sources + token usage for DB write
  let fullText = '';
  let allSources: SourceCard[] = [];
  let turnUsage: LibrarianStep['usage'] | null = null;
  // What the turn searched (#8151). Kept apart from `usage`, which arrives last
  // and so is missing from exactly the turns that die part way through.
  const toolCalls: ToolCallRecord[] = [];
  // Link repairs from the post-response citation check. Applied to the
  // persisted message (and the non-stream JSON reply); streaming clients get
  // the same fixes as a `citation_fixes` event and apply them on-screen.
  let citationFixes: CitationFix[] = [];
  // Fabricated image embeds to strip, same round trip as citationFixes.
  let imageRemovals: string[] = [];
  // Dead non-book links to unlink, same round trip again.
  let linkRemovals: string[] = [];
  // Grounding edits (#5904), computed on the raw streamed text — applied first.
  let groundingEdits: Array<{ find: string; replace: string; at?: number }> = [];
  // Addresses the tools returned this turn (v3#636): the only off-site images
  // and links the saved answer keeps.
  const allowedUrls = new Set<string>();

  /**
   * The text as the reader should see it: grounded, links repaired, dead images
   * dropped, and no off-site image or clickable off-site link that no tool
   * returned (v3#636) — saved threads are listed publicly.
   */
  const finalizeText = (text: string) =>
    stripOffsiteMarkdown(
      applyLinkRemovals(
        applyImageRemovals(applyCitationFixes(applyGroundingEdits(text, groundingEdits), citationFixes), imageRemovals),
        linkRemovals,
      ),
      allowedUrls,
    );
  /** The allowed addresses the saved answer still uses, stored so the thread page can render them. */
  const usedAllowedUrls = (finalText: string) => [...allowedUrls].filter(u => finalText.includes(u));

  /** One canned step in place of the agentic loop — greeting, ping, or duplicate. */
  const cannedText: string | null = bareGreeting
    ? greetingReply(lang)
    : keepalive
      ? pingReply(lang)
      : duplicateOfLast
        ? duplicateReply(lang)
        : null;
  /** Why no model ran, persisted on the AI message so the saving can be counted (#4748). */
  const shortCircuit = bareGreeting ? 'greeting' : keepalive ? 'ping' : duplicateOfLast ? 'duplicate' : replay ? 'replay' : null;
  async function* cannedSteps(text: string): AsyncGenerator<LibrarianStep> {
    yield { type: 'text', text };
  }
  /** The earlier answer, replayed as the same two steps the agent would emit. */
  async function* replaySteps(answer: ReplayableAnswer): AsyncGenerator<LibrarianStep> {
    yield { type: 'allowed_urls', urls: answer.allowedUrls ?? [] };
    yield { type: 'text', text: answer.content };
    yield { type: 'sources', sources: answer.sources };
  }
  const agentSteps = () => cannedText !== null
    ? cannedSteps(cannedText)
    : replay
      ? replaySteps(replay)
      : streamAgenticResponse(message, history, activeThreadId, { collection, lang });

  const saveAiResponse = async () => {
    if (!fullText && allSources.length === 0) return;
    const aiMessageTime = new Date();

    try {
      const content = finalizeText(fullText);
      const keptUrls = usedAllowedUrls(content);
      await db.collection('embassy_messages').insertOne({
        threadId: new ObjectId(activeThreadId),
        authorType: 'ai',
        authorName: 'The Librarian',
        content,
        ...(keptUrls.length > 0 ? { allowedUrls: keptUrls } : {}),
        sources: allSources.map(s => ({
          bookId: s.book_id,
          bookTitle: s.bookTitle,
          bookAuthor: s.bookAuthor,
          pageNumber: s.pageNumber,
          bookSlug: s.bookSlug,
          snippet: s.snippet,
          inCollection: s.inCollection,
        })),
        usage: turnUsage,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        // Provenance of a replayed answer; also stops a replay being replayed.
        ...(replay ? { cachedFrom: replay.messageId, cachedFromThread: replay.threadId } : {}),
        ...(shortCircuit ? { shortCircuit } : {}),
        createdAt: aiMessageTime,
      });

      await db.collection('embassy_threads').updateOne(
        { _id: new ObjectId(activeThreadId) },
        { $set: { lastMessageAt: aiMessageTime }, $inc: { messageCount: 2 } },
      );
    } catch (err) {
      console.error('[Embassy] Failed to save AI response:', err);
    }
  };

  if (!stream) {
    try {
      for await (const step of agentSteps()) {
        if (step.toolCall) toolCalls.push(step.toolCall);
        if (step.type === 'text') {
          fullText += step.text || '';
        } else if (step.type === 'sources') {
          allSources = step.sources || [];
        } else if (step.type === 'citation_fixes') {
          citationFixes = step.fixes || [];
        } else if (step.type === 'image_removals') {
          imageRemovals = step.removeUrls || [];
        } else if (step.type === 'link_removals') {
          linkRemovals = step.removeLinks || [];
        } else if (step.type === 'grounding_edits') {
          groundingEdits = step.edits || [];
        } else if (step.type === 'allowed_urls') {
          for (const u of step.urls || []) allowedUrls.add(u);
        } else if (step.type === 'usage') {
          turnUsage = step.usage ?? null;
        }
      }
    } catch (err) {
      console.error('[Embassy] Agentic response error:', err);
      try {
        await db.collection('embassy_errors').insertOne({
          kind: 'agent_error',
          threadId: activeThreadId,
          message: message.slice(0, 500),
          error: (err instanceof Error ? `${err.message}\n${err.stack}` : String(err)).slice(0, 5000),
          toolCalls,
          createdAt: new Date(),
        });
      } catch { /* best effort */ }
      return NextResponse.json(
        { error: 'The Librarian was interrupted. Please try again.' },
        { status: 500 },
      );
    }

    await saveAiResponse();

    const content = finalizeText(fullText);
    return NextResponse.json({
      threadId: activeThreadId,
      message: {
        role: 'assistant',
        content,
        sources: allSources,
        allowedUrls: usedAllowedUrls(content),
      },
    });
  }

  // Stream mode — send step-by-step SSE events
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  const send = (event: Record<string, unknown>) =>
    writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));

  const startedAt = Date.now();
  // Track the last step so the watchdog can record where we stalled if
  // Vercel kills the function before the catch block runs.
  let lastStepType: string = 'init';
  let toolCallCount = 0;

  // Watchdog: fires ~10s before maxDuration to leave a breadcrumb in
  // embassy_errors when a request is about to be killed. Without this,
  // a timeout produces zero server-side trace because the function dies
  // before the catch block. It also tells the reader what happened and
  // closes the stream gracefully — otherwise the platform kill severs the
  // SSE connection mid-read and the client can only guess at the cause.
  let timedOut = false;
  const watchdog = setTimeout(async () => {
    timedOut = true;
    try {
      await db.collection('embassy_errors').insertOne({
        kind: 'timeout_warning',
        threadId: activeThreadId,
        message: message.slice(0, 500),
        error: `Approaching maxDuration (${maxDuration}s). Last step: ${lastStepType}. Tool calls so far: ${toolCallCount}. Elapsed: ${Math.round((Date.now() - startedAt) / 1000)}s.`,
        toolCalls,
        createdAt: new Date(),
      });
    } catch { /* best effort */ }
    try {
      await send({ type: 'error', message: 'I’m sorry, I got distracted (my search timed out). Try again?' });
      await writer.close();
    } catch { /* stream already gone */ }
  }, (maxDuration - 10) * 1000);

  const pipePromise = (async () => {
    try {
      await send({ type: 'threadId', threadId: activeThreadId });

      for await (const step of agentSteps()) {
        lastStepType = step.type;
        if (step.toolCall) toolCalls.push(step.toolCall);
        switch (step.type) {
          case 'thinking':
            await send({ type: 'thinking', text: step.text });
            break;

          case 'tool_call':
            toolCallCount++;
            await send({ type: 'tool_call', name: step.name, query: step.query });
            break;

          case 'tool_result':
            await send({
              type: 'tool_result',
              name: step.name,
              query: step.query,
              summary: step.summary,
              found: step.found,
            });
            break;

          case 'choices':
            await send({ type: 'choices', text: step.text, options: step.options, descriptions: step.descriptions });
            break;

          case 'text':
            fullText += step.text || '';
            await send({ type: 'chunk', text: step.text });
            break;

          case 'sources':
            allSources = step.sources || [];
            await send({ type: 'sources', sources: step.sources });
            break;

          case 'citation_fixes':
            citationFixes = step.fixes || [];
            await send({ type: 'citation_fixes', fixes: step.fixes });
            break;

          case 'image_removals':
            imageRemovals = step.removeUrls || [];
            await send({ type: 'image_removals', removeUrls: step.removeUrls });
            break;

          case 'link_removals':
            linkRemovals = step.removeLinks || [];
            await send({ type: 'link_removals', removeLinks: step.removeLinks });
            break;

          case 'grounding_edits':
            // The report is server-side accounting; only the edits go out.
            groundingEdits = step.edits || [];
            await send({ type: 'grounding_edits', edits: (step.edits || []).map(e => ({ find: e.find, replace: e.replace, at: e.at })) });
            break;

          case 'allowed_urls':
            for (const u of step.urls || []) allowedUrls.add(u);
            await send({ type: 'allowed_urls', urls: step.urls || [] });
            break;

          case 'notebook_update':
            await send({ type: 'notebook_update', notebook: step.notebook });
            break;

          case 'usage':
            // Internal accounting only — persisted with the AI message, not
            // sent to the client.
            turnUsage = step.usage ?? null;
            break;
        }
      }

      clearTimeout(watchdog);
      await send({ type: 'done' });
      await writer.close();
    } catch (err) {
      clearTimeout(watchdog);
      // After a watchdog timeout the writer is already closed, so the loop's
      // next send() throws — that's the timeout surfacing again, not a new
      // agent error. The reader already got the timeout message; don't log
      // a spurious agent_error on top of the timeout_warning breadcrumb.
      if (timedOut) return;
      const errMsg = err instanceof Error ? `${err.message}\n${err.stack}` : String(err);
      console.error('[Embassy] Agentic stream error:', errMsg);
      // Log to DB for easier debugging
      try {
        await db.collection('embassy_errors').insertOne({
          kind: 'agent_error',
          threadId: activeThreadId,
          message: message.slice(0, 500),
          error: errMsg.slice(0, 5000),
          lastStepType,
          toolCallCount,
          toolCalls,
          elapsedMs: Date.now() - startedAt,
          createdAt: new Date(),
        });
      } catch { /* best effort */ }
      try {
        await send({ type: 'error', message: 'I’m sorry, I lost my train of thought mid-search. Try again?', debug: errMsg });
        await writer.close();
      } catch { /* already closed */ }
    }
  })();

  // Defer DB writes; in test/runtime contexts without request scope, fall back gracefully.
  const deferredSave = async () => {
    await pipePromise;
    await saveAiResponse();
  };

  try {
    after(deferredSave);
  } catch {
    void deferredSave();
  }

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

/**
 * The read-only lookups a turn needs before it can write anything, run in
 * parallel: the reader's display name, a replayable earlier answer, and for a
 * continued thread the ownership check and its last two messages.
 */
async function startLookups(
  db: Db,
  userId: string | null,
  req: ChatRequest,
  now: Date,
) {
  const { threadId, message, history = [], collection = null, lang } = req;
  // A bare "hello" gets the desk's welcome, not six searches (see greeting.ts).
  // The thread it opens is kept but unlisted — there is nothing in it to read.
  const bareGreeting = isBareGreeting(message);
  // A keepalive ("ping — daily auth check (automated, ignore)") gets a one-line
  // acknowledgement and no model call. One client sent twelve of these to one
  // thread, one a day, each answered with a full turn (#4853).
  const keepalive = !bareGreeting && isKeepalivePing(message);
  const [user, replay, thread, lastTwo] = await Promise.all([
    // Get user display name (anonymous visitors skip the lookup)
    userId
      ? db.collection('users').findOne(
          { _id: toUserId(userId) as any },
          { projection: { name: 1, membership: 1 } },
        )
      : null,
    // An identical first-turn question answered within the last week is replayed
    // from that answer — no model call, instant, and the feed keeps one copy of
    // a canonical question instead of one per asker (see replay-cache.ts).
    // Only for a fresh thread on the default library; a collection context
    // changes the search weighting, so those always run the agent.
    !threadId && history.length === 0 && !collection && !bareGreeting && !keepalive
      ? findReplayableAnswer(db, message, lang, now).catch(() => null) as Promise<ReplayableAnswer | null>
      : null,
    threadId
      ? db.collection('embassy_threads').findOne({ _id: new ObjectId(threadId), creatorId: userId })
      : null,
    // Read before the ownership check lands; used only once it has passed.
    threadId && !bareGreeting && !keepalive
      ? db.collection('embassy_messages')
          .find({ threadId: new ObjectId(threadId) }, { projection: { authorType: 1, content: 1 } })
          .sort({ createdAt: -1 })
          .limit(2)
          .toArray()
      : null,
  ]);
  return { user, replay, thread, lastTwo, bareGreeting, keepalive };
}
