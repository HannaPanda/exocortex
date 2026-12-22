import { z } from 'zod';

import { type AiConnectionQuota, type AiConnectionTestResponse } from '@exocortex/contracts';

/**
 * Tries a provider key without spending anything (issue #406, stage 2).
 *
 * Each provider has one check that costs nothing and says whether the key is
 * accepted: OpenRouter's `GET /key` (what the key may still spend) and
 * Synthetic's `GET /v2/quotas` (the subscription's count, which by the
 * provider's own word does not count against it) and ElevenLabs'
 * `GET /v1/user/subscription` (the characters of the month). Cline has none that is
 * known to be free, so it answers `not_testable` instead of making a paid
 * request. The addresses are fixed here, never taken from a request: a key
 * only ever travels to the host that issued it.
 *
 * The answer carries what the provider said about the account and nothing it
 * did not say: a missing number stays null. It is for the person who handed
 * the key in, and is never stored.
 */

const CHECK_URLS: Readonly<Record<string, string>> = {
  openrouter: 'https://openrouter.ai/api/v1/key',
  synthetic: 'https://api.synthetic.new/v2/quotas',
  elevenlabs: 'https://api.elevenlabs.io/v1/user/subscription',
};

const CHECK_TIMEOUT_MS = 10_000;

export type ProviderCheckFetch = (url: string, init: RequestInit) => Promise<Response>;

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function dateOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** OpenRouter: `{ data: { limit, usage, limit_remaining } }`, in dollars. */
function openRouterQuota(body: unknown): AiConnectionQuota | null {
  const data = record(record(body)?.data);
  if (data === null) return null;
  const used = numberOrNull(data.usage);
  return {
    unit: 'usd',
    limit: numberOrNull(data.limit),
    used: used === null ? null : Math.max(0, used),
    remaining: numberOrNull(data.limit_remaining),
    renewsAt: null,
  };
}

/**
 * Synthetic: `{ subscription: { limit, requests, renewsAt } }` per its
 * documentation (2026-12-16). Unmeasured, issue #405: the units are not
 * documented; `requests` is read as requests used of `limit`.
 */
function syntheticQuota(body: unknown): AiConnectionQuota | null {
  const subscription = record(record(body)?.subscription);
  if (subscription === null) return null;
  const limit = numberOrNull(subscription.limit);
  const used = numberOrNull(subscription.requests);
  return {
    unit: 'requests',
    limit: limit === null ? null : Math.max(0, limit),
    used: used === null ? null : Math.max(0, used),
    remaining: limit === null || used === null ? null : limit - used,
    renewsAt: dateOrNull(subscription.renewsAt),
  };
}

/** ElevenLabs: `{ character_count, character_limit, next_character_count_reset_unix }`. */
function elevenLabsQuota(body: unknown): AiConnectionQuota | null {
  const subscription = record(body);
  if (subscription === null) return null;
  const limit = numberOrNull(subscription.character_limit);
  const used = numberOrNull(subscription.character_count);
  const reset = numberOrNull(subscription.next_character_count_reset_unix);
  return {
    unit: 'characters',
    limit: limit === null ? null : Math.max(0, limit),
    used: used === null ? null : Math.max(0, used),
    remaining: limit === null || used === null ? null : limit - used,
    renewsAt: reset === null ? null : new Date(reset * 1000).toISOString(),
  };
}

const QUOTAS: ReadonlyMap<string, (body: unknown) => AiConnectionQuota | null> = new Map([
  ['openrouter', openRouterQuota],
  ['synthetic', syntheticQuota],
  ['elevenlabs', elevenLabsQuota],
]);

/**
 * ElevenLabs lets a key do one thing only. One limited to speaking is a good
 * key that may not read the account, so its quota stays unknown.
 */
async function lacksPermission(response: Response): Promise<boolean> {
  const answer = z
    .object({ detail: z.object({ status: z.string() }) })
    .safeParse(await response.json().catch(() => null));
  return answer.success && answer.data.detail.status === 'missing_permissions';
}

export async function checkProviderKey(input: {
  provider: string;
  apiKey: string;
  fetchImpl?: ProviderCheckFetch;
}): Promise<AiConnectionTestResponse> {
  const url = CHECK_URLS[input.provider];
  if (url === undefined) return { ok: false, problem: 'not_testable', quota: null };

  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        ...(input.provider === 'elevenlabs'
          ? { 'xi-api-key': input.apiKey }
          : { Authorization: `Bearer ${input.apiKey}` }),
        Accept: 'application/json',
      },
      // Nothing is followed: a key goes to the address above or nowhere.
      redirect: 'error',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, problem: 'unreachable', quota: null };
  }

  if (response.status === 401 || response.status === 403) {
    if (input.provider === 'elevenlabs' && (await lacksPermission(response))) {
      return { ok: true, problem: null, quota: null };
    }
    return { ok: false, problem: 'invalid_key', quota: null };
  }
  if (response.status === 402) return { ok: false, problem: 'no_credits', quota: null };
  if (response.status === 429) return { ok: false, problem: 'rate_limited', quota: null };
  if (!response.ok) return { ok: false, problem: 'unreachable', quota: null };

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, problem: 'unreachable', quota: null };
  }
  const readQuota = QUOTAS.get(input.provider);
  const quota = readQuota === undefined ? null : readQuota(body);
  return { ok: true, problem: null, quota };
}
