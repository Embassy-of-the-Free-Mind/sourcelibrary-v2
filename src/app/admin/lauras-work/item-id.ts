/** The anchor id of an entry on the page, so the overview can link to it. Kept apart from
 * src/lib/work-record.ts, which imports the database driver and must stay out of client bundles. */
export function workItemId(title: string) {
  return `work-${title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
}
