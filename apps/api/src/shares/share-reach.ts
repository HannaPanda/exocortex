import { type DocumentAccessContext, type WorkspaceAccessService } from '@exocortex/auth';
import { loadAncestorChain, type PrismaClient } from '@exocortex/database';

/**
 * A page's chain of ancestors, cut to the pages the credential may see (issue
 * #420).
 *
 * The share list and the move dialog's inherited grants both answer about the
 * pages above one page. A confined credential hears about the pages it
 * reaches and nothing above them: a grant on a section outside its branch
 * names that section and the person it was given to.
 */
export async function reachableChain(
  prisma: PrismaClient,
  access: WorkspaceAccessService,
  context: DocumentAccessContext,
  documentId: string,
): Promise<string[]> {
  const chain = await loadAncestorChain(prisma, documentId);
  const visible = await access.visibleDocumentIds(context);
  return visible === null ? chain : chain.filter((id) => visible.has(id));
}
