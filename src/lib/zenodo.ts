/**
 * Zenodo API integration for DOI minting.
 *
 * Uses the InvenioRDM REST API (Zenodo migrated from legacy deposit API).
 * Docs: https://inveniordm.docs.cern.ch/reference/rest_api_drafts_records/
 *
 * Environment variables:
 *   ZENODO_ACCESS_TOKEN - Personal access token from zenodo.org/account/settings/applications/
 *   ZENODO_SANDBOX - Set to "true" to use sandbox.zenodo.org for testing
 */

import { TranslationEdition, Book } from './types';
import { buildMetadata, type DepositOptions } from './zenodo-metadata';
import { depositPlan } from './mint-deposit';

type DepositMetadata = ReturnType<typeof buildMetadata>;

const ZENODO_API = process.env.ZENODO_SANDBOX === 'true'
  ? 'https://sandbox.zenodo.org/api'
  : 'https://zenodo.org/api';

const ZENODO_URL = process.env.ZENODO_SANDBOX === 'true'
  ? 'https://sandbox.zenodo.org'
  : 'https://zenodo.org';

/* ── Types ── */

interface ZenodoRecord {
  id: number;
  parent: { id: number };
  pids: { doi: { identifier: string } };
  metadata: {
    title: string;
    description?: string;
    publication_date: string;
    resource_type: { id: string };
    creators: { person_or_org: { name: string; type: string; given_name?: string; family_name?: string } }[];
    rights?: { id: string }[];
    version?: string;
    languages?: { id: string }[];
    subjects?: { subject: string }[];
    related_identifiers?: { identifier: string; relation_type: { id: string }; scheme: string }[];
  };
  links: {
    self: string;
    self_html: string;
    files: string;
    draft?: string;
    publish?: string;
    versions?: string;
    latest?: string;
  };
  is_published: boolean;
  files?: { enabled: boolean };
}

interface ZenodoError {
  status: number;
  message: string;
  errors?: { field: string; messages: string[] }[];
}

/* ── Auth ── */

function getAccessToken(): string {
  const token = process.env.ZENODO_ACCESS_TOKEN;
  if (!token) {
    throw new Error('ZENODO_ACCESS_TOKEN environment variable is not set');
  }
  return token;
}

/**
 * Zenodo 403s a request that does not identify itself.
 *
 * Node's fetch sends undici's default User-Agent, and Zenodo's edge answers that with
 * an HTML "Access to this resource has been restricted due to unusual traffic" page —
 * a 403 where the API would return JSON. It is not the token, not the account, not the
 * IP and not the endpoint: measured 2026-09-20, same host and token, POST to BOTH the
 * legacy /deposit/depositions and the InvenioRDM /records returned 201 with a real
 * User-Agent and 403 without it. Identifying ourselves is also simply correct
 * behaviour toward a public repository.
 */
const ZENODO_USER_AGENT = 'SourceLibrary/1.0 (+https://sourcelibrary.org)';

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  return { 'Authorization': `Bearer ${getAccessToken()}`, 'User-Agent': ZENODO_USER_AGENT, ...extra };
}

/* ── Error handling ── */

async function handleZenodoError(response: Response, context: string): Promise<never> {
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('application/json')) {
    const error: ZenodoError = await response.json();
    const fieldErrors = error.errors?.map(e => `${e.field}: ${e.messages.join(', ')}`).join('; ');
    throw new Error(`Zenodo ${context}: ${error.message}${fieldErrors ? ` — ${fieldErrors}` : ''}`);
  } else {
    const text = await response.text();
    if (response.status === 401) {
      throw new Error(`Zenodo ${context}: Unauthorized — check your access token`);
    } else if (response.status === 403) {
      throw new Error(`Zenodo ${context}: Forbidden — token may lack deposit:write + deposit:actions scopes`);
    }
    throw new Error(`Zenodo ${context}: HTTP ${response.status} — ${text.substring(0, 300)}`);
  }
}

/* ── Record operations (InvenioRDM API) ── */

/**
 * Create a new blank draft record.
 */
export async function createDraft(metadata: DepositMetadata): Promise<ZenodoRecord> {
  const body = {
    access: { record: 'public', files: 'public' },
    files: { enabled: true },
    metadata,
  };

  console.log('Zenodo create draft metadata:', JSON.stringify(body.metadata, null, 2));

  const response = await fetch(`${ZENODO_API}/records`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });

  if (!response.ok) await handleZenodoError(response, 'create draft');
  return response.json();
}

/**
 * Create a new version of a published record. Returns the new draft.
 * Automatically deletes inherited files so fresh ones can be uploaded.
 */
