/**
 * Note prepended when a correction exists, so a model never mistakes a
 * hand-corrected text for the raw machine output, or vice versa (issue #2):
 * `text`/`AttachmentTextResponse.text` is always the corrected version once
 * one exists, and this is what tells the model so.
 */
export function describeCorrection(result: {
  correction: { editedAt: string } | null;
  truncated: boolean;
  truncatedAfterPage: number | null;
}): string {
  const parts: string[] = [];
  if (result.correction !== null) parts.push('von Hand korrigiert');
  // On the map as on a stretch (issue #384): pages after it do not exist here.
  const end = result.truncatedAfterPage;
  if (result.truncated)
    parts.push(
      end === null
        ? 'maschinell gelesener Anteil gekürzt'
        : `PDF zu groß, Text endet nach Seite ${end}`,
    );
  return parts.length === 0 ? '' : `[${parts.join(', ')}]\n\n`;
}
