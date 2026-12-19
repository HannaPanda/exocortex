import { type ApiErrorCode, type WorkspaceRole } from '@exocortex/contracts';
import {
  loadAncestorChain,
  loadSubtreeIds,
  type PrismaClient,
  type UserRole,
} from '@exocortex/database';

import {
  type DocumentGrant,
  isRestricted,
  type PageScopeRestriction,
  type PageScopeRestrictionProvider,
  restrictionAllows,
  roleForSharePermission,
  selectShareGrant,
  type ShareGrantRow,
} from './document-grants';
import {
  type AttachmentPolicySubject,
  canAdministerDeployment,
  canReadWorkspace,
  type DocumentPolicySubject,
  type PolicyDecision,
} from './policies';

/**
 * Raised when a policy denies an operation. Carries the machine-readable API
 * error code so transport layers (REST, WebSocket, Hocuspocus) map it
 * consistently.
 */
export class AuthorizationError extends Error {
  public readonly code: ApiErrorCode;

  constructor(code: ApiErrorCode, message: string) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
  }
}

export function assertPolicy(decision: PolicyDecision): void {
  if (!decision.allowed) {
    throw new AuthorizationError(decision.code, decision.reason);
  }
}

export interface DocumentAccessContext {
  document: DocumentPolicySubject & {
    parentId: string | null;
    title: string;
    type: string;
  };
  role: WorkspaceRole;
  workspaceId: string;
  /**
   * Where `role` came from (issue #83, ADR-044). A share stands in for a role,
   * so everything downstream keeps working unchanged -- but the two are not
   * interchangeable everywhere: anything that answers with more than the one
   * page has to stop at `rootId` rather than at the workspace, because a
   * breadcrumb, a sibling list or a backlink is exactly how a shared page
   * would hand over the pages around it.
   */
  grant: DocumentGrant;
}

/**
 * What a workspace-wide read may look at.
 *
 * `documentIds === null` means the whole workspace, which is what an ordinary
 * member gets. A set means the credential is confined and the caller must
 * filter by it; the set is already closed over the hierarchy, so an `IN` is
 * enough and no caller has to walk anything.
 */
export interface ScopedWorkspaceAccess {
  role: WorkspaceRole;
  documentIds: Set<string> | null;
  /**
   * Set only by `requireScopedReach`: the caller is no member, and
   * `documentIds` is what their page grants reach (issue #327).
   */
  throughGrants?: true;
}

/**
 * Database-backed membership lookups.
 *
 * Every workspace-scoped request must go through this service: a client-provided
 * `workspaceId` is never trusted on its own.
 *
 * Since issue #83 it answers two further questions in the same place, on
 * purpose (ADR-044): whether a page is reachable through a *share* rather than
 * a membership, and whether the credential making the request is confined to a
 * branch. Both belong here because both would otherwise have to be remembered
 * by every endpoint, and the one that forgets is the one that leaks.
 */
export class WorkspaceAccessService {
  private readonly restrictions: PageScopeRestrictionProvider | null;

  constructor(
    private readonly prisma: PrismaClient,
    /**
     * How the page confinement of the current credential is read. Left out by
     * the collaboration server and by tests, where there is no request to read
     * it from and therefore nothing to confine.
     */
    restrictions?: PageScopeRestrictionProvider,
  ) {
    this.restrictions = restrictions ?? null;
  }

  private currentRestriction(): PageScopeRestriction | null {
    return this.restrictions?.current() ?? null;
  }

  /**
   * Whether the credential is held to a workspace other than this one (issue
   * #143, ADR-071).
   *
   * A run under a confining agent profile carries its work item's workspace
   * as a signed claim. Every other workspace then answers as if the account
   * were not a member of it, through the same functions that decide
   * membership for everybody, so no route has to know that profiles exist.
   */
  private outsideConfinement(workspaceId: string): boolean {
    const confined = this.restrictions?.workspace?.() ?? null;
    return confined !== null && confined !== workspaceId;
  }

