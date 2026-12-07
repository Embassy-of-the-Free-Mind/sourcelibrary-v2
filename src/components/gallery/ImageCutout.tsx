'use client';

/**
 * ImageCutout: lift the ink off the paper of a printed illustration and save
 * it as a transparent PNG.
 *
 * Who it is for: a designer who found a woodcut or engraving in the gallery and
 * wants to put it on a poster, a shirt or a slide without the yellowed page
 * behind it. Old prints are black ink on paper, so no segmentation model is
 * needed — the cut is a brightness threshold, done entirely in the browser:
 *
 *   1. Even out the paper. A page photographed under uneven light is darker at
 *      one edge; we estimate the paper tone with a heavily blurred copy of the
 *      image and divide it out, so one threshold works across the whole page.
 *   2. Pick the threshold automatically (Otsu's method: the brightness that
 *      best separates the two tones in the histogram). The reader can move it.
 *   3. Ink becomes opaque, paper transparent, with a soft ramp at the edge so
 *      lines are not jagged. The ink keeps its own colour or is recoloured.
 *
 * Nothing is uploaded; the image is processed on a canvas and saved locally.
 * It works on what has ink on paper (prints, woodcuts, engravings, diagrams).
 * A painting or a photograph has no paper to remove, and the preview shows that
 * honestly rather than pretending.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Scissors, X } from 'lucide-react';

type InkColour = 'original' | 'black' | 'white' | 'custom';

interface ImageCutoutProps {
  /** Image to cut out. Fetched through `fetchBlob`, so cross-origin is handled by the caller. */
  imageUrl: string;
  /** Returns the image bytes; the gallery page passes its CORS-aware fetcher. */
  fetchBlob: (url: string) => Promise<Blob>;
  /** Saves the finished PNG under a real filename. */
  saveBlob: (blob: Blob) => void;
  /** When false, the button still renders but calls `onBlocked` instead (purchase flow). */
  allowed: boolean;
  onBlocked?: () => void;
}

/** Longest side of the working canvas. Big enough to print, small enough to stay interactive. */
const MAX_SIDE = 2400;
/** Width of the soft edge around the threshold, in brightness units (0–255). */
const EDGE = 18;

export function otsuThreshold(histogram: Uint32Array, total: number): number {
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * histogram[i];
  let sumBack = 0;
  let weightBack = 0;
  let best = 0;
  let bestVariance = -1;
  for (let t = 0; t < 256; t++) {
    weightBack += histogram[t];
    if (weightBack === 0) continue;
    const weightFore = total - weightBack;
    if (weightFore === 0) break;
    sumBack += t * histogram[t];
    const meanBack = sumBack / weightBack;
    const meanFore = (sumAll - sumBack) / weightFore;
    const variance = weightBack * weightFore * (meanBack - meanFore) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      best = t;
    }
  }
  return best;
}

/**
 * Brightness of each pixel divided by the local paper tone, scaled to 0–255.
 * Paper comes out near 255 everywhere, so one threshold fits the whole page.
 */
