import { z } from 'zod';

import { ATTENTION_MAX_OPTIONS, attentionItemResponseSchema, idSchema } from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * A question to the person in the chat, with answers to click (issue #275,
 * ADR-103).
 *
 * The compact form of `exo_attention_request` for the built-in AI: the same
 * route and the same row, but always offered (domain `core`), because a run
 * decides by itself that it has to ask, and the router only sees the person's
 * words. Its schema is kept small for the same reason: it travels with every
 * turn of every run. Option ids are numbered here, so the model names nothing
 * but the words.
 *
 * Only on the `ai` surface: an external session has no chat of ours to show
 * the choice in or to pause, and asks the same thing through
 * `exo_attention_request`, which lands in "Wartet auf dich".
 */

export const chatAskTool: AnyToolDefinition = defineTool({
  name: 'exo_chat_ask',
  description:
    'Stellt der Person im Chat eine Rückfrage, wenn du ohne ihre Entscheidung nicht sinnvoll ' +
    'weitermachen kannst, etwa zwischen zwei Wegen oder bei einer fehlenden Angabe. Mit options ' +
    '(2 bis 6 kurze Antworten) erscheint sie als anklickbare Auswahl, eine freie Antwort bleibt ' +
    'möglich; ohne options antwortet die Person in Worten. Dein Lauf endet nach diesem Aufruf: ' +
    'schreib vorher, was du schon weißt, und mach danach nichts mehr. Die Antwort kommt als ' +
    'nächste Nachricht. Nicht für Fertigmeldungen oder Fragen, die du selbst klären kannst.',
  inputSchema: z.object({
    workspaceId: idSchema,
    question: z.string().trim().min(1).max(300),
    options: z.array(z.string().trim().min(1).max(80)).max(ATTENTION_MAX_OPTIONS).optional(),
    context: z.string().trim().min(1).max(2_000).optional(),
  }),
  surfaces: ['ai'],
  domain: 'core',
  mutating: true,
  writeClass: 'report',
  target: (input) => `workspace:${input.workspaceId}:attention`,
  async execute(client, input) {
    const options = [...new Set(input.options ?? [])];
    const result = await client.request({
      method: 'POST',
      path: `/api/workspaces/${input.workspaceId}/attention`,
      body: {
        kind: options.length === 0 ? 'information' : 'decision',
        title: input.question,
        ...(options.length === 0
          ? { noteMode: 'required' }
          : {
              options: options.map((label, index) => ({ id: String(index + 1), label })),
              noteMode: 'optional',
            }),
        ...(input.context === undefined ? {} : { context: input.context }),
      },
      responseSchema: attentionItemResponseSchema,
    });
    const item = result.attentionItem;
    const waits = item.blocking && item.status === 'open';
    return {
      text: waits
        ? `Gefragt: ${item.title} (id: ${item.id}). Die Frage steht jetzt im Chat. Beende ` +
          'diesen Lauf ohne weitere Schritte; die Antwort kommt als nächste Nachricht.'
        : `Gefragt: ${item.title} (id: ${item.id}). Sie wartet unter „Wartet auf dich“; ` +
          'exo_attention_get liest die Antwort später.',
      data: result,
      pausesRun: waits,
    };
  },
});

export const CHAT_QUESTION_TOOLS: readonly AnyToolDefinition[] = [chatAskTool];
