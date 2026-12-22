import { loadSubtreeIds, type Prisma, type PrismaClient } from '@exocortex/database';

import { chunks } from './json-section';
import { type ExportAccess } from './personal-records';
import {
  accountRecord,
  aiConnectionRecord,
  aiRunRecord,
  apiTokenRecord,
  calendarAccountRecord,
  commentRecord,
  conversationRecord,
  grantedShareRecord,
  type JsonRecord,
  loginMethodRecord,
  membershipRecord,
  notificationPreferenceRecord,
  oauthConsentRecord,
  type PageEntry,
  preferencesRecord,
  pushDeviceRecord,
  readingOutRecord,
  receivedShareRecord,
  sessionRecord,
  type ShareRow,
  uploadRecord,
} from './records';

/**
 * Everything of a personal data export that is read from the database
 * (issue #150, ADR-128). The pages' Markdown is not: the processor asks the
 * API for each page as the person, which is the export every other client
 * gets and which decides access the same way.
 *
 * Every query is anchored on the person: rows they own, wrote or started.
 * "Readable" is the set of workspaces the person is a member of *now*; a
 * record from any other workspace keeps the person's own words and loses
 * whatever belongs to the workspace (`records.ts`).
 */
export interface CollectedAccountData {
  /** One JSON document per section, keyed by the file name it is written to. */
  sections: Record<string, JsonRecord | JsonRecord[]>;
  /**
   * The pages the person created in a workspace they can still read, and
   * those they created and still reach through a live share elsewhere.
   */
  pages: PageEntry[];
  /** What the person can read now, which every later section is judged by. */
  access: ExportAccess;
}

/** Text-bearing pages; a project is a file tree and has its own export (`exo_project_export`). */
const PAGE_TYPES = ['PAGE', 'COLLECTION'] as const;

