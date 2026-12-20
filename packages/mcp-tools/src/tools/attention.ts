import { z } from 'zod';

import {
  type AttentionItem,
  attentionItemResponseSchema,
  attentionKindSchema,
  attentionListResponseSchema,
  idSchema,
  requestAttentionSchema,
  resolveAttentionSchema,
  withdrawAttentionSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool, reportForeignness } from '../tool.js';

/**
 * What needs a person (issue #139, ADR-067).
 *
 * The two things a model has to understand: an attention item is a need for
 * a person's action, never a report, so asking one is for a real question and
 * not for "I am done"; and the answer arrives later, on the item and in the
 * work item's history, so an agent asks and then reads back rather than
 * waiting in a loop.
 */

const KIND_HELP =
  'Arten: decision (zwischen Optionen wählen), approval (Ja oder Nein zu etwas, das du tun ' +
  'willst; action ist Pflicht und sagt genau, was passiert, subjectPages bindet die Freigabe an ' +
  'Seiten in ihrer Revision), review (ein Ergebnis prüfen lassen; nur mit workItemId, der ' +
  'Auftrag geht dann auf review), budget (mehr Geld als das Budget des Auftrags), information ' +
  '(eine Auskunft, die nur ein Mensch hat; ohne Optionen, die Antwort ist Text), conflict ' +
  '(Änderungen von Mensch und Agent widersprechen sich). blocked und run_failed entstehen nur ' +
  'aus dem Status eines Auftrags.';

const OPTION_HELP: Record<string, string> = {
  accept: 'abnehmen (Auftrag wird done)',
  return: 'zurückgeben (Auftrag wird working, Notiz wird der Grund)',
  answer: 'antworten (Notiz ist Pflicht, Auftrag geht zurück in die Warteschlange)',
  unblock: 'Hindernis ist weg (Auftrag geht zurück in die Warteschlange)',
  retry: 'neuen Lauf starten',
  give_up: 'aufgeben (Auftrag wird failed, Notiz wird der Grund)',
  approve: 'freigeben (der Workflow-Lauf geht auf dem Ausgang approved weiter; nur ein Mensch)',
  reject: 'ablehnen (der Workflow-Lauf geht auf dem Ausgang rejected weiter; nur ein Mensch)',
};

/** What a human checkpoint carries beyond its question (issue #140). */
function checkpointLines(item: AttentionItem): string[] {
  const lines: string[] = [];
  if (!item.blocking && item.workItem !== null && !item.system) {
    lines.push('  Nicht blockierend: der Auftrag wartet nicht darauf.');
  }
  if (item.action !== null) lines.push(`  Freizugebende Aktion: ${item.action}`);
  if (item.subject !== null) {
    const pages = item.subject.map(
      (page) =>
        `${page.title ?? page.documentId} (id: ${page.documentId}, Revision ${page.revision}` +
        `${page.changed ? ', seitdem geändert' : ''})`,
    );
    lines.push(`  Gebunden an: ${pages.join('; ')}`);
  }
  if (item.changeset !== null) lines.push(changesetLine(item.changeset, item.status === 'open'));
  if (item.context !== null) lines.push(`  Kontext: ${item.context}`);
  if (item.workState !== null) lines.push(`  Festgehaltener Arbeitsstand: ${item.workState}`);
  return lines;
}

/**
 * The proposal an approval is about (issue #398): how far it is decided, and
 * that deciding it is what settles the item. Resolving one without a
 * decision is refused (`attention_changeset_undecided`).
 */
function changesetLine(changeset: NonNullable<AttentionItem['changeset']>, open: boolean): string {
  const counts = [
    `${changeset.applied} von ${changeset.total} übernommen`,
    changeset.rejected > 0 ? `${changeset.rejected} abgelehnt` : null,
    changeset.stale > 0 ? `${changeset.stale} veraltet` : null,
    changeset.pending > 0 ? `${changeset.pending} offen` : null,
    changeset.outdated > 0 ? `${changeset.outdated} passen nicht mehr zur Seite` : null,
  ].filter((part) => part !== null);
  const line = `  Vorschlag „${changeset.title}“ (changesetId ${changeset.id}): ${counts.join(', ')}.`;
  return open && !changeset.closed
    ? `${line} Entscheiden kann ihn nur ein Mensch im Browser (Wartet auf dich oder ` +
        'Vorschläge); das erledigt diesen Eintrag.'
    : line;
}

function resolutionParts(resolution: NonNullable<AttentionItem['resolution']>): string[] {
  return [
    resolution.optionId === undefined ? null : `gewählt: ${resolution.optionId}`,
    resolution.note === undefined ? null : `„${resolution.note}“`,
    resolution.reason === undefined ? null : `Grund: ${resolution.reason}`,
    resolution.resumedRunId === undefined ? null : `fortgesetzt in Lauf ${resolution.resumedRunId}`,
    resolution.resumeError === undefined
      ? null
      : `Fortsetzen gescheitert: ${resolution.resumeError}`,
  ].filter((entry) => entry !== null);
}

