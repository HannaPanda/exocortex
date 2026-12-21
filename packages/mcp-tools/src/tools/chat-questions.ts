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

/**
 * A call the foreign-text lock refused, laid before the person in the chat
 * (issue #427, ADR-141), or on a work item before its requester, when that
 * is the person the run acts for (issue #441): there the loop hands it to the
 * API, which raises it as the work's question.
 *
 * The built-in loop answers it itself and reaches no route: it froze the
 * refused call, tool and values, at the refusal, and this tool names that
 * call by its number and nothing else, so the model cannot reword a value on
 * the way to the person. A proposal in class, because it changes nothing
 * until a person runs it: so it stays open after foreign text, and
 * `ai.mutatingToolsEnabled` off closes it with every write. `ai` only: an
 * external session has no refused call of ours and no chat to wait in.
 */
export const chatCallApprovalTool: AnyToolDefinition = defineTool({
  // Spelled out for the gates, which read names from the source; the same
  // as `CALL_APPROVAL_TOOL_NAME`, which the loop matches on (a test holds them).
  name: 'exo_chat_call_approval',
  description:
    'Legt der Person einen Aufruf zur Freigabe vor, den die Sperre nach Fremdinhalt in diesem ' +
    'Lauf abgelehnt hat, aber nur, wenn die Ablehnung diesen Ausweg nennt. call ist die Nummer ' +
    'aus der Ablehnung; Werkzeug und Werte sind festgehalten, wie du sie geschickt hast. Die ' +
    'Person sieht sie und entscheidet (im Chat die Person, die chattet; bei einem Auftrag die ' +
    'Person, die ihn gestellt hat); nach „Ausführen“ läuft genau dieser Aufruf einmal. Dein ' +
    'Lauf endet nach diesem Aufruf: schreib vorher, was du vorlegst und warum.',
  inputSchema: z.object({ call: z.number().int().positive().max(100_000) }),
  surfaces: ['ai'],
  domain: 'core',
  mutating: true,
  writeClass: 'proposal',
  target: (input) => `call-approval:${String(input.call)}`,
  execute() {
    // The loop answers this tool before it gets here (`tool-runner.ts`).
    return Promise.resolve({
      text: 'Nur ein Lauf der eingebauten KI kann einen abgelehnten Aufruf vorlegen.',
      isError: true,
    });
  },
});

export const CHAT_QUESTION_TOOLS: readonly AnyToolDefinition[] = [
  chatAskTool,
  chatCallApprovalTool,
];
