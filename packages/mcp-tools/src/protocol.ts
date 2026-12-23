import { createHash } from 'node:crypto';

import { type ToolUsageCall } from '@exocortex/contracts';

import { announceAgentSession, clientLabelFrom } from './agent-session.js';
import { readAppView } from './app-view.js';
import { needsConfirmation, personQuestion } from './ask-person.js';
import { createToolCallAnswerer } from './tool-call.js';
export { toMcpResult } from './tool-result.js';
import { describeApiError, type ExocortexApiClient, ExocortexApiError } from './client.js';
import { type WriteConfirmationGate } from './confirm.js';
import { buildServerInstructions } from './instructions.js';
import {
  JSON_RPC_ERROR_CODES,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from './json-rpc.js';
import { isModernRequest } from './modern.js';
import { cancelListening, createModernHandler, type ListenChannel } from './modern-handler.js';
import { getMcpPrompt, listMcpPrompts } from './prompts.js';
import { listMcpResources, listMcpResourceTemplates, readMcpResource } from './resources.js';
import { MAX_RESOURCE_SUBSCRIPTIONS, type ResourceSubscriptions } from './subscriptions.js';
import { offersTasks } from './task.js';
import { type AnyToolDefinition, ToolInputValidationError, type ToolResult } from './tool.js';
import { toolCallOutcome } from './tool-usage.js';
import { createToolDiscoveryTools } from './tools/tool-discovery.js';

/**
 * The MCP method dispatch, with no transport in it.
 *
 * There are two transports now: the stdio bin in `apps/mcp`, which a client
 * starts as a subprocess, and the Streamable HTTP endpoint in `apps/api`,
 * which a remote client such as ChatGPT talks to over the network. They frame
 * messages very differently and share every line of what a message *means*, so
 * the meaning lives here and each transport only carries bytes.
 */

/**
 * Protocol revisions this server implements behind an `initialize`. The newest
 * is offered when a client asks for something we do not know; `initialize` echoes the client's
 * own version when we do know it, which is what the specification asks for. Revision 2026-07-28 has no handshake and is
 * served beside these (`modern.ts`).
 */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const DEFAULT_SERVER_INFO = { name: 'exocortex', version: '0.1.0' } as const;

/**
 * Just enough of `@exocortex/logger` to report an unknown method. The tool
 * catalogue is a leaf package and must not depend on the logger package
 * (`scripts/dependency-graph.mjs`), so the shape is declared structurally and
 * every caller passes its own logger in.
 */
export interface McpProtocolLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

export interface McpRequestHandlerOptions {
  client: ExocortexApiClient;
  /**
   * The tools this connection may list *and* call. Restricting the list is the
   * only thing that restricts calling: `tools/call` resolves names against this
   * array, not against the full catalogue, so a connection served a subset
   * cannot reach the rest of it by guessing a name.
   */
  tools: readonly AnyToolDefinition[];
  /** Two-step confirmation. Omit to run without one, whatever `confirm` says. */
  gate?: WriteConfirmationGate;
  /**
   * How much of the catalogue the gate covers.
   *
   * `irreversible` (the default) spends it on the handful of calls no snapshot
   * undoes. `all` puts it in front of every mutating tool, which is what this
   * used to do unconditionally; it is a deployment's choice, not a default,
   * because the cost lands on every ordinary write and the benefit is thin.
   * See `ToolDefinition.irreversible`.
   */
  confirm?: 'irreversible' | 'all';
  /**
   * Whether a call the gate covers is put to the person through their client,
   * where that client can ask (issue #445, ADR-151). Off by default: a client
   * nobody sits at says it can ask too, and answers "cancel" by itself.
   */
  askPerson?: boolean;
  /**
   * Mixed into the gate's key so two callers can never confirm each other's
   * pending write. Irrelevant for stdio, where the gate lives in a subprocess
   * that serves exactly one client; essential for the HTTP endpoint, where one
   * gate instance serves every user of the deployment.
   */
  principal?: string;
  /**
   * Whether this connection also serves resources and prompts, the two halves
   * of the protocol a *person* drives rather than the model.
   *
   * Off unless asked for, and asked for only on the full catalogue: the
   * research and memory surfaces exist because a client handed everything
   * reaches for the wrong thing, and an attach menu full of pages would undo
   * exactly that. A surface that offers neither still answers both list calls
   * truthfully with an empty array, so no handshake breaks.
   */
  context?: boolean;
  /**
   * Where this connection's `resources/subscribe` is recorded (issue #48).
   *
   * Passed in rather than created here, because the set outlives one handler:
   * over HTTP a handler is built per request and the subscription has to
   * survive until the change arrives, and the thing that delivers the
   * notification is the transport, not the dispatcher. Omit it and the two
   * subscribe methods are refused and the capability is not announced, which
   * is the honest answer for a transport with no channel to notify on.
   */
  subscriptions?: ResourceSubscriptions;
  /**
   * The working session every write of this connection belongs to (ADR-022).
   *
   * Announced at `initialize` and carried on every REST call after it, which
   * is what lets an administrator later ask what one agent touched and take
   * all of it back at once. Omit it and the connection writes exactly as
   * before, unjournalled: the transport that has no stable identity to offer
   * should not invent one.
   */
  agentSession?: { externalId: string; transport: 'stdio' | 'http' };
  /**
   * Finding and calling tools this connection is not listed (issues #256,
   * #265).
   *
   * Set, the connection also lists `exo_tool_search`, which looks through
   * the tools of `catalogue` that `tools` left out, and the two dispatchers
   * `exo_tool_read` and `exo_tool_write`, which run the ones named in
   * `executable` through this handler's own `callTool` (and `exo_tool_execute`,
   * callable but unlisted, for connectors that cached the spike's name).
   * Everything else stays where `tools` puts it: a name that is neither listed
   * nor executable is still not callable. `searchText` adds words per tool
   * name to the search. Only the compact endpoint sets it; a connection that
   * lists the whole surface has nothing to discover.
   */
  discovery?: {
    catalogue: readonly AnyToolDefinition[];
    executable: readonly string[];
    searchText?: ReadonlyMap<string, string>;
  };
  /**
   * Whether this transport tells an open connection that its tool list
   * changed (issue #391, ADR-122).
   *
   * Announced as `capabilities.tools.listChanged`, and only by a transport
   * that can keep the promise: the HTTP endpoint holds a stream per
   * connection and sends `notifications/tools/list_changed` on it when the
   * catalogue the client last listed is no longer the one it would get. The
   * stdio bin cannot: its catalogue is the code it was started with, so a
   * new one arrives only with a new process, which lists afresh anyway.
   */
  toolsListChanged?: boolean;
  /**
   * Holds the `subscriptions/listen` streams of revision 2026-07-28 for a
   * transport on which they share one channel, which is stdio. Over HTTP each
   * is the response of its own request, so the controller opens it and never
   * hands it to this dispatcher.
   */
  listen?: ListenChannel;
  /**
   * Told about every tool call this connection ran, with its outcome (issue
   * #402, ADR-125): the tool, `ok`/`error`/`refused`, and for a call a
   * dispatcher ran the dispatcher's name in `via`, beside the dispatcher's own
   * call. A call held at the confirmation gate did not run and is not told.
   * Called synchronously and guarded: whatever it throws is logged, never
   * returned, so counting cannot fail or slow the call it counts.
   */
  onToolCall?: (call: ToolUsageCall) => void;
  serverInfo?: { name: string; version: string };
  logger?: McpProtocolLogger;
}

export interface McpRequestHandler {
  (request: JsonRpcRequest): Promise<JsonRpcResponse | null>;
  /**
   * What this connection's `tools/list` answers, as a short hash (see
   * `toolListFingerprint`). A transport compares it with the one a client
   * last listed to decide whether that client holds a stale catalogue.
   */
  readonly toolListFingerprint: string;
}

/**
 * The notification that makes a client fetch `tools/list` again.
 *
 * It carries nothing: the specification leaves the new list to the client's
 * next `tools/list`, so there is no second copy that could disagree with it.
 */
export function toolListChangedNotification(): JsonRpcNotification {
  return { jsonrpc: '2.0', method: 'notifications/tools/list_changed' };
}

/**
 * A short hash over exactly what `tools/list` answers: names, descriptions,
 * input schemas and annotations, in order.
 *
 * Computed from the answer rather than from a version number somebody has to
 * remember to raise, so a reworded description is a new catalogue the moment
 * it is deployed (issue #391: a client kept the descriptions from before
 * #383 and nothing on the wire said they were old). Sixteen hex characters
 * are plenty to tell two catalogues apart and short enough for a log line.
 */
export function toolListFingerprint(listing: ReturnType<typeof toMcpToolList>): string {
  return createHash('sha256').update(JSON.stringify(listing)).digest('hex').slice(0, 16);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds the MCP method dispatcher. Returns `null` for notifications (a
 * request without an `id`), which get no response at all — writing nothing is
 * the correct behaviour there, not an omission.
 */
export function createMcpRequestHandler(options: McpRequestHandlerOptions): McpRequestHandler {
  const { client, tools, gate, principal, logger, subscriptions } = options;
  const context = options.context ?? false;
  const confirm = options.confirm ?? 'irreversible';
  const toolsListChanged = options.toolsListChanged ?? false;
  const serverInfo = options.serverInfo ?? DEFAULT_SERVER_INFO;
  const discovery =
    options.discovery === undefined
      ? { listed: [], aliases: [] }
      : createToolDiscoveryTools({
          catalogue: options.discovery.catalogue,
          listed: tools.map((tool) => tool.name),
          executable: options.discovery.executable,
          ...(options.discovery.searchText === undefined
            ? {}
            : { searchText: options.discovery.searchText }),
          // The same function a direct `tools/call` ends in, so an indirect
          // call is validated, gated and journalled exactly like one.
          dispatch: (tool, rawInput, via) => callTool(tool, rawInput, { via }),
        });
  const listed: readonly AnyToolDefinition[] = [...tools, ...discovery.listed];
  // An alias is resolved like a listed tool and simply not announced.
  const byName = new Map([...listed, ...discovery.aliases].map((tool) => [tool.name, tool]));
  // Built once: the listing cannot change while this handler lives, and the
  // fingerprint has to describe the very bytes `tools/list` answers with.
  const listing = toMcpToolList(listed);
  const fingerprint = toolListFingerprint(listing);
  // The catalogue rides along in the version as semver build metadata, so a
  // client log or a person comparing two connections can see which catalogue
  // each one was handed at the handshake.
  const announcedServerInfo = {
    name: serverInfo.name,
    version: `${serverInfo.version}+tools.${fingerprint}`,
  };

  // Stamped here rather than only at `initialize`, because over HTTP every
  // message arrives as its own request with its own handler and its own
  // client: the handshake happened, but not in this process's memory. The
  // label is refined below when an `initialize` does pass through.
  if (options.agentSession !== undefined) {
    client.setAgentSession?.({ externalId: options.agentSession.externalId });
  }

  /** Hands a finished call to `onToolCall`, which may never fail it. */
  function count(tool: AnyToolDefinition, outcome: ToolUsageCall['outcome'], via?: string): void {
    if (options.onToolCall === undefined) return;
    try {
      options.onToolCall({ tool: tool.name, outcome, ...(via === undefined ? {} : { via }) });
    } catch (error) {
      logger?.warn('A tool call could not be counted', {
        tool: tool.name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Runs one call. `via` names the dispatcher that handed it on, if one did.
   * Every call that ran is counted once (issue #402): a call held at the
   * confirmation gate did not run and is not, and a defect that throws is
   * counted as an error before it is rethrown.
   */
  async function callTool(
    tool: AnyToolDefinition,
    rawInput: unknown,
    { via, confirmed = false }: { via?: string; confirmed?: boolean } = {},
  ): Promise<ToolResult> {
    if (gate !== undefined && !confirmed && needsConfirmation(tool, confirm)) {
      const target = tool.targetOf(rawInput);
      if (target !== null) {
        const check = gate.check({ toolName: tool.name, target, payload: rawInput, principal });
        if (check.state === 'pending') {
          // What the call would do goes *before* the prompt that asks about it.
          // A model that reads the first line and repeats the call has then
          // read the consequence; a footer after ten lines of gate wording has
          // no such guarantee.
          const preview = await tool.previewOf(client, rawInput);
          // A confirmation prompt is not a protocol failure: the model must
          // be able to read it and call the tool again to confirm.
          return {
            text: preview === null ? check.message : `${preview}\n\n${check.message}`,
            isError: false,
          };
        }
      }
    }

    let result: ToolResult;
    try {
      result = await runTool(tool, rawInput);
    } catch (error) {
      count(tool, 'error', via);
      throw error;
    }
    count(tool, toolCallOutcome(result), via);
    return result;
  }

  /** The call itself, with the API's and the input's refusals turned into results. */
  async function runTool(tool: AnyToolDefinition, rawInput: unknown): Promise<ToolResult> {
    try {
      return await tool.run(client, rawInput);
    } catch (error) {
      // The code beside the text, so a client can tell a refusal from a
      // typo without reading German (issue #256).
      if (error instanceof ExocortexApiError) {
        return {
          text: describeApiError(error),
          isError: true,
          data: { error: error.code, status: error.status },
        };
      }
      if (error instanceof ToolInputValidationError) {
        const issues = error.issues.map((issue) => ({
          path: issue.path.join('.') || '(root)',
          message: issue.message,
        }));
        const paths = issues.map((issue) => `${issue.path}: ${issue.message}`);
        return {
          text: `Ungültige Eingabe:\n${paths.join('\n')}`,
          isError: true,
          data: { error: 'invalid_input', issues },
        };
      }
      throw error;
    }
  }

  const capabilities = buildCapabilities({
    context,
    subscribe: subscriptions !== undefined || options.listen !== undefined,
    toolsListChanged,
  });

  /**
   * The deployment's own filing and writing rules, for the clients that can
   * act on them. A catalogue without `exo_page_create` is one of the two tiny
   * surfaces shaped for a foreign client (research, memory); instructions
   * about where a page belongs would be noise there.
   */
  async function instructions(): Promise<string | null> {
    return byName.has('exo_page_create') ? buildServerInstructions(client) : null;
  }

  const handleModern = createModernHandler({
    client,
    capabilities,
    serverInfo: announcedServerInfo,
    instructions,
    agentSessionId: options.agentSession?.externalId,
    listen: options.listen,
    offered: { toolsListChanged, resources: context },
    tasks: offersTasks(byName),
    handleShared: (request) => handleShared(request),
  });

  async function handleRequest(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    return isModernRequest(request) ? handleModern(request) : handleShared(request);
  }

  const answerToolCall = createToolCallAnswerer({
    byName,
    callTool,
    heldForPerson: personQuestion(options, confirm),
  });

  /** The methods of the handshake revisions, most of which both eras have. */
  async function handleShared(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const hasId = typeof request.id === 'string' || typeof request.id === 'number';
    const id = hasId ? (request.id as string | number) : null;

    // Notifications (no id) never get a response, per JSON-RPC 2.0.
    const respond = (result: unknown): JsonRpcResponse | null =>
      hasId ? { jsonrpc: '2.0', id, result } : null;
    const respondError = (code: number, message: string, data?: unknown): JsonRpcResponse | null =>
      hasId
        ? {
            jsonrpc: '2.0',
            id,
            error: data === undefined ? { code, message } : { code, message, data },
          }
        : null;

    switch (request.method) {
      case 'initialize': {
        const params = isRecord(request.params) ? request.params : {};
        if (options.agentSession !== undefined) {
          await announceAgentSession({
            client,
            externalId: options.agentSession.externalId,
            transport: options.agentSession.transport,
            label: clientLabelFrom(params),
            onError: (reason) => {
              logger?.warn('Agent session could not be announced', { reason });
            },
          });
        }
        return respond(
          buildInitializeResult(params, {
            capabilities,
            serverInfo: announcedServerInfo,
            instructions: await instructions(),
          }),
        );
      }

      case 'notifications/initialized':
        return null;

      case 'notifications/cancelled':
        cancelListening(request, options.listen);
        return null;

      case 'ping':
        return respond({});

      case 'tools/list':
        return respond({ tools: listing });

      case 'tools/call':
        return answerToolCall(request);

      default:
        // Answered rather than refused even where this connection offers none:
        // a client that advertises no capability for resources or prompts
        // still probes them on connect, and an empty list keeps the handshake
        // from failing.
        if (CONTEXT_METHODS.has(request.method)) {
          const outcome = await dispatchContextMethod({
            client,
            context,
            views: new Set(listed.flatMap((tool) => tool.viewUri ?? [])),
            subscriptions,
            method: request.method,
            params: isRecord(request.params) ? request.params : {},
          });
          return 'result' in outcome
            ? respond(outcome.result)
            : respondError(outcome.code, outcome.message);
        }
        logger?.warn('Unknown MCP method', { method: request.method });
        return respondError(
          JSON_RPC_ERROR_CODES.methodNotFound,
          `Method not found: ${request.method}`,
        );
    }
  }

  return Object.assign(handleRequest, { toolListFingerprint: fingerprint });
}

/**
 * What this connection offers, for `initialize` and `server/discover` alike.
 *
 * A client asks for nothing it was not offered here, so an unannounced
 * capability is an unreachable one however well it works.
 */
function buildCapabilities(input: {
  context: boolean;
  subscribe: boolean;
  toolsListChanged: boolean;
}): Record<string, unknown> {
  return {
    // A client registers its handler for the notification only when this
    // says true (the official SDK skips it otherwise), so the flag is what
    // decides whether a changed catalogue can reach it at all.
    tools: { listChanged: input.toolsListChanged },
    ...(input.context
      ? {
          // `subscribe` follows the transport, not the deployment: a channel
          // the server can write on unasked is what makes the promise
          // keepable, and the stdio bin and the HTTP endpoint open one each
          // in their own way (ADR-035). `listChanged` stays false, because
          // the listing is "recently edited", which changes constantly and
          // is not something a client should refetch on every keystroke.
          resources: { subscribe: input.subscribe, listChanged: false },
          prompts: { listChanged: false },
        }
      : {}),
  };
}

/** What `initialize` answers. */
function buildInitializeResult(
  params: Record<string, unknown>,
  input: {
    capabilities: Record<string, unknown>;
    serverInfo: { name: string; version: string };
    instructions: string | null;
  },
): Record<string, unknown> {
  const { capabilities, serverInfo, instructions } = input;
  const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined;
  const known = SUPPORTED_PROTOCOL_VERSIONS.find((version) => version === asked);
  return {
    protocolVersion: known ?? LATEST_PROTOCOL_VERSION,
    capabilities,
    serverInfo,
    // Read by every client that has a system prompt to put it in. Omitted
    // rather than sent empty: a key with nothing behind it is a claim that
    // there is nothing to say.
    ...(instructions === null || instructions.length === 0 ? {} : { instructions }),
  };
}

/** The methods `dispatchContextMethod` below answers. */
const CONTEXT_METHODS = new Set([
  'resources/list',
  'resources/templates/list',
  'resources/read',
  'resources/subscribe',
  'resources/unsubscribe',
  'prompts/list',
  'prompts/get',
]);

type ContextOutcome = { result: unknown } | { code: number; message: string };

/**
 * The five methods that serve resources and prompts.
 *
 * Their own function rather than five more arms of the dispatcher's switch:
 * they share a precondition (this connection serves them at all) and none of
 * them touches the tool catalogue or the confirmation gate around it.
 */
async function dispatchContextMethod(input: {
  client: ExocortexApiClient;
  context: boolean;
  /** The views the tools of this connection name; no other is served. */
  views: ReadonlySet<string>;
  subscriptions: ResourceSubscriptions | undefined;
  method: string;
  params: Record<string, unknown>;
}): Promise<ContextOutcome> {
  const { client, context, subscriptions, params } = input;

  switch (input.method) {
    case 'resources/list':
      return { result: { resources: context ? await listMcpResources(client) : [] } };

    case 'resources/templates/list':
      return { result: { resourceTemplates: context ? listMcpResourceTemplates() : [] } };

    case 'resources/read': {
      const uri = typeof params.uri === 'string' ? params.uri : '';
      const view = input.views.has(uri) ? readAppView(uri) : null;
      const contents = view ?? (context ? await readMcpResource(client, uri) : null);
      return contents === null
        ? { code: JSON_RPC_ERROR_CODES.resourceNotFound, message: `Resource not found: ${uri}` }
        : { result: contents };
    }

    case 'resources/subscribe':
    case 'resources/unsubscribe':
      return dispatchSubscription({
        subscriptions: context ? subscriptions : undefined,
        method: input.method,
        uri: typeof params.uri === 'string' ? params.uri : '',
      });

    case 'prompts/list':
      return { result: { prompts: context ? await listMcpPrompts(client) : [] } };

    default: {
      const name = typeof params.name === 'string' ? params.name : '';
      const prompt = context ? await getMcpPrompt(client, name) : null;
      return prompt === null
        ? { code: JSON_RPC_ERROR_CODES.invalidParams, message: `Unknown prompt: ${name}` }
        : { result: prompt };
    }
  }
}

/**
 * `resources/subscribe` and `resources/unsubscribe`.
 *
 * Refused rather than answered empty when this connection has no channel,
 * unlike the two list methods: a client told "fine" that then never hears
 * anything has been lied to and has no second way to find out. An empty
 * listing can afford to be an answer, because an empty listing is the truth.
 */
function dispatchSubscription(input: {
  subscriptions: ResourceSubscriptions | undefined;
  method: string;
  uri: string;
}): ContextOutcome {
  const { subscriptions, uri } = input;
  if (subscriptions === undefined) {
    return {
      code: JSON_RPC_ERROR_CODES.methodNotFound,
      message: `This connection does not offer resource subscriptions: ${input.method}`,
    };
  }

  if (input.method === 'resources/unsubscribe') {
    subscriptions.unsubscribe(uri);
    return { result: {} };
  }

  switch (subscriptions.subscribe(uri)) {
    case 'unknown-uri':
      return { code: JSON_RPC_ERROR_CODES.resourceNotFound, message: `Resource not found: ${uri}` };
    case 'too-many':
      return {
        code: JSON_RPC_ERROR_CODES.invalidParams,
        message: `This connection already holds the maximum of ${String(MAX_RESOURCE_SUBSCRIPTIONS)} subscriptions`,
      };
    default:
      return { result: {} };
  }
}

/** MCP tool behaviour hints, as the specification defines them. */
export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
}

/** MCP `tools/list` shape. */
export function toMcpToolList(tools: readonly AnyToolDefinition[]): {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations: McpToolAnnotations;
  _meta?: { ui: { resourceUri: string; visibility: string[] } };
}[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.jsonSchema,
    // Without these a client cannot tell a search from a deletion, so it has
    // to treat the whole catalogue as one risk class. Clients that gate write
    // access behind a separate opt-in -- ChatGPT's connectors do -- read
    // `readOnlyHint` to decide which side of that line a tool falls on, which
    // makes the annotation the difference between a usable catalogue and a
    // read-only one.
    annotations: {
      readOnlyHint: !tool.mutating,
      destructiveHint: tool.destructive,
      // Almost every tool acts on this deployment's own workspaces and nothing
      // else. The web-research pair (issue #26) is the exception, and the
      // specification's word for it is exactly this hint: the result comes
      // from an open-ended set of entities we do not run. Derived from
      // `untrustedOutput` rather than a flag of its own, because "the text
      // came from out there" and "this reached out there" are the same fact
      // said twice, and two flags would eventually disagree.
      openWorldHint: tool.untrustedOutput === 'web',
    },
    // `visibility` keeps the tool the model's: the view may not call it.
    ...(tool.viewUri === undefined
      ? {}
      : { _meta: { ui: { resourceUri: tool.viewUri, visibility: ['model'] } } }),
  }));
}
