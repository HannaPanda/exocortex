/**
 * Regressions for the four findings before the lab (issues #177 to #180).
 *
 * Each title starts with its issue number, which is how the report files it
 * under its class. #178 has a spec of its own since stage 3b of issue #181,
 * against the lab's controlled name server and target (`ssrf.spec.ts`). #180
 * needs the container broker, which the lab does not hold, and is skipped
 * here with that reason; the tests that cover it meanwhile are named in
 * `src/coverage.mjs` and in the report.
 */
import { expect, test } from '@playwright/test';

import { expectRefused } from '../src/assertions';
import { fixtures } from '../src/fixtures';
import { labRequest, type LabResponse, type Principal } from '../src/lab-http';

const owner = (): Principal => ({ kind: 'cookie', cookie: fixtures().sessions.ownerA });
const anonymous: Principal = { kind: 'anonymous' };

/** What makes an SVG inert in a browser, whatever it contains. */
function expectInertFile(response: LabResponse, where: string): void {
  expect(response.status, `${where}: ${response.text.slice(0, 200)}`).toBe(200);
  const policy = response.headers.get('content-security-policy') ?? '';
  expect(policy, `${where}: content-security-policy`).toContain('sandbox');
  expect(policy, `${where}: content-security-policy`).toContain("default-src 'none'");
  expect(policy, `${where}: content-security-policy`).not.toContain('script-src');
  // The application and the gateway both send it, so the header may arrive
  // twice; once is what matters.
  expect(response.headers.get('x-content-type-options') ?? '', `${where}: nosniff`).toContain(
    'nosniff',
  );
}

test.describe.configure({ mode: 'serial' });

test('#177 an SVG download is sandboxed and offered as a download', async () => {
  const response = await labRequest(
    owner(),
    'GET',
    `/api/attachments/${fixtures().attachments.svg}/download`,
  );
  expectInertFile(response, 'download');
  expect(response.headers.get('content-disposition') ?? '').toMatch(/^attachment;/);
});

test('#177 an SVG on a public page is sandboxed although it is shown inline', async () => {
  const { publicToken } = fixtures().shares;
  const response = await labRequest(
    anonymous,
    'GET',
    `/api/share/${publicToken}/attachments/${fixtures().attachments.publicSvg}`,
  );
  expectInertFile(response, 'public link');
});

test('#179 a file of an archived page is not served through its public link', async () => {
  const { publicToken } = fixtures().shares;
  const path = `/api/share/${publicToken}/attachments/${fixtures().attachments.publicSvg}`;
  expect((await labRequest(anonymous, 'GET', path)).status, 'before archiving').toBe(200);

  const archived = await labRequest(
    owner(),
    'POST',
    `/api/documents/${fixtures().pages.alphaPublic}/archive`,
  );
  expect(archived.status, archived.text).toBeLessThan(300);

  expectRefused(await labRequest(anonymous, 'GET', path), 'the file after archiving');
  expectRefused(
    await labRequest(anonymous, 'GET', `/api/share/${publicToken}`),
    'the page after archiving',
  );
});

test('#180 a LaTeX build runs unprivileged, read-only and without network', () => {
  test.skip(
    true,
    'Stage 3 (Etappe 3): the lab holds no Docker socket by design, so the container broker is not in it yet.',
  );
});
