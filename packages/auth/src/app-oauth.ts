import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Sign-in for this deployment's own native apps (issue #434, ADR-138).
 *
 * An authorization code flow with PKCE for exactly the clients listed below,
 * kept apart from the OAuth server the MCP connectors use (ADR-018): those
 * clients register themselves and their tokens open `/api/mcp` only, while
 * these clients are fixed in the code and their tokens open the REST API,
 * narrowed by `appTokenMayRequest`. Two flows with different audiences, so
 * neither can change what the other one hands out.
 *
 * Everything here is pure: the secrets, their hashes, PKCE and the checks
 * on an authorization request. The rows live in `app_device` and its three
 * token tables, written by `apps/api`.
 */

/** The OAuth scope an app token carries: chat, conversations, files and reading. */
export const APP_OAUTH_SCOPE = 'app';

/** Prefix of an app's access token, the bearer it sends on every request. */
export const APP_ACCESS_TOKEN_PREFIX = 'exoa_';
/** Prefix of an app's refresh token, which only the token endpoint takes. */
export const APP_REFRESH_TOKEN_PREFIX = 'exor_';
/** Prefix of an authorization code, which travels once through the redirect. */
export const APP_AUTHORIZATION_CODE_PREFIX = 'exoc_';

/** How long an access token lives: short, because nothing but expiry or a revocation ends it. */
export const APP_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
/**
 * How long a refresh token lives. Each refresh hands out a new one with a
 * fresh lifetime, so a phone that is used at least once a month stays signed
 * in, and one left in a drawer for longer has to sign in again.
 */
export const APP_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
/** How long an authorization code may wait for its exchange. */
export const APP_AUTHORIZATION_CODE_TTL_SECONDS = 2 * 60;

/**
 * How long after its use a refresh token may be presented once more and get
 * a second pair instead of revoking the device (issue #437, ADR-138
 * addendum). The two cases are an app's own: two requests that notice the
 * expired access token in the same moment and both refresh, and a refresh
 * whose answer was lost and is sent again. The first is milliseconds apart;
 * the second waits for a read timeout (ten seconds in OkHttp by default) and
 * a retry, which thirty seconds covers with room to spare.
 *
 * Not longer, because the window is also what a copy of a just-used token
 * gets: one sibling pair. The two siblings stay one chain, the first used
 * retires the other with its access token, and the retired one presented
 * later revokes the device, so a copy is still found out, at the latest one
 * access token's lifetime later. Outside the window, and for a third
 * presentation inside it, every reuse revokes the device as before.
 */
export const APP_REFRESH_REUSE_GRACE_SECONDS = 30;

/** The longest device name a person sees in their settings. */
export const APP_DEVICE_NAME_MAX_LENGTH = 80;

export interface AppOAuthClient {
  /** The `client_id` the app sends. Public: an app cannot keep a secret. */
  clientId: string;
  /** What the consent screen and the device list call it. */
  name: string;
  /** Every redirect URI the client may use, compared whole (RFC 8252 §8.10). */
  redirectUris: readonly string[];
}

/**
 * The registered first-party clients. Not a table and not open to dynamic
 * registration: a client is added here, in a reviewed commit.
 *
 * The redirect URIs are private-use URI schemes after RFC 8252 §7.1, the
 * reversed domain of the app id, one for the release build and one for the
 * debug build (`applicationIdSuffix = ".debug"`). A scheme can be claimed by
 * another app on the same phone, which is why PKCE is required: a code
 * caught by the wrong app is worthless without the verifier.
 */
export const APP_OAUTH_CLIENTS: readonly AppOAuthClient[] = [
  {
    clientId: 'exocortex-android',
    name: 'eXocortex Android',
    redirectUris: [
      'io.github.hannapanda.exocortex:/oauth2redirect',
      'io.github.hannapanda.exocortex.debug:/oauth2redirect',
    ],
  },
];

export function findAppClient(clientId: string | null | undefined): AppOAuthClient | null {
  if (typeof clientId !== 'string') return null;
  return APP_OAUTH_CLIENTS.find((client) => client.clientId === clientId) ?? null;
}

/** Exact comparison, no prefix and no normalisation: what is registered is what is accepted. */
export function appRedirectUriAllowed(client: AppOAuthClient, redirectUri: string): boolean {
  return client.redirectUris.includes(redirectUri);
}

export interface GeneratedAppSecret {
  secret: string;
  hash: string;
}

/**
 * A secret of 256 bits behind one of the three prefixes, and its hash. Only
 * the hash is stored. A plain SHA-256 for the reason `generateApiToken`
 * gives: there is nothing to brute-force in 256 random bits, and the lookup
 * has to stay one indexed query.
 */
export function generateAppSecret(prefix: string): GeneratedAppSecret {
  const secret = `${prefix}${randomBytes(32).toString('base64url')}`;
  return { secret, hash: hashAppSecret(secret) };
}

/**
 * Domain-separated from every other hash column, so a value that happens to
 * be valid in another table matches nothing here. The prefix is part of the
 * hashed value, so an access token never matches a refresh token's row.
 */
export function hashAppSecret(secret: string): string {
  return createHash('sha256').update(`app-oauth:${secret}`, 'utf8').digest('hex');
}

/** Whether a value has the shape of one of these secrets, before any query is spent on it. */
export function looksLikeAppSecret(value: string, prefix: string): boolean {
  return value.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(value.slice(prefix.length));
}

