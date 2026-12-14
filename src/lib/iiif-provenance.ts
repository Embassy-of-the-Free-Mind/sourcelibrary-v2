/**
 * Provenance for AI-generated IIIF annotation bodies.
 *
 * When we expose our transcriptions and translations as IIIF `supplementing`
 * annotations, a viewer (Mirador, Universal Viewer, Clover) overlays them on the
 * original page image. Attaching a `generator` agent, with the model name when
 * known, keeps how each body was made citable. The OCR label still says the
 * transcription is machine-made and unverified; the translation label is plain
 * "Translation by Source Library" (Derek 2026-12-09, #2070).
 *
 * `generator` is the W3C Web Annotation field for the software that produced
 * the annotation body (https://www.w3.org/TR/annotation-model/#agents).
 */

type AnnotationKind = 'ocr' | 'translation';

/**
 * Build a `generator` Software agent for an AI-produced annotation body.
 * Pass the concrete model name (e.g. `pages.ocr.model`) when known so the
 * provenance is specific rather than generic.
 */
export function aiGenerator(kind: AnnotationKind, model?: string) {
  const what =
    kind === 'ocr'
      ? 'AI OCR transcription: machine-generated, not human-verified'
      // Our translation is called a translation, with no machine/AI label (Derek 2026-12-09, #2070);
      // the model name stays below as provenance data.
      : 'Translation by Source Library';
  const label = model ? `${what} (${model})` : what;

  return {
    id: 'https://sourcelibrary.org/about/processing',
    type: 'Software',
    label: { en: [label] },
  };
}
