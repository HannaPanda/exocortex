import {
  JSON_RPC_ERROR_CODES,
  type JsonRpcErrorResponse,
  type JsonRpcId,
  type JsonRpcNotification,
  type JsonRpcRequest,
} from './json-rpc.js';
import { parseResourceUri } from './resources.js';
import { MAX_RESOURCE_SUBSCRIPTIONS } from './subscriptions.js';

/**
 * Protocol revision 2026-07-28, served beside the handshake revisions
 * (issue #444, ADR-150).
 *
 * The revision has no handshake and no session: every request says for itself
 * which version it speaks and what its client can do. What is different about
 * it lives here; what a method *means* stays in `protocol.ts` and is the same
 * code for both.
 */
export const MODERN_PROTOCOL_VERSION = '2026-07-28';

/** The extension that answers a call with a handle (issue #446, ADR-152). */
export const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks';

const META = {
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
  subscriptionId: 'io.modelcontextprotocol/subscriptionId',
} as const;

/** Methods only this revision has, so a request for one is one of its own. */
const MODERN_ONLY_METHODS = new Set(['server/discover', 'subscriptions/listen']);

/** Methods the revision took away. Not found, whatever the older code answers. */
export const REMOVED_METHODS: ReadonlySet<string> = new Set([
  'initialize',
  'ping',
  'resources/subscribe',
  'resources/unsubscribe',
]);

/**
 * How long a client may keep an answer, in milliseconds.
 *
 * The catalogue changes with a deploy, which an open stream announces; the
 * hour is for a client that listens to nothing. A page is never fresh: what
 * was read a second ago may have been written since.
 */
const TTL_MS: Readonly<Record<string, number>> = {
  'server/discover': 5 * 60_000,
  'tools/list': 60 * 60_000,
  'prompts/list': 5 * 60_000,
  'resources/list': 30_000,
  'resources/templates/list': 60 * 60_000,
  'resources/read': 0,
};