/** RFC 7636 §4.1: 43 to 128 characters of the unreserved set. */
const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
/** The S256 challenge is a base64url SHA-256 without padding: always 43 characters. */
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export function isCodeChallenge(value: string): boolean {
  return CODE_CHALLENGE.test(value);
}

/** The S256 transformation of RFC 7636 §4.2. */
export function pkceChallengeOf(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/**
 * Whether `verifier` is the one the challenge was made from. Only S256: the
 * plain method would put the verifier itself into the browser's address bar.
 */
export function pkceVerifierMatches(verifier: string, challenge: string): boolean {
  if (!CODE_VERIFIER.test(verifier) || !CODE_CHALLENGE.test(challenge)) return false;
  const expected = Buffer.from(challenge, 'utf8');
  const actual = Buffer.from(pkceChallengeOf(verifier), 'utf8');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * The name a device is listed under: what the app sent, without control
 * characters, collapsed and cut to `APP_DEVICE_NAME_MAX_LENGTH`. An app that
 * sent none gets the client's name, so the list never has an empty row.
 */
export function normalizeAppDeviceName(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = Array.from(raw, (char) => (isControlCharacter(char) ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length === 0) return fallback;
  // Cut by what a reader sees as one character, so an emoji is never halved.
  const graphemes = Array.from(GRAPHEMES.segment(cleaned), (part) => part.segment);
  return graphemes.slice(0, APP_DEVICE_NAME_MAX_LENGTH).join('').trim();
}

const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** C0 and C1 control characters, which have no business in a name on a screen. */
function isControlCharacter(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

export interface AppAuthorizationParams {
  client_id?: string | null;
  redirect_uri?: string | null;
  response_type?: string | null;
  code_challenge?: string | null;
  code_challenge_method?: string | null;
  state?: string | null;
  scope?: string | null;
  device_name?: string | null;
}

export interface ValidAppAuthorization {
  client: AppOAuthClient;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  deviceName: string;
  scopes: string[];
}

/**
 * Why an authorization request cannot go on. `unknown_client` and
 * `invalid_redirect_uri` are shown in the browser and never redirected
 * (RFC 6749 §4.1.2.1): the address to send the answer to is the thing in
 * doubt. Everything else may be answered at the client's redirect.
 */
export type AppAuthorizationProblem =
  | 'unknown_client'
  | 'invalid_redirect_uri'
  | 'unsupported_response_type'
  | 'invalid_code_challenge'
  | 'invalid_scope'
  | 'invalid_state';

export type AppAuthorizationCheck =
  | { ok: true; request: ValidAppAuthorization }
  | {
      ok: false;
      problem: AppAuthorizationProblem;
      /** Set when the problem may be reported at the client's redirect. */
      redirectUri: string | null;
    };

/** A `state` is the app's own value; it is handed back, so it is bounded. */
const MAX_STATE_LENGTH = 512;

/**
 * Checks an authorization request in the order RFC 6749 asks: the client and
 * its redirect first, because nothing may be redirected before both are
 * known, then everything the redirect may carry an error about.
 */
export function checkAppAuthorization(params: AppAuthorizationParams): AppAuthorizationCheck {
  const client = findAppClient(params.client_id);
  if (client === null) return { ok: false, problem: 'unknown_client', redirectUri: null };
  const redirectUri = params.redirect_uri ?? '';
  if (!appRedirectUriAllowed(client, redirectUri)) {
    return { ok: false, problem: 'invalid_redirect_uri', redirectUri: null };
  }
  const refuse = (problem: AppAuthorizationProblem): AppAuthorizationCheck => ({
    ok: false,
    problem,
    redirectUri,
  });
  const state = params.state ?? null;
  if (state !== null && (state.length === 0 || state.length > MAX_STATE_LENGTH)) {
    return { ok: false, problem: 'invalid_state', redirectUri: null };
  }
  if (params.response_type !== 'code') return refuse('unsupported_response_type');
  if (params.code_challenge_method !== 'S256') return refuse('invalid_code_challenge');
  const codeChallenge = params.code_challenge ?? '';
  if (!isCodeChallenge(codeChallenge)) return refuse('invalid_code_challenge');
  const requested = (params.scope ?? APP_OAUTH_SCOPE).split(' ').filter((scope) => scope !== '');
  if (requested.length === 0 || requested.some((scope) => scope !== APP_OAUTH_SCOPE)) {
    return refuse('invalid_scope');
  }
  return {
    ok: true,
    request: {
      client,
      redirectUri,
      codeChallenge,
      state,
      deviceName: normalizeAppDeviceName(params.device_name, client.name),
      scopes: [APP_OAUTH_SCOPE],
    },
  };
}

/** The OAuth error code a problem is reported under at the redirect. */
export function appAuthorizationErrorCode(problem: AppAuthorizationProblem): string {
  switch (problem) {
    case 'unsupported_response_type':
      return 'unsupported_response_type';
    case 'invalid_scope':
      return 'invalid_scope';
    default:
      return 'invalid_request';
  }
}

/**
 * The address the browser is sent to with the answer: the registered
 * redirect plus `code` or `error`, and `state` when the app sent one.
 * `redirectUri` has already been compared against the registered list.
 */
export function appRedirectWith(
  redirectUri: string,
  params: Record<string, string>,
  state: string | null,
): string {
  const query = new URLSearchParams(params);
  if (state !== null) query.set('state', state);
  return `${redirectUri}?${query.toString()}`;
}
