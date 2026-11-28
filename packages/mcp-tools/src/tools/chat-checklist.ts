import { aiChecklistInputSchema, type AiChecklistStepStatus } from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * The built-in AI's plan for a task of several steps, ticked off as it works
 * (issue #275, ADR-104).
 *
 * The tool changes nothing and calls no route: the call itself is the record.
 * The worker keeps every assistant turn's tool calls in the conversation, and
 * the conversation's read (`GET /api/ai/conversations/:id`) hands each run's
 * newest list back as `runChecklists`, which is what the chat shows and what
 * `exo_chat_read` names. So the list lives where the answer lives, is gone
 * with the chat, and costs no row and no model call.
 *
 * Domain `core`, because whether a task has steps is the run's judgement, not
 * something the router can read off the person's words; `ai` only, because an
 * external session is no run of ours and keeps its own plan.
 */

const MARK: Record<AiChecklistStepStatus, string> = { open: '[ ]', doing: '[>]', done: '[x]' };

export const chatChecklistTool: AnyToolDefinition = defineTool({
  name: 'exo_chat_checklist',
  description:
    'Zeigt der Person im Chat deinen Plan als Checkliste und hakt ihn ab. Nur für Aufgaben mit ' +
    'drei oder mehr Schritten: leg die Liste am Anfang an (steps, kurze Sätze, status open, der ' +
    'erste doing) und schick sie jedes Mal ganz neu, wenn ein Schritt fertig ist (done) oder der ' +
    'nächste beginnt (doing). Ruf es im selben Zug wie den nächsten Arbeitsschritt auf, nicht ' +
    'allein. Für einfache Fragen keine Checkliste.',
  inputSchema: aiChecklistInputSchema,
  surfaces: ['ai'],
  domain: 'core',
  mutating: false,
  execute(_client, input) {
    const done = input.steps.filter((step) => step.status === 'done').length;
    const lines = input.steps.map((step) => `${MARK[step.status]} ${step.text}`);
    return Promise.resolve({
      text:
        `Checkliste steht im Chat (${String(done)} von ${String(input.steps.length)} erledigt):\n` +
        lines.join('\n'),
      data: { steps: input.steps },
    });
  },
});
