import { type Logger } from '@exocortex/logger';

import { type CalDavCredentials } from './types';
import { parseXml, type XmlNode } from './xml';

/**
 * A CalDAV request failed. Carries the HTTP status so callers can tell an
 * authentication problem from a missing collection.
 *
 * The message never contains the password, and never the response body beyond a
 * short excerpt: a CalDAV error body can include the whole calendar object that
 * caused it, which would put appointment contents into the log.
 */
export class CalDavError extends Error {
  /** The address was refused before any connection was opened (issue #379). */
  readonly refusedAddress: boolean;

  constructor(
    message: string,
    readonly status: number | null = null,
    options: { refusedAddress?: boolean } = {},
  ) {
    super(message);
    this.name = 'CalDavError';
    this.refusedAddress = options.refusedAddress ?? false;
  }

  /** Wrong credentials, or a password that has been revoked. */
  get isAuthError(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /**
   * The object changed on the server since the etag we sent.
   *
   * Not a failure to retry: our body was written against a version that no
   * longer exists, so the only safe answer is to read the new one first. Every
   * write here is conditional precisely so this shows up as a status instead of
   * as a silently overwritten appointment.
   */
  get isPreconditionFailed(): boolean {
    return this.status === 412;
  }

  /** The object is not there. For a delete, that is the desired end state. */
  get isNotFound(): boolean {
    return this.status === 404 || this.status === 410;
  }
}

/** A redirect to another host, refused because the password would go along. */
export class CalDavRedirectError extends CalDavError {
  constructor(message: string, status: number) {
    super(message, status);
    this.name = 'CalDavRedirectError';
  }
}

export interface DavRequestOptions {
  method: 'PROPFIND' | 'REPORT' | 'GET' | 'OPTIONS' | 'PUT' | 'DELETE';
  /** Absolute URL, or a server path such as `/caldav/`. */
  url: string;
  body?: string;
  depth?: '0' | '1';
  /** Overrides the default 30s. A multiget over a year of events needs longer. */
  timeoutMs?: number;
  /** Overrides the default `application/xml`. A calendar object is `text/calendar`. */
  contentType?: string;
  /** Extra headers, lowercase keys. Conditional writes travel here. */
  headers?: Readonly<Record<string, string>>;
  /**
   * Which statuses count as success. Defaults to the read statuses, because a
   * write answers 201 Created or 204 No Content and has to say so itself.
   */
  okStatuses?: readonly number[];
}

export interface DavResponse {
  status: number;
  text: string;
  /** Parsed only for `multistatus` bodies; null for an empty or non-XML one. */
  xml: Record<string, XmlNode> | null;
  /**
   * The version the server reports for the resource, when it reports one on the
   * response itself. A write that gets an etag back saves the next pass a fetch;
   * a server that omits it is entirely within its rights, hence nullable.
   */
  etag: string | null;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** 200 OK for a GET or OPTIONS, 207 Multi-Status for the report-style reads. */
const READ_OK_STATUSES = [200, 207] as const;

/** Fetch, narrowed to what this client uses, so tests can hand in a fake. */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  status: number;
  text: () => Promise<string>;
  /** Optional so a test fake can stay a two-liner. */
  headers?: { get: (name: string) => string | null };
}>;

export interface DavClientOptions {
  credentials: CalDavCredentials;
  logger: Logger;
  fetchImpl?: FetchLike;
  /** Default per-request timeout; a connection check waits less than a sync. */
  timeoutMs?: number;
}

/** How many redirects one request follows, all within the origin. */
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];

