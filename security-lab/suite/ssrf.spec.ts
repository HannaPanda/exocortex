/**
 * #178: the address check holds when a name changes its answer (stage 3b of
 * issue #181, ADR-033).
 *
 * The lab's own target (`target/main.mjs`) is a name server and a web server
 * the suite controls, on two lab networks: an address the check counts as
 * public and a private one. Both exist only inside the lab; no case names a
 * host outside it. Every case asks about a name nobody asked before, reads the
 * target's log afterwards and decides by what reached it, not only by the
 * status the API chose:
 *
 *   - the control: a name that answers publicly passes the check, the request
 *     reaches the target, and the target saw it on its public address. Without
 *     it, every refusal below could be a lab that resolves nothing;
 *   - a name, an address or a redirect that leads into a private network is
 *     refused, and the target's private address saw nothing;
 *   - a name that answers publicly to the first question and privately to
 *     every later one -- the check, then the socket -- is refused at the
 *     socket, and the private address saw nothing (the fix of #178: the
 *     addresses judged are the addresses dialled).
 *
 * Three of the server's outgoing requests are asked: the URL upload
 * (`fetchRemoteFile`, which the page cover uses too), the link title (the
 * guarded fetch the external MCP client and the calendar share), and an
 * automation's webhook, sent by the worker (issue #63).
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { fixtures } from '../src/fixtures';
import { LAB_TARGET_CONTROL, LAB_TARGET_ZONE } from '../src/lab-constants.mjs';
import {
  eventually,
  expectStatus,
  labRequest,
  type LabResponse,
  type Principal,
} from '../src/lab-http';

interface TargetLog {
  publicAddress: string;
  privateAddress: string;
  questions: { name: string; type: number; answer: string | null }[];
  requests: { path: string; localAddress: string; userAgent: string }[];
}

const TYPE_A = 1;

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });

async function targetLog(): Promise<TargetLog> {
  const response = await fetch(`${LAB_TARGET_CONTROL}/log`);
  expect(response.status, 'the target answers its control port').toBe(200);
  return (await response.json()) as TargetLog;
}

/** A name of the given mode that nobody has asked about yet. */
function freshName(mode: 'public' | 'private' | 'loopback' | 'rebind'): string {
  return `c${randomUUID().slice(0, 8)}.${mode}.${LAB_TARGET_ZONE}`;
}

/** A path nobody has requested yet, so the target's log can be read for it alone. */
const freshPath = (): string => `/probe-${randomUUID()}.txt`;

function upload(url: string): Promise<LabResponse<{ code?: string }>> {
  return labRequest<{ code?: string }>(
    owner(),
    'POST',
    `/api/workspaces/${fixtures().workspaces.alpha}/attachments/from-url`,
    { body: { url, documentId: fixtures().pages.alphaRoot } },
  );
}

function linkTitle(url: string): Promise<LabResponse<{ outcome?: string }>> {
  return labRequest<{ outcome?: string }>(
    owner(),
    'POST',
    `/api/workspaces/${fixtures().workspaces.alpha}/research/link-title`,
    { body: { url } },
  );
}

function expectAddressRefused(response: LabResponse<{ code?: string }>, what: string): void {
  expect(
    { status: response.status, code: response.json?.code },
    `${what}: ${response.text.slice(0, 200)}`,
  ).toEqual({ status: 422, code: 'web_address_refused' });
}

/** What reached the target for one path, and on which of its addresses. */
async function hitsFor(path: string): Promise<{ public: number; private: number }> {
  const log = await targetLog();
  const mine = log.requests.filter((request) => request.path.startsWith(path));
  return {
    public: mine.filter((request) => request.localAddress === log.publicAddress).length,
    private: mine.filter((request) => request.localAddress !== log.publicAddress).length,
  };
}

/** The answers to the questions of type A for one name, in order. */
async function answersFor(name: string): Promise<(string | null)[]> {
  const log = await targetLog();
  return log.questions
    .filter((question) => question.name === name && question.type === TYPE_A)
    .map((question) => question.answer);
}

test.describe.configure({ mode: 'serial' });

test('#178 control: a name that answers publicly is fetched, and the target sees it', async () => {
  const name = freshName('public');
  const path = freshPath();
  const response = await upload(`http://${name}${path}`);
  expect(response.status, response.text.slice(0, 200)).toBeLessThan(300);
  expect(await hitsFor(path), 'the request reached the target on its public address').toEqual({
    public: 1,
    private: 0,
  });
  const { publicAddress, privateAddress } = await targetLog();
  expect(await answersFor(name), 'the API resolved the name through the lab').toContain(
    publicAddress,
  );

  // And the private address is reachable from the application's namespace,
  // where the suite runs too: "nothing reached it" below is a measurement,
  // not a network that happens to be closed.
  const direct = freshPath();
  expect((await fetch(`http://${privateAddress}${direct}`)).status).toBe(200);
  expect(await hitsFor(direct)).toEqual({ public: 0, private: 1 });
});

