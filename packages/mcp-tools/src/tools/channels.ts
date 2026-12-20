import { z } from 'zod';

import {
  channelNewConversationAfterMinutesSchema,
  idSchema,
  type TelegramChannelStatus,
  telegramChannelStatusSchema,
  telegramPairingCodeResponseSchema,
  unlinkTelegramChannelResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * One's own Telegram link (issue #211, ADR-134).
 *
 * Reading it is on both surfaces, so a run can say why a message from
 * Telegram did or did not arrive. Making a code, choosing the workspace, the
 * pause before a new conversation (issue #426) and unlinking are MCP only
 * (`SURFACE_EXEMPT`), and the API refuses them from a
 * run's service token as well (`channel_from_run`): a sentence on a page
 * somebody else wrote must not be able to point a person's messenger at
 * another chat. No tool sends a message to a chat; the channel answers only
 * the chat that wrote.
 */

function describe(status: TelegramChannelStatus): string {
  if (!status.available) {
    return 'Auf diesem Server ist kein Telegram-Bot eingerichtet; der Kanal ist aus.';
  }
  const bot = status.botUsername === null ? 'den Bot' : `@${status.botUsername}`;
  if (status.link === null) {
    return status.pendingCodeExpiresAt === null
      ? `Kein Telegram-Chat verknüpft. Verknüpfen: mit exo_telegram_pairing_code einen Code erzeugen und ihn ${bot} im privaten Chat als /start CODE schicken.`
      : `Kein Telegram-Chat verknüpft; ein Code wartet bis ${status.pendingCodeExpiresAt}.`;
  }
  const workspace =
    status.link.effectiveWorkspaceName === null
      ? 'keinen Arbeitsbereich'
      : `„${status.link.effectiveWorkspaceName}“ (${status.link.effectiveWorkspaceId})`;
  const chosen =
    status.link.workspaceId === null ? ', den ersten der eigenen Liste' : ', fest gewählt';
  const last =
    status.link.lastMessageAt === null
      ? 'noch keine Nachricht'
      : `letzte Nachricht ${status.link.lastMessageAt}`;
  const conversation =
    status.link.conversationId === null
      ? 'die nächste Nachricht beginnt eine neue Unterhaltung'
      : `Unterhaltung ${status.link.conversationId}`;
  const minutes = status.link.newConversationAfterMinutes;
  const pause =
    minutes === 0
      ? 'Eine neue Unterhaltung beginnt nur mit /new, nie nach einer Pause.'
      : `Nach ${pauseText(minutes)} ohne Nachricht beginnt die nächste Nachricht von selbst eine neue Unterhaltung.`;
  const buttons = status.link.approvalButtons
    ? 'Freigaben lassen sich per Knopf unter der Mitteilung in Telegram beantworten.'
    : 'Freigaben per Knopf sind aus; eine Mitteilung nennt nur Titel und Link.';
  return (
    `Telegram verknüpft seit ${status.link.linkedAt} mit ${bot} (${last}). ` +
    `Nachrichten gehen in ${workspace}${chosen}; ${conversation}. ${pause} ${buttons}`
  );
}

/** "2 Stunden", "90 Minuten": a pause as a person says it. */
function pauseText(minutes: number): string {
  if (minutes % 60 !== 0) return minutes === 1 ? 'einer Minute' : `${minutes} Minuten`;
  const hours = minutes / 60;
  return hours === 1 ? 'einer Stunde' : `${hours} Stunden`;
}

export const telegramStatusTool: AnyToolDefinition = defineTool({
  name: 'exo_telegram_status',
  description:
    'Zeigt die eigene Telegram-Verknüpfung: ob der Server einen Bot hat, ob ein Chat verknüpft ist, ' +
    'seit wann, in welchen Arbeitsbereich Nachrichten aus Telegram gehen und welche Unterhaltung ' +
    'gerade fortgesetzt wird, nach welcher Pause eine neue beginnt, und ob Freigaben per Knopf ' +
    'in Telegram beantwortet werden können ' +
    '(den Schalter legt nur die Person im Browser um). Telegram-Kennungen stehen nie darin.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/channels/telegram',
      responseSchema: telegramChannelStatusSchema,
    });
    return { text: describe(result), data: result };
  },
});