export async function createNewVersion(recordId: number): Promise<ZenodoRecord> {
  // POST /api/records/{id}/versions creates a new version draft
  const response = await fetch(`${ZENODO_API}/records/${recordId}/versions`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({}),
  });

  if (!response.ok) await handleZenodoError(response, 'new version');
  const draft: ZenodoRecord = await response.json();

  // Delete inherited files from the previous version
  const filesResp = await fetch(`${ZENODO_API}/records/${draft.id}/draft/files`, {
    headers: authHeaders(),
  });
  if (filesResp.ok) {
    const filesData = await filesResp.json();
    const entries = filesData.entries || [];
    for (const f of entries) {
      await fetch(`${ZENODO_API}/records/${draft.id}/draft/files/${f.key}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
    }
  }

  return draft;
}

/**
 * Update metadata on a draft record.
 */
export async function updateDraftMetadata(
  draftId: number,
  metadata: DepositMetadata
): Promise<ZenodoRecord> {
  const body = { metadata };

  const response = await fetch(`${ZENODO_API}/records/${draftId}/draft`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    console.error('Zenodo metadata error:', text);
    try {
      const error = JSON.parse(text);
      const fieldErrors = error.errors?.map((e: { field: string; messages: string[] }) =>
        `${e.field}: ${e.messages.join(', ')}`).join('; ');
      throw new Error(`Zenodo update metadata: ${error.message}${fieldErrors ? ` — ${fieldErrors}` : ''}`);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Zenodo')) throw e;
      throw new Error(`Zenodo update metadata: HTTP ${response.status} — ${text.substring(0, 500)}`);
    }
  }

  return response.json();
}

/**
 * Upload a file to a draft record (InvenioRDM 3-step: init → upload → commit).
 */
export async function uploadFile(
  draftId: number,
  filename: string,
  content: Buffer | string
): Promise<{ key: string; size: number }> {
  const token = getAccessToken();

  // Step 1: Initialize file upload
  const initResp = await fetch(`${ZENODO_API}/records/${draftId}/draft/files`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify([{ key: filename }]),
  });
  if (!initResp.ok) await handleZenodoError(initResp, `file init (${filename})`);

  // Step 2: Upload content
  const body = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
  const uploadResp = await fetch(
    `${ZENODO_API}/records/${draftId}/draft/files/${encodeURIComponent(filename)}/content`,
    {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/octet-stream' }),
      body,
    }
  );
  if (!uploadResp.ok) await handleZenodoError(uploadResp, `file upload (${filename})`);

  // Step 3: Commit
  const commitResp = await fetch(
    `${ZENODO_API}/records/${draftId}/draft/files/${encodeURIComponent(filename)}/commit`,
    {
      method: 'POST',
      headers: authHeaders(),
    }
  );
  if (!commitResp.ok) await handleZenodoError(commitResp, `file commit (${filename})`);

  const result = await commitResp.json();
  return { key: result.key, size: result.size };
}

/**
 * Publish a draft record (mints DOI).
 */
export async function publishDraft(draftId: number): Promise<ZenodoRecord> {
  const response = await fetch(`${ZENODO_API}/records/${draftId}/draft/actions/publish`, {
    method: 'POST',
    headers: authHeaders(),
  });

  if (!response.ok) await handleZenodoError(response, 'publish');
  return response.json();
}

/**
 * Get a record by ID.
 */
export async function getRecord(recordId: number): Promise<ZenodoRecord> {
  const response = await fetch(`${ZENODO_API}/records/${recordId}`, {
    headers: authHeaders(),
  });

  if (!response.ok) await handleZenodoError(response, 'get record');
  return response.json();
}

/* ── Full workflow ── */

/**
 * Full workflow: Create deposit, upload files, publish, return DOI.
 *
 * The scholarly EPUB is required: the caller builds it first, and a book whose EPUB
 * cannot be built is not minted. The metadata is written from the files handed over
 * and before any call to Zenodo, so a record that would be wrong (no such licence,
 * a file we cannot describe) stops here with nothing deposited.
 */
export async function mintDoi(
  book: Book,
  edition: TranslationEdition,
  translationText: string,
  options: Omit<DepositOptions, 'files'> & { epubBuffer: Buffer; epubFilename?: string; previousZenodoId?: number }
): Promise<{ doi: string; doi_url: string; zenodo_id: number; zenodo_url: string }> {
  const { previousZenodoId, ...deposit } = options;
  // The same files and record a dry run returns (v3#2273 B3).
  const { files, metadata } = depositPlan(book, edition, translationText, deposit);

  // Create draft (or new version)
  let draft: ZenodoRecord;
  if (previousZenodoId) {
    draft = await createNewVersion(previousZenodoId);
    // Update metadata on the new version draft
    draft = await updateDraftMetadata(draft.id, metadata);
  } else {
    draft = await createDraft(metadata);
  }

  console.log(`Zenodo draft created: ${draft.id}`);

  for (const { filename, content } of files) {
    await uploadFile(draft.id, filename, content);
    console.log(`Uploaded: ${filename}`);
  }

  // Publish (mints DOI)
  const published = await publishDraft(draft.id);
  // InvenioRDM uses pids.doi.identifier; legacy API uses top-level doi field
  const doi = published.pids?.doi?.identifier || (published as any).doi;

  return {
    doi: doi || '',
    doi_url: doi ? `https://doi.org/${doi}` : '',
    zenodo_id: published.id,
    zenodo_url: `${ZENODO_URL}/records/${published.id}`,
  };
}

/**
 * Check if Zenodo is configured.
 */
export function isZenodoConfigured(): boolean {
  return !!process.env.ZENODO_ACCESS_TOKEN;
}

export { ZENODO_URL };
