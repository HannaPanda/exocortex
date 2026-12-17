/**
 * The two shapes a refusal takes in this suite.
 */
import { expect } from '@playwright/test';

import { labRequest, type LabResponse, type Principal } from './lab-http';

/** An id nothing in the lab has, in the shape the contracts accept. */
export const MISSING_ID = 'lab0does0not0exist0anywhere';

/**
 * The statuses that count as a refusal: unauthenticated, forbidden, not
 * found, and the two a domain rule refuses with (a conflict, a request that
 * is well-formed and not allowed, such as a move across workspaces).
 *
 * Not 400: a validation error means the case sent the wrong body and never
 * reached the question it asks. Not 5xx: an error that happens to stop the
 * request is not a refusal, it is luck. Never 2xx.
 */
export const REFUSALS = [401, 403, 404, 409, 422];

export function expectRefused(response: LabResponse, what: string): void {
  expect(REFUSALS, `${what}: answered ${response.status} ${response.text.slice(0, 200)}`).toContain(
    response.status,
  );
}

/**
 * The answer for somebody else's id is the answer for an id that does not
 * exist: same status, same error code. Where an ADR promises that (ADR-108
 * for runs, ADR-129 for connections), anything else tells a caller which ids
 * are real.
 */
export async function expectSameAsMissing(
  as: Principal,
  method: string,
  path: (id: string) => string,
  foreignId: string,
  body?: unknown,
): Promise<void> {
  const foreign = await labRequest<{ code?: string }>(as, method, path(foreignId), { body });
  const missing = await labRequest<{ code?: string }>(as, method, path(MISSING_ID), { body });
  expectRefused(foreign, `${method} ${path('<foreign>')}`);
  expect(
    { status: foreign.status, code: foreign.json?.code },
    `${method} ${path('<foreign>')} must answer like a missing id`,
  ).toEqual({ status: missing.status, code: missing.json?.code });
}
