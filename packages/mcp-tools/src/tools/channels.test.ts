import { describe, expect, it } from 'vitest';

import { EXOCORTEX_TOOLS, findTool, toolsFor } from '../catalog.js';
import { type ExocortexApiClient } from '../client.js';

import { pushSendTool } from './push.js';

/**
 * No tool reaches a messenger chat of its choosing (issue #211, ADR-134
 * decision 9, ADR-135): the channel answers only the chat that wrote, a
 * message to oneself goes to the credential's own link, and a link is
 * changed only by a person. The security lab makes the same attempts through
 * the built-in AI and a recording Bot API (`security-lab/suite/telegram.spec.ts`).
 */

/** Every property name anywhere in a JSON schema, nested objects and arrays included. */
function propertyNames(schema: unknown, into: Set<string> = new Set()): Set<string> {
  if (schema === null || typeof schema !== 'object') return into;
  if (Array.isArray(schema)) {
    for (const entry of schema) propertyNames(entry, into);
    return into;
  }
  const record = schema as Record<string, unknown>;
  const properties = record['properties'];
  if (properties !== null && typeof properties === 'object' && !Array.isArray(properties)) {
    for (const name of Object.keys(properties)) into.add(name);
  }
  for (const value of Object.values(record)) propertyNames(value, into);
  return into;
}

/** A chat, a messenger account or a bot, by any spelling a tool could take it in. */
const CHAT_ADDRESS = /chat_?id|external_?(chat|user)|telegram|messenger|bot_?token/i;

/** `off`, `on_voice` or `always`: when the person's own link speaks, never where to (ADR-143). */
const NOT_AN_ADDRESS = new Set(['exo_speech_set.telegram']);

describe('the messenger and the tool catalogue', () => {
  it('has no tool that takes a chat, a messenger account or a bot as an argument', () => {
    const offenders = EXOCORTEX_TOOLS.flatMap((tool) =>
      [...propertyNames(tool.jsonSchema)]
        .filter((name) => CHAT_ADDRESS.test(name))
        .map((name) => `${tool.name}.${name}`)
        .filter((argument) => !NOT_AN_ADDRESS.has(argument)),
    );
    expect(offenders).toEqual([]);
  });

  it('keeps every change of the link off the built-in AI', () => {
    for (const name of [
      'exo_telegram_pairing_code',
      'exo_telegram_workspace_set',
      'exo_telegram_pause_set',
      'exo_telegram_unlink',
    ]) {
      expect(findTool(name)?.surfaces, name).toEqual(['mcp']);
    }
    const offered = toolsFor('ai').map((tool) => tool.name);
    expect(offered.filter((name) => name.startsWith('exo_telegram_'))).toEqual([
      'exo_telegram_status',
    ]);
  });

  it('sets the pause before a new conversation on the link and nothing else (issue #426)', async () => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    const client: ExocortexApiClient = {
      async request(input) {
        sent.push({ method: input.method, path: input.path, body: input.body });
        return input.responseSchema.parse({
          available: true,
          botUsername: 'exo_bot',
          link: {
            linkedAt: '2026-12-20T08:00:00.000Z',
            lastMessageAt: null,
            workspaceId: null,
            effectiveWorkspaceId: 'workspace_00000001',
            effectiveWorkspaceName: 'Privat',
            conversationId: null,
            approvalButtons: false,
            newConversationAfterMinutes: 90,
          },
          pendingCodeExpiresAt: null,
        });
      },
      async upload(input) {
        return input.responseSchema.parse({});
      },
    };
    const tool = findTool('exo_telegram_pause_set')!;
    const result = await tool.run(client, { minutes: 90 });
    expect(sent).toEqual([
      {
        method: 'PATCH',
        path: '/api/me/channels/telegram',
        body: { newConversationAfterMinutes: 90 },
      },
    ]);
    expect(result.text).toContain('Nach 90 Minuten ohne Nachricht');
    await expect(tool.run(client, { minutes: 10_081 })).rejects.toThrow();
    await expect(tool.run(client, { minutes: -1 })).rejects.toThrow();
  });

  it('sends a message to oneself to the one route, without any address it was handed', async () => {
    const sent: { path: string; body: unknown }[] = [];
    const client: ExocortexApiClient = {
      async request(input) {
        sent.push({ path: input.path, body: input.body });
        return input.responseSchema.parse({
          id: 'notice_000000000001',
          channels: { PUSH: 0, TELEGRAM: 1 },
          total: 1,
          remainingThisHour: 29,
        });
      },
      async upload(input) {
        return input.responseSchema.parse({});
      },
    };
    await pushSendTool.run(client, {
      title: 'Hallo',
      body: 'Text',
      chatId: '424242',
      chat_id: 424242,
      userId: 'user_000000000002',
      recipientId: 'user_000000000002',
    });
    expect(sent).toEqual([{ path: '/api/me/notify', body: { title: 'Hallo', body: 'Text' } }]);
  });
});
