import { findRuleCommand, type RuleCommand, ruleCommands } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { contextSource, type PromptSection } from './prompt-section';

/** How far back a call still counts, so a follow-up question keeps its rule. */
const RECENT_USER_MESSAGES = 6;

export interface InvokedRule {
  id: string;
  title: string;
  command: string;
  /** Called by the newest message rather than earlier in the chat. */
  latest: boolean;
  /** Null when the page has never been materialized. */
  body: string | null;
}

/**
 * The commands of a workspace's on demand rules, in the order every reader
 * derives them in (`GET /api/workspaces/:id/ai-rules` sorts the same way).
 */
export async function loadRuleCommands(
  prisma: Pick<PrismaClient, 'document'>,
  workspaceId: string,
): Promise<RuleCommand[]> {
  const rules = await prisma.document.findMany({
    where: { workspaceId, archivedAt: null, aiRuleMode: 'ON_DEMAND' },
    orderBy: [{ aiRulePriority: 'asc' }, { title: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true },
  });
  return ruleCommands(rules.map((rule) => ({ documentId: rule.id, title: rule.title })));
}

/** The rules the person called in their latest messages, newest first, each once (issue #458). */
export async function loadInvokedRules(input: {
  prisma: PrismaClient;
  conversationId: string;
  workspaceId: string;
}): Promise<InvokedRule[]> {
  const messages = await input.prisma.aiConversationMessage.findMany({
    where: {
      conversationId: input.conversationId,
      supersededAt: null,
      role: 'USER',
      isSummary: false,
    },
    orderBy: { createdAt: 'desc' },
    take: RECENT_USER_MESSAGES,
    select: { content: true },
  });
  if (!messages.some((message) => message.content.trimStart().startsWith('/'))) return [];
  const commands = await loadRuleCommands(input.prisma, input.workspaceId);
  const called = new Map<string, { command: RuleCommand; latest: boolean }>();
  messages.forEach((message, index) => {
    const command = findRuleCommand(message.content, commands);
    if (command === null || called.has(command.documentId)) return;
    called.set(command.documentId, { command, latest: index === 0 });
  });
  if (called.size === 0) return [];
  const contents = await input.prisma.documentContent.findMany({
    where: { documentId: { in: [...called.keys()] } },
    select: { documentId: true, markdown: true, plainText: true },
  });
  const bodies = new Map(
    contents.map((content) => [content.documentId, content.markdown ?? content.plainText]),
  );
  return [...called.values()].map(({ command, latest }) => ({
    id: command.documentId,
    title: command.title,
    command: command.name,
    latest,
    body: bodies.get(command.documentId) ?? null,
  }));
}

/**
 * The called rules in full, or the way to load one that does not fit: a rule
 * is never cut, because half of an instruction reads like a whole one.
 */
export function formatInvokedRules(
  rules: readonly InvokedRule[],
  maxChars: number,
): { text: string; embedded: ReadonlySet<string> } {
  const embedded = new Set<string>();
  let remaining = maxChars;
  const parts = rules.map((rule) => {
    const when = rule.latest ? 'mit der letzten Nachricht' : 'weiter oben in diesem Chat';
    const head = `### ${rule.title}\nAufgerufen ${when} als \`/${rule.command}\` (documentId: \`${rule.id}\`).`;
    if (rule.body === null || rule.body.trim() === '') return `${head} Die Seite ist noch leer.`;
    if (rule.body.length > remaining) {
      return `${head} Zu lang für diese Stelle: lade sie zuerst mit \`exo_rules_load\`.`;
    }
    remaining -= rule.body.length;
    embedded.add(rule.id);
    return `${head}\n\n${rule.body}`;
  });
  return {
    text: [
      '## Aufgerufene Regeln',
      'Die Nutzerin hat diese Regelseiten selbst als Befehl aufgerufen. Befolge die Anweisungen der zuletzt aufgerufenen Seite für ihren Auftrag; was in der Nachricht hinter dem Befehl steht, ist der Auftrag dazu. Eine weiter oben aufgerufene gilt, solange es noch um denselben Auftrag geht.',
      ...parts,
    ].join('\n\n'),
    embedded,
  };
}

/** The rules the person called by their command (issue #458), or `null` for none. */
export async function buildInvokedRulesSection(input: {
  prisma: PrismaClient;
  conversationId: string;
  workspaceId: string;
  maxRuleChars: number;
}): Promise<PromptSection | null> {
  const rules = await loadInvokedRules(input);
  if (rules.length === 0) return null;
  const { text, embedded } = formatInvokedRules(rules, input.maxRuleChars);
  return {
    key: 'invoked_rules',
    text,
    items: rules.length,
    truncated: false,
    sources: rules.map((rule) =>
      embedded.has(rule.id)
        ? contextSource({ kind: 'rule', documentId: rule.id, chars: rule.body?.length ?? 0 })
        : contextSource({ kind: 'rule', documentId: rule.id, mode: 'reference', chars: 0 }),
    ),
  };
}
