import { type z } from 'zod';

import { apiErrorResponseSchema } from '@exocortex/contracts';

/**
 * HTTP surface the tools are written against.
 *
 * The catalogue never imports Prisma, the queue or the storage package: every
 * tool goes through the REST API, so authorization, validation and business
 * logic stay in `apps/api` and an MCP call can never take a shortcut past a
 * policy check. It also means the same catalogue works against a remote
 * deployment.
 */
export interface ExocortexApiClient {
  request<T>(input: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    path: string; // e.g. '/api/workspaces'
    query?: Readonly<Record<string, string | number | boolean | undefined>>;
    body?: unknown;
    /** Parses and validates the response. */
    responseSchema: z.ZodType<T>;
    /**
     * Longer than the client's default for the one call that waits on a model
     * while the request is open, such as drawing a picture (issue #350).
     */
    timeoutMs?: number;
  }): Promise<T>;
  /**
   * Where a human reads this deployment, e.g. `https://exocortex.app`. Only
   * the research tools need it, to hand ChatGPT a citation URL a person can
   * actually click; every other tool answers in ids. Absent when the caller
   * did not configure one, and a tool must then fall back to the id alone.
   */
  readonly appUrl?: string;
  /**
   * Names the agent session every subsequent request belongs to (ADR-022).
   *
   * Two headers rather than a body field: every tool builds its own request
   * body and none of them should have to know that provenance exists. Optional
   * on the interface because a hand-written test client has nothing to record.
   */
  setAgentSession?(session: { externalId: string; label?: string }): void;
  /** Multipart upload; separate because the body is not JSON. */
  upload<T>(input: {
    path: string;
    filename: string;
    contentType: string;
    bytes: Uint8Array;
    fields?: Readonly<Record<string, string>>;
    responseSchema: z.ZodType<T>;
  }): Promise<T>;
}

/** Thrown when the API answers with an `ApiErrorResponse`. */
export class ExocortexApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly correlationId: string | null,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ExocortexApiError';
  }
}

/** The `reason` an API error carries in `details`, when it carries one. */
function detailReason(details: unknown): string | null {
  if (typeof details !== 'object' || details === null) return null;
  const reason = (details as { reason?: unknown }).reason;
  return typeof reason === 'string' && reason.length > 0 ? reason : null;
}

/**
 * The one sentence an agent gets when a call fails.
 *
 * It carries three things, and each is there because leaving it out cost
 * somebody a day: the code, so the caller can branch on it; the reason the API
 * gave in `details`, because `validation_failed` alone says only that something
 * was wrong somewhere; and the correlation id, which is the single string that
 * finds the full server-side record of this exact call in the log. Without it
 * the only way to narrow a rejection down is to send smaller and smaller
 * requests until it stops happening (issue #82).
 */
export function describeApiError(error: ExocortexApiError): string {
  const reason = detailReason(error.details);
  const head = reason === null ? error.message : `${error.message}: ${reason}`;
  const trace = error.correlationId === null ? '' : ` [Vorgang ${error.correlationId}]`;
  return `Fehler (${error.code}): ${head}${trace}`;
}

export interface FetchClientOptions {
  baseUrl: string;
  /** `exo_…` API token or `exos_…` service token. Sent as `Authorization: Bearer`. */
  token: string;
  timeoutMs?: number; // default 30_000
  /** Optional extra headers, e.g. HTTP basic auth when going through nginx. */
  headers?: Readonly<Record<string, string>>;
  /** Public origin a human uses, for citation URLs. See `ExocortexApiClient`. */
  appUrl?: string;
  /** Agent session to stamp on every request from the start. See ADR-022. */
  agentSession?: { externalId: string; label?: string };
  /**
   * Current W3C trace context, asked for once per request (issue #57).
   *
   * A function rather than a value because a client outlives the span it is
   * used under: the worker's tool loop mints one client per run and makes a
   * call per tool. Passed in rather than read here, because this package may
   * not depend on `@exocortex/logger` -- it is the tool catalogue, and it
   * reaches the domain through the API and nothing else.
   */
  traceparent?: () => string | undefined;
  /**
   * Headers read again for every request, for facts that change while the
   * client lives: the built-in AI's loop names the foreign origins its run
   * has read so far (issue #397).
   */
  dynamicHeaders?: () => Readonly<Record<string, string>>;
}

/**
 * Provenance headers (ADR-022). Their own names rather than a reuse of
 * `Mcp-Session-Id`: what travels here is the identity of an agent's *working
 * session*, and the REST API knows nothing about MCP transports.
 */
