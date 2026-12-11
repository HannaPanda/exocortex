import {
  attachmentPlaceOfHit,
  attachmentPlaceQuery,
  type DocumentType,
} from '@exocortex/contracts';

/**
 * Where a document lives in the browser.
 *
 * A project is a document (issue #43, ADR-027) but not a page: its screen is a
 * file tree, an editor and a PDF, not prose. One helper rather than a ternary
 * at each link, so a fourth document type is one change here instead of a hunt
 * through the sidebar, the search results and the trash.
 */
export function documentHref(workspaceId: string, documentId: string, type: DocumentType): string {
  const segment = type === 'PROJECT' ? 'projekt' : 'seite';
  return `/arbeitsbereich/${workspaceId}/${segment}/${documentId}`;
}

/**
 * Where a search hit opens (issue #389): its page, and for words in a PDF
 * whose page is known, the PDF opened at that page with the words lit up
 * (`attachment-place.ts` in contracts). Every other hit opens its page as
 * `documentHref` does.
 */
export function searchHitHref(hit: {
  workspaceId: string;
  documentId: string;
  type: DocumentType;
  snippet: string;
  attachment?: { attachmentId: string; page?: number | null } | null;
}): string {
  const href = documentHref(hit.workspaceId, hit.documentId, hit.type);
  const place = hit.type === 'PROJECT' ? null : attachmentPlaceOfHit(hit);
  return place === null ? href : `${href}${attachmentPlaceQuery(place)}`;
}
