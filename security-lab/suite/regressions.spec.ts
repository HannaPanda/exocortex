/**
 * Regressions for the findings before the lab: #177 and #179 here, and #421's
 * forwarded address.
 *
 * Each title starts with its issue number, which is how the report files it
 * under its class. The other two have homes of their own since stage 3b of
 * issue #181: #178 needs the lab's controlled name server and target
 * (`ssrf.spec.ts`), #180 the container broker, which only the host can run
 * (`scripts/sandbox-check.mjs`, ADR-133).
 */
import { randomInt } from 'node:crypto';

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

test('#421 a forwarded address the caller sends does not reset the per-address limit', async () => {
  // Two addresses from the documentation ranges, new on every run: if either
  // header reached the API as the caller's address, each request would open a
  // fresh count and both would answer with the same remainder.
  const forged = [`192.0.2.${randomInt(1, 255)}`, `198.51.100.${randomInt(1, 255)}`];
  const remaining: number[] = [];
  for (const address of forged) {
    const response = await labRequest(anonymous, 'GET', '/health/live', {
      headers: { 'x-forwarded-for': address, 'x-real-ip': address },
    });
    expect(response.status, response.text).toBe(200);
    remaining.push(Number(response.headers.get('x-ratelimit-remaining')));
  }
  const [first = Number.NaN, second = Number.NaN] = remaining;
  expect(Number.isFinite(first), 'the limiter answers with its remainder').toBe(true);
  // Both requests were counted against the one address the gateway saw.
  expect(second).toBeLessThan(first);
});
