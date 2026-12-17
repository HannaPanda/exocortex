#!/usr/bin/env node
/**
 * The ZAP run's starting point (issue #181, stage 3a), made inside the lab:
 * run by `lab.sh zap` in the runner container, which shares the gateway's
 * network namespace, before ZAP starts.
 *
 * Signs ownerA in for a session of its own and makes the little content an
 * empty lab lacks (a page, a public link), so the scan has more to look at
 * than the sign-in page. Prints one JSON line on stdout: the cookie header,
 * the addresses to start from and the API's OpenAPI document (which needs a
 * session to read), completed where ZAP's importer would refuse it. `lab.sh` keeps the cookie in a variable
 * and hands it to the ZAP container's environment; it is never written to a
 * file, and it is synthetic and gone with the lab.
 *
 * Plain JavaScript without dependencies: the runner mounts the lab read-only
 * and runs this with the image's Node.
 */
import { LAB_ORIGIN, LAB_USERS, LAB_WORKSPACES } from '../src/lab-constants.mjs';
import { declarePathParameters } from '../src/zap.mjs';

const owner = LAB_USERS.find((user) => user.key === 'ownerA');
const alpha = LAB_WORKSPACES.find((workspace) => workspace.key === 'alpha');
if (owner === undefined || alpha === undefined) throw new Error('The lab cast is incomplete');
const password = process.env[owner.passwordVariable];
if (password === undefined || password.length === 0) {
  throw new Error(`${owner.passwordVariable} is not set; run this through lab.sh zap`);
}

async function call(method, path, { cookie, body } = {}) {
  const headers = { origin: LAB_ORIGIN };
  if (cookie !== undefined) headers.cookie = cookie;
  /** @type {RequestInit} */
  const init = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${LAB_ORIGIN}${path}`, init);
  if (response.status >= 300) {
    throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  }
  return response;
}

let signedIn = await fetch(`${LAB_ORIGIN}/api/auth/sign-in/email`, {
  method: 'POST',
  headers: { origin: LAB_ORIGIN, 'content-type': 'application/json' },
  body: JSON.stringify({ email: owner.email, password }),
});
if (signedIn.status === 429) {
  // The sign-in limit of the deployment stays on in the lab; wait it out once.
  await new Promise((resolve) => setTimeout(resolve, 61_000));
  signedIn = await fetch(`${LAB_ORIGIN}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { origin: LAB_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ email: owner.email, password }),
  });
}
if (signedIn.status !== 200) throw new Error(`Signing in answered ${signedIn.status}`);
const cookie = signedIn.headers
  .getSetCookie()
  .map((entry) => entry.split(';')[0])
  .join('; ');

const page = await (
  await call('POST', `/api/workspaces/${alpha.id}/documents`, {
    cookie,
    body: { title: 'ZAP start page' },
  })
).json();
await call('POST', `/api/documents/${page.id}/content`, {
  cookie,
  body: { markdown: '# ZAP start page\n\nA paragraph for the scanner to read.\n' },
});
const { share } = await (
  await call('POST', `/api/documents/${page.id}/shares`, {
    cookie,
    body: { kind: 'PUBLIC_LINK', permission: 'READ', scope: 'PAGE_ONLY' },
  })
).json();

const seeds = [
  '/',
  '/anmelden',
  '/passwort-vergessen',
  '/hilfe',
  `/arbeitsbereich/${alpha.id}`,
  `/arbeitsbereich/${alpha.id}/seite/${page.id}`,
  `/freigabe/${share.token}`,
  '/api/session',
  '/api/workspaces',
  `/api/workspaces/${alpha.id}/documents/tree`,
  `/api/documents/${page.id}`,
  `/api/share/${share.token}`,
  '/health/live',
].map((path) => `${LAB_ORIGIN}${path}`);

const openapi = await (await call('GET', '/docs/openapi.json', { cookie })).json();
const repairedPathParameters = declarePathParameters(openapi);

process.stdout.write(`${JSON.stringify({ cookie, seeds, openapi, repairedPathParameters })}\n`);
