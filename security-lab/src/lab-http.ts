/**
 * The suite's HTTP client: `fetch` against the lab's one origin, as a person
 * with a cookie, as a machine with a bearer token, or as nobody.
 *
 * Deliberately small and without the application's own client code: the lab
 * tests the deployment from the outside (issue #181), and a client that
 * shares the code under test can pass because both sides share a mistake.
 */
import { LAB_ORIGIN, LAB_USERS } from './lab-constants.mjs';

export type LabUserKey =
  'admin' | 'ownerA' | 'memberA' | 'leaverA' | 'victimA' | 'guest' | 'ownerB';

/** Who a request is made as. */
export type Principal =
  { kind: 'anonymous' } | { kind: 'cookie'; cookie: string } | { kind: 'bearer'; token: string };

export const ANONYMOUS: Principal = { kind: 'anonymous' };

export interface LabResponse<T = unknown> {
  status: number;
  headers: Headers;
  text: string;
  /** The parsed body, or `null` when it was not JSON. */
  json: T | null;
}

export interface RequestOptions {
  body?: unknown;
  /** Sent as is (a `FormData`, say); `body` is ignored then. */
  rawBody?: FormData;
  headers?: Record<string, string>;
}

/** One request against the lab. Never throws on a status, only on the network. */
export async function labRequest<T = unknown>(
  principal: Principal,
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<LabResponse<T>> {
  const headers: Record<string, string> = {
    // Better Auth and the CSRF check compare the origin, as a browser sends it.
    origin: LAB_ORIGIN,
    ...options.headers,
  };
  if (principal.kind === 'cookie') headers.cookie = principal.cookie;
  if (principal.kind === 'bearer') headers.authorization = `Bearer ${principal.token}`;

  let body: FormData | string | undefined = options.rawBody;
  if (body === undefined && options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const response = await fetch(`${LAB_ORIGIN}${path}`, {
    method,
    headers,
    body,
    redirect: 'manual',
  });
  const text = await response.text();
  let json: T | null = null;
  try {
    json = text.length > 0 ? (JSON.parse(text) as T) : null;
  } catch {
    // Not JSON: an HTML page or a file. `text` carries it.
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}

/** The password `.env.lab` holds for a lab account, handed to the runner by compose. */
export function passwordOf(key: LabUserKey): string {
  const user = LAB_USERS.find((candidate) => candidate.key === key);
  if (user === undefined) throw new Error(`Unknown lab user ${key}`);
  const password = process.env[user.passwordVariable];
  if (password === undefined || password.length === 0) {
    throw new Error(`${user.passwordVariable} is not set; start the suite with lab.sh test`);
  }
  return password;
}

export function emailOf(key: LabUserKey): string {
  const user = LAB_USERS.find((candidate) => candidate.key === key);
  if (user === undefined) throw new Error(`Unknown lab user ${key}`);
  return user.email;
}

export function userIdOf(key: LabUserKey): string {
  const user = LAB_USERS.find((candidate) => candidate.key === key);
  if (user === undefined) throw new Error(`Unknown lab user ${key}`);
  return user.id;
}

/**
 * Signs a lab account in and returns its cookie header, every cookie the
 * server set included -- the session cache too, because a revoked session
 * has to fail with everything a browser would still send.
 */
export async function signIn(key: LabUserKey): Promise<Principal> {
  const attempt = (): Promise<Response> =>
    fetch(`${LAB_ORIGIN}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: LAB_ORIGIN },
      body: JSON.stringify({ email: emailOf(key), password: passwordOf(key) }),
    });
  let response = await attempt();
  if (response.status === 429) {
    // The sign-in limit (10 a minute per address) is the deployment's and
    // stays on in the lab; two runs in quick succession meet it. Wait it out
    // once rather than loosen it.
    const seconds = Number(response.headers.get('x-retry-after') ?? '60');
    await new Promise((resolve) => setTimeout(resolve, (Math.min(seconds, 60) + 1) * 1_000));
    response = await attempt();
  }
  if (response.status !== 200) {
    throw new Error(`Signing ${key} in answered ${response.status}: ${await response.text()}`);
  }
  const cookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ');
  return { kind: 'cookie', cookie };
}

/** The same session with nothing but its session token, as the server issued it. */
export function sessionTokenOnly(principal: Principal): Principal {
  if (principal.kind !== 'cookie') return principal;
  const token = principal.cookie
    .split('; ')
    .filter((entry) => entry.startsWith('exocortex.session_token='))
    .join('; ');
  return { kind: 'cookie', cookie: token };
}

/** Throws with the body when a set-up request did not do what it must. */
export function expectStatus<T>(response: LabResponse<T>, ...allowed: number[]): T {
  if (!allowed.includes(response.status)) {
    throw new Error(
      `Expected ${allowed.join(' or ')}, got ${response.status}: ${response.text.slice(0, 400)}`,
    );
  }
  if (response.json === null) throw new Error(`Expected a JSON body, got: ${response.text}`);
  return response.json;
}

/** Waits until `check` holds or `timeoutMs` passes. */
export async function eventually(
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
  intervalMs = 100,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return check();
}