export const AGENT_SESSION_HEADER = 'x-exocortex-agent-session';
export const AGENT_CLIENT_HEADER = 'x-exocortex-agent-client';

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * A dot segment or a backslash in a path (issue #420), raw or escaped. `new
 * URL` resolves either into another route, so a path built from a value that
 * held one would leave the route its tool names; it is refused instead.
 */
const MOVING_SEGMENT = /^(?:\.|%2e){1,2}$/iu;

/**
 * A path is a path and nothing else (issue #421). A `?` would end it and turn
 * the rest into a query the request's own `query` object never saw, and a `#`
 * would cut it short; either can only have come from a value spliced into the
 * path. Query parameters travel in `query`, where the client encodes them.
 */
function assertPathStays(path: string): void {
  if (path.includes('?')) {
    throw new Error(`Refusing a request path with a query in it: ${path}`);
  }
  if (path.includes('#')) {
    throw new Error(`Refusing a request path with a fragment in it: ${path}`);
  }
  if (path.includes('\\') || /%5c/iu.test(path)) {
    throw new Error(`Refusing a request path with a backslash: ${path}`);
  }
  if (path.split('/').some((segment) => MOVING_SEGMENT.test(segment))) {
    throw new Error(`Refusing a request path with a dot segment: ${path}`);
  }
}

function buildUrl(
  baseUrl: string,
  path: string,
  query?: Readonly<Record<string, string | number | boolean | undefined>>,
): string {
  assertPathStays(path);
  const url = new URL(path, baseUrl);
  if (query !== undefined) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function throwForErrorResponse(response: Response): Promise<never> {
  let parsedBody: unknown;
  try {
    parsedBody = await response.json();
  } catch {
    parsedBody = undefined;
  }

  const parsed = apiErrorResponseSchema.safeParse(parsedBody);
  if (parsed.success) {
    throw new ExocortexApiError(
      parsed.data.code,
      parsed.data.message,
      response.status,
      parsed.data.correlationId,
      parsed.data.details,
    );
  }
  throw new ExocortexApiError('internal_error', response.statusText, response.status, null);
}

/**
 * Builds a `fetch`-based `ExocortexApiClient`. Every call carries the bearer
 * token and an `AbortSignal.timeout`; non-2xx responses become
 * `ExocortexApiError` with the real error code whenever the body parses as an
 * `ApiErrorResponse`, otherwise `internal_error`.
 */
export function createFetchApiClient(options: FetchClientOptions): ExocortexApiClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let agentSession = options.agentSession;

  function baseHeaders(): Record<string, string> {
    const traceparent = options.traceparent?.();
    return {
      authorization: `Bearer ${options.token}`,
      ...(traceparent === undefined ? {} : { traceparent }),
      ...(agentSession === undefined
        ? {}
        : {
            [AGENT_SESSION_HEADER]: agentSession.externalId,
            ...(agentSession.label === undefined
              ? {}
              : { [AGENT_CLIENT_HEADER]: agentSession.label }),
          }),
      ...options.headers,
      ...options.dynamicHeaders?.(),
    };
  }

  return {
    appUrl: options.appUrl,

    setAgentSession(session: { externalId: string; label?: string }): void {
      agentSession = session;
    },

    async request<T>(input: {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      path: string;
      query?: Readonly<Record<string, string | number | boolean | undefined>>;
      body?: unknown;
      responseSchema: z.ZodType<T>;
      timeoutMs?: number;
    }): Promise<T> {
      const url = buildUrl(options.baseUrl, input.path, input.query);
      const hasBody = input.body !== undefined;

      const response = await fetch(url, {
        method: input.method,
        headers: {
          ...baseHeaders(),
          ...(hasBody ? { 'content-type': 'application/json' } : {}),
        },
        body: hasBody ? JSON.stringify(input.body) : undefined,
        signal: AbortSignal.timeout(input.timeoutMs ?? timeoutMs),
      });

      if (!response.ok) {
        await throwForErrorResponse(response);
      }

      if (response.status === 204) {
        return input.responseSchema.parse(undefined);
      }

      const text = await response.text();
      const raw: unknown = text.length > 0 ? JSON.parse(text) : undefined;
      return input.responseSchema.parse(raw);
    },

    async upload<T>(input: {
      path: string;
      filename: string;
      contentType: string;
      bytes: Uint8Array;
      fields?: Readonly<Record<string, string>>;
      responseSchema: z.ZodType<T>;
    }): Promise<T> {
      const url = buildUrl(options.baseUrl, input.path);
      const form = new FormData();
      for (const [key, value] of Object.entries(input.fields ?? {})) {
        form.append(key, value);
      }
      // `Blob` accepts a `BufferSource`; wrapping in a Node `Buffer`-free
      // `Uint8Array` copy keeps this file free of Node-specific globals.
      form.append(
        'file',
        new Blob([new Uint8Array(input.bytes)], { type: input.contentType }),
        input.filename,
      );

      const response = await fetch(url, {
        method: 'POST',
        headers: baseHeaders(),
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        await throwForErrorResponse(response);
      }

      const text = await response.text();
      const raw: unknown = text.length > 0 ? JSON.parse(text) : undefined;
      return input.responseSchema.parse(raw);
    },
  };
}
