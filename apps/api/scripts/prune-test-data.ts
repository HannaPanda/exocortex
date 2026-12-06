/**
 * What `delete-test-data.ts` decides, without a database underneath it.
 *
 * The sweep runs in two phases, and the split is the point (issue #359): first
 * every step only reads and builds a plan, then, and only without `--dry-run`,
 * the plan is carried out. Until then the signing keys and OAuth clients were
 * deleted inline, before the dry-run check further down, so a dry run removed
 * them anyway. With the phases apart there is one place where anything is
 * written, and a dry run never reaches it.
 *
 * A deletion removes exactly the rows the plan listed, by id, and repeats the
 * recognition rule beside the id, so a row cannot be deleted that the dry run
 * would not have named.
 */

/** Reserved by RFC 6761: no real account can ever be here. */
export const TEST_EMAIL_SUFFIX = '@exocortex.test';

/** The ids `mcp.service.integration.test.ts` gives the keys it publishes. */
export const TEST_SIGNING_KEY_PREFIX = 'jwks-test-';

/** The name `oauth-connector.spec.ts` gives the clients it registers. */
export const TEST_OAUTH_CLIENT_PREFIX = 'E2E Connector';

export interface WorkspaceCandidate {
  id: string;
  name: string;
  documentCount: number;
  memberEmails: string[];
}

/**
 * The narrow surface the sweep needs. Every `find*` and `count*` method reads;
 * every `delete*` method writes. The script backs it with Prisma and S3, the
 * test with a recorder.
 */
export interface TestDataStore {
  findSigningKeys(cutoff: Date): Promise<string[]>;
  findOauthClients(cutoff: Date): Promise<{ id: string; name: string | null }[]>;
  /** Workspaces older than the cutoff with at least one test member. */
  findWorkspaceCandidates(cutoff: Date): Promise<WorkspaceCandidate[]>;
  findAttachmentKeys(workspaceIds: string[]): Promise<string[]>;
  countTestAccounts(cutoff: Date): Promise<number>;

  deleteSigningKeys(ids: string[]): Promise<number>;
  deleteOauthClients(ids: string[]): Promise<number>;
  deleteObject(key: string): Promise<void>;
  deleteWorkspaces(ids: string[]): Promise<number>;
  /** Test accounts older than the cutoff with no membership and no page. */
  deleteOrphanTestAccounts(cutoff: Date): Promise<number>;
}

export interface PruneOptions {
  cutoff: Date;
  dryRun: boolean;
}

export interface PrunePlan {
  signingKeyIds: string[];
  oauthClients: { id: string; name: string | null }[];
  workspaces: WorkspaceCandidate[];
  /** Workspaces with a test member and a real one: never touched. */
  sparedWorkspaces: number;
  objectKeys: string[];
  /** Test accounts older than the cutoff; the run removes the unreferenced ones. */
  testAccounts: number;
}

/** Reads only. */
export async function planPrune(store: TestDataStore, cutoff: Date): Promise<PrunePlan> {
  const signingKeyIds = (await store.findSigningKeys(cutoff)).filter((id) =>
    id.startsWith(TEST_SIGNING_KEY_PREFIX),
  );
  const oauthClients = (await store.findOauthClients(cutoff)).filter(
    (client) => client.name?.startsWith(TEST_OAUTH_CLIENT_PREFIX) === true,
  );

  const candidates = await store.findWorkspaceCandidates(cutoff);
  // One real member is enough to make a workspace somebody's, whoever else is
  // in it.
  const workspaces = candidates.filter(
    (workspace) =>
      workspace.memberEmails.length > 0 &&
      workspace.memberEmails.every((email) => email.endsWith(TEST_EMAIL_SUFFIX)),
  );
  const objectKeys =
    workspaces.length === 0
      ? []
      : await store.findAttachmentKeys(workspaces.map((workspace) => workspace.id));

  return {
    signingKeyIds,
    oauthClients,
    workspaces,
    sparedWorkspaces: candidates.length - workspaces.length,
    objectKeys,
    testAccounts: await store.countTestAccounts(cutoff),
  };
}

