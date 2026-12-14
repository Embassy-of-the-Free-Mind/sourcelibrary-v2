'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';

interface KeyRequest {
  _id: string;
  name: string;
  email: string;
  organization: string | null;
  use_case: string;
  requested_tier: string;
  status: string;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  approved_tier?: string;
  api_key_prefix?: string;
  notes: string | null;
}

interface ApiKey {
  _id: string;
  key_prefix: string;
  user_id: string;
  name: string;
  tier: string;
  status: string;
  created_at: string;
  last_used_at: string | null;
  expires_at?: string | null;
  purpose?: string;
  rate_limit?: { pages_per_day?: number };
}

/** "2,000/day" for a key's own cap, or what its tier gives when it has none. */
function capLabel(k: ApiKey): string {
  const own = k.rate_limit?.pages_per_day || 0;
  if (k.tier === 'explorer' || !k.tier) return `${Math.max(own, 2000).toLocaleString('en-US')}/day`;
  return own > 0 ? `${own.toLocaleString('en-US')}/day` : 'no cap';
}

const TIERS = ['explorer', 'language', 'domain', 'full', 'enterprise'] as const;

export default function ApiKeysAdminPage() {
  const [requests, setRequests] = useState<KeyRequest[]>([]);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [tab, setTab] = useState<'pending' | 'reviewed' | 'keys'>('pending');
  const [loading, setLoading] = useState(true);
  const [actionResult, setActionResult] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Generate key form
  const [showGenerate, setShowGenerate] = useState(false);
  const [genName, setGenName] = useState('');
  const [genEmail, setGenEmail] = useState('');
  const [genTier, setGenTier] = useState<string>('explorer');
  const [genPagesPerDay, setGenPagesPerDay] = useState('');
  const [genExpiryDays, setGenExpiryDays] = useState('90');
  const [genPurpose, setGenPurpose] = useState('');
  const [genContact, setGenContact] = useState('');
  const [generating, setGenerating] = useState(false);

  // Inline rename
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === 'keys') {
        const res = await fetch('/api/admin/api-keys');
        const data = await res.json();
        setKeys(data.keys || []);
      } else {
        const status = tab === 'pending' ? 'pending' : 'approved';
        const res = await fetch(`/api/admin/api-key-requests?status=${status}`);
        const data = await res.json();
        setRequests(data.requests || []);
        if (tab === 'reviewed') {
          const res2 = await fetch('/api/admin/api-key-requests?status=denied');
          const data2 = await res2.json();
          setRequests(prev => [...prev, ...(data2.requests || [])].sort(
            (a, b) => new Date(b.reviewed_at || b.created_at).getTime() - new Date(a.reviewed_at || a.created_at).getTime()
          ));
        }
      }
    } catch {
      setActionResult({ type: 'error', message: 'Failed to fetch data' });
    }
    setLoading(false);
  }, [tab]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  async function handleAction(requestId: string, action: 'approve' | 'deny') {
    setActionResult(null);
    try {
      const res = await fetch('/api/admin/api-key-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_id: requestId, action }),
      });
      const data = await res.json();

      if (!res.ok) {
        setActionResult({ type: 'error', message: data.error });
        return;
      }

      if (action === 'approve' && data.key) {
        setActionResult({
          type: 'success',
          message: `${data.tier === 'explorer' ? 'Free' : data.tier} key minted for ${data.email}: ${data.key}`,
        });
      } else {
        setActionResult({ type: 'success', message: `Request ${action}d.` });
      }

      fetchData();
    } catch {
      setActionResult({ type: 'error', message: 'Network error' });
    }
  }

  async function handleRevoke(keyId: string) {
    if (!confirm('Revoke this key?')) return;
    try {
      const res = await fetch('/api/admin/api-keys', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key_id: keyId }),
      });
      if (res.ok) {
        setActionResult({ type: 'success', message: 'Key revoked.' });
        fetchData();
      }
    } catch {
      setActionResult({ type: 'error', message: 'Failed to revoke' });
    }
  }

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!genName || !genEmail) return;
    setGenerating(true);
    setActionResult(null);
    try {
      const res = await fetch('/api/admin/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: genName,
          user_id: genEmail,
          tier: genTier,
          ...(genPagesPerDay.trim() ? { pages_per_day: Number(genPagesPerDay) } : {}),
          expires_in_days: Number(genExpiryDays || 0),
          ...(genPurpose.trim() ? { purpose: genPurpose.trim() } : {}),
          ...(genContact.trim() ? { contact: genContact.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionResult({ type: 'error', message: data.error });
      } else {
        setActionResult({
          type: 'success',
          message: `Key created for ${genEmail}: ${data.key}`,
        });
        setGenName('');
        setGenEmail('');
        setGenTier('explorer');
        setGenPagesPerDay('');
        setGenExpiryDays('90');
        setGenPurpose('');
        setGenContact('');
        setShowGenerate(false);
        fetchData();
      }
    } catch {
      setActionResult({ type: 'error', message: 'Network error' });
    }
    setGenerating(false);
  }

  async function handleRename(keyId: string) {
    if (!editName.trim()) return;
    try {
      const res = await fetch('/api/admin/api-keys', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key_id: keyId, name: editName.trim() }),
      });
      if (res.ok) {
        setEditingId(null);
        fetchData();
      } else {
        const data = await res.json();
        setActionResult({ type: 'error', message: data.error || 'Failed to rename' });
      }
    } catch {
      setActionResult({ type: 'error', message: 'Network error' });
    }
  }

  return (
    <div className="max-w-5xl mx-auto px-4 py-8">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold text-stone-900">API Keys</h1>
        <div className="flex gap-2">
          {tab === 'keys' && (
            <button
              onClick={() => setShowGenerate(!showGenerate)}
              className="px-3 py-1.5 bg-stone-800 text-white text-sm rounded-lg hover:bg-stone-900 transition-colors"
            >
              {showGenerate ? 'Cancel' : 'Generate Key'}
            </button>
          )}
          <Link
            href="/admin/api-keys/usage"
            className="px-3 py-1.5 bg-stone-100 text-stone-600 text-sm rounded-lg hover:bg-stone-200 transition-colors"
          >
            Usage Dashboard
          </Link>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 mb-6 border-b border-stone-200">
        {(['pending', 'reviewed', 'keys'] as const).map(t => (
          <button
            key={t}
            onClick={() => { setTab(t); setShowGenerate(false); }}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              tab === t
                ? 'border-stone-800 text-stone-900'
                : 'border-transparent text-stone-500 hover:text-stone-700'
            }`}
          >
            {t === 'pending' ? 'Pending Requests' : t === 'reviewed' ? 'Reviewed' : 'Active Keys'}
          </button>
        ))}
      </div>

      {/* Generate key form */}
      {showGenerate && (
        <form onSubmit={handleGenerate} className="mb-6 bg-white rounded-xl border border-stone-200 p-5">
          <h2 className="text-sm font-medium text-stone-900 mb-4">Generate New API Key</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
            <input
              type="text"
              placeholder="Name"
              value={genName}
              onChange={e => setGenName(e.target.value)}
              required
              className="px-3 py-2 text-sm rounded-lg border border-stone-200 outline-none focus:border-stone-400"
            />
            <input
              type="email"
              placeholder="Email"
              value={genEmail}
              onChange={e => setGenEmail(e.target.value)}
              required
              className="px-3 py-2 text-sm rounded-lg border border-stone-200 outline-none focus:border-stone-400"
            />
            <select
              value={genTier}
              onChange={e => setGenTier(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-stone-200 outline-none focus:border-stone-400 bg-white"
            >
              {TIERS.map(t => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <input
              type="number"
              min={0}
              placeholder="Pages per day (blank = tier default)"
              value={genPagesPerDay}
              onChange={e => setGenPagesPerDay(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-stone-200 outline-none focus:border-stone-400"
            />
            <input
              type="number"
              min={0}
              placeholder="Expires in days (0 = never)"
              value={genExpiryDays}
              onChange={e => setGenExpiryDays(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-stone-200 outline-none focus:border-stone-400"
            />
            <input
              type="text"
              placeholder="What is it for?"
              value={genPurpose}
              onChange={e => setGenPurpose(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-stone-200 outline-none focus:border-stone-400"
            />
            <input
              type="text"
              placeholder="Who to write to (needed for a paid tier)"
              value={genContact}
              onChange={e => setGenContact(e.target.value)}
              className="px-3 py-2 text-sm rounded-lg border border-stone-200 outline-none focus:border-stone-400"
            />
          </div>
          <button
            type="submit"
            disabled={generating || !genName || !genEmail}
            className="px-4 py-2 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700 transition-colors disabled:opacity-50"
          >
            {generating ? 'Generating...' : 'Generate & Show Key'}
          </button>
        </form>
      )}

      {/* Action result banner */}
      {actionResult && (
        <div
          className={`mb-4 p-3 rounded-lg text-sm ${
            actionResult.type === 'success'
              ? 'bg-green-50 border border-green-200 text-green-800'
              : 'bg-red-50 border border-red-200 text-red-800'
          }`}
        >
          {actionResult.type === 'success' && actionResult.message.includes('sl_data_') ? (
            <div>
              <p className="font-medium mb-1">Key created. Copy it now; it will not be shown again:</p>
              <code className="block bg-green-100 p-2 rounded text-xs break-all select-all">
                {actionResult.message.split(': ').slice(1).join(': ')}
              </code>
            </div>
          ) : (
            actionResult.message
          )}
        </div>
      )}

      {loading ? (
        <p className="text-stone-500">Loading...</p>
      ) : tab === 'keys' ? (
        /* Active keys table */
        <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 border-b border-stone-200">
              <tr>
                <th className="text-left px-4 py-3 font-medium text-stone-600">Name</th>
                <th className="text-left px-4 py-3 font-medium text-stone-600">User</th>
                <th className="text-left px-4 py-3 font-medium text-stone-600">Prefix</th>
                <th className="text-left px-4 py-3 font-medium text-stone-600">Tier</th>
                <th className="text-left px-4 py-3 font-medium text-stone-600">Status</th>
                <th className="text-left px-4 py-3 font-medium text-stone-600">Cap</th>
                <th className="text-left px-4 py-3 font-medium text-stone-600">Expires</th>
                <th className="text-left px-4 py-3 font-medium text-stone-600">Last Used</th>
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {keys.length === 0 ? (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-stone-400">No keys yet</td></tr>
              ) : keys.map(k => (
                <tr key={k._id}>
                  <td className="px-4 py-3 text-stone-900">
                    {editingId === k._id ? (
                      <form
                        onSubmit={e => { e.preventDefault(); handleRename(k._id); }}
                        className="flex items-center gap-1"
                      >
                        <input
                          type="text"
                          value={editName}
                          onChange={e => setEditName(e.target.value)}
                          className="px-2 py-1 text-sm rounded border border-stone-300 outline-none focus:border-stone-500 w-40"
                          autoFocus
                          onKeyDown={e => { if (e.key === 'Escape') setEditingId(null); }}
                        />
                        <button type="submit" className="text-xs text-green-600 hover:text-green-800 px-1">Save</button>
                        <button type="button" onClick={() => setEditingId(null)} className="text-xs text-stone-400 hover:text-stone-600 px-1">Cancel</button>
                      </form>
                    ) : (
                      <span
                        className="cursor-pointer hover:underline"
                        title="Click to rename"
                        onClick={() => { setEditingId(k._id); setEditName(k.name); }}
                      >
                        {k.name}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-stone-600 font-mono text-xs">{k.user_id}</td>
                  <td className="px-4 py-3 text-stone-500 font-mono text-xs">{k.key_prefix}</td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 bg-stone-100 text-stone-700 text-xs rounded">{k.tier}</span>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`px-2 py-0.5 text-xs rounded ${
                      k.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                    }`}>{k.status}</span>
                  </td>
                  <td className="px-4 py-3 text-stone-500 text-xs" title={k.purpose || undefined}>{capLabel(k)}</td>
                  <td className="px-4 py-3 text-stone-500 text-xs">
                    {k.expires_at ? new Date(k.expires_at).toLocaleDateString() : 'Never'}
                  </td>
                  <td className="px-4 py-3 text-stone-500 text-xs">
                    {k.last_used_at ? new Date(k.last_used_at).toLocaleDateString() : 'Never'}
                  </td>
                  <td className="px-4 py-3">
                    {k.status === 'active' && (
                      <button
                        onClick={() => handleRevoke(k._id)}
                        className="text-xs text-red-600 hover:text-red-800"
                      >
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        /* Requests */
        <div className="space-y-4">
          {requests.length === 0 ? (
            <p className="text-stone-400 py-8 text-center">No {tab} requests</p>
          ) : requests.map(r => (
            <div key={r._id} className="bg-white rounded-xl border border-stone-200 p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-medium text-stone-900">{r.name}</span>
                    {r.organization && (
                      <span className="text-stone-500">· {r.organization}</span>
                    )}
                    <span className={`px-2 py-0.5 text-xs rounded ${
                      r.status === 'pending' ? 'bg-yellow-100 text-yellow-700'
                        : r.status === 'approved' ? 'bg-green-100 text-green-700'
                        : 'bg-red-100 text-red-700'
                    }`}>{r.status}</span>
                  </div>
                  <p className="text-sm text-stone-600 mb-2">{r.email}</p>
                  <p className="text-sm text-stone-700">{r.use_case}</p>
                  <p className="text-xs text-stone-400 mt-2">
                    Requested: {new Date(r.created_at).toLocaleDateString()} · Asked for: {r.requested_tier}
                    {r.reviewed_at && ` · Reviewed: ${new Date(r.reviewed_at).toLocaleDateString()} by ${r.reviewed_by}`}
                    {r.api_key_prefix && ` · Key: ${r.api_key_prefix}`}
                  </p>
                </div>
                {r.status === 'pending' && (
                  <div className="flex gap-2 shrink-0">
                    <button
                      onClick={() => handleAction(r._id, 'approve')}
                      className="px-3 py-1.5 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700 transition-colors"
                      title="Mints a free key whatever tier was asked for. A paid tier is made in the form above."
                    >
                      Approve, free key
                    </button>
                    <button
                      onClick={() => handleAction(r._id, 'deny')}
                      className="px-3 py-1.5 bg-stone-200 text-stone-700 text-sm rounded-lg hover:bg-stone-300 transition-colors"
                    >
                      Deny
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