export async function collectAccountData(
  prisma: PrismaClient,
  userId: string,
): Promise<CollectedAccountData | null> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (user === null) return null;

  const memberships = await prisma.workspaceMember.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: {
      role: true,
      createdAt: true,
      workspace: {
        select: { id: true, name: true, slug: true, isMemory: true, archivedAt: true },
      },
    },
  });
  const readable = new Set(memberships.map((row) => row.workspace.id));
  const slugOf = new Map(memberships.map((row) => [row.workspace.id, row.workspace.slug]));

  const [
    sessions,
    loginMethods,
    apiTokens,
    consents,
    grantedShares,
    receivedShares,
    comments,
    conversations,
    aiRuns,
    pushDevices,
    notificationPreferences,
    calendarAccounts,
    aiConnections,
    aiRoutes,
    uploads,
    pages,
    featuresSeen,
    sharedPages,
    speechProfile,
    voiceConsent,
    foreignMarks,
  ] = await Promise.all([
    prisma.session.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: SESSION_SELECT,
    }),
    prisma.account.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: LOGIN_METHOD_SELECT,
    }),
    prisma.apiToken.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: API_TOKEN_SELECT,
    }),
    prisma.oauthConsent.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: OAUTH_CONSENT_SELECT,
    }),
    prisma.documentShare.findMany({
      where: { createdById: userId },
      orderBy: { createdAt: 'asc' },
      select: SHARE_SELECT,
    }),
    prisma.documentShare.findMany({
      where: { granteeId: userId, kind: 'USER' },
      orderBy: { createdAt: 'asc' },
      select: SHARE_SELECT,
    }),
    prisma.comment.findMany({
      where: { createdById: userId },
      orderBy: { createdAt: 'asc' },
      select: COMMENT_SELECT,
    }),
    prisma.aiConversation.findMany({
      where: { createdById: userId },
      orderBy: { createdAt: 'asc' },
      select: CONVERSATION_SELECT,
    }),
    prisma.aiRun.findMany({
      where: { createdById: userId },
      orderBy: { createdAt: 'asc' },
      select: AI_RUN_SELECT,
    }),
    prisma.pushSubscription.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: PUSH_DEVICE_SELECT,
    }),
    prisma.notificationPreference.findMany({
      where: { userId },
      orderBy: [{ kind: 'asc' }, { channel: 'asc' }],
      select: NOTIFICATION_PREFERENCE_SELECT,
    }),
    prisma.calendarAccount.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: CALENDAR_ACCOUNT_SELECT,
    }),
    // Only the person's own connections: a workspace's or the deployment's
    // is not theirs to take along (issue #406).
    prisma.aiProviderConnection.findMany({
      where: { scope: 'USER', ownerUserId: userId },
      orderBy: { createdAt: 'asc' },
      select: AI_CONNECTION_SELECT,
    }),
    prisma.aiConnectionRoute.findMany({
      where: { userId },
      select: { purpose: true, connectionIds: true },
    }),
    prisma.attachment.findMany({
      where: { createdById: userId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: UPLOAD_SELECT,
    }),
    prisma.document.findMany({
      where: {
        createdById: userId,
        workspaceId: { in: [...readable] },
        type: { in: [...PAGE_TYPES] },
      },
      orderBy: [{ workspaceId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: PAGE_SELECT,
    }),
    prisma.userFeatureSeen.findUnique({ where: { userId }, select: { seenUpTo: true } }),
    sharedReach(prisma, userId, readable),
    // Consent to and choices for reading answers out (ADR-143).
    prisma.speechProfile.findUnique({ where: { userId } }),
    // What the person consented to for voice messages (ADR-136); the voice
    // messages themselves keep nothing a person said.
    prisma.transcriptionConsent.findUnique({
      where: { userId },
      select: { provider: true, model: true, noRetention: true, grantedAt: true },
    }),
    // The person's own marks on foreign text (issue #430): which entry, never its content.
    prisma.foreignContentMark.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: { kind: true, subjectId: true, propertyId: true, workspaceId: true, createdAt: true },
    }),
  ]);
  const authoredShared = await sharedAuthoredPages(prisma, userId, sharedPages);

  return {
    sections: {
      account: accountRecord(user),
      preferences: preferencesRecord(user),
      sessions: sessions.map(sessionRecord),
      'login-methods': loginMethods.map(loginMethodRecord),
      'api-tokens': apiTokens.map(apiTokenRecord),
      'oauth-consents': consents.map((row) =>
        oauthConsentRecord({ ...row, clientName: row.client.name ?? null }),
      ),
      memberships: memberships.map(membershipRecord),
      'shares-granted': grantedShares.map((row) =>
        grantedShareRecord(toShareRow(row), readable.has(row.workspaceId)),
      ),
      'shares-received': receivedShares.map((row) => receivedShareRecord(toShareRow(row))),
      comments: comments.map((row) =>
        commentRecord({ ...row, documentTitle: row.document.title }, readable.has(row.workspaceId)),
      ),
      conversations: conversations.map((row) =>
        conversationRecord(row, readable.has(row.workspaceId)),
      ),
      'ai-runs': aiRuns.map(aiRunRecord),
      'push-devices': pushDevices.map(pushDeviceRecord),
      'notification-preferences': notificationPreferences.map(notificationPreferenceRecord),
      'calendar-accounts': calendarAccounts.map(calendarAccountRecord),
      'ai-connections': aiConnections.map((row) =>
        aiConnectionRecord(
          row,
          aiRoutes.find((route) => route.purpose === 'chat')?.connectionIds ?? [],
        ),
      ),
      uploads: uploads.map(uploadRecord),
      'features-seen': { seenUpTo: featuresSeen?.seenUpTo.toISOString().slice(0, 10) ?? null },
      'foreign-content-marks': foreignMarks.map((row) => ({
        kind: row.kind.toLowerCase(),
        subjectId: row.subjectId,
        propertyId: row.propertyId === '' ? null : row.propertyId,
        workspaceId: row.workspaceId,
        markedAt: row.createdAt.toISOString(),
      })),
      'voice-consent': {
        consent:
          voiceConsent === null
            ? null
            : { ...voiceConsent, grantedAt: voiceConsent.grantedAt.toISOString() },
      },
      'reading-out': readingOutRecord(speechProfile),
    },
    pages: [
      ...pages.map((row) =>
        pageEntry(row, slugOf.get(row.workspaceId) ?? row.workspaceId, 'membership'),
      ),
      // A workspace the person reaches only through a share has no slug they
      // were ever told; the folder says how they reach it instead.
      ...authoredShared.map((row) => pageEntry(row, 'shared', 'share')),
    ],
    access: { workspaces: readable, sharedPages },
  };
}

function pageEntry(row: PageRow, workspaceSlug: string, access: PageEntry['access']): PageEntry {
  return {
    documentId: row.id,
    workspaceId: row.workspaceId,
    workspaceSlug,
    title: row.title,
    type: row.type,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    archived: row.archivedAt !== null,
    access,
  };
}

