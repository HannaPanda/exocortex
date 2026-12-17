/**
 * The HTTP half of the seed (issue #181): everything the suite needs that a
 * person makes at the browser, made over the API as that person.
 *
 * The database half (accounts, workspaces, memberships) ran just before this,
 * from `lab.sh test`. Every run creates fresh pages, shares and tokens, so a
 * revocation case of an earlier run can never leave this one without its
 * starting point.
 */
import { randomBytes } from 'node:crypto';

import { type LabFixtures, type LabToken, writeFixtures } from '../src/fixtures';
import { LAB_WORKSPACES } from '../src/lab-constants.mjs';
import {
  emailOf,
  expectStatus,
  labRequest,
  type LabUserKey,
  type Principal,
  signIn,
} from '../src/lab-http';

const USERS: LabUserKey[] = ['admin', 'ownerA', 'memberA', 'leaverA', 'victimA', 'guest', 'ownerB'];

function workspaceId(key: 'alpha' | 'beta'): string {
  const workspace = LAB_WORKSPACES.find((candidate) => candidate.key === key);
  if (workspace === undefined) throw new Error(`Unknown lab workspace ${key}`);
  return workspace.id;
}

async function createPage(
  as: Principal,
  workspace: string,
  title: string,
  parentId: string | null = null,
  type: 'PAGE' | 'COLLECTION' = 'PAGE',
): Promise<string> {
  const response = await labRequest<{ id: string }>(
    as,
    'POST',
    `/api/workspaces/${workspace}/documents`,
    { body: { title, parentId, type } },
  );
  return expectStatus(response, 201).id;
}

interface Upload {
  workspace: string;
  documentId: string;
  filename: string;
  type: string;
  content: string;
}

async function upload(as: Principal, file: Upload): Promise<string> {
  const form = new FormData();
  // The page first: the server reads form fields that precede the file.
  form.append('documentId', file.documentId);
  form.append('file', new Blob([file.content], { type: file.type }), file.filename);
  const response = await labRequest<{ attachment: { id: string } }>(
    as,
    'POST',
    `/api/workspaces/${file.workspace}/attachments`,
    { rawBody: form },
  );
  return expectStatus(response, 200, 201).attachment.id;
}

async function createToken(
  as: Principal,
  name: string,
  scopes: string[],
  pageScopes: { documentId: string; scope: 'SUBTREE' | 'PAGE_ONLY' }[] = [],
): Promise<LabToken> {
  const response = await labRequest<{ token: { id: string }; secret: string }>(
    as,
    'POST',
    '/api/me/api-tokens',
    { body: { name, scopes, pageScopes } },
  );
  const created = expectStatus(response, 201);
  return { id: created.token.id, secret: created.secret };
}

/** A harmless SVG: the point of #177 is how it is served, not what is in it. */
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>';