/** The headers the revision has a client repeat from the body, as received. */
export interface ModernHeaders {
  protocolVersion: string | undefined;
  method: string | undefined;
  name: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function paramsOf(request: JsonRpcRequest): Record<string, unknown> {
  return isRecord(request.params) ? request.params : {};
}

export function requestMetaOf(request: JsonRpcRequest): Record<string, unknown> {
  const meta = paramsOf(request)._meta;
  return isRecord(meta) ? meta : {};
}

/** What the client of this one request can do; nothing for a handshake client. */
export function clientCapabilitiesOf(request: JsonRpcRequest): Record<string, unknown> {
  const capabilities = requestMetaOf(request)[META.clientCapabilities];
  return isRecord(capabilities) ? capabilities : {};
}

/**
 * Which era a request belongs to. It names its version in `_meta`, or in the
 * header, or asks for something only this revision has; everything else is a
 * client of the handshake.
 */
export function isModernRequest(request: JsonRpcRequest, headerVersion?: string): boolean {
  return (
    META.protocolVersion in requestMetaOf(request) ||
    headerVersion === MODERN_PROTOCOL_VERSION ||
    MODERN_ONLY_METHODS.has(request.method)
  );
}

/** `clientInfo` of a modern request, in the shape `clientLabelFrom` reads. */
export function modernClientInfo(request: JsonRpcRequest): { clientInfo: unknown } {
  return { clientInfo: requestMetaOf(request)[META.clientInfo] };
}

function refusal(
  request: JsonRpcRequest,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  return {
    jsonrpc: '2.0',
    id: request.id ?? null,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

const BASE64_VALUE = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/;

/** An `Mcp-Name` as its client meant it: plain, or UTF-8 wrapped in base64. */
function decodeHeaderValue(value: string): string {
  const encoded = BASE64_VALUE.exec(value)?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, 'base64').toString('utf8');
}

/** The parameter `Mcp-Name` has to repeat, for the methods that have one. */
const NAMED_BY: ReadonlyMap<string, string> = new Map([
  ['tools/call', 'name'],
  ['prompts/get', 'name'],
  ['resources/read', 'uri'],
  ['tasks/get', 'taskId'],
  ['tasks/update', 'taskId'],
  ['tasks/cancel', 'taskId'],
]);

function nameInBody(request: JsonRpcRequest): string | undefined {
  const key = NAMED_BY.get(request.method);
  const value = key === undefined ? undefined : paramsOf(request)[key];
  return typeof value === 'string' ? value : undefined;
}

function headerMismatch(request: JsonRpcRequest, headers: ModernHeaders): string | null {
  const version = requestMetaOf(request)[META.protocolVersion];
  if (headers.protocolVersion !== version) {
    return 'MCP-Protocol-Version does not match the protocol version in _meta';
  }
  if (headers.method !== request.method) return 'Mcp-Method does not match the method in the body';
  const expected = nameInBody(request);
  // Named by nothing, or a call without its name, which the method refuses.
  if (expected === undefined) return null;
  return headers.name === undefined || decodeHeaderValue(headers.name) !== expected
    ? 'Mcp-Name does not match the body'
    : null;
}

/**
 * Why a modern request cannot be served at all, or `null`.
 *
 * Asked before the method is looked at. The HTTP transport asks it with the
 * headers and answers a refusal with 400; the dispatcher asks it again without
 * them, which is the whole check on stdio.
 */
export function refuseModernRequest(
  request: JsonRpcRequest,
  headers?: ModernHeaders,
): JsonRpcErrorResponse | null {
  const meta = requestMetaOf(request);
  const version = meta[META.protocolVersion];
  if (typeof version !== 'string' || !isRecord(meta[META.clientCapabilities])) {
    return refusal(
      request,
      JSON_RPC_ERROR_CODES.invalidParams,
      `Every request needs ${META.protocolVersion} and ${META.clientCapabilities} in _meta`,
    );
  }
  const mismatch = headers === undefined ? null : headerMismatch(request, headers);
  if (mismatch !== null) {
    return refusal(request, JSON_RPC_ERROR_CODES.headerMismatch, `Header mismatch: ${mismatch}`);
  }
  if (version !== MODERN_PROTOCOL_VERSION) {
    return refusal(
      request,
      JSON_RPC_ERROR_CODES.unsupportedProtocolVersion,
      'Unsupported protocol version',
      { supported: [MODERN_PROTOCOL_VERSION], requested: version },
    );
  }
  return null;
}

/** A result as this revision wants it: typed, signed and with its cache hints. */
export function toModernResult(
  method: string,
  result: unknown,
  serverInfo: { name: string; version: string },
): Record<string, unknown> {
  const body = isRecord(result) ? result : {};
  const ttlMs = Object.hasOwn(TTL_MS, method) ? TTL_MS[method] : undefined;
  return {
    ...body,
    // A question (issue #445) and a task (issue #446) say so themselves.
    resultType:
      body.resultType === 'input_required' || body.resultType === 'task'
        ? body.resultType
        : 'complete',
    // Private, always: every list here depends on whose token asked.
    ...(ttlMs === undefined ? {} : { ttlMs, cacheScope: 'private' }),
    _meta: { ...(isRecord(body._meta) ? body._meta : {}), [META.serverInfo]: serverInfo },
  };
}

/** An error as this revision wants it: "no such resource" has no code of its own. */
export function toModernErrorCode(code: number): number {
  return code === JSON_RPC_ERROR_CODES.resourceNotFound ? JSON_RPC_ERROR_CODES.invalidParams : code;
}

/** What a `subscriptions/listen` stream will really carry. */
export interface ListenFilter {
  toolsListChanged?: true;
  resourceSubscriptions?: string[];
}

/**
 * The part of the asked filter this connection can keep.
 *
 * A URI that is no address of ours is left out, which the acknowledgment
 * shows. A well-formed one is always taken, readable or not: refusing it would
 * answer whether the page exists (ADR-035).
 */
export function listenFilterOf(
  request: JsonRpcRequest,
  offered: { toolsListChanged: boolean; resources: boolean },
): { filter: ListenFilter } | { refused: JsonRpcErrorResponse } {
  const asked = paramsOf(request).notifications;
  if (!isRecord(asked)) {
    return {
      refused: refusal(
        request,
        JSON_RPC_ERROR_CODES.invalidParams,
        'subscriptions/listen needs a notifications filter',
      ),
    };
  }
  // No task is announced on a stream: a client asks how far one is. Wanting it
  // without having declared tasks is an error all the same (issue #446).
  const { extensions } = clientCapabilitiesOf(request);
  if ('taskIds' in asked && !(isRecord(extensions) && TASKS_EXTENSION in extensions)) {
    return {
      refused: refusal(
        request,
        JSON_RPC_ERROR_CODES.missingClientCapability,
        'Missing required client capability',
        { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } },
      ),
    };
  }
  const uris = Array.isArray(asked.resourceSubscriptions) ? asked.resourceSubscriptions : [];
  if (uris.length > MAX_RESOURCE_SUBSCRIPTIONS) {
    return {
      refused: refusal(
        request,
        JSON_RPC_ERROR_CODES.invalidParams,
        `A subscription may name at most ${String(MAX_RESOURCE_SUBSCRIPTIONS)} resources`,
      ),
    };
  }
  const known = uris.filter(
    (uri): uri is string => typeof uri === 'string' && parseResourceUri(uri) !== null,
  );
  return {
    filter: {
      ...(offered.toolsListChanged && asked.toolsListChanged === true
        ? { toolsListChanged: true as const }
        : {}),
      ...(offered.resources && known.length > 0
        ? { resourceSubscriptions: [...new Set(known)] }
        : {}),
    },
  };
}

/** The first message of every subscription: what it will carry. */
export function subscriptionAcknowledged(filter: ListenFilter): JsonRpcNotification {
  return {
    jsonrpc: '2.0',
    method: 'notifications/subscriptions/acknowledged',
    params: { notifications: filter },
  };
}

/** Names the subscription a notification belongs to, which each one has to. */
export function forSubscription(
  id: JsonRpcId,
  notification: JsonRpcNotification,
): JsonRpcNotification {
  const params = isRecord(notification.params) ? notification.params : {};
  return { ...notification, params: { ...params, _meta: { [META.subscriptionId]: id } } };
}