function formatItem(item: AttentionItem): string {
  const parts = [`- ${item.title} (id: ${item.id})`, item.kind, item.status];
  if (item.urgency !== 'normal') parts.push(`Dringlichkeit ${item.urgency}`);
  parts.push(`Arbeitsbereich ${item.workspaceName}`);
  if (item.workItem !== null) {
    parts.push(`Auftrag „${item.workItem.title}“ (${item.workItem.id}, ${item.workItem.status})`);
  }
  if (item.run !== null) parts.push(`Lauf ${item.run.id}`);
  if (item.workflow !== null) {
    parts.push(
      `Workflow „${item.workflow.workflowName ?? 'gelöscht'}“` +
        (item.workflow.runId === null
          ? ''
          : ` (Lauf ${item.workflow.runId}, Knoten ${item.workflow.nodeId ?? '?'})`),
    );
  }
  const lines = [parts.join(' · ')];
  if (item.reason !== null) lines.push(`  Grund: ${item.reason}`);
  lines.push(...checkpointLines(item));
  if (item.status === 'open' && item.options.length > 0) {
    const options = item.options.map((option) =>
      option.label === null
        ? `${option.id} = ${OPTION_HELP[option.id] ?? option.id}`
        : `${option.id} = ${option.label}`,
    );
    lines.push(`  Optionen: ${options.join('; ')}`);
  }
  if (item.status === 'open' && item.noteMode === 'required') {
    lines.push('  Antwort in Worten nötig (note).');
  }
  if (item.resolution !== null) {
    const answer = resolutionParts(item.resolution);
    if (answer.length > 0) lines.push(`  Erledigt: ${answer.join(', ')}`);
  }
  return lines.join('\n');
}

export const attentionListTool: AnyToolDefinition = defineTool({
  name: 'exo_attention_list',
  description:
    'Listet, was auf einen Menschen wartet: offene Entscheidungen, Freigaben, Ergebnisse zur ' +
    'Prüfung, blockierte Aufträge, fehlgeschlagene Läufe, Rückfragen. Über alle Arbeitsbereiche. ' +
    'scope "for_me" (Standard) ist dein Eingang, "raised_by_me" das, was du gefragt hast (so ' +
    'findest du Antworten), "all" alles, was du lesen darfst. status "open" (Standard), ' +
    '"settled" oder "all". conversationId zeigt die Rückfragen, die die Läufe eines Chats gestellt ' +
    'haben, runId das, was ein einzelner Lauf gefragt hat.',
  inputSchema: z.object({
    scope: z.enum(['for_me', 'raised_by_me', 'all']).optional(),
    status: z.enum(['open', 'settled', 'all']).optional(),
    workspaceId: idSchema.optional(),
    workItemId: idSchema.optional(),
    conversationId: idSchema.optional(),
    runId: idSchema.optional(),
    kind: attentionKindSchema.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'attention',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/attention',
      query: {
        scope: input.scope,
        status: input.status,
        workspaceId: input.workspaceId,
        workItemId: input.workItemId,
        conversationId: input.conversationId,
        runId: input.runId,
        kind: input.kind,
        limit: input.limit,
      },
      responseSchema: attentionListResponseSchema,
    });
    if (result.attentionItems.length === 0) {
      return { text: 'Nichts wartet mit diesem Filter.', data: result };
    }
    const more = result.truncated ? '\n(Gekürzt: Filter enger fassen.)' : '';
    return {
      text: `${result.attentionItems.length} Eintrag/Einträge:\n${result.attentionItems.map(formatItem).join('\n')}${more}`,
      data: result,
      ...reportForeignness(
        result.attentionItems.flatMap((item) => item.workItem?.foreignOrigins ?? []),
      ),
    };
  },
});

