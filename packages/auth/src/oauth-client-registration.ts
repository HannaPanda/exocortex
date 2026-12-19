/**
 * Bounds on open OAuth client registration (RFC 7591, issue #421).
 *
 * Registration stays open on purpose: ChatGPT and other remote MCP clients
 * register themselves seconds before they ask for a token, and the consent
 * screen is the gate that decides anything (see `createMcpPlugin`). What is
 * bounded here is what an anonymous caller may make this server store and
 * parse. The plugin's own schema checks the shape of each field, not its
 * size, and the API's general body limit is megabytes.
 *
 * Every number below is far above what a real client sends. A registration
 * from ChatGPT or Claude is a few hundred bytes: a name, one or two redirect
 * addresses, the grant and response types. The largest legitimate field is a
 * signed `software_statement`, typically one or two kilobytes.
 */

/**
 * The registration endpoint, as Better Auth routes it under `AUTH_BASE_PATH`.
 * Spelled out rather than built from it, because `auth.ts` reads this module;
 * the test holds the two together.
 */
export const OAUTH_CLIENT_REGISTRATION_PATH = '/api/auth/oauth2/register';

/** Largest registration body accepted, checked before a byte of it is parsed. */
export const OAUTH_CLIENT_REGISTRATION_MAX_BYTES = 8 * 1024;

/**
 * Registrations one client address may make, per `window` seconds. Stricter
 * than the plugin's default of five a minute: a person connecting a client
 * registers once, maybe again after a mistake, and the addresses those
 * registrations come from serve this deployment's handful of people.
 */
export const OAUTH_CLIENT_REGISTRATION_RATE_LIMIT = { window: 60 * 60, max: 10 } as const;

/** A URI-valued field: an address, which no browser accepts much past this. */
const MAX_URI_CHARS = 2048;
/** A name shown on the consent page or an identifier the client picks. */
const MAX_NAME_CHARS = 200;

interface FieldLimit {
  /** For a string, its length; for a list, the length of every entry. */
  chars: number;
  /** For a list, how many entries; absent for a field that is a string. */
  entries?: number;
}

const FIELD_LIMITS: Readonly<Record<string, FieldLimit>> = {
  client_name: { chars: MAX_NAME_CHARS },
  client_uri: { chars: MAX_URI_CHARS },
  logo_uri: { chars: MAX_URI_CHARS },
  tos_uri: { chars: MAX_URI_CHARS },
  policy_uri: { chars: MAX_URI_CHARS },
  jwks_uri: { chars: MAX_URI_CHARS },
  backchannel_logout_uri: { chars: MAX_URI_CHARS },
  software_id: { chars: MAX_NAME_CHARS },
  software_version: { chars: MAX_NAME_CHARS },
  software_statement: { chars: 4096 },
  scope: { chars: 1000 },
  token_endpoint_auth_method: { chars: 64 },
  application_type: { chars: 64 },
  subject_type: { chars: 64 },
  redirect_uris: { chars: MAX_URI_CHARS, entries: 10 },
  post_logout_redirect_uris: { chars: MAX_URI_CHARS, entries: 10 },
  resources: { chars: MAX_URI_CHARS, entries: 5 },
  contacts: { chars: 254, entries: 5 },
  grant_types: { chars: 100, entries: 5 },
  response_types: { chars: 100, entries: 5 },
};

/** Any field not named above: the same bounds as an address. */
const OTHER_FIELD_LIMIT: FieldLimit = { chars: MAX_URI_CHARS, entries: 10 };

/** How many keys a `jwks` document may hold, the one nested object in the request. */
const MAX_JWKS_KEYS = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a request path is the registration endpoint, however it is spelled.
 *
 * Asked of the path Better Auth is handed, not only of the route that
 * answered (issue #420): a path is decoded, and repeated and trailing slashes
 * are dropped, so no spelling of the same endpoint escapes the bounds above.
 */
export function isOAuthClientRegistrationPath(pathname: string): boolean {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // An escape that does not decode leaves the path as it came.
  }
  const normalized = decoded.replace(/\/{2,}/gu, '/').replace(/\/+$/u, '');
  return normalized === OAUTH_CLIENT_REGISTRATION_PATH;
}

/**
 * What is too large about a registration request, or `null` when nothing is.
 *
 * Only sizes and counts are judged here; whether a field is well-formed stays
 * the plugin's question. The answer is an English sentence for the
 * `error_description` of an RFC 7591 `invalid_client_metadata` error, and it
 * names the field, never its value.
 */
export function oauthClientRegistrationProblem(body: unknown): string | null {
  if (!isRecord(body)) return null;
  for (const [field, value] of Object.entries(body)) {
    const limit = FIELD_LIMITS[field] ?? OTHER_FIELD_LIMIT;
    if (typeof value === 'string') {
      if (value.length > limit.chars) {
        return `${field} is longer than ${String(limit.chars)} characters`;
      }
      continue;
    }
    if (Array.isArray(value)) {
      const entries = limit.entries ?? OTHER_FIELD_LIMIT.entries ?? 0;
      if (value.length > entries) {
        return `${field} has more than ${String(entries)} entries`;
      }
      if (value.some((entry) => typeof entry === 'string' && entry.length > limit.chars)) {
        return `an entry of ${field} is longer than ${String(limit.chars)} characters`;
      }
      continue;
    }
    if (field === 'jwks' && isRecord(value)) {
      const keys = value.keys;
      if (Array.isArray(keys) && keys.length > MAX_JWKS_KEYS) {
        return `jwks has more than ${String(MAX_JWKS_KEYS)} keys`;
      }
    }
  }
  return null;
}
