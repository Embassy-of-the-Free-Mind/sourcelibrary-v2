import { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { ObjectId } from 'mongodb';
import { DEFAULT_MODEL, liftOcrTags } from '@/lib/types';
import type { PromptReference } from '@/lib/types';
import { extractTranslationMetadata } from '@/lib/translation-metadata';
import { loopVerdict } from '@/lib/ocr-loop-guard';
import { getOcrPrompt, getTranslationPrompt } from '@/lib/prompts';
import { logGeminiCall, outputTokensFrom } from '@/lib/gemini-logger';
import { images } from '@/lib/api-client';
import { createRevision } from '@/lib/page-revisions';
import { contentHash } from '@/lib/steganographia';
import { getSession } from '@/lib/auth-helpers';
import { getUnmeteredGeminiClient } from '@/lib/gemini-client';
import type { GenerationConfig } from '@google/generative-ai';

// The unmetered client skips the boundary's thinking default along with the meter, and
// this spends a CONTRIBUTOR's money — reasoning tokens bill at the output rate (#4581).
// thinkingConfig is not in @google/generative-ai 0.24.x types; it passes through verbatim.
const THINKING_OFF = { thinkingConfig: { thinkingBudget: 0 } } as unknown as GenerationConfig;
import { CLEAR_STALE_UNSET, hidesPageInMeta, recordRefusedTranslation, HIDDEN_META_REASON, neighbourGate } from '@/lib/translate-write';
import { guardTranslationText } from '@/lib/translation-write-guard';
import { strayScriptVerdict, STRAY_SCRIPT_REASON } from '@/lib/stray-script';
import { getPageSource, type PageImageFields } from '@/lib/page-image-url';
import { modelVersionFields } from '@/lib/model-version';

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // 5 minutes max

// The image OCR reads. On a page split from a spread, archived_photo is still the WHOLE
// spread (60,585 such pages, 2026-10-11) — reading it transcribes two pages onto one.
// getPageSource() is the resolver every OCR lane uses.
function getImageUrl(page: PageImageFields): string {
  return getPageSource(page) || '';
}

interface ContributorAiResult {
  version: ReturnType<typeof modelVersionFields>;
  text: string;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  promptRef: PromptReference;
}

// OCR with contributor's API key
async function performOCRWithKey(
  apiKey: string,
  imageUrl: string,
  language: string,
  previousPageOcr?: string
): Promise<ContributorAiResult> {
  const genAI = getUnmeteredGeminiClient(apiKey);
  const model = genAI.getGenerativeModel({ model: DEFAULT_MODEL, generationConfig: THINKING_OFF });

  const promptResult = await getOcrPrompt({ language });
  let prompt = promptResult.text;
  if (previousPageOcr) {
    prompt += `\n\n**Previous page transcription for context:**\n${previousPageOcr.slice(0, 2000)}...`;
  }

  // Fetch the image and convert to base64
  const imageData = await images.fetchBase64(imageUrl, { includeMimeType: true });
  const { base64, mimeType } = typeof imageData === 'string'
    ? { base64: imageData, mimeType: 'image/jpeg' }
    : imageData;

  const startedAt = Date.now();
  const result = await model.generateContent([
    prompt,
    { inlineData: { mimeType, data: base64 } },
  ]);
  const durationMs = Date.now() - startedAt;

  const usageMetadata = result.response.usageMetadata;
  return {
    text: result.response.text(),
    version: modelVersionFields(DEFAULT_MODEL, result.response),
    inputTokens: usageMetadata?.promptTokenCount || 0,
    outputTokens: outputTokensFrom(usageMetadata),
    durationMs,
    promptRef: promptResult.reference,
  };
}

// Translation with contributor's API key
async function performTranslationWithKey(
  apiKey: string,
  ocrText: string,
  sourceLanguage: string,
  previousPageTranslation?: string
): Promise<ContributorAiResult> {
  const genAI = getUnmeteredGeminiClient(apiKey);
  const model = genAI.getGenerativeModel({ model: DEFAULT_MODEL, generationConfig: THINKING_OFF });

  const promptResult = await getTranslationPrompt(sourceLanguage);
  let prompt = promptResult.text;

  prompt += `\n\n**Text to translate:**\n${ocrText}`;

  if (previousPageTranslation) {
    prompt += `\n\n**Previous page translation for continuity:**\n${previousPageTranslation.slice(0, 2000)}...`;
  }

  const startedAt = Date.now();
  const result = await model.generateContent(prompt);
  const durationMs = Date.now() - startedAt;

  const usageMetadata = result.response.usageMetadata;
  return {
    text: result.response.text(),
    version: modelVersionFields(DEFAULT_MODEL, result.response),
    inputTokens: usageMetadata?.promptTokenCount || 0,
    outputTokens: outputTokensFrom(usageMetadata),
    durationMs,
    promptRef: promptResult.reference,
  };
}

export async function POST(request: NextRequest) {
  // Manual auth check for streaming endpoint
  const session = await getSession();
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      try {
        const { apiKey, bookId, processType, contributorName, costLimit = 1.0 } = await request.json();

        if (!apiKey || !bookId) {
          send({ error: 'Missing API key or book ID' });
          controller.close();
          return;
        }

        // Cost per token (rough estimate based on Gemini 2.0 Flash pricing)
        const COST_PER_1M_INPUT = 0.10;
        const COST_PER_1M_OUTPUT = 0.40;
        const estimateCost = (tokens: number) => (tokens / 1_000_000) * ((COST_PER_1M_INPUT + COST_PER_1M_OUTPUT) / 2);

        let totalCostSpent = 0;

        const db = await getDb();

        // Get book
        const book = await db.collection('books').findOne({ _id: new ObjectId(bookId) });
        if (!book) {
          send({ error: 'Book not found' });
          controller.close();
          return;
        }

        // Get pages that need processing
        let pagesQuery;
        if (processType === 'ocr') {
          pagesQuery = {
            book_id: new ObjectId(bookId),
            $or: [
              { 'ocr.data': { $exists: false } },
              { 'ocr.data': '' },
              { 'ocr.data': null },
            ],
          };
        } else {
          pagesQuery = {
            book_id: new ObjectId(bookId),
            'ocr.data': { $exists: true, $ne: '' },
            $or: [
              { 'translation.data': { $exists: false } },
              { 'translation.data': '' },
              { 'translation.data': null },
            ],
          };
        }

        const pages = await db.collection('pages')
          .find(pagesQuery)
          .sort({ page_number: 1 })
          .limit(100) // Process max 100 pages at a time
          .toArray();

        if (pages.length === 0) {
          send({ pagesCompleted: 0, complete: true, message: 'No pages need processing' });
          controller.close();
          return;
        }

        send({ totalPages: pages.length, pagesCompleted: 0, currentPage: 1, costSpent: 0 });

        let pagesCompleted = 0;
        let totalTokens = 0;
        let previousText = '';
        let limitReached = false;

        for (const page of pages as Array<{ _id: ObjectId; id?: string; page_number: number; archived_photo?: string; cropped_photo?: string; photo?: string; photo_original?: string; ocr?: { data?: string }; translation?: { data?: string } }>) {
          // Check cost limit before processing
          if (totalCostSpent >= costLimit) {
            limitReached = true;
            break;
          }

          try {
            if (processType === 'ocr') {
              const imageUrl = getImageUrl(page);
              if (!imageUrl) {
                send({ currentPage: pagesCompleted + 1, error: `No image for page ${page.page_number}` });
                continue;
              }

              const result = await performOCRWithKey(
                apiKey,
                imageUrl,
                book.original_language || 'Latin',
                previousText
              );

              // Snapshot manual edits before overwriting
              if (page.id) await createRevision(page.id, 'ocr', `contribute-${bookId}`);

              // Degeneration-loop guard (#4850): a contributed read is the same
              // model output as any other, and a loop here reaches the reader the
              // same way.
              if (loopVerdict(result.text || '').refuse) {
                console.warn(`[contribute] LOOP GUARD: refusing page ${page.id} (#4850)`);
                continue;
              }

              // Update page with OCR result
              await db.collection('pages').updateOne(
                { _id: page._id },
                {
                  $set: {
                    'ocr.data': result.text,
                    'ocr.content_hash': contentHash(result.text),
                    'ocr.model': DEFAULT_MODEL,
                    'ocr.model_version': result.version.model_version,
                    'ocr.model_version_source': result.version.model_version_source,
                    'ocr.prompt_version': String(result.promptRef.version),
                    'ocr.prompt_id': result.promptRef.id,
                    'ocr.prompt_hash': result.promptRef.content_hash,
                    'ocr.prompt_name': result.promptRef.name,
                    'ocr.processed_at': new Date(),
                    // The clock translation staleness is decided from (#4927). This
                    // was the one live writer that replaced the text without it —
                    // found by tests/unit/ocr-write-stamps-updated-at.test.ts.
                    'ocr.updated_at': new Date(),
                    'ocr.source': 'contributor',
                    'ocr.contributed_by': contributorName || 'Anonymous',
                    ...liftOcrTags(result.text), // page_type, columns, script_type — whichever parsed
                  },
                }
              );

              // Log AI usage to gemini_usage so contributor work shows up in
              // analytics (cost is on the contributor's key, but the call still
              // produced data we should be able to trace).
              await logGeminiCall({
                type: 'ocr',
                mode: 'realtime',
                model: DEFAULT_MODEL,
                book_id: page.id ? bookId : undefined,
                book_title: book.title,
                page_ids: page.id ? [page.id] : undefined,
                page_count: 1,
                input_tokens: result.inputTokens,
                output_tokens: result.outputTokens,
                status: 'success',
                duration_ms: result.durationMs,
                prompt_version: String(result.promptRef.version),
                endpoint: '/api/contribute/process',
                triggered_by: 'manual',
              });

              previousText = result.text;
              const totalTokensThisCall = result.inputTokens + result.outputTokens;
              totalTokens += totalTokensThisCall;
              totalCostSpent += estimateCost(totalTokensThisCall);
            } else {
              // Translation
              const ocrText = page.ocr?.data;
              if (!ocrText) {
                continue;
              }

              const result = await performTranslationWithKey(
                apiKey,
                ocrText,
                book.original_language || 'Latin',
                previousText
              );

              // The page's text inside its continuity <meta> is text no reader sees (#5376).
              // Write nothing; the page is stamped with the reason and the text kept. The call
              // is still logged and costed below — it was made either way.
              // #5734: the Korean 그-for-"that" is repaired; any other script in the English that is in
              // neither the source nor the book's language is refused the same way.
              const stray = strayScriptVerdict(result.text, { ocr: ocrText, language: book.original_language || book.language });
              result.text = guardTranslationText(stray.text); // #5902: term definitions → <note>
              // #5026: and a page's English that is its neighbour's (the previous page's, handed in as context).
              const neighbourReason = page.id && !hidesPageInMeta(result.text) && !stray.refuse
                ? (await neighbourGate(db, { id: page.id, book_id: bookId }, result.text, { ocr: ocrText, dryRun: true })).reason ?? null
                : null;
              const refusedReason = hidesPageInMeta(result.text) ? HIDDEN_META_REASON : stray.refuse ? STRAY_SCRIPT_REASON : neighbourReason;
              const refused = !!refusedReason;
              if (refusedReason) {
                if (page.id) await recordRefusedTranslation(db, { id: page.id, book_id: bookId }, result.text, refusedReason, { jobId: `contribute-${bookId}`, model: DEFAULT_MODEL });
              } else {
                // Snapshot manual edits before overwriting
                if (page.id) await createRevision(page.id, 'translation', `contribute-${bookId}`);

                // Update page with translation result + harvest metadata tags
                const translationMeta = extractTranslationMetadata(result.text);
                await db.collection('pages').updateOne(
                  { _id: page._id },
                  {
                    $set: {
                      translation: {
                        data: result.text,
                        content_hash: contentHash(result.text),
                        model: DEFAULT_MODEL,
                        ...result.version,
                        prompt_version: String(result.promptRef.version),
                        prompt_id: result.promptRef.id,
                        prompt_hash: result.promptRef.content_hash,
                        prompt_name: result.promptRef.name,
                        processed_at: new Date(),
                        source: 'contributor',
                        contributed_by: contributorName || 'Anonymous',
                      },
                      ...translationMeta,
                    },
                    $unset: CLEAR_STALE_UNSET,
                  }
                );
              }

              await logGeminiCall({
                type: 'translation',
                mode: 'realtime',
                model: DEFAULT_MODEL,
                book_id: page.id ? bookId : undefined,
                book_title: book.title,
                page_ids: page.id ? [page.id] : undefined,
                page_count: 1,
                input_tokens: result.inputTokens,
                output_tokens: result.outputTokens,
                status: 'success',
                duration_ms: result.durationMs,
                prompt_version: String(result.promptRef.version),
                endpoint: '/api/contribute/process',
                triggered_by: 'manual',
              });

              // A refused page is not context for the next one.
              previousText = refused ? '' : result.text;
              const totalTokensThisCall = result.inputTokens + result.outputTokens;
              totalTokens += totalTokensThisCall;
              totalCostSpent += estimateCost(totalTokensThisCall);
            }

            pagesCompleted++;
            send({ currentPage: pagesCompleted, pagesCompleted, totalPages: pages.length, costSpent: totalCostSpent });

            // Small delay to avoid rate limits
            await new Promise(resolve => setTimeout(resolve, 100));
          } catch (pageError) {
            console.error(`Error processing page ${page.page_number}:`, pageError);
            send({ currentPage: pagesCompleted + 1, error: `Error on page ${page.page_number}` });
            // Continue with next page
          }
        }

        // Update book counts
        if (processType === 'ocr') {
          const ocrCount = await db.collection('pages').countDocuments({
            book_id: new ObjectId(bookId),
            'ocr.data': { $exists: true, $ne: '' },
          });
          await db.collection('books').updateOne(
            { _id: new ObjectId(bookId) },
            { $set: { pages_ocr: ocrCount } }
          );
        } else {
          const translateCount = await db.collection('pages').countDocuments({
            book_id: new ObjectId(bookId),
            'translation.data': { $exists: true, $ne: '' },
          });
          const pagesCount = book.pages_count || 0;
          await db.collection('books').updateOne(
            { _id: new ObjectId(bookId) },
            { $set: { pages_translated: translateCount } }
          );
        }

        // Record contribution
        await db.collection('contributions').insertOne({
          contributor_name: contributorName || 'Anonymous',
          book_id: new ObjectId(bookId),
          book_title: book.title,
          process_type: processType,
          pages_processed: pagesCompleted,
          total_tokens: totalTokens,
          cost_spent: totalCostSpent,
          cost_limit: costLimit,
          limit_reached: limitReached,
          created_at: new Date(),
        });

        // Send final response
        if (limitReached) {
          send({ pagesCompleted, limitReached: true, costSpent: totalCostSpent, totalTokens });
        } else {
          send({ pagesCompleted, complete: true, costSpent: totalCostSpent, totalTokens });
        }
        controller.close();
      } catch (error) {
        console.error('Contribution processing error:', error);
        send({ error: error instanceof Error ? error.message : 'Processing failed' });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}
