import { type ToolUsageCall } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import {
  createMcpRequestHandler,
  type ExocortexApiClient,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type ListenChannel,
  type ResourceSubscriptions,
  toolsFor,
  type WriteConfirmationGate,
} from '@exocortex/mcp-tools';

import { type McpEnv } from './env.js';

/**
 * Builds the `handler` passed to `createStdioServer`.
 *
 * Method dispatch itself lives in `@exocortex/mcp-tools`, shared with the
 * Streamable HTTP endpoint in `apps/api`. What stays here is the wiring that
 * is specific to running as a subprocess: which tools this bin offers, and
 * that the confirmation gate is driven by an environment variable rather than
 * by a credential.
 */
export function createRequestHandler(options: {
  client: ExocortexApiClient;
  gate: WriteConfirmationGate;
  env: McpEnv;
  logger: Logger;
  /** See `McpRequestHandlerOptions.agentSession`. One id per process. */
  agentSessionId: string;
  /**
   * This process's subscriptions. One set for the whole bin, for the same
   * reason the agent session is minted once: a subprocess serves exactly one
   * client, so "this connection" and "this process" are the same thing.
   */
  subscriptions: ResourceSubscriptions;
  /** The same for a client of revision 2026-07-28, which holds several (`listen.ts`). */
  listen?: ListenChannel;
  /**
   * Where each call is reported for the tool usage count (issue #402). The
   * API cannot count a stdio call by itself: the REST requests a tool makes
   * carry no tool name, and one call may make several of them.
   */
  onToolCall?: (call: ToolUsageCall) => void;
}): (request: JsonRpcRequest) => Promise<JsonRpcResponse | null> {
  return createMcpRequestHandler({
    client: options.client,
    tools: toolsFor('mcp'),
    // A subprocess *is* the session: it is started for one client, serves only
    // that client, and dies with it. So the identity is minted once here and
    // needs nothing from the protocol to stay stable (ADR-022).
    agentSession: { externalId: options.agentSessionId, transport: 'stdio' },
    // This bin serves the full catalogue, so it also serves the half of the
    // protocol a person drives: pages to attach and rule pages as prompts.
    context: true,
    // And the third part of it: a page that was attached is watched, because
    // stdout stays open for as long as the client does (issue #48).
    subscriptions: options.subscriptions,
    listen: options.listen,
    gate: options.gate,
    // The variable widens the gate rather than switching it on: the calls no
    // snapshot undoes are confirmed either way, and a deployment that wants the
    // old behaviour -- ask twice before every write -- sets it to true.
    confirm: options.env.EXOCORTEX_REQUIRE_WRITE_CONFIRMATION ? 'all' : 'irreversible',
    askPerson: options.env.EXOCORTEX_ASK_PERSON,
    logger: options.logger,
    ...(options.onToolCall === undefined ? {} : { onToolCall: options.onToolCall }),
  });
}
