/** The JSON-RPC shapes and codes both transports and both protocol eras share. */

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: { code: number; message: string; data?: unknown };
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

/**
 * A message the server sends without being asked.
 *
 * It has no `id`, so it is never answered, and it is the only shape that
 * travels from server to client outside a response. Today there are three:
 * `notifications/resources/updated`, `notifications/tools/list_changed` and,
 * in revision 2026-07-28, `notifications/subscriptions/acknowledged`.
 */
export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export const JSON_RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /**
   * `resources/read` on a URI this caller cannot have, for the handshake
   * revisions. 2026-07-28 says `invalidParams` instead.
   */
  resourceNotFound: -32002,
  /** 2026-07-28: a header and the body say different things. */
  headerMismatch: -32020,
  /** 2026-07-28: asked for something its client did not declare. */
  missingClientCapability: -32021,
  /** 2026-07-28: a version this server does not speak. */
  unsupportedProtocolVersion: -32022,
} as const;
