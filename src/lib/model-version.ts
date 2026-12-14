// PRIOR ART: scripts/lib/model-ids.mjs versionFields() — the same rule for the scripts; src/ does not import from there.
// scripts/lib/write-provenance.mjs — page writes made by scripts.
/** Beside a `model` holding the id asked for (#1965): the version the Gemini answer carried, or the request, said so. */
export function modelVersionFields(requested: string, response: unknown) {
  const v = (response as { modelVersion?: unknown } | null | undefined)?.modelVersion;
  return typeof v === 'string' && v
    ? { model_version: v, model_version_source: 'response' as const }
    : { model_version: requested, model_version_source: 'requested' as const };
}
