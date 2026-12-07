import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { getTenantContextFromRequest } from '@/lib/tenant-context';
import { performOCR, performOCRWithBuffer, performTranslation, generateSummary, TokenUsage } from '@/lib/ai';
import { getOcrPrompt, getTranslationPrompt, getSummaryPrompt, type PromptLookupResult } from '@/lib/prompts';
import { withAuth } from '@/lib/auth-helpers';
import { assertLaneGuards } from '@/lib/lane-guards';
import { createRevision } from '@/lib/page-revisions';
import { isHumanEditedTranslation, hidesPageInMeta, recordRefusedTranslation, HIDDEN_META_REASON, neighbourGate } from '@/lib/translate-write';
import { guardTranslationText } from '@/lib/translation-write-guard';
import { strayScriptVerdict, STRAY_SCRIPT_REASON } from '@/lib/stray-script';
import { logGeminiCall } from '@/lib/gemini-logger';
import { getTriggerSource } from '@/lib/cron-auth';
import { DEFAULT_MODEL, PROMPT_VERSION, liftOcrTags } from '@/lib/types';
import { extractTranslationMetadata, propagateOcrWarnings } from '@/lib/translation-metadata';
import { geminiEngine, imageInput, translationInput, ocrProvenance, translationProvenance, notRecorded, NOT_RECORDED, codeVersion, host } from '@/lib/write-provenance';
import type { AICallRecord } from '@/lib/ai';
import sharp from 'sharp';
import { storagePut } from '@/lib/storage';
import { withMasterFence } from '@/lib/master-fence';

// Increase timeout for AI processing (max 60s for Pro, 10s for Hobby)
export const maxDuration = 60;

// Helper to record processing metrics
async function recordProcessingMetric(
  db: Awaited<ReturnType<typeof getDb>>,
  name: string,
  duration: number,
  metadata?: Record<string, unknown>
) {
  try {
    await db.collection('loading_metrics').insertOne({
      name,
      duration,
      timestamp: Date.now(),
      metadata,
      received_at: Date.now(),
    });
  } catch (e) {
    console.error('Failed to record metric:', e);
  }
}

