import { Inject, Injectable } from '@nestjs/common';

import {
  attachmentTrustFor,
  type ForeignContentEntry,
  type ForeignContentKind,
  type ForeignContentReason,
  type ListForeignContentQuery,
  type ListForeignContentResponse,
  type MarkForeignContentRequest,
  parseForeignOrigins,
  type RevokeForeignMarkResponse,
  screeningFromColumn,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import {
  aiCellKey,
  currentAiCellFingerprints,
  currentAppointmentFingerprints,
  currentFileFingerprints,
  type ForeignContentListRow,
  listForeignContentRows,
  type PrismaClient,
} from '@exocortex/database';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentConfinedWorkspace, currentPageScopeRestriction } from '../common/correlation';
import { PRISMA } from '../platform/platform.module';
import { type WorkItemActor } from '../work-items/work-item-actor';

/** Who asks to mark something: the person, and how the request arrived. */
export interface ForeignMarkCaller {
  actor: WorkItemActor;
  credential: ExocortexCredential | undefined;
}

const MARK_KIND = {
  file: 'FILE',
  appointment: 'APPOINTMENT',
  ai_cell: 'AI_CELL',
} as const satisfies Record<ForeignContentKind, string>;

/**
 * The list "Als fremd markiert" and the person's marks on it (issue #430,
 * ADR-096 addendum).
 *
 * Reading the list is open to every credential of the person that may read
 * the whole account (an agent's token, a run of their own), because it only
 * says what is already foreign. Marking an entry as safe is the person's at
 * the browser and nobody else's: a run that read a document, an agent
 * holding a token or a signed-in app could otherwise lift the very lock that
 * protects the person from what that document says. Withdrawing a mark only
 * tightens, so every credential of the person may do it.
 *
 * What a mark binds to is computed here from the content, never taken from
 * the request: the request names the fingerprint the person saw, and a
 * content that changed since is refused.
 */