interface PageRow {
  id: string;
  workspaceId: string;
  title: string;
  type: string;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

/**
 * The pages a live share reaches in workspaces the person is no member of
 * (ADR-044): every page of a `SUBTREE` grant's branch, the page alone for
 * `PAGE_ONLY`, resolved against the hierarchy now. The same rule as
 * `WorkspaceAccessService.requireScopedReach`; the export route asks it again
 * for every page when the Markdown is fetched.
 */
async function sharedReach(
  prisma: PrismaClient,
  userId: string,
  memberOf: ReadonlySet<string>,
): Promise<Set<string>> {
  const now = new Date();
  const grants = await prisma.documentShare.findMany({
    where: {
      kind: 'USER',
      granteeId: userId,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      workspaceId: { notIn: [...memberOf] },
    },
    select: { documentId: true, scope: true },
  });
  const reached = await loadSubtreeIds(
    prisma,
    grants.filter((grant) => grant.scope === 'SUBTREE').map((grant) => grant.documentId),
  );
  for (const grant of grants) {
    if (grant.scope === 'PAGE_ONLY') reached.add(grant.documentId);
  }
  return reached;
}

/** Of the pages a share reaches, the ones the person created, in slices of one batch. */
async function sharedAuthoredPages(
  prisma: PrismaClient,
  userId: string,
  reached: ReadonlySet<string>,
): Promise<PageRow[]> {
  const found: PageRow[] = [];
  for (const slice of chunks([...reached])) {
    found.push(
      ...(await prisma.document.findMany({
        where: { id: { in: slice }, createdById: userId, type: { in: [...PAGE_TYPES] } },
        orderBy: [{ workspaceId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: PAGE_SELECT,
      })),
    );
  }
  return found;
}

/** Never the link's token, hash or ciphertext: the select names what a record may hold. */
const SHARE_SELECT = {
  id: true,
  workspaceId: true,
  documentId: true,
  kind: true,
  permission: true,
  scope: true,
  granteeId: true,
  createdAt: true,
  expiresAt: true,
  revokedAt: true,
  document: { select: { title: true } },
} as const;

function toShareRow(row: {
  id: string;
  workspaceId: string;
  documentId: string;
  kind: string;
  permission: string;
  scope: string;
  granteeId: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  document: { title: string };
}): ShareRow {
  return { ...row, documentTitle: row.document.title };
}

/*
 * Each select below names what its record may hold, so a column added to the
 * table later (a secret, a hash) is never read into an export by accident.
 */
const SESSION_SELECT = {
  id: true,
  createdAt: true,
  updatedAt: true,
  expiresAt: true,
  ipAddress: true,
  userAgent: true,
} as const;

const LOGIN_METHOD_SELECT = {
  providerId: true,
  createdAt: true,
  updatedAt: true,
  password: true,
} as const;

const API_TOKEN_SELECT = {
  id: true,
  name: true,
  scopes: true,
  pageScoped: true,
  createdAt: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
} as const;

const OAUTH_CONSENT_SELECT = {
  clientId: true,
  scopes: true,
  createdAt: true,
  updatedAt: true,
  client: { select: { name: true } },
} as const;

const COMMENT_SELECT = {
  id: true,
  workspaceId: true,
  documentId: true,
  parentId: true,
  blockId: true,
  anchorText: true,
  body: true,
  createdAt: true,
  updatedAt: true,
  editedAt: true,
  resolvedAt: true,
  document: { select: { title: true } },
} as const;

const CONVERSATION_SELECT = {
  id: true,
  workspaceId: true,
  documentId: true,
  title: true,
  createdAt: true,
  lastMessageAt: true,
  archivedAt: true,
  messages: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      role: true,
      content: true,
      toolName: true,
      isSummary: true,
      createdAt: true,
    },
  },
} satisfies Prisma.AiConversationSelect;

const AI_RUN_SELECT = {
  id: true,
  kind: true,
  status: true,
  workspaceId: true,
  documentId: true,
  conversationId: true,
  provider: true,
  model: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  durationMs: true,
  toolCalls: true,
  inputTokens: true,
  outputTokens: true,
  cachedInputTokens: true,
  reasoningTokens: true,
  providerCostMicroUsd: true,
  estimatedCostMicroUsd: true,
  connectionId: true,
  billingScope: true,
  routingReason: true,
  errorCode: true,
} as const;

const PUSH_DEVICE_SELECT = {
  id: true,
  label: true,
  endpoint: true,
  kinds: true,
  createdAt: true,
  lastSeenAt: true,
  lastDeliveredAt: true,
} as const;

const NOTIFICATION_PREFERENCE_SELECT = {
  kind: true,
  channel: true,
  mode: true,
  updatedAt: true,
} as const;

const CALENDAR_ACCOUNT_SELECT = {
  id: true,
  workspaceId: true,
  provider: true,
  displayName: true,
  username: true,
  baseUrl: true,
  credentialRef: true,
  enabled: true,
  lastSyncedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Never the key, its ciphertext, its binding or the variable a deployment row names. */
const AI_CONNECTION_SELECT = {
  id: true,
  provider: true,
  label: true,
  hint: true,
  status: true,
  purposes: true,
  createdAt: true,
  updatedAt: true,
  lastUsedAt: true,
  statusChangedAt: true,
} as const;

const UPLOAD_SELECT = {
  id: true,
  workspaceId: true,
  documentId: true,
  conversationId: true,
  filename: true,
  mimeType: true,
  byteSize: true,
  createdAt: true,
} as const;

const PAGE_SELECT = {
  id: true,
  workspaceId: true,
  title: true,
  type: true,
  createdAt: true,
  updatedAt: true,
  archivedAt: true,
} as const;
