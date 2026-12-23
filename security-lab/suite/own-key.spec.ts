/**
 * Where the installation's key may not pay, nobody's work runs on it (issue
 * #418, ADR-156), seen from the outside.
 *
 * Beta switches `ai.deploymentKeyAllowed` off for itself and has no key. Every
 * kind of AI work a person can ask for over HTTP is asked for before and
 * after: before, the lab's offline mock answers on the deployment's
 * connection, after, nothing is asked and the answer says that a key of
 * one's own is missing. That a refused call sends no request at all, for
 * every purpose and for background work too, is what
 * `apps/worker/src/no-deployment-key.integration.test.ts` shows; the lab has
 * no provider to send one to.
 */
import { expect, test } from '@playwright/test';

import { expectRefused } from '../src/assertions';
import { fixtures } from '../src/fixtures';
import { eventually, expectStatus, labRequest, type Principal } from '../src/lab-http';

interface Run {
  id: string;
  status: string;
  errorCode: string | null;
}
interface Outcome {
  outcome: string;
  reason?: string;
}

const MISSING = 'own_key_required';
const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerB });
const beta = (): string => fixtures().workspaces.beta;

async function setWorkspace(body: Record<string, unknown>): Promise<void> {
  expectStatus(
    await labRequest(owner(), 'PATCH', `/api/workspaces/${beta()}/settings`, { body }),
    200,
  );
}

/** A chat in Beta with one message, and its run once it has ended. */
async function chat(): Promise<{ conversationId: string; run: Run }> {
  const { conversation } = expectStatus(
    await labRequest<{ conversation: { id: string } }>(owner(), 'POST', '/api/ai/conversations', {
      body: { workspaceId: beta() },
    }),
    201,
  );
  const message = expectStatus(
    await labRequest<{ run: Run | null }>(
      owner(),
      'POST',
      `/api/ai/conversations/${conversation.id}/messages`,
      { body: { content: 'Wer bezahlt das?' } },
    ),
    201,
  );
  let run = message.run;
  await eventually(
    async () => {
      run = (await labRequest<Run>(owner(), 'GET', `/api/ai/runs/${message.run?.id}`)).json;
      return run !== null && !['pending', 'running'].includes(run.status);
    },
    60_000,
    250,
  );
  if (run === null) throw new Error('The chat message started no run');
  return { conversationId: conversation.id, run };
}

async function outcome(path: string, body?: unknown): Promise<Outcome> {
  const response = await labRequest<Outcome & Record<string, Outcome>>(owner(), 'POST', path, {
    body,
  });
  const json = expectStatus(response, 200, 201);
  if (json === null) throw new Error(`${path} answered no JSON`);
  // Some routes wrap the outcome in a field of their own.
  return typeof json.outcome === 'string'
    ? json
    : (Object.values(json).find((value) => typeof value === 'object') ?? json);
}

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await setWorkspace({ reset: ['ai.deploymentKeyAllowed'] });
});

test('control: Beta’s work runs on the installation while its key may pay', async () => {
  const { run } = await chat();
  expect(run.status).toBe('completed');
});

test('nothing a person asks for runs on the installation once it may not', async () => {
  const { conversationId } = await chat();
  await setWorkspace({ 'ai.deploymentKeyAllowed': false });

  const { run } = await chat();
  expect(run).toMatchObject({ status: 'failed', errorCode: 'ai_connection_refused' });

  const title = await outcome(`/api/ai/conversations/${conversationId}/title-suggestion`);
  expect(title).toMatchObject({ outcome: 'failed', reason: MISSING });
  const icon = await outcome(`/api/documents/${fixtures().pages.betaPrivate}/icon/suggestions`);
  expect(icon).toMatchObject({ outcome: 'failed', reason: MISSING });
  // A search that finds nothing asks no model either way, so there has to be
  // something to find, and the index a moment to hold it.
  expectStatus(
    await labRequest(owner(), 'POST', `/api/documents/${fixtures().pages.betaPrivate}/content`, {
      body: { markdown: 'Der Zitronenfalter überwintert im Laub.', mode: 'replace' },
    }),
    200,
    201,
  );
  let answer: Outcome = { outcome: 'none' };
  await eventually(
    async () => {
      answer = await outcome(`/api/workspaces/${beta()}/search/answer`, { q: 'Zitronenfalter' });
      return answer.reason !== 'nothing_found';
    },
    20_000,
    500,
  );
  expect(answer).toMatchObject({ outcome: 'failed', reason: MISSING });
});

test('the state is readable, and only the workspace’s own people change it', async () => {
  const privacy = expectStatus(
    await labRequest<{ workspace: { deploymentKeyAllowed: boolean; workspaceKey: boolean } }>(
      owner(),
      'GET',
      `/api/me/ai-privacy?workspaceId=${beta()}`,
    ),
    200,
  );
  expect(privacy.workspace).toMatchObject({ deploymentKeyAllowed: false, workspaceKey: false });
  const credentials = expectStatus(
    await labRequest<{ deploymentKeyAllowed: boolean }>(
      owner(),
      'GET',
      `/api/workspaces/${beta()}/credentials`,
    ),
    200,
  );
  expect(credentials.deploymentKeyAllowed).toBe(false);

  const outsider: Principal = { kind: 'cookie', cookie: fixtures().sessions.ownerA };
  expectRefused(
    await labRequest(outsider, 'PATCH', `/api/workspaces/${beta()}/settings`, {
      body: { 'ai.deploymentKeyAllowed': true },
    }),
    'Alpha’s owner switching Beta’s key rule',
  );
});