@Injectable()
export class ForeignContentService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async list(userId: string, query: ListForeignContentQuery): Promise<ListForeignContentResponse> {
    this.refuseConfined();
    const offset = query.cursor === undefined ? 0 : Number(query.cursor);
    const rows = await listForeignContentRows(this.prisma, {
      readerId: userId,
      kind: query.kind,
      q: query.q,
      workspaceId: query.workspaceId,
      state: query.state,
      offset,
      limit: query.limit,
    });
    const page = rows.slice(0, query.limit);
    return {
      entries: await this.toEntries(userId, page),
      nextCursor: rows.length > query.limit ? String(offset + query.limit) : null,
    };
  }

  /** "Ist sicher" for exactly the content the person saw. */
  async mark(
    caller: ForeignMarkCaller,
    request: MarkForeignContentRequest,
  ): Promise<ForeignContentEntry> {
    if (caller.credential !== 'session' || caller.actor.kind !== 'human') {
      throw new AppError(
        'foreign_mark_human_only',
        'Marking foreign content as safe is decided by the person, signed in at the browser',
      );
    }
    this.refuseConfined();
    const userId = caller.actor.userId;
    const propertyId = request.kind === 'ai_cell' ? (request.propertyId ?? '') : '';
    if (request.kind === 'ai_cell' && propertyId === '') {
      throw AppError.validation('An AI value is named by its row and its column');
    }
    const entry = await this.findEntry(userId, request.kind, request.subjectId, propertyId);
    if (entry.fingerprint !== request.fingerprint) {
      throw new AppError(
        'foreign_mark_stale',
        'The content changed since it was shown; read the list again before marking it',
      );
    }
    await this.prisma.foreignContentMark.upsert({
      where: {
        userId_kind_subjectId_propertyId: {
          userId,
          kind: MARK_KIND[request.kind],
          subjectId: request.subjectId,
          propertyId,
        },
      },
      create: {
        userId,
        workspaceId: entry.workspace.id,
        kind: MARK_KIND[request.kind],
        subjectId: request.subjectId,
        propertyId,
        fingerprint: entry.fingerprint,
      },
      update: {
        workspaceId: entry.workspace.id,
        fingerprint: entry.fingerprint,
        createdAt: new Date(),
      },
    });
    return this.findEntry(userId, request.kind, request.subjectId, propertyId);
  }

  /** Takes a mark back; the entry is foreign for the person's runs again. */
  async revoke(userId: string, markId: string): Promise<RevokeForeignMarkResponse> {
    this.refuseConfined();
    const deleted = await this.prisma.foreignContentMark.deleteMany({
      where: { id: markId, userId },
    });
    if (deleted.count === 0) {
      throw new AppError('foreign_mark_not_found', 'No mark of this account has that id');
    }
    return { revoked: true };
  }

  private async findEntry(
    userId: string,
    kind: ForeignContentKind,
    subjectId: string,
    propertyId: string,
  ): Promise<ForeignContentEntry> {
    const rows = await listForeignContentRows(this.prisma, {
      readerId: userId,
      state: 'all',
      subject: { kind, subjectId, propertyId },
      offset: 0,
      limit: 1,
    });
    const [entry] = await this.toEntries(userId, rows.slice(0, 1));
    if (entry === undefined) {
      throw new AppError(
        'foreign_mark_not_foreign',
        'Nothing of that kind and id is foreign for this account and readable by it',
      );
    }
    return entry;
  }

  private async toEntries(
    userId: string,
    rows: readonly ForeignContentListRow[],
  ): Promise<ForeignContentEntry[]> {
    // Only the page's own subjects are fingerprinted: hashing a file's text
    // is the expensive part, and the list query reads no text at all.
    const files = await currentFileFingerprints(
      this.prisma,
      rows.filter((row) => row.kind === 'file').map((row) => row.subjectId),
    );
    const appointments = await currentAppointmentFingerprints(
      this.prisma,
      rows.filter((row) => row.kind === 'appointment').map((row) => row.subjectId),
    );
    const cells = await currentAiCellFingerprints(
      this.prisma,
      rows
        .filter((row) => row.kind === 'ai_cell')
        .map((row) => ({ rowId: row.subjectId, propertyId: row.propertyId })),
    );
    return rows.flatMap((row): ForeignContentEntry[] => {
      const facts = this.factsOf(userId, row, { files, appointments, cells });
      if (facts === null) return [];
      return [
        {
          kind: row.kind,
          subjectId: row.subjectId,
          propertyId: row.propertyId === '' ? null : row.propertyId,
          label: row.label,
          column: row.columnName,
          origin: facts.origin,
          reason: facts.reason,
          screening: row.kind === 'file' ? screeningFromColumn(row.screening) : null,
          workspace: { id: row.workspaceId, name: row.workspaceName },
          place: {
            kind: row.placeKind,
            documentId: row.placeDocumentId,
            conversationId: row.placeConversationId,
            databaseId: row.placeDatabaseId,
            title: row.placeTitle ?? '',
          },
          changedAt: row.changedAt.toISOString(),
          fingerprint: facts.fingerprint,
          mark:
            row.markId === null || row.markedAt === null
              ? null
              : {
                  id: row.markId,
                  markedAt: row.markedAt.toISOString(),
                  valid: row.markFingerprint === facts.fingerprint,
                },
        },
      ];
    });
  }

  /**
   * Origin, reason and fingerprint of one row, or null when it is not foreign
   * for the reader after all (the SQL mirrors the predicates; these decide).
   */
  private factsOf(
    userId: string,
    row: ForeignContentListRow,
    current: {
      files: ReadonlyMap<string, string>;
      appointments: ReadonlyMap<string, string>;
      cells: ReadonlyMap<string, string>;
    },
  ): { origin: UntrustedOrigin; reason: ForeignContentReason; fingerprint: string } | null {
    switch (row.kind) {
      case 'file': {
        const fingerprint = current.files.get(row.subjectId);
        if (row.createdById === null || fingerprint === undefined) return null;
        const trust = attachmentTrustFor({
          createdById: row.createdById,
          readerId: userId,
          correctedById: row.correctedById,
          fetchedFromUrl: row.fetchedFromUrl === true,
          screening: screeningFromColumn(row.screening),
          markedSafe: false,
        });
        if (trust.trusted) return null;
        return { origin: 'attachment', reason: trust.reason as ForeignContentReason, fingerprint };
      }
      case 'appointment': {
        const fingerprint = current.appointments.get(row.subjectId);
        if (fingerprint === undefined) return null;
        return { origin: originOf(row.origin, 'calendar'), reason: 'calendar', fingerprint };
      }
      case 'ai_cell': {
        const fingerprint = current.cells.get(aiCellKey(row.subjectId, row.propertyId));
        if (fingerprint === undefined) return null;
        return { origin: originOf(row.origin, 'attachment'), reason: 'ai_fill', fingerprint };
      }
    }
  }

  private refuseConfined(): void {
    if (currentPageScopeRestriction() !== null || currentConfinedWorkspace() !== null) {
      throw new AppError(
        'foreign_content_confined',
        'A credential confined to pages or to one workspace cannot read or change the whole account’s marks',
      );
    }
  }
}

function originOf(stored: string | null, fallback: UntrustedOrigin): UntrustedOrigin {
  return stored === null ? fallback : (parseForeignOrigins(stored)[0] ?? fallback);
}
