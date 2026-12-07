'use client';

import { useState } from 'react';
import { tagLink } from '@/lib/email-utm';

/**
 * Builds a tagged link for one post (#1225), so its visits and sign-ups show up under
 * "Campaign tags" on this page. Nothing is sent anywhere: the link is built in the browser.
 */
const SOURCES = ['instagram', 'threads', 'facebook', 'linkedin', 'youtube', 'x', 'substack', 'tiktok', 'reddit', 'pinterest', 'bluesky', 'newsletter'];
const MEDIUMS = ['social', 'bio', 'story', 'reel', 'post', 'comment', 'dm', 'email'];

const field = 'w-full rounded border px-2 py-2 text-base bg-transparent';
const fieldStyle = { borderColor: 'var(--border-color, #30363d)', color: 'var(--text-primary)' } as const;
const muted = { color: 'var(--text-muted)' } as const;

export default function LinkBuilder() {
  const [page, setPage] = useState('https://sourcelibrary.org/');
  const [source, setSource] = useState('instagram');
  const [medium, setMedium] = useState('social');
  const [campaign, setCampaign] = useState('');
  const [copied, setCopied] = useState(false);
  const result = campaign.trim() ? tagLink(page, { source, medium, campaign }) : null;

  return (
    <div className="space-y-3">
      <label className="block text-sm">
        <span style={muted}>Page on the site</span>
        <input className={field} style={fieldStyle} value={page} onChange={(e) => { setPage(e.target.value); setCopied(false); }} inputMode="url" />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-sm">
          <span style={muted}>Where it is posted</span>
          <select className={field} style={fieldStyle} value={source} onChange={(e) => { setSource(e.target.value); setCopied(false); }}>
            {SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="block text-sm">
          <span style={muted}>Kind of link</span>
          <select className={field} style={fieldStyle} value={medium} onChange={(e) => { setMedium(e.target.value); setCopied(false); }}>
            {MEDIUMS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      </div>
      <label className="block text-sm">
        <span style={muted}>Campaign: a short name for the post or series, e.g. agrippa-week-2</span>
        <input className={field} style={fieldStyle} value={campaign} onChange={(e) => { setCampaign(e.target.value); setCopied(false); }} placeholder="agrippa-week-2" />
      </label>
      {result && !result.ok && <p className="text-sm" style={{ color: 'var(--accent-rust)' }}>{result.error}</p>}
      {result && result.ok && (
        <div className="rounded border p-2 text-sm break-all" style={fieldStyle}>
          {result.url}
          <button
            type="button"
            className="block mt-2 rounded border px-3 py-1"
            style={fieldStyle}
            onClick={() => { navigator.clipboard?.writeText(result.url).then(() => setCopied(true)).catch(() => setCopied(false)); }}
          >
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
      )}
    </div>
  );
}
