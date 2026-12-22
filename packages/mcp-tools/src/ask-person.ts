import { type ExocortexApiClient } from './client.js';
import { type WriteConfirmationGate } from './confirm.js';
import { type JsonRpcRequest } from './json-rpc.js';
import { isModernRequest, requestMetaOf } from './modern.js';
import { type AnyToolDefinition, type ToolResult } from './tool.js';

/**
 * A call no snapshot undoes is put to the person through their client
 * (issue #445, ADR-151).
 *
 * This takes the place of the repeated call where the person switched it on
 * for a connection *and* this very request says its client can ask. It is no
 * authorization: the answer comes from the client, and a client can invent
 * one. What only a person may decide stays in the browser.
 */

/** The one question a held call carries. */
const QUESTION_KEY = 'confirm';
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities';
/** A dialog, not a document: enough to recognise the call by. */
const MAX_ARGUMENTS_SHOWN = 1_200;

/** The result that asks instead of answering, as the revision words it. */
export interface InputRequiredResult {
  resultType: 'input_required';
  inputRequests: Record<string, { method: 'elicitation/create'; params: Record<string, unknown> }>;
  requestState: string;
}

/** `open`: nobody is asked here, so the call goes on to the gate as it always did. */
export type HeldCall =
  | { state: 'open' }
  | { state: 'confirmed' }
  | { state: 'ask'; result: InputRequiredResult }
  | { state: 'refused'; result: ToolResult };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a call waits for a yes at all, by the repeat or by a question. */
export function needsConfirmation(
  tool: AnyToolDefinition,
  confirm: 'irreversible' | 'all',
): boolean {
  return tool.mutating && (confirm === 'all' || tool.irreversible);
}

/**
 * Whether the client of this request can show a form. Read per request: a
 * client may leave a capability out of a call it cannot serve it for. An empty
 * declaration means forms.
 */
function clientCanAsk(request: JsonRpcRequest): boolean {
  if (!isModernRequest(request)) return false;
  const capabilities = requestMetaOf(request)[CAPABILITIES_KEY];
  const elicitation = isRecord(capabilities) ? capabilities.elicitation : undefined;
  if (!isRecord(elicitation)) return false;
  return Object.keys(elicitation).length === 0 || 'form' in elicitation;
}

/** `accept`, `decline` or `cancel`; anything else is no answer. */
function answerOf(params: Record<string, unknown>): string | null {
  const responses = params.inputResponses;
  const answer = isRecord(responses) ? responses[QUESTION_KEY] : undefined;
  return isRecord(answer) && typeof answer.action === 'string' ? answer.action : null;
}

/** The weightiest line first: a terminal folds away what comes after a few. */
function questionText(tool: AnyToolDefinition, rawInput: unknown, preview: string | null): string {
  const shown = JSON.stringify(rawInput) ?? '';
  const cut =
    shown.length > MAX_ARGUMENTS_SHOWN
      ? `${shown.slice(0, MAX_ARGUMENTS_SHOWN)}\n… (gekürzt, ${String(shown.length)} Zeichen)`
      : shown;
  return [
    `Soll das ausgeführt werden? ${tool.name}`,
    ...(tool.irreversible ? ['Das lässt sich nicht rückgängig machen.'] : []),
    ...(preview === null ? [] : [preview]),
    cut,
  ].join('\n');
}

function notRun(text: string, error: string): HeldCall {
  return { state: 'refused', result: { text, isError: true, data: { error } } };
}

/**
 * Decides one call that needs a yes: ask, run, or refuse.
 *
 * The question is bound to tool, arguments and account, holds for a few
 * minutes and is used up by the first answer, whichever it is. A decline and a
 * dismissed dialog both end the call; falling back to the repeat would let the
 * model overrule a person who pressed Escape.
 */
async function holdForPerson(input: {
  client: ExocortexApiClient;
  gate: WriteConfirmationGate;
  principal: string | undefined;
  tool: AnyToolDefinition;
  rawInput: unknown;
  params: Record<string, unknown>;
}): Promise<HeldCall> {
  const { gate, tool, rawInput, params, principal } = input;
  const target = tool.targetOf(rawInput);
  // Arguments the tool cannot read are refused by the tool itself.
  if (target === null) return { state: 'open' };

  const call = { toolName: tool.name, target, payload: rawInput, principal };
  const answer = answerOf(params);
  if (answer !== null && typeof params.requestState === 'string') {
    const known = gate.settleQuestion(params.requestState, call);
    if (answer !== 'accept') {
      return notRun(
        `${tool.name} wurde NICHT ausgeführt: Die Person hat abgelehnt oder die Rückfrage ` +
          'geschlossen. Wiederhole den Aufruf nicht von dir aus. Frag nach, was stattdessen ' +
          'geschehen soll.',
        'declined_by_person',
      );
    }
    if (known) return { state: 'confirmed' };
    return notRun(
      `${tool.name} wurde NICHT ausgeführt: Die Rückfrage ist abgelaufen, schon beantwortet oder ` +
        'gehört zu einem anderen Aufruf. Ein neuer Aufruf fragt die Person noch einmal.',
      'question_expired',
    );
  }

  const preview = await tool.previewOf(input.client, rawInput);
  return {
    state: 'ask',
    result: {
      resultType: 'input_required',
      inputRequests: {
        [QUESTION_KEY]: {
          method: 'elicitation/create',
          params: {
            mode: 'form',
            message: questionText(tool, rawInput, preview),
            // Nothing to fill in: accepting is the answer.
            requestedSchema: { type: 'object', properties: {} },
          },
        },
      },
      requestState: gate.openQuestion(call),
    },
  };
}

/**
 * Whether a call by its own name is put to the person first, for one
 * connection. A call carried by a dispatcher is not asked about: they reach
 * nothing that is irreversible, so there the repeat stays.
 */
export function personQuestion(
  connection: {
    client: ExocortexApiClient;
    gate?: WriteConfirmationGate;
    principal?: string;
    askPerson?: boolean;
  },
  confirm: 'irreversible' | 'all',
): (request: JsonRpcRequest, tool: AnyToolDefinition) => Promise<HeldCall> {
  const { client, gate, principal, askPerson } = connection;
  return async (request, tool) => {
    if (askPerson !== true || gate === undefined || !needsConfirmation(tool, confirm)) {
      return { state: 'open' };
    }
    if (!clientCanAsk(request)) return { state: 'open' };
    const params = isRecord(request.params) ? request.params : {};
    return holdForPerson({
      client,
      gate,
      principal,
      tool,
      rawInput: params.arguments ?? {},
      params,
    });
  };
}