export const POST = withAuth(async (request: NextRequest) => {
  try {
    const triggeredBy = getTriggerSource(request);
    const body = await request.json();
    const {
      pageId,
      action, // 'ocr' | 'translation' | 'summary' | 'all'
      imageUrl,
      language,
      targetLanguage = 'English',
      ocrText,
      translatedText,
      previousPageId,
      customPrompts,
      autoSave = true,
      model = DEFAULT_MODEL,
      promptInfo, // { ocr?: string, translation?: string, summary?: string } - prompt names
      overwriteHuman = false // Explicit bypass of the human-edit guard (#3749)
    } = body;

    const { id: tenantId } = getTenantContextFromRequest(request);
    if (!tenantId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    const db = await getDb();
    // Observe only (#5480): records a held book or an active pause in audit_log, never refuses.
    if (autoSave && pageId) await assertLaneGuards(db, { route: '/api/process', pageIds: [pageId] });

    // Get previous page context if provided
    let previousPage: { ocr?: string; translation?: string; summary?: string } | undefined;
    if (previousPageId) {
      const prevPageDoc = await db.collection('pages').findOne({ id: previousPageId, tenantId });
      if (prevPageDoc) {
        previousPage = {
          ocr: prevPageDoc.ocr?.data,
          translation: prevPageDoc.translation?.data,
          summary: prevPageDoc.summary?.data
        };
      }
    }

    const results: { ocr?: string; translation?: string; summary?: string } = {};

    // Set when the translation carries a script that is in neither the source nor the book's language (#5734).

    let strayRefused = false;
    const metadata: {
      ocr?: { inputTokens: number; outputTokens: number; costUsd: number; durationMs: number; imageUrl?: string; call?: AICallRecord };
      translation?: { inputTokens: number; outputTokens: number; costUsd: number; durationMs: number; call?: AICallRecord; sourceText?: string };
      summary?: { inputTokens: number; outputTokens: number; costUsd: number; durationMs: number };
    } = {};
    let totalUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 };

    // Look up prompts from DB (with versioning)
    // customPrompts override DB lookups for backwards compatibility
    const promptRefs: {
      ocr?: PromptLookupResult;
      translation?: PromptLookupResult;
      summary?: PromptLookupResult;
    } = {};

    if (action === 'ocr' || action === 'all') {
      promptRefs.ocr = await getOcrPrompt({
        name: promptInfo?.ocr,
        customText: customPrompts?.ocr,
      });
    }
    if (action === 'translation' || action === 'all') {
      promptRefs.translation = await getTranslationPrompt(language || 'Latin', targetLanguage, {
        name: promptInfo?.translation,
        customText: customPrompts?.translation,
      });
    }
    if (action === 'summary' || action === 'all') {
      promptRefs.summary = await getSummaryPrompt({
        name: promptInfo?.summary,
        customText: customPrompts?.summary,
      });
    }

    // Human-edit guard (#3749): a translation a person wrote or corrected by
    // hand (source: 'manual', or edited_by set) must not be silently replaced
    // by AI output. The generation still runs (the caller may want a preview),
    // but the save is refused unless overwriteHuman: true is passed.
    let translationProtected = false;
    if (pageId && autoSave && !overwriteHuman && (action === 'translation' || action === 'all')) {
      const existingPage = await db.collection('pages').findOne(
        { id: pageId, tenantId },
        { projection: { 'translation.source': 1, 'translation.edited_by': 1 } }
      );
      translationProtected = isHumanEditedTranslation(existingPage?.translation);
      if (translationProtected) {
        console.log(`[process] Page ${pageId}: translation is human-edited — will not overwrite (pass overwriteHuman: true to bypass)`);
      }
    }

    // Create revisions of existing content before overwriting
    if (pageId && autoSave) {
      if (action === 'ocr' || action === 'all') {
        await createRevision(pageId, 'ocr');
      }
      if ((action === 'translation' || action === 'all') && !translationProtected) {
        await createRevision(pageId, 'translation');
      }
    }

    // Process based on action (with timing)
    if (action === 'ocr' || action === 'all') {
      if (!imageUrl) {
        return NextResponse.json({ error: 'imageUrl required for OCR' }, { status: 400 });
      }

      // Use pre-generated cropped image if available
      // CRITICAL: For split pages (pages with crop data), we MUST use cropped image
      // to avoid OCRing the full 2-page spread
      let finalImageUrl = imageUrl;
      let ocrResult;
      const ocrStart = performance.now();

      if (pageId) {
        const currentPage = await db.collection('pages').findOne({ id: pageId, tenantId });

        if (currentPage?.cropped_photo) {
          // Use pre-generated cropped image (Vercel Blob URL)
          finalImageUrl = currentPage.cropped_photo;
          console.log(`[process] Page ${pageId}: Using cropped_photo`);
          ocrResult = await performOCR(
            finalImageUrl,
            promptRefs.ocr!.text,
            previousPage?.ocr,
            model
          );
        } else if (currentPage?.crop?.xStart !== undefined && currentPage?.crop?.xEnd !== undefined) {
          // SPLIT PAGE without cropped_photo - crop inline to avoid using full spread!
          console.log(`[process] Page ${pageId}: Split page without cropped_photo - cropping inline`);
          const originalUrl = currentPage.photo_original || currentPage.photo;

          const imageResponse = await fetch(originalUrl, withMasterFence(originalUrl)); // photo_original is often a master (#1664)
          if (!imageResponse.ok) {
            return NextResponse.json({ error: 'Failed to fetch image for cropping' }, { status: 500 });
          }

          const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
          const imgMetadata = await sharp(imageBuffer).metadata();
          const imgWidth = imgMetadata.width || 1000;
          const imgHeight = imgMetadata.height || 1000;

          const left = Math.round((currentPage.crop.xStart / 1000) * imgWidth);
          const cropWidth = Math.round(((currentPage.crop.xEnd - currentPage.crop.xStart) / 1000) * imgWidth);

          const croppedBuffer = await sharp(imageBuffer)
            .extract({
              left,
              top: 0,
              width: Math.min(cropWidth, imgWidth - left),
              height: imgHeight,
            })
            .resize(1200, null, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 80, progressive: true })
            .toBuffer();

          // Do OCR with buffer directly
          ocrResult = await performOCRWithBuffer(
            croppedBuffer,
            'image/jpeg',
            promptRefs.ocr!.text,
            previousPage?.ocr,
            model
          );

          // Upload cropped image in background for future use
          const filename = `cropped/${currentPage.book_id}/${pageId}.jpg`;
          storagePut(filename, croppedBuffer, {
            contentType: 'image/jpeg',
            allowOverwrite: true,
          }).then(blob => {
            db.collection('pages').updateOne(
              { id: pageId, tenantId },
              { $set: { cropped_photo: blob.url, updated_at: new Date() } }
            );
            console.log(`[process] Page ${pageId}: Saved cropped_photo for future use`);
          }).catch(err => {
            console.warn(`[process] Page ${pageId}: Failed to save cropped_photo:`, err);
          });

          finalImageUrl = `[cropped inline from ${originalUrl}]`;
        } else if (currentPage?.photo) {
          // Not a split page - safe to use full photo
          finalImageUrl = currentPage.photo;
          console.log(`[process] Page ${pageId}: Using full photo (not a split page)`);
          ocrResult = await performOCR(
            finalImageUrl,
            promptRefs.ocr!.text,
            previousPage?.ocr,
            model
          );
        } else {
          // Fallback to provided imageUrl
          console.log(`[process] Page ${pageId}: Using provided imageUrl`);
          ocrResult = await performOCR(
            finalImageUrl,
            promptRefs.ocr!.text,
            previousPage?.ocr,
            model
          );
        }
      } else {
        // No pageId - use provided imageUrl directly
        ocrResult = await performOCR(
          finalImageUrl,
          promptRefs.ocr!.text,
          previousPage?.ocr,
          model
        );
      }

      results.ocr = ocrResult.text;
      totalUsage.inputTokens += ocrResult.usage.inputTokens;
      totalUsage.outputTokens += ocrResult.usage.outputTokens;
      totalUsage.totalTokens += ocrResult.usage.totalTokens;
      totalUsage.costUsd += ocrResult.usage.costUsd;

      const ocrDuration = performance.now() - ocrStart;
      metadata.ocr = {
        inputTokens: ocrResult.usage.inputTokens,
        outputTokens: ocrResult.usage.outputTokens,
        costUsd: ocrResult.usage.costUsd,
        durationMs: Math.round(ocrDuration),
        imageUrl: finalImageUrl,
        call: ocrResult.call,
      };
      await recordProcessingMetric(db, 'ocr_processing', ocrDuration, {
        pageId,
        language: language || 'Latin',
        textLength: results.ocr?.length || 0,
        inputTokens: ocrResult.usage.inputTokens,
        outputTokens: ocrResult.usage.outputTokens,
        costUsd: ocrResult.usage.costUsd,
      });
    }

    if (action === 'translation' || action === 'all') {
      const textToTranslate = ocrText || results.ocr;
      if (!textToTranslate) {
        return NextResponse.json({ error: 'ocrText required for translation' }, { status: 400 });
      }
      // Fetch book metadata for translation context
      const pageDoc = await db.collection('pages').findOne({ id: pageId, tenantId }, { projection: { book_id: 1 } });
      let bookCtx: { title?: string; author?: string; year?: number | string } | undefined;
      if (pageDoc?.book_id) {
        const bookDoc = await db.collection('books').findOne(
          { tenantId, $or: [{ _id: pageDoc.book_id }, { id: pageDoc.book_id }] },
          { projection: { title: 1, display_title: 1, author: 1, year: 1, published: 1 } }
        );
        if (bookDoc) bookCtx = { title: bookDoc.display_title || bookDoc.title, author: bookDoc.author, year: bookDoc.year || bookDoc.published };
      }
      const translationStart = performance.now();
      const translationResult = await performTranslation(
        textToTranslate,
        language || 'Latin',
        targetLanguage,
        previousPage?.translation,
        promptRefs.translation?.text,
        model,
        bookCtx
      );
      // Propagate OCR quality warnings to translation so readers see them on both sides
      results.translation = propagateOcrWarnings(textToTranslate, translationResult.text);
      // #5734: the Korean 그-for-"that" is repaired; any other script in the English that is in
      // neither the source nor the book's language is refused below, like the hidden page.
      const stray = strayScriptVerdict(results.translation, { ocr: textToTranslate, language, targetLanguage });
      results.translation = guardTranslationText(stray.text); // #5902: term definitions → <note>
      strayRefused = stray.refuse;
      totalUsage.inputTokens += translationResult.usage.inputTokens;
      totalUsage.outputTokens += translationResult.usage.outputTokens;
      totalUsage.totalTokens += translationResult.usage.totalTokens;
      totalUsage.costUsd += translationResult.usage.costUsd;

      const translationDuration = performance.now() - translationStart;
      metadata.translation = {
        inputTokens: translationResult.usage.inputTokens,
        outputTokens: translationResult.usage.outputTokens,
        costUsd: translationResult.usage.costUsd,
        durationMs: Math.round(translationDuration),
        call: translationResult.call,
        sourceText: textToTranslate,
      };
      await recordProcessingMetric(db, 'translation_processing', translationDuration, {
        pageId,
        sourceLanguage: language || 'Latin',
        targetLanguage,
        inputLength: textToTranslate.length,
        outputLength: results.translation?.length || 0,
        inputTokens: translationResult.usage.inputTokens,
        outputTokens: translationResult.usage.outputTokens,
        costUsd: translationResult.usage.costUsd,
      });
    }

    if (action === 'summary' || action === 'all') {
      const textToSummarize = translatedText || results.translation;
      if (!textToSummarize) {
        return NextResponse.json({ error: 'translatedText required for summary' }, { status: 400 });
      }
      const summaryStart = performance.now();
      const summaryResult = await generateSummary(
        textToSummarize,
        previousPage?.summary,
        promptRefs.summary?.text,
        model
      );
      results.summary = summaryResult.text;
      totalUsage.inputTokens += summaryResult.usage.inputTokens;
      totalUsage.outputTokens += summaryResult.usage.outputTokens;
      totalUsage.totalTokens += summaryResult.usage.totalTokens;
      totalUsage.costUsd += summaryResult.usage.costUsd;

      const summaryDuration = performance.now() - summaryStart;
      metadata.summary = {
        inputTokens: summaryResult.usage.inputTokens,
        outputTokens: summaryResult.usage.outputTokens,
        costUsd: summaryResult.usage.costUsd,
        durationMs: Math.round(summaryDuration),
      };
      await recordProcessingMetric(db, 'summary_processing', summaryDuration, {
        pageId,
        inputLength: textToSummarize.length,
        outputLength: results.summary?.length || 0,
        inputTokens: summaryResult.usage.inputTokens,
        outputTokens: summaryResult.usage.outputTokens,
        costUsd: summaryResult.usage.costUsd,
      });
    }

    // The page's text inside its continuity <meta> is text no reader sees (#5376): the result
    // goes back to the caller, flagged, but is not saved as the page's translation.
    // #5026: and a page's English that is its neighbour's (judged only when it would be saved).
    const neighbourReason = results.translation && autoSave && pageId && !translationProtected
      ? (await neighbourGate(db, { id: pageId }, results.translation, { ocr: metadata.translation?.sourceText ?? null, model, dryRun: true })).reason ?? null
      : null;
    const refusedReason = !results.translation ? null
      : hidesPageInMeta(results.translation) ? HIDDEN_META_REASON
      : strayRefused ? STRAY_SCRIPT_REASON : neighbourReason;
    const translationRefused = !!refusedReason;
    if (refusedReason && autoSave && pageId && !translationProtected) {
      const refusedPage = await db.collection('pages').findOne({ id: pageId, tenantId }, { projection: { book_id: 1 } });
      if (refusedPage) await recordRefusedTranslation(db, { id: pageId, book_id: refusedPage.book_id }, results.translation!, refusedReason, { model });
    }

    // Auto-save to database if requested
    if (autoSave && pageId) {
      const updateData: Record<string, unknown> = { updated_at: new Date() };

      if (results.ocr && promptRefs.ocr) {
        const ocrPromptRef = promptRefs.ocr.reference;
        // What produced this text (#4613); the builder refuses a partial record.
        const ocrEngine = geminiEngine({
          call_site: 'src/app/api/process/route.ts', api: 'realtime', model,
          prompt: { id: ocrPromptRef.id, name: ocrPromptRef.name, version: ocrPromptRef.version, hash: ocrPromptRef.content_hash, text: metadata.ocr?.call?.promptText, sent_hash: metadata.ocr?.call ? undefined : NOT_RECORDED },
          generationConfig: metadata.ocr?.call?.generationConfig ?? notRecorded('performOCR returned no call record'),
          run: { code_version: codeVersion(), host: host() },
          input: metadata.ocr?.imageUrl ? imageInput({ url: metadata.ocr.imageUrl }) : notRecorded('image supplied as a buffer'),
          response: { modelVersion: metadata.ocr?.call?.modelVersion ?? undefined },
        });
        updateData['ocr'] = {
          data: results.ocr,
          ...ocrProvenance(results.ocr, ocrEngine),
          language: language || 'Latin',
          model,
          prompt: ocrPromptRef,
          prompt_version: String(ocrPromptRef.version) || PROMPT_VERSION,
          prompt_id: ocrPromptRef.id,
          prompt_name: ocrPromptRef.name,
          ...(ocrPromptRef.content_hash && { prompt_hash: ocrPromptRef.content_hash }),
          updated_at: new Date(),
          source: 'ai',
          input_tokens: metadata.ocr?.inputTokens,
          output_tokens: metadata.ocr?.outputTokens,
          cost_usd: metadata.ocr?.costUsd,
          processing_ms: metadata.ocr?.durationMs,
          image_url: metadata.ocr?.imageUrl,
        };
        Object.assign(updateData, liftOcrTags(results.ocr)); // page_type, columns, script_type — whichever parsed
      }

      if (results.translation && promptRefs.translation && !translationProtected && !translationRefused) {
        const translationPromptRef = promptRefs.translation.reference;
        const translationEngine = geminiEngine({
          call_site: 'src/app/api/process/route.ts', api: 'realtime', model,
          prompt: { id: translationPromptRef.id, name: translationPromptRef.name, version: translationPromptRef.version, hash: translationPromptRef.content_hash, text: metadata.translation?.call?.promptText, sent_hash: metadata.translation?.call ? undefined : NOT_RECORDED },
          generationConfig: metadata.translation?.call?.generationConfig ?? notRecorded('performTranslation returned no call record'),
          run: { code_version: codeVersion(), host: host() },
          input: translationInput({ ocrText: metadata.translation?.sourceText ?? '', context: {} }),
          response: { modelVersion: metadata.translation?.call?.modelVersion ?? undefined },
        });
        updateData['translation'] = {
          data: results.translation,
          ...translationProvenance(results.translation, translationEngine),
          language: targetLanguage,
          model,
          prompt: translationPromptRef,
          prompt_version: String(translationPromptRef.version) || PROMPT_VERSION,
          prompt_id: translationPromptRef.id,
          prompt_name: translationPromptRef.name,
          ...(translationPromptRef.content_hash && { prompt_hash: translationPromptRef.content_hash }),
          updated_at: new Date(),
          source: 'ai',  // Mark as AI-generated
          // Processing metadata
          input_tokens: metadata.translation?.inputTokens,
          output_tokens: metadata.translation?.outputTokens,
          cost_usd: metadata.translation?.costUsd,
          processing_ms: metadata.translation?.durationMs,
        };
        // Harvest <summary> and <keywords> tags
        const translationMeta = extractTranslationMetadata(results.translation);
        Object.assign(updateData, translationMeta);
      }

      if (results.summary && promptRefs.summary) {
        updateData['summary'] = {
          data: results.summary,
          model,
          prompt: promptRefs.summary.reference,
          updated_at: new Date(),
          source: 'ai',  // Mark as AI-generated
          // Processing metadata
          input_tokens: metadata.summary?.inputTokens,
          output_tokens: metadata.summary?.outputTokens,
          cost_usd: metadata.summary?.costUsd,
          processing_ms: metadata.summary?.durationMs,
        };
      }

      await db.collection('pages').updateOne(
        { id: pageId, tenantId },
        { $set: updateData }
      );

      // Update book counts if translation was processed
      if (results.translation && !translationProtected && !translationRefused) {
        const page = await db.collection('pages').findOne({ id: pageId, tenantId });
        if (page?.book_id) {
          const bookId = page.book_id;
          const now = new Date();
          // Fire and forget - count translations for this book
          db.collection('pages').countDocuments({
            tenantId,
            book_id: bookId,
            'translation.data': { $exists: true, $nin: [null, ''] }
          }).then(translatedCount => {
            db.collection('books').updateOne(
              { id: bookId, tenantId },
              { $set: { pages_translated: translatedCount, last_translation_at: now, updated_at: now } }
            );
          }).catch(() => {});
        }
      }
    }

    // Log AI usage to gemini_usage (single source of truth)
    if (totalUsage.costUsd > 0) {
      const page = pageId ? await db.collection('pages').findOne({ id: pageId, tenantId }) : null;
      const typeMap: Record<string, 'ocr' | 'translation' | 'summary'> = {
        ocr: 'ocr', translation: 'translation', summary: 'summary', all: 'ocr',
      };
      const loggedType = typeMap[action] || 'ocr';
      const promptRef =
        loggedType === 'ocr' ? promptRefs.ocr :
        loggedType === 'translation' ? promptRefs.translation :
        promptRefs.summary;
      const promptVersion = promptRef?.reference?.version
        ? String(promptRef.reference.version)
        : PROMPT_VERSION;
      logGeminiCall({
        type: loggedType,
        mode: 'realtime',
        model,
        book_id: page?.book_id,
        page_ids: pageId ? [pageId] : undefined,
        input_tokens: totalUsage.inputTokens,
        output_tokens: totalUsage.outputTokens,
        status: 'success',
        prompt_version: promptVersion,
        endpoint: '/api/process',
        triggered_by: triggeredBy,
      });
    }

    return NextResponse.json({
      ...results,
      usage: totalUsage,
      ...(translationProtected && { translationProtected: true }),
      ...(translationRefused && { translationRefused: refusedReason }),
    });
  } catch (error) {
    console.error('Error processing:', error);
    const errorMessage = error instanceof Error ? error.message : 'Processing failed';
    const errorStack = error instanceof Error ? error.stack : undefined;
    console.error('Error details:', { message: errorMessage, stack: errorStack });
    return NextResponse.json(
      { error: errorMessage, details: errorStack },
      { status: 500 }
    );
  }
}, { minRole: 'editor' });