export default async function globalSetup(): Promise<void> {
  const sessions = {} as Record<LabUserKey, string>;
  const principals = {} as Record<LabUserKey, Principal>;
  for (const user of USERS) {
    const principal = await signIn(user);
    principals[user] = principal;
    if (principal.kind === 'cookie') sessions[user] = principal.cookie;
  }
  const owner = principals.ownerA;
  const alpha = workspaceId('alpha');
  const beta = workspaceId('beta');
  const run = randomBytes(3).toString('hex');

  const alphaRoot = await createPage(owner, alpha, `Alpha Root ${run}`);
  const alphaShared = await createPage(owner, alpha, `Alpha Shared ${run}`, alphaRoot);
  const alphaSharedChild = await createPage(owner, alpha, `Alpha Shared Child ${run}`, alphaShared);
  const alphaPrivate = await createPage(owner, alpha, `Alpha Private ${run}`, alphaRoot);
  const alphaPublic = await createPage(owner, alpha, `Alpha Public ${run}`);
  const betaPrivate = await createPage(principals.ownerB, beta, `Beta Private ${run}`);

  const databaseId = await createPage(
    owner,
    alpha,
    `Alpha Database ${run}`,
    alphaRoot,
    'COLLECTION',
  );
  const row = expectStatus(
    await labRequest<{ document: { id: string } }>(
      owner,
      'POST',
      `/api/documents/${databaseId}/rows`,
      {
        body: { title: `Row ${run}` },
      },
    ),
    201,
  );

  const comment = expectStatus(
    await labRequest<{ comment: { id: string } }>(
      owner,
      'POST',
      `/api/documents/${alphaPrivate}/comments`,
      { body: { body: `Comment ${run}` } },
    ),
    201,
  );

  const textAttachment = await upload(owner, {
    workspace: alpha,
    documentId: alphaPrivate,
    filename: 'notes.txt',
    type: 'text/plain',
    content: `Private ${run}\n`,
  });
  const svg = { workspace: alpha, type: 'image/svg+xml', content: SVG };
  const svgAttachment = await upload(owner, {
    ...svg,
    documentId: alphaPrivate,
    filename: 'shape.svg',
  });
  const publicSvg = await upload(owner, {
    ...svg,
    documentId: alphaPublic,
    filename: 'public.svg',
  });

  const guestShare = expectStatus(
    await labRequest<{ share: { id: string } }>(
      owner,
      'POST',
      `/api/documents/${alphaShared}/shares`,
      {
        body: { kind: 'USER', email: emailOf('guest'), permission: 'READ', scope: 'SUBTREE' },
      },
    ),
    201,
  );
  const publicShare = expectStatus(
    await labRequest<{ share: { id: string; token: string | null } }>(
      owner,
      'POST',
      `/api/documents/${alphaPublic}/shares`,
      { body: { kind: 'PUBLIC_LINK', permission: 'READ', scope: 'PAGE_ONLY' } },
    ),
    201,
  );
  if (publicShare.share.token === null)
    throw new Error('The public link came back without a token');

  const conversation = expectStatus(
    await labRequest<{ conversation: { id: string } }>(owner, 'POST', '/api/ai/conversations', {
      body: { workspaceId: alpha, documentId: alphaPrivate },
    }),
    201,
  );
  const message = expectStatus(
    await labRequest<{ run: { id: string } | null }>(
      owner,
      'POST',
      `/api/ai/conversations/${conversation.conversation.id}/messages`,
      { body: { content: `Hello from run ${run}` } },
    ),
    201,
  );
  if (message.run === null) throw new Error('The chat message started no run');

  const accountExport = expectStatus(
    await labRequest<{ id: string }>(owner, 'POST', '/api/me/data-exports'),
    201,
  );

  // A provider key that no provider issued: the lab has no way out to try
  // it, and the case is about who may reach the row, not about the key.
  const aiConnection = expectStatus(
    await labRequest<{ connection: { id: string } }>(owner, 'POST', '/api/me/ai-connections', {
      body: {
        provider: 'openrouter',
        label: 'Lab key',
        secret: `lab-${randomBytes(24).toString('hex')}`,
      },
    }),
    201,
  );

  const fixtures: LabFixtures = {
    workspaces: { alpha, beta },
    sessions,
    pages: { alphaRoot, alphaShared, alphaSharedChild, alphaPrivate, alphaPublic, betaPrivate },
    database: { id: databaseId, rowId: row.document.id },
    comment: { id: comment.comment.id, documentId: alphaPrivate },
    attachments: { text: textAttachment, svg: svgAttachment, publicSvg },
    conversation: { id: conversation.conversation.id, runId: message.run.id },
    accountExport: { id: accountExport.id },
    aiConnection: { id: aiConnection.connection.id },
    shares: { guestShareId: guestShare.share.id, publicToken: publicShare.share.token },
    tokens: {
      read: await createToken(owner, `lab read ${run}`, ['read']),
      propose: await createToken(owner, `lab propose ${run}`, ['propose']),
      write: await createToken(owner, `lab write ${run}`, ['write']),
      confined: await createToken(
        owner,
        `lab confined ${run}`,
        ['write'],
        [{ documentId: alphaShared, scope: 'SUBTREE' }],
      ),
      mcp: await createToken(owner, `lab mcp ${run}`, ['write']),
    },
  };
  writeFixtures(fixtures);
}
