/**
 * /platform/admin/ocr-evidence: retired (v3#1354). This page rendered src/data/ocr-benchmark-evidence.json, the
 * benchmark's character error against reference transcriptions, as its own grid of cells and grades. That is a dataset
 * of its own, not the verdict rows the router decides on (lane_judge_verdicts, through scripts/eval/route-evidence.mjs),
 * so it could not be regenerated from the router's evidence without a rewrite in another measure, and two grids of
 * cells with different grades could disagree about the same kind of page. One evidence grid remains: /admin/router.
 *
 * The URL stays as a pointer because EXPERIMENTS.md, old issues and stored quality reports link to it (and to its
 * #image-arms and ?by= views). The JSON is still written by scripts/eval/benchmark-dashboard-data.mjs and still read by
 * /quality/record, /research/quality and the quality-dashboard and quality-dataset scripts; nothing here changes it.
 * The read-surface pages under this path (#6740) are unchanged.
 */
import Link from 'next/link';

const LINK = { color: '#58a6ff' } as const;
const REPO = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/blob/main/';

export default function OcrEvidenceRetiredPage() {
  return (
    <div style={{ padding: '24px 28px 64px', maxWidth: 820, margin: '0 auto', color: '#e6edf3', fontSize: 14, lineHeight: 1.6 }}>
      <h1 style={{ fontSize: 22, fontWeight: 600, margin: '0 0 10px' }}>OCR evidence has moved to the router</h1>
      <p style={{ margin: '0 0 14px' }}>
        This page showed the OCR benchmark (character error against reference transcriptions) as its own grid of cells and
        grades. The router decides on a different record, judged verdicts on pages, so the two grids could disagree about
        the same kind of page. Since 2026-11-29 there is one grid, the router&rsquo;s: per cell, the route production runs,
        the route the evidence chose, and that evidence in defects per 1,000 words.
      </p>
      <ul style={{ margin: '0 0 18px', paddingLeft: 20 }}>
        <li><Link href="/admin/router" style={LINK}>Router</Link>: which route each kind of page gets, and the evidence behind it.</li>
        <li><Link href="/quality/record#experiments" style={LINK}>Experiments</Link>: every test and what it concluded, the benchmark runs included.</li>
        <li><Link href="/platform/admin/ocr-evidence/read-surface" style={LINK}>Read settings surface</Link> (#6740), unchanged.</li>
        <li>
          The benchmark numbers: <a href={`${REPO}src/data/ocr-benchmark-evidence.json`} style={LINK}>src/data/ocr-benchmark-evidence.json</a>,
          written by <a href={`${REPO}scripts/eval/benchmark-dashboard-data.mjs`} style={LINK}>benchmark-dashboard-data.mjs</a>. The
          image-preprocessing arms (#5250) are its <code>image_arms</code> block.
        </li>
      </ul>
      <p style={{ color: '#8b949e', fontSize: 12.5, margin: 0 }}>Why, and what was considered: v3#1354.</p>
    </div>
  );
}