export const telegramPairingCodeTool: AnyToolDefinition = defineTool({
  name: 'exo_telegram_pairing_code',
  description:
    'Erzeugt einen Einmal-Code, mit dem sich ein privater Telegram-Chat mit dem eigenen Konto ' +
    'verknüpft: den Code zehn Minuten lang dem Bot als /start CODE schicken. Ein neuer Code ersetzt ' +
    'einen noch wartenden. Der Code wird nur dieses eine Mal gezeigt.',
  inputSchema: z.object({}),
  surfaces: ['mcp'],
  domain: 'notifications',
  mutating: true,
  target: () => 'telegram:self',
  async execute(client) {
    const result = await client.request({
      method: 'POST',
      path: '/api/me/channels/telegram/pairing-code',
      body: {},
      responseSchema: telegramPairingCodeResponseSchema,
    });
    const where =
      result.deepLink === null
        ? 'dem Bot'
        : `dem Bot (${result.deepLink} öffnet den Chat gleich mit dem Code)`;
    return {
      text: `Code: ${result.code}, gültig bis ${result.expiresAt}. Im privaten Chat ${where} schicken: ${result.startCommand}`,
      data: result,
    };
  },
});

export const telegramWorkspaceSetTool: AnyToolDefinition = defineTool({
  name: 'exo_telegram_workspace_set',
  description:
    'Legt fest, in welchem Arbeitsbereich Nachrichten aus Telegram neue Unterhaltungen beginnen. ' +
    'null heißt: der erste Arbeitsbereich der eigenen Liste. Ein Wechsel beginnt mit der nächsten ' +
    'Nachricht eine neue Unterhaltung. Ein Gedächtnis-Arbeitsbereich geht nicht.',
  inputSchema: z.object({ workspaceId: idSchema.nullable() }),
  surfaces: ['mcp'],
  domain: 'notifications',
  mutating: true,
  target: () => 'telegram:self',
  async execute(client, input) {
    const result = await client.request({
      method: 'PATCH',
      path: '/api/me/channels/telegram',
      body: input,
      responseSchema: telegramChannelStatusSchema,
    });
    return { text: describe(result), data: result };
  },
});

export const telegramPauseSetTool: AnyToolDefinition = defineTool({
  name: 'exo_telegram_pause_set',
  description:
    'Legt fest, nach wie vielen Minuten ohne Nachricht die nächste Nachricht aus Telegram von ' +
    'selbst eine neue Unterhaltung beginnt (ab Werk 120, also zwei Stunden; 0 heißt nie, höchstens ' +
    '10080, eine Woche). Gemessen wird ab der letzten Nachricht der Unterhaltung, auch einer aus dem ' +
    'Browser. Die Antwort in Telegram sagt dann in einer Zeile, dass eine neue Unterhaltung begonnen ' +
    'hat. /new beginnt weiter jederzeit sofort eine neue.',
  inputSchema: z.object({ minutes: channelNewConversationAfterMinutesSchema }),
  surfaces: ['mcp'],
  domain: 'notifications',
  mutating: true,
  target: () => 'telegram:self',
  async execute(client, input) {
    const result = await client.request({
      method: 'PATCH',
      path: '/api/me/channels/telegram',
      body: { newConversationAfterMinutes: input.minutes },
      responseSchema: telegramChannelStatusSchema,
    });
    return { text: describe(result), data: result };
  },
});

export const telegramUnlinkTool: AnyToolDefinition = defineTool({
  name: 'exo_telegram_unlink',
  description:
    'Trennt den verknüpften Telegram-Chat vom eigenen Konto. Danach nimmt der Bot von dort keine ' +
    'Aufträge mehr an und schickt nichts mehr hin, auch keine Antwort, die noch unterwegs war. ' +
    'Neu verknüpfen geht mit einem neuen Code.',
  inputSchema: z.object({}),
  surfaces: ['mcp'],
  domain: 'notifications',
  mutating: true,
  destructive: true,
  target: () => 'telegram:self',
  async execute(client) {
    const result = await client.request({
      method: 'DELETE',
      path: '/api/me/channels/telegram',
      responseSchema: unlinkTelegramChannelResponseSchema,
    });
    return {
      text: result.unlinked ? 'Telegram-Chat getrennt.' : 'Es war kein Telegram-Chat verknüpft.',
      data: result,
    };
  },
});

export const CHANNEL_TOOLS: readonly AnyToolDefinition[] = [
  telegramStatusTool,
  telegramPairingCodeTool,
  telegramWorkspaceSetTool,
  telegramPauseSetTool,
  telegramUnlinkTool,
];
