import { describe, expect, it } from 'vitest';

import { pruneTestData, type TestDataStore, type WorkspaceCandidate } from './prune-test-data';

const cutoff = new Date('2026-12-01T00:00:00.000Z');

interface Recorded {
  store: TestDataStore;
  writes: string[];
  lines: string[];
}

function recordingStore(
  overrides: {
    signingKeys?: string[];
    oauthClients?: { id: string; name: string | null }[];
    workspaces?: WorkspaceCandidate[];
    objectKeys?: string[];
  } = {},
): Recorded {
  const writes: string[] = [];
  const lines: string[] = [];
  const store: TestDataStore = {
    findSigningKeys: () => Promise.resolve(overrides.signingKeys ?? ['jwks-test-1']),
    findOauthClients: () =>
      Promise.resolve(overrides.oauthClients ?? [{ id: 'client-1', name: 'E2E Connector 42' }]),
    findWorkspaceCandidates: () =>
      Promise.resolve(
        overrides.workspaces ?? [
          {
            id: 'ws-test',
            name: 'Collab',
            documentCount: 3,
            memberEmails: ['a@exocortex.test', 'b@exocortex.test'],
          },
          {
            id: 'ws-real',
            name: 'Shared',
            documentCount: 9,
            memberEmails: ['a@exocortex.test', 'person@example.org'],
          },
        ],
      ),
    findAttachmentKeys: () => Promise.resolve(overrides.objectKeys ?? ['obj-1', 'obj-1-preview']),
    countTestAccounts: () => Promise.resolve(2),
    deleteSigningKeys: (ids) => {
      writes.push(`signing keys ${ids.join(',')}`);
      return Promise.resolve(ids.length);
    },
    deleteOauthClients: (ids) => {
      writes.push(`oauth clients ${ids.join(',')}`);
      return Promise.resolve(ids.length);
    },
    deleteObject: (key) => {
      writes.push(`object ${key}`);
      return Promise.resolve();
    },
    deleteWorkspaces: (ids) => {
      writes.push(`workspaces ${ids.join(',')}`);
      return Promise.resolve(ids.length);
    },
    deleteOrphanTestAccounts: () => {
      writes.push('orphan accounts');
      return Promise.resolve(1);
    },
  };
  return { store, writes, lines };
}

describe('pruneTestData', () => {
  it('writes nothing in a dry run, in any step, and names everything it would remove (#359)', async () => {
    const { store, writes, lines } = recordingStore();

    const result = await pruneTestData(store, { cutoff, dryRun: true }, (line) => lines.push(line));

    expect(writes).toEqual([]);
    expect(result.signingKeysRemoved).toBe(0);
    expect(result.oauthClientsRemoved).toBe(0);
    const output = lines.join('\n');
    expect(output).toContain('would remove test signing key jwks-test-1');
    expect(output).toContain('would remove test OAuth client client-1 "E2E Connector 42"');
    expect(output).toContain('would prune ws-test "Collab"');
    expect(output).not.toContain('ws-real');
    expect(output).toContain('Nothing deleted.');
  });

  it('writes nothing in a dry run when only keys and clients are left over', async () => {
    const { store, writes, lines } = recordingStore({ workspaces: [] });

    await pruneTestData(store, { cutoff, dryRun: true }, (line) => lines.push(line));

    expect(writes).toEqual([]);
    expect(lines.join('\n')).toContain('1 signing keys, 1 OAuth clients, 0 workspaces');
  });

  it('removes exactly what the plan named in a real run, objects before their workspace', async () => {
    const { store, writes } = recordingStore();

    await pruneTestData(store, { cutoff, dryRun: false }, () => undefined);

    expect(writes).toEqual([
      'signing keys jwks-test-1',
      'oauth clients client-1',
      'object obj-1',
      'object obj-1-preview',
      'workspaces ws-test',
      'orphan accounts',
    ]);
  });

  it('never deletes a workspace with a real member or a row outside the recognition rule', async () => {
    const { store, writes } = recordingStore({
      signingKeys: ['jwks-real', 'jwks-test-2'],
      oauthClients: [
        { id: 'client-real', name: 'Claude' },
        { id: 'client-unnamed', name: null },
        { id: 'client-test', name: 'E2E Connector 7' },
      ],
      workspaces: [
        {
          id: 'ws-real',
          name: 'Docs',
          documentCount: 1,
          memberEmails: ['person@example.org', 'a@exocortex.test'],
        },
        { id: 'ws-empty', name: 'Nobody', documentCount: 0, memberEmails: [] },
      ],
    });

    await pruneTestData(store, { cutoff, dryRun: false }, () => undefined);

    expect(writes).toEqual(['signing keys jwks-test-2', 'oauth clients client-test']);
  });

  it('says there is nothing to prune and writes nothing when nothing matches', async () => {
    const { store, writes, lines } = recordingStore({
      signingKeys: [],
      oauthClients: [],
      workspaces: [],
    });

    await pruneTestData(store, { cutoff, dryRun: false }, (line) => lines.push(line));

    expect(writes).toEqual([]);
    expect(lines.join('\n')).toContain('Nothing to prune');
  });
});
