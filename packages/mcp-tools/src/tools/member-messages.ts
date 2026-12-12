import { z } from 'zod';

import {
  memberMessageRecipientsResponseSchema,
  sendMemberMessageRequestSchema,
  sendMemberMessageResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Short messages to somebody one works with, as push (issue #394, ADR-117).
 *
 * The recipient list is a read and on both agent surfaces. Sending is on MCP
 * only: a message lands on another person's phone and cannot be taken back,
 * and the built-in AI reads pages other people wrote, so one paragraph in a
 * shared page would otherwise be enough to make it write to somebody
 * (ADR-030). The reason is in `SURFACE_EXEMPT`.
 */

export const memberMessageRecipientsTool: AnyToolDefinition = defineTool({
  name: 'exo_member_message_recipients',
  description:
    'Listet die Personen, denen dieses Konto eine kurze Nachricht aufs Handy schicken darf: alle, ' +
    'mit denen es einen Arbeitsbereich teilt (connection "workspace"), und alle, mit denen es über ' +
    'eine Seitenfreigabe verbunden ist (connection "share"). Die userId ist das, was ' +
    'exo_member_message_send als recipientId erwartet.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/messages/recipients',
      responseSchema: memberMessageRecipientsResponseSchema,
    });
    const text =
      result.recipients.length === 0
        ? 'Es gibt niemanden, dem dieses Konto schreiben kann.'
        : result.recipients
            .map(
              (recipient) => `- ${recipient.name} (${recipient.userId}, ${recipient.connection})`,
            )
            .join('\n');
    return { text, data: result };
  },
});

export const memberMessageSendTool: AnyToolDefinition = defineTool({
  name: 'exo_member_message_send',
  description:
    'Schickt einer anderen Person, mit der dieses Konto zusammenarbeitet, eine kurze Nachricht ' +
    'als Push auf ihre Geräte: Titel (höchstens 80 Zeichen), Text (höchstens 300 Zeichen) und ' +
    'wahlweise eine Seite (documentId), die beim Antippen aufgeht. Der Name des Absenders steht ' +
    'immer im Titel. Die Seite geht nur mit, wenn die Empfängerin sie selbst sehen darf ' +
    '(linkIncluded sagt es). queued false heißt: kein Gerät der Empfängerin hört auf ' +
    'Nachrichten von Mitgliedern. Höchstens 10 Nachrichten pro Stunde an dieselbe Person, 30 pro ' +
    'Stunde insgesamt; darüber antwortet die API mit rate_limited. Wem man schreiben darf, sagt ' +
    'exo_member_message_recipients. Für Nachrichten an die eigenen Geräte ist exo_push_send da.',
  inputSchema: sendMemberMessageRequestSchema,
  // MCP only, see the file comment and `SURFACE_EXEMPT`.
  surfaces: ['mcp'],
  domain: 'notifications',
  mutating: true,
  irreversible: true,
  target: (input) => `member-message:${input.recipientId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: '/api/me/messages',
      body: input,
      responseSchema: sendMemberMessageResponseSchema,
    });
    const parts = [
      result.queued
        ? 'Die Nachricht ist unterwegs.'
        : 'Kein Gerät der Empfängerin hört auf Nachrichten von Mitgliedern, sie ist nirgends angekommen.',
    ];
    if (input.documentId !== undefined && !result.linkIncluded) {
      parts.push('Die Seite darf die Empfängerin nicht sehen, der Link ist weggefallen.');
    }
    parts.push(`An diese Person gehen in dieser Stunde noch ${result.remainingForRecipient}.`);
    return { text: parts.join(' '), data: result };
  },
});

export const MEMBER_MESSAGE_TOOLS: readonly AnyToolDefinition[] = [
  memberMessageRecipientsTool,
  memberMessageSendTool,
];
