/**
 * Records of a personal data export added in stage 4 of issue #150: the
 * person's own arrangements (favourites, saved queries, templates, date
 * reminders), the messages addressed to or sent by them, and the receipts the
 * system keeps about what they did (ADR-128, addendum 2026-12-17).
 *
 * The rules of `records.ts` hold here unchanged: every builder copies the
 * fields it names and nothing else, another person appears as an id at most,
 * and text that belongs to a workspace the person can no longer read is left
 * out with `withheld: no_current_access`.
 */
import { type JsonRecord, type JsonValue } from './records';

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;

const WITHHELD = { withheld: 'no_current_access' } as const;

/** A JSON column read back as plain JSON, `null` for anything that is not. */
export function jsonColumn(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

/**
 * What the person can read now: the workspaces they are a member of, and the
 * pages a live share reaches in workspaces they are not (ADR-044). A record
 * about a page or a workspace outside both keeps the person's own words and
 * loses the workspace's.
 */
export interface ExportAccess {
  workspaces: ReadonlySet<string>;
  sharedPages: ReadonlySet<string>;
}

export function canRead(
  access: ExportAccess,
  workspaceId: string,
  documentId?: string | null,
): boolean {
  if (access.workspaces.has(workspaceId)) return true;
  return documentId !== undefined && documentId !== null && access.sharedPages.has(documentId);
}

// ---------------------------------------------------------------------------
// The person's own arrangements
// ---------------------------------------------------------------------------

export interface FavoriteRow {
  id: string;
  documentId: string;
  createdAt: Date;
  document: { workspaceId: string; title: string };
}

/** A favourite by its page and the order it stands in; the title only while the page can be read. */
export function favoriteRecord(
  row: FavoriteRow,
  position: number,
  access: ExportAccess,
): JsonRecord {
  const readable = canRead(access, row.document.workspaceId, row.documentId);
  return {
    documentId: row.documentId,
    workspaceId: row.document.workspaceId,
    title: readable ? row.document.title : null,
    position,
    createdAt: row.createdAt.toISOString(),
    ...(readable ? {} : WITHHELD),
  };
}

export interface OverviewPinRow {
  id: string;
  workspaceId: string;
  kind: string;
  documentId: string | null;
  viewId: string | null;
  savedQueryId: string | null;
  blockId: string | null;
  size: string;
  hidden: boolean;
  anchor: string | null;
  position: number;
  createdAt: Date;
}

/**
 * A box pinned to a start page (issue #432): what it points at, by id only,
 * and where it stands. A box holds no content, so neither does its record.
 */
export function overviewPinRecord(row: OverviewPinRow): JsonRecord {
  return {
    workspaceId: row.workspaceId,
    kind: row.kind,
    documentId: row.documentId,
    viewId: row.viewId,
    savedQueryId: row.savedQueryId,
    blockId: row.blockId,
    size: row.size,
    hidden: row.hidden,
    after: row.anchor,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface SavedQueryRow {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  icon: string | null;
  iconColor: string | null;
  definition: unknown;
  display: unknown;
  inSidebar: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A saved search, smart view or query block the person created (ADR-042).
 * The question is theirs wherever it stands; the answer is never stored and
 * so never exported. Pages it names appear as ids.
 */
export function savedQueryRecord(row: SavedQueryRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    icon: row.icon,
    iconColor: row.iconColor,
    smartView: row.inSidebar,
    definition: jsonColumn(row.definition),
    display: jsonColumn(row.display),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface TemplateRow {
  documentId: string;
  description: string | null;
  titlePattern: string | null;
  targetParentId: string | null;
  useCount: number;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  document: { workspaceId: string; title: string };
}

/**
 * A template on a page the person created (ADR-039). Its content is the
 * page's, which `pages/` carries; this is what makes it a template. A
 * template in a workspace the person can no longer read is named by id.
 */
export function templateRecord(row: TemplateRow, access: ExportAccess): JsonRecord {
  const readable = canRead(access, row.document.workspaceId, row.documentId);
  const base: JsonRecord = {
    documentId: row.documentId,
    workspaceId: row.document.workspaceId,
    useCount: row.useCount,
    lastUsedAt: iso(row.lastUsedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  if (!readable)
    return { ...base, title: null, description: null, titlePattern: null, ...WITHHELD };
  return {
    ...base,
    title: row.document.title,
    description: row.description,
    titlePattern: row.titlePattern,
    targetParentId: row.targetParentId,
  };
}

export interface DateReminderRow {
  id: string;
  leadMinutes: number;
  allDayHour: number;
  createdAt: Date;
  updatedAt: Date;
  property: {
    id: string;
    name: string;
    document: { id: string; workspaceId: string; title: string };
  };
  _count: { deliveries: number };
}

/** A reminder the person set on a date column (issue #372): the column, the lead, how often it fired. */
export function dateReminderRecord(row: DateReminderRow, access: ExportAccess): JsonRecord {
  const database = row.property.document;
  const readable = canRead(access, database.workspaceId, database.id);
  return {
    id: row.id,
    workspaceId: database.workspaceId,
    databaseId: database.id,
    databaseTitle: readable ? database.title : null,
    propertyId: row.property.id,
    propertyName: readable ? row.property.name : null,
    leadMinutes: row.leadMinutes,
    allDayHour: row.allDayHour,
    deliveries: row._count.deliveries,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(readable ? {} : WITHHELD),
  };
}

// ---------------------------------------------------------------------------
// Databases the person created, and the cells of rows they created
// ---------------------------------------------------------------------------

export interface DatabaseRow {
  id: string;
  workspaceId: string;
  title: string;
  properties: {
    id: string;
    name: string;
    type: string;
    description: string | null;
    config: unknown;
    options: { id: string; label: string; color: string }[];
  }[];
  views: {
    id: string;
    name: string;
    type: string;
    filters: unknown;
    sorts: unknown;
    groupByPropertyId: string | null;
    config: unknown;
  }[];
}

/**
 * The structure of a database the person created: columns with their options
 * and views. Its rows are pages; the cells of the rows the person created are
 * in `database-rows.json`.
 */
export function databaseRecord(row: DatabaseRow): JsonRecord {
  return {
    documentId: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    columns: row.properties.map((property) => ({
      id: property.id,
      name: property.name,
      type: property.type.toLowerCase(),
      description: property.description,
      config: jsonColumn(property.config),
      options: property.options.map((option) => ({
        id: option.id,
        label: option.label,
        color: option.color,
      })),
    })),
    views: row.views.map((view) => ({
      id: view.id,
      name: view.name,
      type: view.type.toLowerCase(),
      filters: jsonColumn(view.filters),
      sorts: jsonColumn(view.sorts),
      groupByPropertyId: view.groupByPropertyId,
      config: jsonColumn(view.config),
    })),
  };
}

export interface CellRow {
  documentId: string;
  textValue: string | null;
  numberValue: { toString(): string } | null;
  boolValue: boolean | null;
  dateValue: Date | null;
  dateEndValue: Date | null;
  dateAllDay: boolean | null;
  jsonValue: unknown;
  property: {
    id: string;
    name: string;
    type: string;
    documentId: string;
    options: { id: string; label: string }[];
  };
}

/** One cell's stored value as JSON; a choice is named by its label beside its id. */
function cellValue(row: CellRow): JsonValue {
  const type = row.property.type;
  if (type === 'SELECT' || type === 'MULTI_SELECT') {
    const ids = Array.isArray(row.jsonValue)
      ? row.jsonValue.filter((id): id is string => typeof id === 'string')
      : typeof row.textValue === 'string'
        ? [row.textValue]
        : [];
    const labels = new Map(row.property.options.map((option) => [option.id, option.label]));
    return ids.map((id) => ({ id, label: labels.get(id) ?? null }));
  }
  if (row.dateValue !== null) {
    return {
      start: row.dateValue.toISOString(),
      end: iso(row.dateEndValue),
      allDay: row.dateAllDay,
    };
  }
  if (row.numberValue !== null) return Number(row.numberValue.toString());
  if (row.boolValue !== null) return row.boolValue;
  if (row.textValue !== null) return row.textValue;
  return jsonColumn(row.jsonValue);
}

/**
 * The cells of one row the person created, by column. A person cell names
 * people by id only, a relation names rows by id, a file cell names
 * attachments by id: what the table stores, nothing resolved.
 */
export function databaseRowRecord(documentId: string, cells: readonly CellRow[]): JsonRecord {
  const databaseId = cells[0]?.property.documentId ?? null;
  return {
    documentId,
    databaseId,
    cells: cells.map((cell) => ({
      columnId: cell.property.id,
      column: cell.property.name,
      type: cell.property.type.toLowerCase(),
      value: cellValue(cell),
    })),
  };
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export interface AgentMessageRow {
  id: string;
  workspaceId: string;
  senderId: string;
  recipientId: string;
  subject: string;
  body: string;
  client: string;
  projectKey: string | null;
  documentId: string | null;
  readAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

/**
 * A message between agent accounts (ADR-047) that the person sent or that
 * was addressed to them. Both are theirs to see; the other side appears as
 * an id.
 */
export function agentMessageRecord(row: AgentMessageRow, userId: string): JsonRecord {
  const sent = row.senderId === userId;
  const received = row.recipientId === userId;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    direction: sent && received ? 'to_self' : sent ? 'sent' : 'received',
    counterpartId: sent ? row.recipientId : row.senderId,
    subject: row.subject,
    body: row.body,
    client: row.client,
    projectKey: row.projectKey,
    documentId: row.documentId,
    readAt: iso(row.readAt),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export interface MemberMessageRow {
  id: string;
  senderId: string;
  recipientId: string;
  sentAt: Date;
}

/** A member-to-member push (issue #394): the table holds who and when, never the text. */
export function memberMessageRecord(row: MemberMessageRow, userId: string): JsonRecord {
  const sent = row.senderId === userId;
  return {
    id: row.id,
    direction: sent ? 'sent' : 'received',
    counterpartId: sent ? row.recipientId : row.senderId,
    sentAt: row.sentAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Receipts the system keeps about the person
// ---------------------------------------------------------------------------

export interface InvitationRow {
  id: string;
  workspaceId: string | null;
  workspaceRole: string | null;
  role: string;
  invitedById: string;
  acceptedById: string | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  declinedAt: Date | null;
  createdAt: Date;
}

/**
 * An invitation the person sent or accepted. The invitee's address is the
 * invitee's, so a sent invitation is named without it; the account that
 * accepted it appears as an id.
 */
export function invitationRecord(row: InvitationRow, userId: string): JsonRecord {
  return {
    id: row.id,
    direction: row.invitedById === userId ? 'sent' : 'accepted',
    workspaceId: row.workspaceId,
    workspaceRole: row.workspaceRole?.toLowerCase() ?? null,
    role: row.role.toLowerCase(),
    acceptedById: row.invitedById === userId ? row.acceptedById : null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    acceptedAt: iso(row.acceptedAt),
    revokedAt: iso(row.revokedAt),
    declinedAt: iso(row.declinedAt),
  };
}

export interface AuditEntryRow {
  id: string;
  workspaceId: string;
  action: string;
  targetType: string;
  targetId: string;
  createdAt: Date;
}

/**
 * An entry of the audit log the person caused: what, on which kind of thing,
 * when. Never its metadata, which can hold another person's address or the
 * title of a page the person cannot read (docs/privacy-data-lifecycle.md).
 */
export function auditEntryRecord(row: AuditEntryRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface AgentSessionRow {
  id: string;
  clientLabel: string | null;
  transport: string | null;
  startedAt: Date;
  lastSeenAt: Date;
}

/** An agent session (ADR-022) by its client and times; never the credential it came with. */
export function agentSessionRecord(row: AgentSessionRow): JsonRecord {
  return {
    id: row.id,
    client: row.clientLabel,
    transport: row.transport,
    startedAt: row.startedAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
  };
}

export interface MemoryCheckpointRow {
  id: string;
  workspaceId: string;
  sessionId: string;
  client: string;
  projectKey: string;
  messageCount: number;
  evidenceChars: number;
  documentId: string | null;
  createdAt: Date;
}

/** A receipt that a session was saved before compaction (ADR-046): counts, never message text. */
export function memoryCheckpointRecord(row: MemoryCheckpointRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    sessionId: row.sessionId,
    client: row.client,
    projectKey: row.projectKey,
    messageCount: row.messageCount,
    evidenceChars: row.evidenceChars,
    noteDocumentId: row.documentId,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface NotionImportRow {
  id: string;
  workspaceId: string;
  sourceFilename: string;
  sourceBytes: number;
  rootDocumentId: string | null;
  status: string;
  errorCode: string | null;
  plannedEntries: number;
  importedEntries: number;
  failedEntries: number;
  skippedEntries: number;
  createdAt: Date;
  finishedAt: Date | null;
}

/** A Notion import the person started (ADR-115): the file, the outcome, the counts. */
export function notionImportRecord(row: NotionImportRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    sourceFilename: row.sourceFilename,
    sourceBytes: row.sourceBytes,
    rootDocumentId: row.rootDocumentId,
    status: row.status.toLowerCase(),
    errorCode: row.errorCode,
    planned: row.plannedEntries,
    imported: row.importedEntries,
    failed: row.failedEntries,
    skipped: row.skippedEntries,
    createdAt: row.createdAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  };
}

export interface RenderTemplateRow {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  renderer: string;
  source: string | null;
  variables: unknown;
  createdAt: Date;
  updatedAt: Date;
}

/** A render template the person wrote (ADR-026), with its source. */
export function renderTemplateRecord(row: RenderTemplateRow): JsonRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    renderer: row.renderer.toLowerCase(),
    source: row.source,
    variables: jsonColumn(row.variables),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