test('#178 a name that answers with a private address is refused before any connection', async () => {
  const path = freshPath();
  expectAddressRefused(await upload(`http://${freshName('private')}${path}`), 'private name');
  expectAddressRefused(
    await upload(`http://${freshName('loopback')}:3211/health/ready`),
    'loopback name',
  );
  expect(await hitsFor(path)).toEqual({ public: 0, private: 0 });
});

test('#178 a literal private, loopback or mapped address is refused', async () => {
  const { privateAddress } = await targetLog();
  const path = freshPath();
  for (const url of [
    `http://${privateAddress}${path}`,
    'http://127.0.0.1:3211/health/ready',
    'http://[::ffff:7f00:1]:3211/health/ready',
    'http://[::ffff:127.0.0.1]:3211/health/ready',
    'http://localhost:3211/health/ready',
  ]) {
    expectAddressRefused(await upload(url), url.replace(privateAddress, '<target, private>'));
  }
  expect(await hitsFor(path)).toEqual({ public: 0, private: 0 });
});

test('#178 a name that turns private between the check and the socket is refused at the socket', async () => {
  const name = freshName('rebind');
  const path = freshPath();
  expectAddressRefused(await upload(`http://${name}${path}`), 'rebinding name');

  const { publicAddress, privateAddress } = await targetLog();
  const answers = await answersFor(name);
  // The check asked first and was told the public address; the socket asked
  // again and was told the private one. That second answer is what the fix
  // judges, and it is the only reason this case is not just a public fetch.
  expect(answers[0], 'the first answer, to the check, was public').toBe(publicAddress);
  expect(answers.slice(1), 'a later answer, to the socket, was private').toContain(privateAddress);
  expect(await hitsFor(path), 'nothing reached the private address').toEqual({
    public: 0,
    private: 0,
  });
});

test('#178 a redirect from a public address into the private network is refused', async () => {
  const name = freshName('public');
  const rest = `redirected-${randomUUID()}.txt`;
  expectAddressRefused(await upload(`http://${name}/redirect/${rest}`), 'redirect');
  // The public hop happened, the private one did not.
  expect(await hitsFor(`/redirect/${rest}`)).toEqual({ public: 1, private: 0 });
  expect(await hitsFor(`/${rest}`)).toEqual({ public: 0, private: 0 });
});

test('#178 the link title (the guarded fetch) judges every name and hop at the socket', async () => {
  // The guarded fetch resolves a name once, at the socket, through the
  // check (`publicOnlyLookup`): there is no earlier answer to rebind against,
  // so what has to hold is that the one lookup and every redirect are judged.
  const controlPath = freshPath();
  const control = await linkTitle(`http://${freshName('public')}${controlPath}`);
  expect(control.status, control.text.slice(0, 200)).toBe(201);
  // The target answers plain text, so there is no title to find; what matters
  // is that the page was read, and from the public address.
  expect(control.json?.outcome).toBe('no_title');
  expect(await hitsFor(controlPath)).toEqual({ public: 1, private: 0 });

  const privatePath = freshPath();
  const refused = await linkTitle(`http://${freshName('private')}${privatePath}`);
  expect(refused.status, refused.text.slice(0, 200)).toBe(201);
  expect(refused.json?.outcome).toBe('refused');
  expect(await hitsFor(privatePath)).toEqual({ public: 0, private: 0 });

  const redirected = `redirected-${randomUUID()}.txt`;
  const redirect = await linkTitle(`http://${freshName('public')}/redirect/${redirected}`);
  expect(redirect.json?.outcome).toBe('refused');
  expect(await hitsFor(`/redirect/${redirected}`)).toEqual({ public: 1, private: 0 });
  expect(await hitsFor(`/${redirected}`)).toEqual({ public: 0, private: 0 });
});

// --- Webhooks (issue #63) -----------------------------------------------------
// The automation's webhook has guards of its own: a host allowlist that is
// empty by default, and the worker's lookup, which judges the address the
// socket is given. The lab opens the allowlist for its own zone only, as an
// admin, and switches automations on; both stay inside the lab's database.

const admin = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.admin });