  private refuseOutsideConfinement(workspaceId: string): void {
    if (this.outsideConfinement(workspaceId)) {
      throw new AuthorizationError(
        'token_scope_exceeded',
        'This run is confined to another workspace by its agent profile',
      );
    }
  }

  /**
   * The membership row, and nothing else.
   *
   * Deliberately blind to the credential's confinement, so it is the wrong
   * function for almost every caller. It exists for the three questions that
   * are genuinely about the *account* rather than about this request: whether
   * the person a page is being shared with is already a member, what the
   * realtime gateway should do with a socket, and what the two functions below
   * build on.
   */
  async findMembershipRole(workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true },
    });
    return membership?.role ?? null;
  }

  /**
   * The caller's role in a workspace, for an operation that names no page.
   *
   * Refuses a confined credential outright (issue #83, ADR-044). That is the
   * whole design: there are about forty callers of this function, they were
   * all written before page scopes existed, and asking each of them to
   * remember a new rule is asking the wrong question. A caller that *can*
   * honour a confinement says so explicitly -- `requireScopedRole` when it
   * will filter the answer, `requireRoleAnchoredAt` when the operation does
   * name a page after all -- and everything else fails closed.
   */
  async findRole(workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
    if (isRestricted(this.currentRestriction())) {
      throw new AuthorizationError(
        'token_scope_exceeded',
        'This credential is limited to certain pages and cannot act on the whole workspace',
      );
    }
    if (this.outsideConfinement(workspaceId)) return null;
    return this.findMembershipRole(workspaceId, userId);
  }

  /**
   * The caller's role, for an operation whose target is one page.
   *
   * Creating a page under a parent, uploading a file onto one, importing into
   * one: the authority comes from the workspace but the confinement is decided
   * by the page, so neither `findRole` nor `findDocumentContext` fits on its
   * own. A confined credential and no page at all (a new page at the workspace
   * root) is a refusal, because the root is exactly what such a credential was
   * kept away from.
   */
  async requireRoleAnchoredAt(
    workspaceId: string,
    userId: string,
    documentId: string | null,
  ): Promise<WorkspaceRole | null> {
    return this.roleAt(workspaceId, userId, documentId, 'branch');
  }

  /**
   * The caller's role, for an operation that writes onto this very page and
   * creates nothing below it: a file or a picture uploaded onto the page, its
   * cover (issue #264, ADR-044 addendum 2026-11-28).
   *
   * The same as `requireRoleAnchoredAt` for a member and for a confined
   * credential. It differs only for the holder of a grant: any grant that
   * covers the page counts, `PAGE_ONLY` included, because a file on the page is
   * part of the page the grant lets them edit. `requireRoleAnchoredAt` keeps
   * asking for the branch, because a page created under this one is a page the
   * grant never named. Whether the role may write is the policy's question
   * (`canUploadFile`), so a `READ` grant still uploads nothing.
   */
  async requireRoleOnPage(
    workspaceId: string,
    userId: string,
    documentId: string | null,
  ): Promise<WorkspaceRole | null> {
    return this.roleAt(workspaceId, userId, documentId, 'page');
  }

  private async roleAt(
    workspaceId: string,
    userId: string,
    documentId: string | null,
    reach: 'branch' | 'page',
  ): Promise<WorkspaceRole | null> {
    this.refuseOutsideConfinement(workspaceId);
    const restriction = this.currentRestriction();
    if (isRestricted(restriction)) {
      if (documentId === null) {
        throw new AuthorizationError(
          'token_scope_exceeded',
          'This credential is limited to certain pages and cannot act at the workspace root',
        );
      }
      const chain = await loadAncestorChain(this.prisma, documentId);
      if (!restrictionAllows(restriction, chain)) {
        throw new AuthorizationError(
          'token_scope_exceeded',
          'This credential is limited to certain pages and that page is not one of them',
        );
      }
    }

    const role = await this.findMembershipRole(workspaceId, userId);
    if (role !== null || documentId === null) return role;

    // Not a member, but possibly the holder of a grant on this very page. This
    // is what makes a WRITE share of a branch mean what it says: somebody who
    // may edit the pages in it may also add one, and without this they could
    // change every existing page and create none. Writing onto the page itself
    // needs only a grant that covers it (issue #264).
    const context = await this.findDocumentContext(documentId, userId);
    if (context === null || context.grant.source !== 'share') return null;
    // The grant answers for its own workspace; a request naming another one
    // is about something else, whatever the page id says.
    if (context.workspaceId !== workspaceId) return null;
    return reach === 'page' || context.grant.scope === 'SUBTREE' ? context.role : null;
  }

  /**
   * Throws `AuthorizationError` when the user is not a member.
   *
   * Fails closed for a confined credential (issue #83): a workspace-wide
   * question has no answer that stays inside one branch, so the ones that can
   * be narrowed ask `requireScopedRole` instead and narrow themselves. Adding
   * a workspace-wide route therefore costs a confined token nothing but an
   * honest refusal, which is the failure mode this split exists to guarantee.
   */
  async requireRole(workspaceId: string, userId: string): Promise<WorkspaceRole> {
    this.refuseOutsideConfinement(workspaceId);
    const role = await this.findMembershipRole(workspaceId, userId);
    assertPolicy(canReadWorkspace(role));
    if (isRestricted(this.currentRestriction())) {
      throw new AuthorizationError(
        'token_scope_exceeded',
        'This credential is limited to certain pages and cannot act on the whole workspace',
      );
    }
    return role as WorkspaceRole;
  }

  /**
   * Membership plus the set of pages this credential may see in it.
   *
   * For the readers that *can* narrow: search, the tree, link resolution, the
   * trash. They get a set and must filter by it before anything leaves the
   * process -- counts and paths included, since a count is an answer about
   * pages the caller may not name.
   */
  async requireScopedRole(workspaceId: string, userId: string): Promise<ScopedWorkspaceAccess> {
    this.refuseOutsideConfinement(workspaceId);
    const role = await this.findMembershipRole(workspaceId, userId);
    assertPolicy(canReadWorkspace(role));

    const restriction = this.currentRestriction();
    if (!isRestricted(restriction)) return { role: role as WorkspaceRole, documentIds: null };

    const allowed = await this.confinedDocumentIds(restriction as PageScopeRestriction);

    // The scope may name pages in another workspace; this answer is about one.
    const here = await this.prisma.document.findMany({
      where: { id: { in: [...allowed] }, workspaceId },
      select: { id: true },
    });
    return { role: role as WorkspaceRole, documentIds: new Set(here.map((row) => row.id)) };
  }

  /**
   * `requireScopedRole`, extended to somebody who is no member here but holds
   * page grants in this workspace (issue #327, ADR-044 addendum 2026-11-28).
   *
   * For the two readers whose answer is a set of pages and nothing else, the
   * tree and link resolution: a recipient of a `SUBTREE` grant has every page
   * of the branch and otherwise no way to find one. The set is the union of
   * the caller's live grants in this workspace, `SUBTREE` resolved against the
   * hierarchy on this request and `PAGE_ONLY` as the page alone, so it names
   * nothing above a shared page and no sibling of it. A confined credential is
   * narrowed further, as everywhere. `throughGrants` tells the caller the set
   * came from grants rather than a membership, so a reader can leave out what
   * belongs to the workspace rather than to the pages (the trash).
   *
   * Read-only by construction: the role is always `GUEST`, whatever a grant
   * allows on its page. Writing goes through `findDocumentContext` per page.
   * No grant at all is the refusal `requireScopedRole` gives a non-member.
   */
  async requireScopedReach(workspaceId: string, userId: string): Promise<ScopedWorkspaceAccess> {
    this.refuseOutsideConfinement(workspaceId);
    const membership = await this.findMembershipRole(workspaceId, userId);
    if (membership !== null) return this.requireScopedRole(workspaceId, userId);

    const now = new Date();
    const grants = await this.prisma.documentShare.findMany({
      where: {
        kind: 'USER',
        granteeId: userId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        document: { workspaceId },
      },
      select: { documentId: true, scope: true },
    });
    assertPolicy(canReadWorkspace(grants.length === 0 ? null : 'GUEST'));

    const reached = await loadSubtreeIds(
      this.prisma,
      grants.filter((grant) => grant.scope === 'SUBTREE').map((grant) => grant.documentId),
    );
    for (const grant of grants) {
      if (grant.scope === 'PAGE_ONLY') reached.add(grant.documentId);
    }

    const restriction = this.currentRestriction();
    if (!isRestricted(restriction)) {
      return { role: 'GUEST', documentIds: reached, throughGrants: true };
    }
    const confined = await this.confinedDocumentIds(restriction as PageScopeRestriction);
    return {
      role: 'GUEST',
      documentIds: new Set([...reached].filter((id) => confined.has(id))),
      throughGrants: true,
    };
  }

  /**
   * Loads a document together with the caller's authority over it. Returns
   * `null` when the document does not exist, is invisible to the caller, or
   * lies outside what the credential may reach -- one answer for all three, so
   * callers answer 404 without leaking which it was.
   */
  async findDocumentContext(
    documentId: string,
    userId: string,
  ): Promise<DocumentAccessContext | null> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        workspaceId: true,
        parentId: true,
        title: true,
        type: true,
        archivedAt: true,
      },
    });
    if (document === null) return null;
    if (this.outsideConfinement(document.workspaceId)) return null;

    const restriction = this.currentRestriction();
    const role = await this.findMembershipRole(document.workspaceId, userId);

    // The chain is loaded once and answers both questions: whether the
    // credential reaches here, and which share does.
    const needsChain = isRestricted(restriction) || role === null;
    const chain = needsChain ? await loadAncestorChain(this.prisma, documentId) : [];

    if (!restrictionAllows(restriction, chain)) return null;

    if (role !== null) {
      return { document, role, workspaceId: document.workspaceId, grant: { source: 'membership' } };
    }

    const grant = selectShareGrant(chain, await this.loadShareGrants(chain, userId));
    if (grant === null) return null;

    return {
      document,
      role: roleForSharePermission(grant.permission),
      workspaceId: document.workspaceId,
      grant: {
        source: 'share',
        shareId: grant.id,
        rootId: grant.documentId,
        scope: grant.scope,
        permission: grant.permission,
      },
    };
  }

  /**
   * Which other pages a caller who reached *this* page may be told about.
   *
   * `null` means the whole workspace, which is what a member with an
   * unconfined credential gets. Anything else is a set, and the callers that
   * need it are the ones answering with pages other than the one that was
   * asked for: backlinks, related pages, a reference's target. Those are
   * exactly the routes through which a single shared page would otherwise hand
   * over the titles and the surrounding sentences of pages nobody shared.
   */
  async visibleDocumentIds(context: DocumentAccessContext): Promise<Set<string> | null> {
    const restriction = this.currentRestriction();

    if (context.grant.source === 'share') {
      const shared =
        context.grant.scope === 'SUBTREE'
          ? await loadSubtreeIds(this.prisma, [context.grant.rootId])
          : new Set([context.grant.rootId]);
      if (!isRestricted(restriction)) return shared;
      const confined = await this.confinedDocumentIds(restriction as PageScopeRestriction);
      return new Set([...shared].filter((id) => confined.has(id)));
    }

    if (!isRestricted(restriction)) return null;
    return this.confinedDocumentIds(restriction as PageScopeRestriction);
  }

  /** Every page a confinement covers, closed over the hierarchy. */
  private async confinedDocumentIds(restriction: PageScopeRestriction): Promise<Set<string>> {
    const allowed = await loadSubtreeIds(
      this.prisma,
      restriction.scopes
        .filter((entry) => entry.scope === 'SUBTREE')
        .map((entry) => entry.documentId),
    );
    for (const entry of restriction.scopes) {
      if (entry.scope === 'PAGE_ONLY') allowed.add(entry.documentId);
    }
    return allowed;
  }

  /** Live grants this user holds anywhere along a page's chain of ancestors. */
  private async loadShareGrants(
    chain: readonly string[],
    userId: string,
  ): Promise<ShareGrantRow[]> {
    if (chain.length === 0) return [];
    const now = new Date();
    const rows = await this.prisma.documentShare.findMany({
      where: {
        documentId: { in: [...chain] },
        kind: 'USER',
        granteeId: userId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { id: true, documentId: true, scope: true, permission: true },
    });
    return rows;
  }

  /**
   * Same as `findDocumentContext` but throws a document-scoped authorization
   * error when the document is missing or invisible to the caller.
   */
  async requireDocumentContext(documentId: string, userId: string): Promise<DocumentAccessContext> {
    const context = await this.findDocumentContext(documentId, userId);
    if (context === null) {
      throw new AuthorizationError(
        'document_access_denied',
        'Document does not exist or is not visible to this user',
      );
    }
    return context;
  }

  async findAttachmentContext(
    attachmentId: string,
    userId: string,
  ): Promise<{
    attachment: AttachmentPolicySubject & {
      storageKey: string;
      filename: string;
      mimeType: string;
      byteSize: number;
      documentId: string | null;
      /** Set on a file put on a chat message (issue #223); readable by its uploader alone. */
      conversationId: string | null;
      textStatus: 'NOT_APPLICABLE' | 'PENDING' | 'READY' | 'FAILED';
      extractedText: string | null;
      textExtractedAt: Date | null;
      textExtractionError: string | null;
      textErrorCode: string | null;
      /** Engine-reported facts, shaped by `documentTextMetadataSchema`. Parsed by the caller. */
      textMetadata: unknown;
      /** True when `extractedText` was cut off at `ATTACHMENT_TEXT_MAX_CHARS`. */
      textTruncated: boolean;
      /** Where each page begins in `extractedText` (ADR-101); empty when unknown. */
      textPageStarts: number[];
      /** Since when the file waits for a failing text engine (issue #384). */
      textWaitingSince: Date | null;
      /** Human correction of `extractedText` (issue #2); absent when nobody has corrected it. */
      correctedText: string | null;
      textCorrectedAt: Date | null;
      textCorrectedById: string | null;
      /** The screening for instructions to an AI (ADR-096); null until it was asked. */
      screening: 'CLEAN' | 'FLAGGED' | 'FAILED' | null;
      /** Fetched from the web for its uploader, so never the uploader's own text (ADR-096). */
      fetchedFromUrl: boolean;
      /** Downscaled copy, or null when there is none and the original is it. */
      previewKey: string | null;
      previewMimeType: string | null;
      previewByteSize: number | null;
    };
    role: WorkspaceRole;
    /**
     * The page the file hangs on, as the caller reached it; null for a file on
     * no page. Deleting a file asks whether the caller may edit this page
     * (issue #264), so the answer has to be about the page, not the workspace.
     */
    page: DocumentPolicySubject | null;
  } | null> {
    const attachment = await this.prisma.attachment.findUnique({
      where: { id: attachmentId },
      select: {
        id: true,
        workspaceId: true,
        documentId: true,
        conversationId: true,
        createdById: true,
        deletedAt: true,
        storageKey: true,
        filename: true,
        mimeType: true,
        byteSize: true,
        textStatus: true,
        extractedText: true,
        textExtractedAt: true,
        textExtractionError: true,
        textErrorCode: true,
        textMetadata: true,
        textTruncated: true,
        textPageStarts: true,
        textWaitingSince: true,
        correctedText: true,
        textCorrectedAt: true,
        textCorrectedById: true,
        screening: true,
        fetchedFromUrl: true,
        previewKey: true,
        previewMimeType: true,
        previewByteSize: true,
      },
    });
    if (attachment === null) return null;

    // A file takes the access of the page it hangs on (issue #83): that is what
    // makes a shared page's images visible to the person it was shared with,
    // and what stops a confined token from reading a file whose page it may not
    // read. A file that hangs on no page belongs to the workspace alone.
    if (attachment.documentId !== null) {
      const context = await this.findDocumentContext(attachment.documentId, userId);
      if (context === null) return null;
      return { attachment, role: context.role, page: context.document };
    }

    if (isRestricted(this.currentRestriction())) return null;
    if (this.outsideConfinement(attachment.workspaceId)) return null;
    // A file on a chat message is as private as the conversation it was sent
    // in (issue #223): a conversation is personal even inside a shared
    // workspace, so another member must not reach it by its id. Only the
    // conversation's owner can upload into it, which makes the uploader the
    // owner. Answered like a file that does not exist, as a page is.
    if (attachment.conversationId !== null && attachment.createdById !== userId) return null;
    const role = await this.findMembershipRole(attachment.workspaceId, userId);
    if (role === null) return null;
    return { attachment, role, page: null };
  }

  /**
   * The subset of `userIds` whose account is switched off.
   *
   * Used by the periodic re-authorization sweeps (issue #62): disabling an
   * account deletes its credentials, which stops every new request, but a
   * WebSocket that was authenticated before the switch has no credential to
   * lose. One query for the whole connection table beats one per connection.
   */
  async findDisabledUserIds(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set<string>();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: userIds }, disabledAt: { not: null } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  async countOwners(workspaceId: string): Promise<number> {
    return this.prisma.workspaceMember.count({ where: { workspaceId, role: 'OWNER' } });
  }

  /** Global role of a user, or null when the user does not exist. */
  async findGlobalRole(userId: string): Promise<UserRole | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    return user?.role ?? null;
  }

  /** Throws AuthorizationError when the user is not a global admin. */
  async requireGlobalAdmin(userId: string): Promise<void> {
    const confinement = this.deploymentConfinement();
    if (confinement !== null) throw new AuthorizationError('token_scope_exceeded', confinement);
    const role = await this.findGlobalRole(userId);
    assertPolicy(canAdministerDeployment(role));
  }

  /**
   * Whether this request may act as a global admin (issue #420): the
   * account's role, and a credential that is confined neither to pages nor to
   * one workspace. For the readers that widen an answer for an admin rather
   * than refuse everybody else, so a confined credential gets what any
   * account gets, never the deployment's view.
   */
  async isGlobalAdmin(userId: string): Promise<boolean> {
    if (this.deploymentConfinement() !== null) return false;
    return canAdministerDeployment(await this.findGlobalRole(userId)).allowed;
  }

  /** Why the credential can never administer the deployment, or null when it may. */
  private deploymentConfinement(): string | null {
    if (isRestricted(this.currentRestriction())) {
      return 'A page-scoped credential can never administer the deployment';
    }
    if ((this.restrictions?.workspace?.() ?? null) !== null) {
      return 'A run confined to one workspace can never administer the deployment';
    }
    return null;
  }

  /**
   * Refuses a confined credential unless it reaches this page's whole branch
   * (issue #420): a `SUBTREE` entry at the page or above it. For an operation
   * that carries the page's descendants along, such as a move, because a
   * `PAGE_ONLY` entry never reached them and the operation would put them
   * somewhere the credential can read.
   */
  async requireBranchInConfinement(documentId: string): Promise<void> {
    const restriction = this.currentRestriction();
    if (!isRestricted(restriction)) return;
    const chain = await loadAncestorChain(this.prisma, documentId);
    const covered = (restriction as PageScopeRestriction).scopes.some(
      (entry) => entry.scope === 'SUBTREE' && chain.includes(entry.documentId),
    );
    if (!covered) {
      throw new AuthorizationError(
        'token_scope_exceeded',
        'This credential reaches this page but not the pages below it',
      );
    }
  }
}
