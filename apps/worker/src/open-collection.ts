import {
  type ContentOrigin,
  fenceUntrustedContent,
  type ForeignText,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { describeCollectionFor, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

/**
 * The open database as the prompt describes it: its columns, the open view
 * and the first rows (`describeCollectionFor`), best-effort.
 *
 * Rows that came from outside (issue #425: a calendar's appointments, an AI
 * fill's answer from a file) are fenced as data, and the caller marks the run
 * before its first turn, exactly as a query of the same rows would mark it
 * (ADR-030). Independent of `ai.pageContextEnabled`, because the description
 * is always sent. `text` is null when there is nothing to describe or the
 * description failed; a failure costs the block, never the run.
 */
export async function describeOpenCollection(input: {
  /** False when the open page is no database, or a share does not reach its rows. */
  describe: boolean;
  prisma: PrismaClient;
  workspaceId: string;
  documentId: string;
  viewId: string | null;
  readerId: string;
  /** What the fence names the source as. */
  label: string;
  logger: Logger;
}): Promise<OpenCollectionPart> {
  const none: OpenCollectionPart = { text: null, origin: 'internal', closing: [] };
  const { label, describe, ...request } = input;
  if (!describe) return none;
  const described = await describeCollectionFor(request).catch((error: unknown) => {
    input.logger.info('Skipping the collection description for this run', {
      documentId: input.documentId,
      workspaceId: input.workspaceId,
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  });
  if (described === null || described.text === null) return none;
  const { text, foreignText } = described;
  if (foreignText === null) return { text, origin: 'internal', closing: [] };
  return {
    text: fenceUntrustedContent({ origin: foreignText.origin, label, text }),
    origin: foreignText.origin,
    closing: closingOrigins([foreignText]),
  };
}

/** The open database's part of the prompt. */
export interface OpenCollectionPart {
  /** The description, fenced when it is foreign; null when there is none. */
  text: string | null;
  /** Where its text came from, for the run inspector's context source. */
  origin: ContentOrigin;
  /** The origins it marks the run with before the first turn. */
  closing: UntrustedOrigin[];
}

/**
 * The origins of foreign text that close writing: every one not trusted.
 * A trusted one (the reader's own screened upload, ADR-096) is fenced and
 * leaves writing open.
 */
export function closingOrigins(pieces: readonly ForeignText[]): UntrustedOrigin[] {
  return [
    ...new Set(pieces.flatMap((piece) => (piece === null || piece.trusted ? [] : [piece.origin]))),
  ];
}