function describePlan(plan: PrunePlan, dryRun: boolean, log: (line: string) => void): void {
  const verb = dryRun ? 'would remove' : 'remove';
  for (const id of plan.signingKeyIds) {
    log(`${verb} test signing key ${id}`);
  }
  for (const client of plan.oauthClients) {
    log(`${verb} test OAuth client ${client.id} "${client.name ?? ''}"`);
  }
  if (plan.sparedWorkspaces > 0) {
    log(`${plan.sparedWorkspaces} workspaces have a real member and are left alone.`);
  }
  for (const workspace of plan.workspaces) {
    log(
      `${dryRun ? 'would prune' : 'prune'} ${workspace.id} "${workspace.name}" ` +
        `(${workspace.documentCount} pages)`,
    );
  }
}

export interface PruneResult {
  plan: PrunePlan;
  signingKeysRemoved: number;
  oauthClientsRemoved: number;
  workspacesRemoved: number;
  objectsRemoved: number;
  objectsFailed: number;
  accountsRemoved: number;
}

/**
 * The whole sweep. With `dryRun` it reads, prints the plan and returns before
 * the first write.
 */
export async function pruneTestData(
  store: TestDataStore,
  options: PruneOptions,
  log: (line: string) => void = console.log,
): Promise<PruneResult> {
  const plan = await planPrune(store, options.cutoff);
  describePlan(plan, options.dryRun, log);

  const nothing: PruneResult = {
    plan,
    signingKeysRemoved: 0,
    oauthClientsRemoved: 0,
    workspacesRemoved: 0,
    objectsRemoved: 0,
    objectsFailed: 0,
    accountsRemoved: 0,
  };

  if (
    plan.signingKeyIds.length === 0 &&
    plan.oauthClients.length === 0 &&
    plan.workspaces.length === 0
  ) {
    log(`Nothing to prune (test data older than ${options.cutoff.toISOString()}).`);
    return nothing;
  }

  if (options.dryRun) {
    log(
      `\nDry run: ${plan.signingKeyIds.length} signing keys, ${plan.oauthClients.length} OAuth ` +
        `clients, ${plan.workspaces.length} workspaces, ${plan.objectKeys.length} objects, ` +
        `up to ${plan.testAccounts} test accounts. Nothing deleted.`,
    );
    return nothing;
  }

  const result = { ...nothing };
  if (plan.signingKeyIds.length > 0) {
    result.signingKeysRemoved = await store.deleteSigningKeys(plan.signingKeyIds);
  }
  if (plan.oauthClients.length > 0) {
    result.oauthClientsRemoved = await store.deleteOauthClients(
      plan.oauthClients.map((client) => client.id),
    );
  }

  if (plan.workspaces.length > 0) {
    // Objects first, while the rows that name them still exist.
    for (const key of plan.objectKeys) {
      try {
        await store.deleteObject(key);
        result.objectsRemoved += 1;
      } catch (error) {
        result.objectsFailed += 1;
        log(`  object ${key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    result.workspacesRemoved = await store.deleteWorkspaces(
      plan.workspaces.map((workspace) => workspace.id),
    );

    /**
     * The accounts last, and only the ones that are now unreferenced. Only
     * after a workspace went, as before #359: an account that was already
     * without one is left for a person to look at.
     *
     * `Document.createdById` is a required reference, so an account that still
     * authored something cannot go, and must not: that would mean a real
     * workspace is holding a page a test account wrote, which is a thing to
     * look at rather than to delete around.
     */
    result.accountsRemoved = await store.deleteOrphanTestAccounts(options.cutoff);
  }
  const stubborn = result.workspacesRemoved > 0 ? await store.countTestAccounts(options.cutoff) : 0;

  log(
    `\n${result.signingKeysRemoved} test signing keys, ${result.oauthClientsRemoved} test OAuth ` +
      `clients, ${result.workspacesRemoved} workspaces pruned, ${result.accountsRemoved} test ` +
      `accounts, ${result.objectsRemoved} objects removed, ${result.objectsFailed} objects failed` +
      (stubborn > 0 ? `, ${stubborn} accounts kept (they still own content)` : ''),
  );
  return result;
}