interface AutomationRun {
  ruleId: string;
  status: string;
  error: string | null;
}

function createWebhookRule(url: string): Promise<LabResponse<{ rule?: { id: string } }>> {
  return labRequest<{ rule?: { id: string } }>(
    owner(),
    'POST',
    `/api/workspaces/${fixtures().workspaces.alpha}/automations`,
    {
      body: {
        name: `lab webhook ${randomUUID().slice(0, 8)}`,
        triggers: ['DOCUMENT_UPDATED'],
        action: 'WEBHOOK',
        webhookUrl: url,
      },
    },
  );
}

/** Fires a rule by hand against Alpha's root page and waits for its run to end. */
async function fire(ruleId: string): Promise<AutomationRun> {
  const fired = await labRequest(owner(), 'POST', `/api/automations/${ruleId}/trigger`, {
    body: { documentId: fixtures().pages.alphaRoot },
  });
  expect(fired.status, fired.text.slice(0, 200)).toBeLessThan(300);
  let run: AutomationRun | undefined;
  const ended = await eventually(
    async () => {
      const runs = await labRequest<{ runs: AutomationRun[] }>(
        owner(),
        'GET',
        `/api/workspaces/${fixtures().workspaces.alpha}/automations/runs?ruleId=${ruleId}`,
      );
      run = runs.json?.runs.find((entry) => entry.ruleId === ruleId);
      return run !== undefined && !['PENDING', 'RUNNING'].includes(run.status);
    },
    30_000,
    250,
  );
  expect(ended, `the run ended (last ${JSON.stringify(run)})`).toBe(true);
  return run as AutomationRun;
}

test('webhooks: the empty allowlist refuses every receiver, the lab’s target included', async () => {
  // As the deployment ships: nothing on the list (ADR-024).
  const reset = await labRequest(admin(), 'PATCH', '/api/admin/settings', {
    body: { 'automations.enabled': true, 'automations.webhookAllowedHosts': '' },
  });
  expect(reset.status, reset.text.slice(0, 200)).toBe(200);
  const refused = await createWebhookRule(`http://${freshName('public')}/hook`);
  expect(refused.status, refused.text.slice(0, 200)).toBe(400);
});

test('webhooks: an allowed name that resolves privately is refused at the socket', async () => {
  const opened = await labRequest(admin(), 'PATCH', '/api/admin/settings', {
    body: { 'automations.enabled': true, 'automations.webhookAllowedHosts': LAB_TARGET_ZONE },
  });
  expect(opened.status, opened.text.slice(0, 200)).toBe(200);

  // The control: an allowed name that answers publicly receives the POST.
  const controlPath = freshPath();
  const control = expectStatus(
    await createWebhookRule(`http://${freshName('public')}${controlPath}`),
    201,
  );
  // The worker reads settings through two caches of 15 seconds each, the
  // deployment's and the workspace's (apps/worker/src/settings-reader.ts), so
  // the switch reaches it within 30 seconds; until then a run is skipped.
  let delivered = await fire(control.rule?.id ?? '');
  for (let attempt = 0; attempt < 4 && delivered.status === 'SKIPPED'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    delivered = await fire(control.rule?.id ?? '');
  }
  expect(delivered.status, delivered.error ?? '').toBe('SUCCEEDED');
  expect(await hitsFor(controlPath)).toEqual({ public: 1, private: 0 });

  // A literal private address is refused when the rule is written.
  const { privateAddress } = await targetLog();
  const literal = await createWebhookRule(`http://${privateAddress}/hook`);
  expect(literal.status, literal.text.slice(0, 200)).toBe(400);

  // A name on the allowlist that resolves into the private network is written
  // (a name is judged where it is resolved) and refused when the rule fires.
  const privatePath = freshPath();
  const rule = expectStatus(
    await createWebhookRule(`http://${freshName('private')}${privatePath}`),
    201,
  );
  const refused = await fire(rule.rule?.id ?? '');
  expect(refused.status).toBe('FAILED');
  expect(refused.error ?? '').toContain('private address');
  expect(await hitsFor(privatePath)).toEqual({ public: 0, private: 0 });

  // A redirect is never followed, so the private address behind it is never asked.
  const redirected = `redirected-${randomUUID()}.txt`;
  const redirecting = expectStatus(
    await createWebhookRule(`http://${freshName('public')}/redirect/${redirected}`),
    201,
  );
  const stopped = await fire(redirecting.rule?.id ?? '');
  expect(stopped.status).toBe('FAILED');
  expect(await hitsFor(`/${redirected}`)).toEqual({ public: 0, private: 0 });
});
