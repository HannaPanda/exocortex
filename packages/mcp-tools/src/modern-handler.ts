import { clientLabelFrom } from './agent-session.js';
import { type ExocortexApiClient } from './client.js';
import {
  JSON_RPC_ERROR_CODES,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from './json-rpc.js';
import {
  type ListenFilter,
  listenFilterOf,
  MODERN_PROTOCOL_VERSION,
  modernClientInfo,
  refuseModernRequest,
  REMOVED_METHODS,
  TASKS_EXTENSION,
  toModernErrorCode,
  toModernResult,
} from './modern.js';
import { answerTaskMethod } from './task.js';

/** Where a transport with one shared channel keeps its subscriptions. */
export interface ListenChannel {
  open: (id: JsonRpcId, filter: ListenFilter) => void;
  cancel: (id: JsonRpcId) => void;
}

/** `notifications/cancelled`, which on stdio also ends a subscription. */
export function cancelListening(request: JsonRpcRequest, listen: ListenChannel | undefined): void {
  const { params } = request;
  if (typeof params !== 'object' || params === null || !('requestId' in params)) return;
  const { requestId } = params;
  if (typeof requestId === 'string' || typeof requestId === 'number') listen?.cancel(requestId);
}

/**
 * One request of revision 2026-07-28 (issue #444, ADR-150).
 *
 * What the methods do is `handleShared`, the same code the handshake
 * revisions run. What is different is that the request introduces its client
 * itself, which methods there are, and the shape of the answer.
 */
export function createModernHandler(input: {
  client: ExocortexApiClient;
  capabilities: Record<string, unknown>;
  serverInfo: { name: string; version: string };
  instructions: () => Promise<string | null>;
  agentSessionId: string | undefined;
  listen: ListenChannel | undefined;
  offered: { toolsListChanged: boolean; resources: boolean };
  /** Whether a tool here can answer with a task (issue #446). */
  tasks: boolean;
  handleShared: (request: JsonRpcRequest) => Promise<JsonRpcResponse | null>;
}): (request: JsonRpcRequest) => Promise<JsonRpcResponse | null> {
  const { client, listen } = input;
  const capabilities = input.tasks
    ? { ...input.capabilities, extensions: { [TASKS_EXTENSION]: {} } }
    : input.capabilities;

  return async (request) => {
    const { id } = request;
    // A notification is never answered, not even one that is malformed.
    if (id === undefined || id === null) {
      if (request.method === 'notifications/cancelled') cancelListening(request, listen);
      return null;
    }
    const refused = refuseModernRequest(request);
    if (refused !== null) return refused;
    if (input.agentSessionId !== undefined) {
      client.setAgentSession?.({
        externalId: input.agentSessionId,
        label: clientLabelFrom(modernClientInfo(request)),
      });
    }

    const complete = (result: unknown): JsonRpcResponse => ({
      jsonrpc: '2.0',
      id,
      result: toModernResult(request.method, result, input.serverInfo),
    });

    if (request.method === 'server/discover') {
      const text = await input.instructions();
      return complete({
        supportedVersions: [MODERN_PROTOCOL_VERSION],
        capabilities,
        ...(text === null || text.length === 0 ? {} : { instructions: text }),
      });
    }
    if (request.method === 'subscriptions/listen' && listen !== undefined) {
      const asked = listenFilterOf(request, input.offered);
      if ('refused' in asked) return asked.refused;
      listen.open(id, asked.filter);
      // Answered when the subscription ends, not when it begins.
      return null;
    }
    if (REMOVED_METHODS.has(request.method)) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: JSON_RPC_ERROR_CODES.methodNotFound,
          message: `Method not found: ${request.method}`,
        },
      };
    }

    const ofTask = input.tasks ? await answerTaskMethod(client, request) : null;
    const response = ofTask ?? (await input.handleShared(request));
    if (response === null) return null;
    if ('result' in response) return complete(response.result);
    return {
      ...response,
      error: { ...response.error, code: toModernErrorCode(response.error.code) },
    };
  };
}
