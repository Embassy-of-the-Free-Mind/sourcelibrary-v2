'use client';

/**
 * A citation to read and copy: the styles as tabs, the chosen one set as a book
 * would print it, one Copy button. The Cite menu and the reader's Cite panel both
 * show this, so the two cannot offer different forms.
 *
 * PRIOR ART: src/components/ui/CiteButton.tsx — held the list of forms and a row of
 * copy buttons; the reader panel (Reader2C.tsx) repeated that row.
 */
import { useId, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { Citation } from '@/lib/citation';
import { CHROME_STRINGS, useLocale } from '@/lib/i18n';

/**
 * The forms on offer, in menu order. `id` is the `format` of the `cite` event:
 * `apa` and `bibtex` keep the ids they have always had.
 */
export const CITE_FORMATS: Array<{ id: string; label: string; text: (c: Citation) => string }> = [
  { id: 'chicago-note', label: 'Chicago note', text: c => c.footnote },
  { id: 'chicago-bibliography', label: 'Chicago bibliography', text: c => c.bibliography },
  { id: 'mla', label: 'MLA', text: c => c.mla },
  { id: 'apa', label: 'APA', text: c => c.apa },
  { id: 'bibtex', label: 'BibTeX', text: c => c.bibtex },
];

/** The text with the book's title in italics. The copied text is the same, plain. */
export function CitationText({ text, title }: { text: string; title: string }) {
  const at = title ? text.indexOf(title) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<i>{title}</i>{text.slice(at + title.length)}</>;
}

/**
 * The files a reference manager imports (#2252): Zotero, EndNote and Mendeley take both.
 * Made in the browser from the strings the panel already holds, so no request is sent.
 */
export const CITE_FILES = [
  { id: 'bibtex-file', label: 'BibTeX', ext: 'bib', type: 'application/x-bibtex', text: (c: Citation) => c.bibtex },
  { id: 'ris-file', label: 'RIS', ext: 'ris', type: 'application/x-research-info-systems', text: (c: Citation) => c.ris },
] as const;

function saveFile(name: string, text: string, type: string) {
  const href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = Object.assign(document.createElement('a'), { href, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

// `data-in-menu` keeps the book page's phone bar from sizing these as its own icon buttons.
interface CitationFormsProps {
  citation: Citation;
  /** The form just copied (a CITE_FORMATS id), or null. */
  copied: string | null;
  onCopy: (format: string, text: string) => void;
  /** A file was saved (a CITE_FILES id), for the `cite` event. */
  onDownload?: (format: string) => void;
}

export default function CitationForms({ citation, copied, onCopy, onDownload }: CitationFormsProps) {
  const chrome = CHROME_STRINGS[useLocale()];
  const [chosen, setChosen] = useState(CITE_FORMATS[0].id);
  const panelId = useId();
  const format = CITE_FORMATS.find(f => f.id === chosen) ?? CITE_FORMATS[0];
  const text = format.text(citation);
  const done = copied === format.id;

  return (
    <div className="text-left">
      <div role="tablist" aria-label={chrome.cite} className="flex flex-wrap gap-x-4 border-b border-[var(--border-light)] font-sans text-[13px]">
        {CITE_FORMATS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            data-in-menu
            aria-selected={id === format.id}
            aria-controls={panelId}
            onClick={() => setChosen(id)}
            className={`-mb-px min-h-[36px] whitespace-nowrap border-b-2 transition-colors ${
              id === format.id ? 'border-accent-rust font-medium text-[var(--text-primary)]' : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div id={panelId} role="tabpanel" className="max-h-[40vh] overflow-y-auto py-3 text-[var(--text-primary)]">
        {format.id === 'bibtex'
          ? <pre className="whitespace-pre-wrap font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere]">{text}</pre>
          : <p className="font-body text-[16px] leading-relaxed [overflow-wrap:break-word]"><CitationText text={text} title={citation.title} /></p>}
      </div>
      <button
        type="button"
        data-in-menu
        onClick={() => onCopy(format.id, text)}
        className="inline-flex min-h-[40px] items-center gap-2 rounded bg-stone-900 px-4 font-sans text-[13.5px] font-medium text-white transition-colors hover:bg-stone-700"
      >
        {done ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        <span aria-live="polite">{done ? chrome.copied : chrome.copyCitation}</span>
      </button>
      <div className="mt-2 flex flex-wrap gap-x-4 font-sans text-[13px]">
        {CITE_FILES.map(f => (
          <button
            key={f.id}
            type="button"
            data-in-menu
            onClick={() => { saveFile(`${citation.key || 'citation'}.${f.ext}`, f.text(citation), f.type); onDownload?.(f.id); }}
            className="inline-flex min-h-[36px] items-center gap-1.5 text-[var(--text-muted)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline"
          >
            <Download className="h-3.5 w-3.5" />
            {chrome.download} {f.label}
          </button>
        ))}
      </div>
    </div>
  );
}
