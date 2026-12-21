import {
  type ApplicationEvent,
  CALL_APPROVAL_MAX_ARGUMENT_CHARS,
  type CallApprovalRaiseRequest,
  type CallApprovalRaiseResponse,
  canonicalJson,
  isProposableWriteTool,
  MAX_OPEN_CALL_APPROVALS_PER_RUN,
  parseExternalMcpFunctionName,
} from '@exocortex/contracts';
import {
  type AttentionDraft,
  callApprovalDraft,
  callApprovalOnItsWay,
  openCallApprovalsWhere,
  type PrismaClient,
  raiseAttentionItems,
} from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';
import { type Logger } from '@exocortex/logger';
import { findTool } from '@exocortex/mcp-tools';

import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';

export { callApprovalHash, openCallApprovalsWhere } from '@exocortex/database';

/**
 * A refused call laid before the person (issue #427, ADR-141), the loop's
 * half.
 *
 * When the foreign-text lock refuses a call, the loop freezes it here under
 * its number in the run: the tool and the arguments exactly as the model sent
 * them, never a later wording. `exo_chat_call_approval` names nothing but that
 * number, so the model cannot change a value between the refusal and the
 * approval; a different value is a different call, refused again and frozen
 * under its own number. The frozen calls live in this run's memory only and
 * are gone with it: what is laid before the person is copied onto the
 * attention item, with the SHA-256 over tool and canonical arguments, and the
 * worker that runs an approved call runs only what that hash covers.
 *
 * In a person's own chat (ADR-103, ADR-108) the item is addressed to the
 * person chatting, holds the chat like a question, and only they answer it.
 * On a work item (issue #441) it is addressed to the requester, who must be
 * the person the run acts for, and the API raises it through the work's own
 * questions, so the work waits for it like for any question (ADR-068).
 */

/** A call frozen at its refusal. */
interface FrozenCall {
  tool: string;
  /** The arguments as canonical JSON, the text the hash covers and the call sends. */
  arguments: string;
  external: ExternalToolBinding | null;
}

/** What presenting answers the model, the shape the tool runner hands back. */
export interface PresentedCall {
  text: string;
  isError: boolean;
  refused: boolean;
  pausesRun?: boolean;
  failureCode?: string;
}

export interface CallApprovals {
  /** Whether a call of this tool with these arguments could be frozen and laid before the person. */
  presentable: (toolName: string, argumentsJson: string) => boolean;
  /** Freezes a call the foreign-text lock refused, under its number in the run. */
  freeze: (callNumber: number, toolName: string, argumentsJson: string) => void;
  /** Lays a frozen call before the person: one approval, addressed to them. */
  present: (callNumber: number, correlationId: string) => Promise<PresentedCall>;
}

/** The arguments as canonical JSON, or null when they are not one JSON object. */
export function canonicalArguments(argumentsJson: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson === '' ? '{}' : argumentsJson) as unknown;
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const canonical = canonicalJson(parsed);
  return canonical.length > CALL_APPROVAL_MAX_ARGUMENT_CHARS ? null : canonical;
}

interface PresentingRun {
  id: string;
  workspaceId: string;
  createdById: string;
  conversationId: string | null;
}

/** The approval a frozen call becomes, in the language of the person chatting. */
async function approvalDraft(
  prisma: PrismaClient,
  run: PresentingRun,
  call: FrozenCall,
  callNumber: number,
  at: Date,
): Promise<AttentionDraft> {
  const person = await prisma.user.findUnique({
    where: { id: run.createdById },
    select: { locale: true },
  });
  const t = serverTranslator(resolveLocale({ preference: person?.locale ?? null }), 'attention');
  return callApprovalDraft({
    workspaceId: run.workspaceId,
    runId: run.id,
    personId: run.createdById,
    // The person chatting, and only them (ADR-103, ADR-108).
    recipientId: run.createdById,
    workItemId: null,
    call: { ...call, callNumber, external: frozenExternal(call.external) },
    at,
    words: (key, values) => t(key, values),
  });
}

function frozenExternal(binding: ExternalToolBinding | null) {
  return binding === null
    ? null
    : {
        serverId: binding.serverId,
        serverName: binding.serverName,
        toolName: binding.toolName,
        title: binding.title ?? null,
        fingerprint: binding.fingerprint,
      };
}

/**
 * The same call already waits. In this chat, the run ends and the decision
 * comes as the next message; in another chat, it arrives there, so this run
 * says so and goes on rather than promising an answer that never comes here.
 */
