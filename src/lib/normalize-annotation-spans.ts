/**
 * Normalize AI annotation spans (<note>/<margin>/<gloss>/<insert>/<unclear>/
 * <image-desc>) into balanced, non-nested, single-paragraph pairs (#2709) before
 * any lazy `<note>[\s\S]*?<\/note>` pairing runs.
 *
 * The pass itself lives in scripts/lib/normalize-annotation-spans.mjs — ONE copy,
 * shared with the scripts-side snippet cleaner (#594). Change it there; this file
 * only gives it its `@/lib` name. The three shapes it repairs are described there.
 */
export { normalizeAnnotationSpans } from '../../scripts/lib/normalize-annotation-spans.mjs';
