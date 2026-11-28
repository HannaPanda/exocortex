import {
  type DocumentDetail,
  documentDetailSchema,
  parseDocumentAddress,
} from '@exocortex/contracts';

import { type ExocortexApiClient, ExocortexApiError } from '../client.js';

/**
 * The origin an explicitly handed address is read against: the deployment's,
 * or, for a client that was not told it, the address's own. Here somebody
 * said "this is an eXocortex address", and the page is looked up as the
 * caller either way, so a wrong guess finds nothing rather than something.
 */
function addressOrigin(client: ExocortexApiClient, address: string): string | null {
  if (client.appUrl !== undefined) return client.appUrl;
  try {
    return new URL(address).origin;
  } catch {
    // An in-app path: it needs no origin.
    return null;
  }
}

/**
 * `exo_page_resolve_link` with an address (issue #276): which page a copied
 * link means, read through the same route the page view uses, so a page the
 * caller may not open answers exactly as a missing one does.
 */
export async function resolvePageAddress(
  client: ExocortexApiClient,
  address: string,
): Promise<{ text: string; data: unknown }> {
  const parsed = parseDocumentAddress(address, addressOrigin(client, address));
  if (parsed === null) {
    return {
      text:
        'Das ist keine Adresse einer Seite dieses eXocortex. Erkannt werden ' +
        '/arbeitsbereich/<ws>/seite/<id>, /arbeitsbereich/<ws>/projekt/<id> und /geteilt/<id>.',
      data: { address, page: null },
    };
  }
  let page: DocumentDetail;
  try {
    page = await client.request({
      method: 'GET',
      path: `/api/documents/${parsed.documentId}`,
      responseSchema: documentDetailSchema,
    });
  } catch (error) {
    if (error instanceof ExocortexApiError && (error.status === 404 || error.status === 403)) {
      return {
        text: `Die Adresse nennt keine Seite, die du lesen kannst (documentId ${parsed.documentId}).`,
        data: { address, page: null },
      };
    }
    throw error;
  }
  const block =
    parsed.blockId === null
      ? ''
      : `\nDie Adresse zeigt auf den Block ${parsed.blockId}; lies ihn mit exo_page_block_read.`;
  const shared = page.viaShare ? ', mit dir geteilt' : '';
  const archived = page.archivedAt === null ? '' : ', archiviert';
  return {
    text:
      `${page.title.trim() === '' ? 'Unbenannte Seite' : page.title} ` +
      `(id: ${page.id}, Arbeitsbereich: ${page.workspaceId}, Typ: ${page.type}${shared}${archived})${block}`,
    data: { address, blockId: parsed.blockId, page },
  };
}
