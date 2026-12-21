import { createHash } from 'node:crypto';

import {
  type ApplicationEvent,
  CALL_APPROVAL_LIFETIME_MS,
  CALL_APPROVAL_MAX_ARGUMENT_CHARS,
  type CallApprovalSubject,
  canonicalJson,
  isProposableWriteTool,
  MAX_OPEN_CALL_APPROVALS_PER_RUN,
  parseExternalMcpFunctionName,
} from '@exocortex/contracts';
import {
  type AttentionDraft,
  type Prisma,
  type PrismaClient,
  raiseAttentionItems,
} from '@exocortex/database';
import { resolveLocale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';
import { type Logger } from '@exocortex/logger';
import { findTool } from '@exocortex/mcp-tools';

import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';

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
 * Only in a person's own chat (ADR-103, ADR-108): the item is addressed to the
 * person chatting, holds the chat like a question, and only they answer it.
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

/** The SHA-256 an approval of a call is bound to: the tool, a line break, the canonical arguments. */
export function callApprovalHash(tool: string, canonicalArguments: string): string {
  return createHash('sha256').update(`${tool}\n${canonicalArguments}`, 'utf8').digest('hex');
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

/** The open approvals of calls one run has, counted by their subject's kind. */
export function openCallApprovalsWhere(runId: string): Prisma.AttentionItemWhereInput {
  return { aiRunId: runId, status: 'OPEN', subject: { path: ['kind'], equals: 'call' } };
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
  const label =
    call.external === null
      ? call.tool
      : `${call.external.serverName}: ${call.external.title ?? call.external.toolName}`;
  const hash = callApprovalHash(call.tool, call.arguments);
  const subject: CallApprovalSubject = {
    kind: 'call',
    tool: call.tool,
    arguments: call.arguments,
    hash,
    call: callNumber,
    expiresAt: new Date(at.getTime() + CALL_APPROVAL_LIFETIME_MS).toISOString(),
    external:
      call.external === null
        ? null
        : {
            serverId: call.external.serverId,
            serverName: call.external.serverName.slice(0, 200),
            toolName: call.external.toolName.slice(0, 200),
            toolTitle: call.external.title?.slice(0, 200) ?? null,
            fingerprint: call.external.fingerprint,
          },
  };
  return {
    workspaceId: run.workspaceId,
    kind: 'APPROVAL',
    title: t('call.title', { tool: label }).slice(0, 300),
    reason: t('call.reason'),
    urgency: 'NORMAL',
    // The person chatting, and only them (ADR-103, ADR-108).
    recipientId: run.createdById,
    raisedByKind: 'ASSISTANT',
    raisedById: run.createdById,
    agentLabel: null,
    system: false,
    workItemId: null,
    aiRunId: run.id,
    options: [
      { id: 'execute', label: null },
      { id: 'skip', label: null },
    ],
    // A click, never words: the decision is the button (ADR-137).
    noteMode: 'NONE',
    blocking: true,
    action: t('call.action'),
    subject: subject as unknown as Prisma.InputJsonValue,
    // The same call is open once per person and workspace, whichever chat
    // laid it before them: two open approvals could run it twice.
    dedupeKey: `call:${run.workspaceId}:${run.createdById}:${hash}`,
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

function refusedToPresent(text: string, failureCode: string): PresentedCall {
  return { text, isError: true, refused: false, failureCode };
}

export function createCallApprovals(input: {
  prisma: PrismaClient;
  bus: { publish: (event: ApplicationEvent) => Promise<void> } | null;
  run: PresentingRun;
  externalTools: ExternalToolSource | null;
  logger: Logger;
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
      const draft = await approvalDraft(prisma, run, call, callNumber, now());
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
          'mit genau den Werten, die du geschickt hast. Beende diesen Lauf ohne weitere Schritte; ' +
          'die Entscheidung und, wenn er ausgeführt wurde, seine Antwort kommen als nächste ' +
          'Nachricht.',
        isError: false,
        refused: false,
        pausesRun: true,
      };
    },
  };
}