async function alreadyOpen(
  prisma: PrismaClient,
  run: PresentingRun,
  dedupeKey: string,
): Promise<PresentedCall> {
  const open = await prisma.attentionItem.findFirst({
    where: { dedupeKey, status: 'OPEN' },
    select: { blocking: true, aiRun: { select: { conversationId: true } } },
  });
  // Only an item that still holds this chat brings its decision back here: a
  // released one (the person typed on) is decided in "Wartet auf dich" alone.
  const here =
    open?.blocking === true &&
    open.aiRun?.conversationId != null &&
    open.aiRun.conversationId === run.conversationId;
  if (here) {
    return {
      text:
        'Genau dieser Aufruf liegt der Person schon zur Freigabe vor. Beende diesen Lauf ' +
        'ohne weitere Schritte; die Entscheidung kommt als nächste Nachricht.',
      isError: false,
      refused: false,
      pausesRun: true,
    };
  }
  return {
    text:
      'Genau dieser Aufruf liegt der Person schon zur Freigabe vor, aber nicht als offene ' +
      'Frage dieses Chats. Sag ihr das: entscheiden kann sie unter „Wartet auf dich“, und die ' +
      'Entscheidung kommt nicht als Nachricht in diesen Chat. Lege ihn nicht noch einmal vor.',
    isError: false,
    refused: false,
  };
}

/**
 * The same call was approved already and has not come back (issue #441): a
 * second approval could run it twice, so the run waits for the outcome.
 */
function onItsWay(): PresentedCall {
  return {
    text:
      'Genau dieser Aufruf ist schon freigegeben und hat sich noch nicht zurückgemeldet. Lege ' +
      'ihn nicht noch einmal vor: was aus ihm wurde, kommt als Nachricht in den Chat oder den ' +
      'Auftrag, für den er freigegeben wurde. Sag der Person das.',
    isError: false,
    refused: false,
  };
}

function refusedToPresent(text: string, failureCode: string): PresentedCall {
  return { text, isError: true, refused: false, failureCode };
}

/**
 * Lays a frozen call before the requester of a work item (issue #441): the
 * API addresses it, raises it through the work's own questions and lets the
 * work wait for it. Built on a token for that one route, with the run's id
 * signed into it.
 */
export type WorkItemCallRaiser = (
  request: CallApprovalRaiseRequest,
  correlationId: string,
) => Promise<CallApprovalRaiseResponse>;

const PAUSED_TEXT =
  'Beende diesen Lauf ohne weitere Schritte; die Entscheidung und, wenn er ausgeführt wurde, ' +
  'seine Antwort kommen als nächste Nachricht.';

/** What the API answered for a work item's call, as the run hears it. */
function presentedOnWorkItem(
  response: CallApprovalRaiseResponse,
  callNumber: number,
  tool: string,
): PresentedCall {
  switch (response.outcome) {
    case 'raised':
      return {
        text:
          `Aufruf ${String(callNumber)} (${tool}) liegt der Person, die den Auftrag gestellt hat, ` +
          `jetzt zur Freigabe vor, mit genau den Werten, die du geschickt hast. ${PAUSED_TEXT}`,
        isError: false,
        refused: false,
        pausesRun: true,
      };
    case 'open_here':
      return {
        text: `Genau dieser Aufruf liegt der Person für diesen Auftrag schon zur Freigabe vor. ${PAUSED_TEXT}`,
        isError: false,
        refused: false,
        pausesRun: true,
      };
    case 'open_elsewhere':
      return {
        text:
          'Genau dieser Aufruf liegt der Person schon zur Freigabe vor, aber nicht für diesen ' +
          'Auftrag. Die Entscheidung kommt nicht hierher. Lege ihn nicht noch einmal vor; ' +
          'halte im Ergebnis fest, dass er unter „Wartet auf dich“ auf die Person wartet.',
        isError: false,
        refused: false,
      };
    case 'on_its_way':
      return onItsWay();
    case 'limit':
      return refusedToPresent(
        `Dieser Lauf hat schon ${String(MAX_OPEN_CALL_APPROVALS_PER_RUN)} offene Freigaben. ` +
          'Lege keinen weiteren Aufruf vor.',
        'call_approval_limit',
      );
    case 'unavailable':
      return refusedToPresent(
        'Dieser Aufruf lässt sich nicht vorlegen: über diesen Auftrag entscheidet keine Person, ' +
          'für die dieser Lauf handelt. Nenne die anderen Auswege.',
        'call_approval_unavailable',
      );
  }
}

