import { WorkspaceAccessService } from '@exocortex/auth';
import { findDocumentAddresses, type FoundDocumentAddress } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { loadOpenPage, type OpenPage, resolveOpenPageReach } from './open-page';

/** How many of the person's latest messages are searched for addresses. */
const RECENT_USER_MESSAGES = 6;
/** How many pages one prompt names at most. */
const MAX_LINKED_PAGES = 8;

const TYPE_LABEL: Record<OpenPage['type'], string> = {
  PAGE: 'Seite',
  COLLECTION: 'Datenbank',
  PROJECT: 'Projekt',
};

/** What became of one address. */
export type LinkedPage =
  | { address: FoundDocumentAddress; status: 'readable'; page: OpenPage }
  /** A page of another workspace the person belongs to: readable there, not from this run. */
  | { address: FoundDocumentAddress; status: 'other_workspace' }
  /** Gone, or nothing this person may open. Said the same way, so it tells nobody which. */
  | { address: FoundDocumentAddress; status: 'unreachable' };

function quoted(title: string): string {
  return title.trim().length === 0 ? '„Unbenannte Seite“' : `„${title}“`;
}

function readableLine(
  linked: Extract<LinkedPage, { status: 'readable' }>,
  toolsAvailable: boolean,
): string {
  const { address, page } = linked;
  const path =
    page.ancestorTitles.length === 0
      ? ''
      : `, Pfad: ${page.pathElided ? '… / ' : ''}${page.ancestorTitles.join(' / ')}`;
  const shared =
    page.share == null
      ? ''
      : `, mit der Nutzerin geteilt (${page.share.permission === 'WRITE' ? 'lesen und bearbeiten' : 'nur lesen'}${page.share.scope === 'SUBTREE' ? ', mit Unterseiten' : ''})`;
  const archived = page.archived ? ', liegt im Papierkorb' : '';
  const block =
    address.blockId === null
      ? ''
      : ` Die Adresse zeigt auf den Abschnitt oder Block \`${address.blockId}\` darin${toolsAvailable ? '; lies ihn mit `exo_page_block_read`' : ''}.`;
  return (
    `- ${address.text} ist die ${TYPE_LABEL[page.type]} ${quoted(page.title)} ` +
    `(documentId: \`${page.id}\`${path}${shared}${archived}).${block}`
  );
}

/**
 * The part of the prompt that says which pages the person's messages point at
 * (issue #276), or `null` when they point at none.
 *
 * Exported for tests: everything here is formatting.
 */
export function formatLinkedPagesSection(
  linked: readonly LinkedPage[],
  options: { toolsAvailable: boolean },
): string | null {
  if (linked.length === 0) return null;
  const lines = [
    '## Seiten aus den Nachrichten',
    'Die Nutzerin hat in ihren Nachrichten Adressen von Seiten dieses eXocortex genannt. ' +
      'Eine solche Adresse ist keine Webseite: öffne sie nicht mit einem Web-Werkzeug, ' +
      (options.toolsAvailable
        ? 'sondern lies die Seite mit `exo_page_read` und ihrer documentId, wenn die Frage sie braucht.'
        : 'und lesen kannst du sie in diesem Lauf auch sonst nicht (Werkzeuge sind aus). Sage das, statt ihren Inhalt zu erraten.'),
  ];
  for (const entry of linked) {
    if (entry.status === 'readable') {
      lines.push(readableLine(entry, options.toolsAvailable));
    } else if (entry.status === 'other_workspace') {
      lines.push(
        `- ${entry.address.text} ist eine Seite aus einem anderen Arbeitsbereich der Nutzerin. ` +
          'Dieser Chat erreicht sie nicht; sage ihr, dass sie den Chat dort öffnen oder die Seite anheften kann.',
      );
    } else {
      lines.push(
        `- ${entry.address.text} nennt keine Seite, die du lesen kannst: es gibt sie nicht mehr, ` +
          'oder die Nutzerin hat keinen Zugriff. Sage das, statt zu raten.',
      );
    }
  }
  return lines.join('\n');
}

/**
 * Resolves one address the way the run's open page is resolved: a page of the
 * run's workspace, or one the person holds a live share on (ADR-092), and
 * nothing else. Asked when the run starts, so a share withdrawn since the
 * message was written takes the page out again.
 */
async function resolveLinkedPage(input: {
  prisma: PrismaClient;
  runWorkspaceId: string;
  userId: string;
  address: FoundDocumentAddress;
}): Promise<LinkedPage> {
  const { prisma, runWorkspaceId, userId, address } = input;
  const reach = await resolveOpenPageReach({
    prisma,
    runWorkspaceId,
    documentId: address.documentId,
    userId,
  });
  if (reach !== null) {
    const page = await loadOpenPage({
      prisma,
      workspaceId: reach.workspaceId,
      documentId: address.documentId,
      share: reach.share,
    });
    if (page !== null) return { address, status: 'readable', page };
  }
  const context = await new WorkspaceAccessService(prisma).findDocumentContext(
    address.documentId,
    userId,
  );
  return context !== null && context.grant.source === 'membership'
    ? { address, status: 'other_workspace' }
    : { address, status: 'unreachable' };
}

/**
 * Finds the page addresses in the person's latest messages and resolves each
 * as that person. Newest message first, each page once.
 */
export async function loadLinkedPages(input: {
  prisma: PrismaClient;
  conversationId: string;
  runWorkspaceId: string;
  userId: string;
  /** This deployment's origin; without one only in-app paths are recognised. */
  appUrl: string | null;
}): Promise<LinkedPage[]> {
  const messages = await input.prisma.aiConversationMessage.findMany({
    where: {
      conversationId: input.conversationId,
      supersededAt: null,
      role: 'USER',
      isSummary: false,
    },
    orderBy: { createdAt: 'desc' },
    take: RECENT_USER_MESSAGES,
    select: { content: true },
  });
  const addresses: FoundDocumentAddress[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    for (const address of findDocumentAddresses(message.content, input.appUrl, MAX_LINKED_PAGES)) {
      const key = `${address.documentId}#${address.blockId ?? ''}`;
      if (seen.has(key) || addresses.length >= MAX_LINKED_PAGES) continue;
      seen.add(key);
      addresses.push(address);
    }
  }
  return Promise.all(
    addresses.map((address) =>
      resolveLinkedPage({
        prisma: input.prisma,
        runWorkspaceId: input.runWorkspaceId,
        userId: input.userId,
        address,
      }),
    ),
  );
}