export const attentionGetTool: AnyToolDefinition = defineTool({
  name: 'exo_attention_get',
  description:
    'Liest einen Eintrag, der auf einen Menschen wartet: Art, Grund, Optionen, und wenn er ' +
    'erledigt ist, wer ihn wie erledigt hat (gewählte Option, Antworttext).',
  inputSchema: z.object({ attentionItemId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'attention',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/attention/${input.attentionItemId}`,
      responseSchema: attentionItemResponseSchema,
    });
    return {
      text: formatItem(result.attentionItem).slice(2),
      data: result,
      ...reportForeignness(result.attentionItem.workItem?.foreignOrigins ?? []),
    };
  },
});

export const attentionRequestTool: AnyToolDefinition = defineTool({
  name: 'exo_attention_request',
  description:
    'Fragt einen Menschen etwas, das du nicht selbst entscheiden kannst oder darfst: ein Human ' +
    'Checkpoint. Nur für echte Rückfragen, nie als Fertigmeldung (dafür status review mit ' +
    'exo_work_item_update oder kind review). Mit options ([{"id":"global","label":"Global"}, …], ' +
    'höchstens sechs) wird eine Wahl daraus, ohne options eine Antwort in Worten. Mit workItemId ' +
    'ist die Frage blockierend (blocking, Standard true): der Auftrag wartet (waiting_for_human), ' +
    'dein Lauf endet nach diesem Aufruf, und die Antwort setzt die Arbeit später fort. Halte ' +
    'deshalb in workState fest, was erledigt ist und was als Nächstes kommt; du bekommst es mit ' +
    'der Antwort zurück. Ohne workItemId aus einem Chat heraus steht die Frage in diesem Chat, ' +
    'blockiert ebenfalls, und die Antwort kommt als nächste Nachricht. context erklärt dem ' +
    'Menschen, was er zum Antworten wissen muss. blocking false fragt, ohne anzuhalten. key macht die Anfrage wiederholbar: derselbe key ' +
    `liefert die offene Anfrage statt einer zweiten. ${KIND_HELP}`,
  inputSchema: z.object({ workspaceId: idSchema }).extend(requestAttentionSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'attention',
  mutating: true,
  writeClass: 'report',
  target: (input) => `workspace:${input.workspaceId}:attention`,
  async execute(client, input) {
    const { workspaceId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/workspaces/${workspaceId}/attention`,
      body,
      responseSchema: attentionItemResponseSchema,
    });
    const item = result.attentionItem;
    const waits = item.blocking && item.status === 'open';
    const where =
      item.workItem === null
        ? 'Die Frage steht jetzt im Chat. Beende diesen Lauf ohne weitere Schritte; die Antwort ' +
          'kommt als nächste Nachricht.'
        : 'Der Auftrag wartet jetzt auf die Antwort. Beende diesen Lauf ohne weitere Schritte; ' +
          'die Antwort setzt die Arbeit fort.';
    return {
      text: waits
        ? `Gefragt: ${item.title} (id: ${item.id}). ${where}`
        : `Gefragt: ${item.title} (id: ${item.id}). Die Antwort kommt später; ` +
          'exo_attention_get liest sie.',
      data: result,
      pausesRun: waits,
    };
  },
});

export const attentionResolveTool: AnyToolDefinition = defineTool({
  name: 'exo_attention_resolve',
  description:
    'Erledigt eine wartende Rückfrage im Namen eines Menschen: optionId wählt eine der ' +
    'angebotenen Optionen, note ist die Antwort in Worten. Nur, wenn der Mensch dir die ' +
    'Entscheidung ausdrücklich gesagt hat; beantworte nie eine Frage, die du selbst gestellt hast. ' +
    'Freigaben beantwortet nur ein Mensch selbst, im Browser oder mit einem Freigabe-Knopf in ' +
    'Telegram, nie ein Agent, ein Token oder die eingebaute KI, auch dann nicht, wenn der Mensch ' +
    'dir im Chat oder in Telegram „ja“ geschrieben hat: ' +
    'approval, budget, jeder Eintrag mit einer freizugebenden Aktion (action), einer, der an ' +
    'Seiten oder einen Vorschlag gebunden ist, und die Freigabe eines Workflows werden mit ' +
    'attention_human_only abgelehnt. Sag dem Menschen dann, wo er sie findet (Wartet auf dich). ' +
    'Eine Freigabe zu einem Änderungsvorschlag wird durch die Entscheidung über den Vorschlag ' +
    'erledigt, und die trifft ein Mensch im Browser. ' +
    'Bei Einträgen aus einem Auftrag ändert die Option den Auftrag: ' +
    Object.entries(OPTION_HELP)
      .map(([id, text]) => `${id} = ${text}`)
      .join(', ') +
    '.',
  inputSchema: z.object({ attentionItemId: idSchema }).extend(resolveAttentionSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'attention',
  mutating: true,
  target: (input) => `attention:${input.attentionItemId}`,
  async execute(client, input) {
    const { attentionItemId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/attention/${attentionItemId}/resolve`,
      body,
      responseSchema: attentionItemResponseSchema,
    });
    return { text: `Erledigt: ${formatItem(result.attentionItem).slice(2)}`, data: result };
  },
});

export const attentionWithdrawTool: AnyToolDefinition = defineTool({
  name: 'exo_attention_withdraw',
  description:
    'Zieht eine eigene Anfrage zurück, weil sie sich erledigt hat: sie wird hinfällig, nicht ' +
    'beantwortet. Nur für den Fragenden und Admins; Einträge aus dem Status eines Auftrags enden, ' +
    'wenn der Auftrag den Status verlässt.',
  inputSchema: z.object({ attentionItemId: idSchema }).extend(withdrawAttentionSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'attention',
  mutating: true,
  writeClass: 'report',
  target: (input) => `attention:${input.attentionItemId}`,
  async execute(client, input) {
    const { attentionItemId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/attention/${attentionItemId}/withdraw`,
      body,
      responseSchema: attentionItemResponseSchema,
    });
    return { text: `Zurückgezogen: ${result.attentionItem.title}.`, data: result };
  },
});

export const ATTENTION_TOOLS: readonly AnyToolDefinition[] = [
  attentionListTool,
  attentionGetTool,
  attentionRequestTool,
  attentionResolveTool,
  attentionWithdrawTool,
];