function flattenedLuminance(source: HTMLCanvasElement): Uint8ClampedArray {
  const { width, height } = source;
  const pixels = source.getContext('2d')!.getImageData(0, 0, width, height).data;

  // Paper estimate: shrink hard (averaging away fine lines), then scale back up smoothly.
  const small = document.createElement('canvas');
  small.width = Math.max(8, Math.round(width / 48));
  small.height = Math.max(8, Math.round(height / 48));
  const smallCtx = small.getContext('2d')!;
  smallCtx.imageSmoothingQuality = 'high';
  smallCtx.drawImage(source, 0, 0, small.width, small.height);
  const back = document.createElement('canvas');
  back.width = width;
  back.height = height;
  const backCtx = back.getContext('2d')!;
  backCtx.imageSmoothingQuality = 'high';
  backCtx.filter = 'blur(12px)';
  backCtx.drawImage(small, 0, 0, width, height);
  const paper = backCtx.getImageData(0, 0, width, height).data;

  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; p < out.length; i += 4, p++) {
    const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
    const paperLum = 0.299 * paper[i] + 0.587 * paper[i + 1] + 0.114 * paper[i + 2];
    out[p] = Math.min(255, (lum / Math.max(paperLum, 1)) * 235);
  }
  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export default function ImageCutout({ imageUrl, fetchBlob, saveBlob, allowed, onBlocked }: ImageCutoutProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(128);
  const [ink, setInk] = useState<InkColour>('original');
  const [customColour, setCustomColour] = useState('#c8102e');
  const [saving, setSaving] = useState(false);

  const sourceRef = useRef<HTMLCanvasElement | null>(null);
  const lumRef = useRef<Uint8ClampedArray | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);

  // Load and analyse the image once per open.
  useEffect(() => {
    if (!open || sourceRef.current) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const blob = await fetchBlob(imageUrl);
        const bitmap = await createImageBitmap(blob);
        const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        const lum = flattenedLuminance(canvas);
        const histogram = new Uint32Array(256);
        for (let i = 0; i < lum.length; i++) histogram[lum[i]]++;
        if (cancelled) return;
        sourceRef.current = canvas;
        lumRef.current = lum;
        setThreshold(otsuThreshold(histogram, lum.length));
      } catch {
        if (!cancelled) setError('Could not load this image for cutting out.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, imageUrl, fetchBlob]);

  const render = useCallback((): HTMLCanvasElement | null => {
    const source = sourceRef.current;
    const lum = lumRef.current;
    const target = previewRef.current;
    if (!source || !lum || !target) return null;
    const { width, height } = source;
    target.width = width;
    target.height = height;
    const src = source.getContext('2d')!.getImageData(0, 0, width, height);
    const out = target.getContext('2d')!.createImageData(width, height);
    const fixed: [number, number, number] | null =
      ink === 'black' ? [17, 17, 17] : ink === 'white' ? [250, 248, 242] : ink === 'custom' ? hexToRgb(customColour) : null;
    for (let i = 0, p = 0; p < lum.length; i += 4, p++) {
      // 1 at clear ink, 0 at clear paper, a ramp between.
      const a = Math.min(1, Math.max(0, (threshold + EDGE / 2 - lum[p]) / EDGE));
      if (a === 0) continue; // createImageData starts fully transparent
      if (fixed) {
        out.data[i] = fixed[0]; out.data[i + 1] = fixed[1]; out.data[i + 2] = fixed[2];
      } else {
        out.data[i] = src.data[i]; out.data[i + 1] = src.data[i + 1]; out.data[i + 2] = src.data[i + 2];
      }
      out.data[i + 3] = Math.round(a * 255);
    }
    target.getContext('2d')!.putImageData(out, 0, 0);
    return target;
  }, [threshold, ink, customColour]);

  useEffect(() => {
    if (open && !loading) render();
  }, [open, loading, render]);

  const download = async () => {
    const canvas = render();
    if (!canvas) return;
    setSaving(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob) saveBlob(blob);
      else setError('Could not create the PNG.');
    } finally {
      setSaving(false);
    }
  };

  const buttonClass = 'flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm transition-colors bg-stone-800 hover:bg-stone-700 text-white';

  if (!open) {
    return (
      <button
        onClick={() => (allowed ? setOpen(true) : onBlocked?.())}
        className={buttonClass}
        title="Remove the paper and keep the ink, as a transparent PNG"
      >
        <Scissors className="w-4 h-4" />
        Cut out
      </button>
    );
  }

  const choice = (value: InkColour, label: string) => (
    <button
      key={value}
      onClick={() => setInk(value)}
      className={`px-3 py-1.5 rounded text-xs transition-colors ${ink === value ? 'bg-amber-900/60 text-amber-100' : 'bg-stone-700 hover:bg-stone-600 text-stone-300'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="w-full mt-3 bg-stone-900 rounded-lg p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium text-stone-300">Cut out: ink without the paper</h4>
        <button onClick={() => setOpen(false)} className="text-stone-500 hover:text-stone-300" aria-label="Close cutout">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div
        className="rounded overflow-hidden flex items-center justify-center min-h-[200px]"
        style={{
          backgroundColor: '#fff',
          backgroundImage:
            'linear-gradient(45deg,#ddd 25%,transparent 25%),linear-gradient(-45deg,#ddd 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ddd 75%),linear-gradient(-45deg,transparent 75%,#ddd 75%)',
          backgroundSize: '16px 16px',
          backgroundPosition: '0 0,0 8px,8px -8px,-8px 0',
        }}
      >
        {loading && <Loader2 className="w-6 h-6 animate-spin text-stone-500" />}
        {error && <p className="text-sm text-stone-700 p-4">{error}</p>}
        <canvas ref={previewRef} className={`max-w-full max-h-[60vh] ${loading || error ? 'hidden' : ''}`} />
      </div>

      {!loading && !error && (
        <>
          <label className="block">
            <span className="flex justify-between text-xs text-stone-400 mb-1">
              <span>Keep less ink</span>
              <span>Keep more ink</span>
            </span>
            <input
              type="range"
              min={20}
              max={250}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-full accent-accent-gold"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-stone-400 mr-1">Ink colour</span>
            {choice('original', 'Original')}
            {choice('black', 'Black')}
            {choice('white', 'White')}
            {choice('custom', 'Colour')}
            {ink === 'custom' && (
              <input
                type="color"
                value={customColour}
                onChange={(e) => setCustomColour(e.target.value)}
                className="w-8 h-8 rounded bg-transparent cursor-pointer"
                aria-label="Ink colour"
              />
            )}
          </div>
          <p className="text-xs text-stone-500">
            Works best on prints, woodcuts and engravings. Paintings and photographs have no paper to remove.
          </p>
          <button onClick={download} disabled={saving} className={`${buttonClass} disabled:opacity-50`}>
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Download PNG
          </button>
        </>
      )}
    </div>
  );
}