export function createCallApprovals(input: {
  prisma: PrismaClient;
  bus: { publish: (event: ApplicationEvent) => Promise<void> } | null;
  run: PresentingRun;
  externalTools: ExternalToolSource | null;
  logger: Logger;
  /** Set for a run of a work item (issue #441): the API raises its approvals. */
  workItemRaiser?: WorkItemCallRaiser | null;
  now?: () => Date;
}): CallApprovals {
  const frozen = new Map<number, FrozenCall>();
  const now = input.now ?? (() => new Date());

  function externalBinding(name: string): ExternalToolBinding | null {
    if (parseExternalMcpFunctionName(name) === null) return null;
    return input.externalTools?.tools.find((binding) => binding.functionName === name) ?? null;
  }

  function presentable(toolName: string, argumentsJson: string): boolean {
    if (isProposableWriteTool(toolName)) return false;
    const canonical = canonicalArguments(argumentsJson);
    if (canonical === null) return false;
    const binding = externalBinding(toolName);
    if (binding !== null) return binding.access === 'write';
    // The catalogue's own: a writing tool of the built-in AI's surface. Its
    // values are checked by the tool itself when the call is run.
    const tool = findTool(toolName);
    return tool !== null && tool.mutating && tool.surfaces.includes('ai');
  }

  async function announce(workspaceId: string, ids: string[], correlationId: string) {
    await input.bus
      ?.publish({
        type: 'attention.changed',
        workspaceId,
        correlationId,
        emittedAt: new Date().toISOString(),
        payload: { attentionItemIds: ids, action: 'raised' },
      })
      .catch((error: unknown) => {
        // The item is there either way; the chat finds it on its next read.
        input.logger.warn('Announcing an approval of a call failed', {
          reason: error instanceof Error ? error.message : String(error),
        });
      });
  }

  async function presentOnWorkItem(
    raise: WorkItemCallRaiser,
    call: FrozenCall,
    callNumber: number,
    correlationId: string,
  ): Promise<PresentedCall> {
    const external = frozenExternal(call.external);
    let response: CallApprovalRaiseResponse;
    try {
      response = await raise(
        {
          call: callNumber,
          tool: call.tool,
          arguments: call.arguments,
          external:
            external === null
              ? null
              : {
                  serverId: external.serverId,
                  serverName: external.serverName,
                  toolName: external.toolName,
                  toolTitle: external.title,
                  fingerprint: external.fingerprint,
                },
        },
        correlationId,
      );
    } catch (error) {
      input.logger.warn('Laying a refused call of a work item before the person failed', {
        runId: input.run.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return refusedToPresent(
        'Der Aufruf ließ sich gerade nicht vorlegen. Nenne die anderen Auswege.',
        'call_approval_failed',
      );
    }
    input.logger.info('Laid a refused call of a work item before the person', {
      runId: input.run.id,
      call: callNumber,
      tool: call.tool,
      outcome: response.outcome,
      correlationId,
    });
    return presentedOnWorkItem(response, callNumber, call.tool);
  }

  return {
    presentable,
    freeze(callNumber, toolName, argumentsJson) {
      const canonical = canonicalArguments(argumentsJson);
      if (canonical === null || !presentable(toolName, argumentsJson)) return;
      frozen.set(callNumber, {
        tool: toolName,
        arguments: canonical,
        external: externalBinding(toolName),
      });
    },
    async present(callNumber, correlationId) {
      const call = frozen.get(callNumber);
      if (call === undefined) {
        return refusedToPresent(
          `Aufruf ${String(callNumber)} kann nicht vorgelegt werden: nur ein Aufruf dieses Laufs, ` +
            'den die Sperre nach Fremdinhalt abgelehnt hat und dessen Ablehnung diesen Ausweg ' +
            'nennt, lässt sich vorlegen.',
          'call_not_presentable',
        );
      }
      const { run, prisma } = input;
      if (input.workItemRaiser != null) {
        return presentOnWorkItem(input.workItemRaiser, call, callNumber, correlationId);
      }
      const draft = await approvalDraft(prisma, run, call, callNumber, now());
      if (await callApprovalOnItsWay(prisma, draft.dedupeKey ?? '', now())) return onItsWay();
      // Counted and raised under one lock per run, so calls of the same turn
      // cannot pass the limit side by side.
      const raised = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`call-approvals:${run.id}`}))`;
        const open = await tx.attentionItem.count({ where: openCallApprovalsWhere(run.id) });
        if (open >= MAX_OPEN_CALL_APPROVALS_PER_RUN) return null;
        return raiseAttentionItems(tx, [draft]);
      });
      if (raised === null) {
        return refusedToPresent(
          `Dieser Lauf hat schon ${String(MAX_OPEN_CALL_APPROVALS_PER_RUN)} offene Freigaben. ` +
            'Lege keinen weiteren Aufruf vor; sage der Person, was noch offen ist.',
          'call_approval_limit',
        );
      }
      if (raised.length === 0) return alreadyOpen(prisma, run, draft.dedupeKey ?? '');
      await announce(run.workspaceId, raised, correlationId);
      input.logger.info('Laid a refused call before the person', {
        runId: run.id,
        call: callNumber,
        tool: call.tool,
        correlationId,
      });
      return {
        text:
          `Aufruf ${String(callNumber)} (${call.tool}) liegt der Person jetzt zur Freigabe vor, ` +
          `mit genau den Werten, die du geschickt hast. ${PAUSED_TEXT}`,
        isError: false,
        refused: false,
        pausesRun: true,
      };
    },
  };
}
