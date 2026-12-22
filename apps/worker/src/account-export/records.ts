/**
 * The shape of a personal data export's records (issue #150, ADR-128).
 *
 * Every function here copies the fields it names and nothing else. That is the
 * whole safety argument: a column added to `api_token` or `calendar_account`
 * tomorrow does not appear in an archive until somebody writes it into one of
 * these lists, so a new secret cannot leak by being selected along with the
 * rest. The rows they take may carry more than they return, and the tests
 * hand them rows full of secrets to prove it.
 *
 * Two rules decide what an archive may hold about anybody else:
 *
 *   - another person appears as an id at most, never with a name or an
 *     address: a share names its grantee's id, a received share names
 *     nobody;
 *   - text from a workspace the person can no longer read (page titles,
 *     anchors, chat transcripts) is left out, and the record says so with
 *     `withheld`, so a missing title reads as a decision rather than a gap.
 */

import { type SpeechProfile } from '@exocortex/database';

/** A value JSON can hold, which is what every record is made of. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type JsonRecord = { [key: string]: JsonValue };

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;

// ---------------------------------------------------------------------------
// The account
// ---------------------------------------------------------------------------

export interface UserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  role: string;
  disabledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  [column: string]: unknown;
}

/** The columns of `user` that are not preferences. */
const ACCOUNT_COLUMNS = new Set([
  'id',
  'name',
  'email',
  'emailVerified',
  'image',
  'role',
  'disabledAt',
  'createdAt',
  'updatedAt',
]);