export class DavClient {
  private readonly origin: string;
  /**
   * The path of the configured address, where discovery starts. `/` for an
   * address that is only a host (mailbox.org), `/remote.php/dav/` for a
   * Nextcloud: a server mounted below the root does not answer at the root.
   */
  readonly basePath: string;
  private readonly authorization: string;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: DavClientOptions) {
    const base = new URL(options.credentials.baseUrl);
    this.origin = base.origin;
    this.basePath = base.pathname === '' ? '/' : base.pathname;
    const raw = `${options.credentials.username}:${options.credentials.password}`;
    this.authorization = `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  }

  /**
   * Turns a server-relative href into an absolute URL.
   *
   * Every href in a multistatus response is a path, not a URL, and it is
   * resolved against the *origin* rather than against the request URL: a
   * `calendar-home-set` of `/caldav/` discovered while asking about
   * `/principals/users/3` must not become `/principals/caldav/`.
   */
  resolve(href: string): string {
    return new URL(href, this.origin).toString();
  }

  /**
   * One request, following a redirect only while it stays on the origin.
   *
   * The global `fetch` follows redirects by itself, which is fine for the
   * deployment's own account. A person's own account goes through a fetch
   * that follows nothing (issue #379), so the 3xx arrives here: a hop on the
   * same origin is asked again, through the same fetch and therefore through
   * the same address check, and a hop to another host is refused, because
   * every request carries the password and the other host never got it.
   */
  async request(options: DavRequestOptions): Promise<DavResponse> {
    let url = this.resolve(options.url);
    for (let hop = 0; ; hop += 1) {
      const response = await this.send(options, url);
      if (!REDIRECT_STATUSES.includes(response.status) || response.location === null) {
        return this.finish(options, url, response);
      }
      const next = new URL(response.location, url);
      if (next.origin !== this.origin) {
        throw new CalDavRedirectError(
          `${options.method} ${url} redirects to another host (${next.host})`,
          response.status,
        );
      }
      if (hop >= MAX_REDIRECTS) {
        throw new CalDavError(`${options.method} ${url} redirected too often`, response.status);
      }
      url = next.toString();
    }
  }

  private async send(
    options: DavRequestOptions,
    url: string,
  ): Promise<{ status: number; text: string; etag: string | null; location: string | null }> {
    const headers: Record<string, string> = {
      authorization: this.authorization,
      // Servers that content-negotiate hand back HTML error pages otherwise.
      accept: 'application/xml, text/xml',
      ...options.headers,
    };
    if (options.body !== undefined) {
      headers['content-type'] = options.contentType ?? 'application/xml; charset=utf-8';
    }
    if (options.depth !== undefined) headers.depth = options.depth;

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      options.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    try {
      const response = await this.fetchImpl(url, {
        method: options.method,
        headers,
        body: options.body,
        signal: controller.signal,
      });
      const status = response.status;
      const text = await response.text();
      // Method, URL and status only. A CalDAV body is calendar content.
      this.options.logger.debug('CalDAV request', { method: options.method, url, status });
      return {
        status,
        text,
        etag: response.headers?.get('etag') ?? null,
        location: response.headers?.get('location') ?? null,
      };
    } catch (error) {
      throw new CalDavError(`${options.method} ${url} failed: ${describeFailure(error)}`, null, {
        refusedAddress: isRefusedAddress(error),
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private finish(
    options: DavRequestOptions,
    url: string,
    response: { status: number; text: string; etag: string | null },
  ): DavResponse {
    const { status, text, etag } = response;
    const ok = options.okStatuses ?? READ_OK_STATUSES;
    if (!ok.includes(status)) {
      throw new CalDavError(`${options.method} ${url} -> HTTP ${status}: ${excerpt(text)}`, status);
    }
    return { status, text, xml: parseIfXml(text), etag };
  }
}

/**
 * Whether a fetch refused the address before connecting. Recognised by the
 * code the guarded fetch puts on its error (`EREFUSEDADDRESS`), so this
 * package needs no import from the one that guards.
 */
function isRefusedAddress(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'EREFUSEDADDRESS'
  );
}

function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // Node's fetch wraps the network error; its cause names what actually failed.
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error ? `${error.message} (${cause.message})` : error.message;
}

/**
 * Parses a body only when it actually looks like XML.
 *
 * A read always answers `multistatus`, but a write answers with nothing at all,
 * and an accepted PUT that returned a courtesy HTML page must not fail the write
 * it just completed.
 */
function parseIfXml(text: string): Record<string, XmlNode> | null {
  const trimmed = text.trim();
  return trimmed.startsWith('<') ? parseXml(trimmed) : null;
}

/**
 * A short, single-line excerpt for an error message. Bounded because a CalDAV
 * error body can carry the whole rejected calendar object, and an appointment's
 * contents do not belong in a log line.
 */
function excerpt(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}
