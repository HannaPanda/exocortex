/**
 * The query keys the frontend domains share.
 *
 * One definition rather than one per module: a key is only useful because two
 * places agree on it -- the module that reads it and the mutation elsewhere
 * that invalidates it. A domain whose keys nobody else touches keeps them in
 * its own file instead (`shareKeys`, `templateKeys` and the rest).
 */
export const queryKeys = {
  session: ['session'] as const,
  workspaces: ['workspaces'] as const,
  workspaceDetail: (workspaceId: string) => ['workspace', workspaceId, 'detail'] as const,
  /** Members by name only, for a Person picker (issue #314). */
  workspacePeople: (workspaceId: string) => ['workspace', workspaceId, 'people'] as const,
  documentTree: (workspaceId: string) => ['workspace', workspaceId, 'tree'] as const,
  /**
   * The tree without database rows (issue #221). Below `documentTree` on
   * purpose: invalidating the tree reaches this one too, and an optimistic
   * move finds both through the shared prefix.
   */
  documentTreeWithRowCounts: (workspaceId: string) =>
    ['workspace', workspaceId, 'tree', 'row-counts'] as const,
  workspaceOverview: (workspaceId: string) => ['workspace', workspaceId, 'overview'] as const,
  workspaceSettings: (workspaceId: string) => ['workspace', workspaceId, 'settings'] as const,
  workspaceCredentials: (workspaceId: string) => ['workspace', workspaceId, 'credentials'] as const,
  externalMcpServers: (workspaceId: string) => ['workspace', workspaceId, 'mcp-servers'] as const,
  trash: (workspaceId: string) => ['workspace', workspaceId, 'trash'] as const,
  deletedFiles: (workspaceId: string) => ['workspace', workspaceId, 'deleted-files'] as const,
  document: (documentId: string) => ['document', documentId] as const,
  search: (workspaceId: string, query: string) =>
    ['workspace', workspaceId, 'search', query] as const,
  documentLinks: (documentId: string) => ['document', documentId, 'links'] as const,
  documentActivity: (documentId: string) => ['document', documentId, 'activity'] as const,
  documentDiff: (documentId: string, snapshotId: string, against: string) =>
    ['document', documentId, 'diff', snapshotId, against] as const,
  documentRelated: (documentId: string) => ['document', documentId, 'related'] as const,
  /** The page history of issue #235; the prefix every page of it shares. */
  documentHistory: (documentId: string) => ['document', documentId, 'history'] as const,
  snapshotContent: (documentId: string, snapshotId: string) =>
    ['document', documentId, 'snapshot', snapshotId] as const,
  /** Every resolved reference of a workspace; the prefix all of them share. */
  pageLinks: (workspaceId: string) => ['workspace', workspaceId, 'page-link'] as const,
  pageLink: (workspaceId: string, reference: { documentId?: string | null; title?: string }) =>
    [
      'workspace',
      workspaceId,
      'page-link',
      reference.documentId ?? '',
      (reference.title ?? '').toLowerCase(),
    ] as const,
  aiRun: (runId: string) => ['ai-run', runId] as const,
};