export function accountRecord(user: UserRow): JsonRecord {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    image: user.image,
    role: user.role.toLowerCase(),
    disabledAt: iso(user.disabledAt),
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

/**
 * Every other column of the account: the person's own settings (language,
 * editor, appearance, chat). They are read as whatever plain value the column
 * holds; `user` carries no credential, which `accountExportSecretColumns`
 * in the tests keeps true.
 */
export function preferencesRecord(user: UserRow): JsonRecord {
  const preferences: JsonRecord = {};
  for (const [column, value] of Object.entries(user)) {
    if (ACCOUNT_COLUMNS.has(column)) continue;
    const json = toJson(value);
    if (json !== undefined) preferences[column] = json;
  }
  return preferences;
}

/** A plain value as JSON, or `undefined` for something that is not data (a function, a relation). */
function toJson(value: unknown): JsonValue | undefined {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    const items = value.map(toJson);
    return items.every((item) => item !== undefined) ? (items as JsonValue[]) : undefined;
  }
  if (typeof value === 'object') {
    const record: JsonRecord = {};
    for (const [key, item] of Object.entries(value)) {
      const json = toJson(item);
      if (json === undefined) return undefined;
      record[key] = json;
    }
    return record;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Sign-in and credentials: metadata only
// ---------------------------------------------------------------------------

export interface SessionRow {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
}

/** A session as the person would recognise it; the cookie's token is never part of it. */
export function sessionRecord(row: SessionRow): JsonRecord {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    lastActiveAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
  };
}

export interface LoginMethodRow {
  providerId: string;
  createdAt: Date;
  updatedAt: Date;
  password: string | null;
}

/** How the person signs in: the provider and whether a password exists, never the hash. */
export function loginMethodRecord(row: LoginMethodRow): JsonRecord {
  return {
    provider: row.providerId,
    hasPassword: row.password !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface ApiTokenRow {
  id: string;
  name: string;
  scopes: string[];
  pageScoped: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/** A token by its name and history; neither its hash nor its visible prefix. */
export function apiTokenRecord(row: ApiTokenRow): JsonRecord {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes,
    pageScoped: row.pageScoped,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: iso(row.lastUsedAt),
    expiresAt: iso(row.expiresAt),
    revokedAt: iso(row.revokedAt),
  };
}

export interface OauthConsentRow {
  clientId: string;
  clientName: string | null;
  scopes: string[];
  createdAt: Date;
  updatedAt: Date;
}

/** An application the person let sign in on their behalf. */
export function oauthConsentRecord(row: OauthConsentRow): JsonRecord {
  return {
    clientId: row.clientId,
    clientName: row.clientName,
    scopes: row.scopes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Workspaces and shares
// ---------------------------------------------------------------------------

export interface MembershipRow {
  role: string;
  createdAt: Date;
  workspace: { id: string; name: string; slug: string; isMemory: boolean; archivedAt: Date | null };
}

export function membershipRecord(row: MembershipRow): JsonRecord {
  return {
    workspaceId: row.workspace.id,
    workspaceName: row.workspace.name,
    workspaceSlug: row.workspace.slug,
    agentMemory: row.workspace.isMemory,
    archived: row.workspace.archivedAt !== null,
    role: row.role.toLowerCase(),
    memberSince: row.createdAt.toISOString(),
  };
}

export interface ShareRow {
  id: string;
  workspaceId: string;
  documentId: string;
  documentTitle: string;
  kind: string;
  permission: string;
  scope: string;
  granteeId: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/**
 * A share this person granted. The grantee is named by id only: their name
 * and address are theirs, and the person granting already knows who it was.
 * A link's token is never part of it, not even encrypted.
 */
export function grantedShareRecord(row: ShareRow, readable: boolean): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    documentTitle: readable ? row.documentTitle : null,
    kind: row.kind.toLowerCase(),
    permission: row.permission.toLowerCase(),
    scope: row.scope.toLowerCase(),
    granteeId: row.kind === 'USER' ? row.granteeId : null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: iso(row.expiresAt),
    revokedAt: iso(row.revokedAt),
    ...(readable ? {} : { withheld: 'no_current_access' }),
  };
}

/** A share this person received: the page and the grant, never who granted it. */
export function receivedShareRecord(row: ShareRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    documentTitle: row.revokedAt === null ? row.documentTitle : null,
    permission: row.permission.toLowerCase(),
    scope: row.scope.toLowerCase(),
    createdAt: row.createdAt.toISOString(),
    expiresAt: iso(row.expiresAt),
    revokedAt: iso(row.revokedAt),
  };
}

// ---------------------------------------------------------------------------
// What the person wrote
// ---------------------------------------------------------------------------

export interface CommentRow {
  id: string;
  workspaceId: string;
  documentId: string;
  documentTitle: string;
  parentId: string | null;
  blockId: string | null;
  anchorText: string | null;
  body: string;
  createdAt: Date;
  updatedAt: Date;
  editedAt: Date | null;
  resolvedAt: Date | null;
}

/**
 * One of the person's own comments. The body is theirs wherever it stands;
 * the page's title and the quoted passage are the page's, so they come along
 * only while the person can still read the page. A reply names the comment it
 * answers by id: that comment is somebody else's text.
 */
export function commentRecord(row: CommentRow, readable: boolean): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    documentTitle: readable ? row.documentTitle : null,
    replyTo: row.parentId,
    blockId: row.blockId,
    anchorText: readable ? row.anchorText : null,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    editedAt: iso(row.editedAt),
    resolvedAt: iso(row.resolvedAt),
    ...(readable ? {} : { withheld: 'no_current_access' }),
  };
}

export interface ConversationMessageRow {
  id: string;
  role: string;
  content: string;
  toolName: string | null;
  isSummary: boolean;
  createdAt: Date;
}

export interface ConversationRow {
  id: string;
  workspaceId: string;
  documentId: string | null;
  title: string | null;
  createdAt: Date;
  lastMessageAt: Date;
  archivedAt: Date | null;
  messages: ConversationMessageRow[];
}

/**
 * The roles whose text an archive carries: what the person wrote and what the
 * assistant answered them. A tool message holds what a tool read -- a page,
 * a search hit, a comment list, a web page -- which is the workspace's or
 * somebody else's, so it is named by its tool and left empty.
 */
const MESSAGE_ROLES_WITH_TEXT = new Set(['USER', 'ASSISTANT']);

export function conversationRecord(row: ConversationRow, readable: boolean): JsonRecord {
  const base: JsonRecord = {
    id: row.id,
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    createdAt: row.createdAt.toISOString(),
    lastMessageAt: row.lastMessageAt.toISOString(),
    archivedAt: iso(row.archivedAt),
    messageCount: row.messages.length,
  };
  if (!readable) return { ...base, title: null, messages: [], withheld: 'no_current_access' };
  return {
    ...base,
    title: row.title,
    messages: row.messages
      .filter((message) => message.role !== 'SYSTEM')
      .map((message) => ({
        id: message.id,
        role: message.role.toLowerCase(),
        createdAt: message.createdAt.toISOString(),
        summary: message.isSummary,
        ...(MESSAGE_ROLES_WITH_TEXT.has(message.role)
          ? { content: message.content }
          : { tool: message.toolName, content: null }),
      })),
  };
}

export interface AiRunRow {
  id: string;
  kind: string;
  status: string;
  workspaceId: string;
  documentId: string | null;
  conversationId: string | null;
  provider: string;
  model: string;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  toolCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
  providerCostMicroUsd: number | null;
  estimatedCostMicroUsd: number | null;
  connectionId: string | null;
  billingScope: 'USER' | 'WORKSPACE' | 'SYSTEM' | null;
  routingReason: string | null;
  errorCode: string | null;
}

/**
 * A run of the built-in AI by its numbers: model, time, tokens, cost. Never
 * the prompt or the answer (the answer is in the conversation), and never
 * the reasoning, which no row holds in the first place (ADR-087).
 */
export function aiRunRecord(row: AiRunRow): JsonRecord {
  return {
    id: row.id,
    kind: row.kind.toLowerCase(),
    status: row.status.toLowerCase(),
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    conversationId: row.conversationId,
    provider: row.provider,
    model: row.model,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    durationMs: row.durationMs,
    toolCalls: row.toolCalls,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedInputTokens: row.cachedInputTokens,
    reasoningTokens: row.reasoningTokens,
    costMicroUsd: row.providerCostMicroUsd ?? row.estimatedCostMicroUsd,
    costEstimated: row.providerCostMicroUsd === null && row.estimatedCostMicroUsd !== null,
    // Who paid (issue #406, stage 4): the scope and why, and the connection
    // only when it is one of the person's own, which `ai-connections.json`
    // names. A workspace's or the deployment's connection is not theirs.
    billingScope: row.billingScope,
    routingReason: row.routingReason,
    connectionId: row.billingScope === 'USER' ? row.connectionId : null,
    errorCode: row.errorCode,
  };
}

// ---------------------------------------------------------------------------
// Devices, notifications, calendars, files
// ---------------------------------------------------------------------------

export interface PushDeviceRow {
  id: string;
  label: string;
  endpoint: string;
  kinds: string[];
  createdAt: Date;
  lastSeenAt: Date;
  lastDeliveredAt: Date | null;
}

/** The host of a push address: which service, never the address itself, which is a capability. */
function pushServiceOf(endpoint: string): string | null {
  try {
    return new URL(endpoint).host;
  } catch {
    // Not an address at all: nothing to name.
    return null;
  }
}

/** A device by its label and the push service it uses; its address and keys stay behind. */
export function pushDeviceRecord(row: PushDeviceRow): JsonRecord {
  return {
    id: row.id,
    label: row.label,
    pushService: pushServiceOf(row.endpoint),
    kinds: row.kinds.map((kind) => kind.toLowerCase()),
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    lastDeliveredAt: iso(row.lastDeliveredAt),
  };
}

export interface NotificationPreferenceRow {
  kind: string;
  channel: string;
  mode: string;
  updatedAt: Date;
}

export function notificationPreferenceRecord(row: NotificationPreferenceRow): JsonRecord {
  return {
    kind: row.kind.toLowerCase(),
    channel: row.channel.toLowerCase(),
    mode: row.mode.toLowerCase(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface CalendarAccountRow {
  id: string;
  workspaceId: string;
  provider: string;
  displayName: string;
  username: string;
  baseUrl: string | null;
  credentialRef: string | null;
  enabled: boolean;
  lastSyncedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A calendar connection without its secret: neither the encrypted password
 * nor the name of the deployment's credential it may stand on.
 */
export function calendarAccountRecord(row: CalendarAccountRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    provider: row.provider.toLowerCase(),
    displayName: row.displayName,
    username: row.username,
    serverUrl: row.baseUrl,
    ownPassword: row.credentialRef === null,
    enabled: row.enabled,
    lastSyncedAt: iso(row.lastSyncedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface AiConnectionRow {
  id: string;
  provider: string;
  label: string;
  hint: string;
  status: string;
  purposes: string[];
  createdAt: Date;
  updatedAt: Date;
  lastUsedAt: Date | null;
  statusChangedAt: Date | null;
}

/**
 * One of the person's own AI provider connections (issue #406, stage 3):
 * what it is called, which provider, the hint of four characters every
 * screen already shows, its status and purposes, and the order it stands in.
 * Never the key, its ciphertext or what it is bound to.
 */
export function aiConnectionRecord(row: AiConnectionRow, route: readonly string[]): JsonRecord {
  const position = route.indexOf(row.id);
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    keyHint: row.hint,
    status: row.status.toLowerCase(),
    purposes: [...row.purposes],
    chatOrder: position === -1 ? null : position + 1,
    lastUsedAt: iso(row.lastUsedAt),
    statusChangedAt: iso(row.statusChangedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface UploadRow {
  id: string;
  workspaceId: string;
  documentId: string | null;
  conversationId: string | null;
  filename: string;
  mimeType: string;
  byteSize: number;
  createdAt: Date;
}

/**
 * A file the person uploaded, as a line in a list. The bytes stay in the
 * storage: an archive of every file would be built in memory and could be
 * any size, so each line names the download route instead, which asks for
 * the reader's access again when it is followed.
 */
export function uploadRecord(row: UploadRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    conversationId: row.conversationId,
    filename: row.filename,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    createdAt: row.createdAt.toISOString(),
    downloadPath: `/api/attachments/${row.id}/download`,
  };
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export interface PageEntry {
  documentId: string;
  workspaceId: string;
  workspaceSlug: string;
  title: string;
  type: string;
  createdAt: Date;
  updatedAt: Date;
  archived: boolean;
  /**
   * How the person reaches the page now: as a member of its workspace, or
   * through a live share of a workspace they are no member of (stage 4 of
   * issue #150). Only pages they created either way.
   */
  access: 'membership' | 'share';
}

/** The archive path of a page's Markdown: by workspace, then by title, with the id to keep it unique. */
export function pagePath(page: PageEntry, filename: string): string {
  const slug = safeSegment(page.workspaceSlug, 'workspace');
  const base = safeSegment(filename.replace(/\.md$/u, ''), 'seite');
  return `pages/${slug}/${base}-${page.documentId}.md`;
}

/** A path segment made of letters, digits, `-` and `_` only, never empty and never `..`. */
function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    .normalize('NFC')
    .replace(/[^\p{Letter}\p{Number}_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

export type PageOutcome = { path: string } | { skipped: 'no_access' | 'not_text' | 'failed' };

export function pageRecord(page: PageEntry, outcome: PageOutcome): JsonRecord {
  const readable = !('skipped' in outcome) || outcome.skipped !== 'no_access';
  return {
    documentId: page.documentId,
    workspaceId: page.workspaceId,
    // A page the person may no longer read keeps its title to itself.
    title: readable ? page.title : null,
    type: page.type.toLowerCase(),
    createdAt: page.createdAt.toISOString(),
    updatedAt: page.updatedAt.toISOString(),
    inTrash: page.archived,
    access: page.access,
    ...('path' in outcome ? { file: outcome.path } : { skipped: outcome.skipped }),
  };
}

/** Reading answers out (ADR-143): the consent and the choices, or that there are none. */
export function readingOutRecord(row: SpeechProfile | null): JsonRecord {
  return {
    consent:
      row === null || row.consentAt === null
        ? null
        : {
            provider: row.consentProvider,
            model: row.consentModel,
            account: row.consentAccount?.toLowerCase() ?? null,
            grantedAt: row.consentAt.toISOString(),
          },
    voiceId: row?.voiceId ?? null,
    voiceName: row?.voiceName ?? null,
    telegram: row?.telegram.toLowerCase() ?? null,
  };
}
