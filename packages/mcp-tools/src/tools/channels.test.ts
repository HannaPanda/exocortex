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

describe('the messenger and the tool catalogue', () => {
  it('has no tool that takes a chat, a messenger account or a bot as an argument', () => {
    const offenders = EXOCORTEX_TOOLS.flatMap((tool) =>
      [...propertyNames(tool.jsonSchema)]
        .filter((name) => CHAT_ADDRESS.test(name))
        .map((name) => `${tool.name}.${name}`),
    );
    expect(offenders).toEqual([]);
  });

  it('keeps every change of the link off the built-in AI', () => {
    for (const name of [
      'exo_telegram_pairing_code',
      'exo_telegram_workspace_set',
      'exo_telegram_unlink',
    ]) {
      expect(findTool(name)?.surfaces, name).toEqual(['mcp']);
    }
    const offered = toolsFor('ai').map((tool) => tool.name);
    expect(offered.filter((name) => name.startsWith('exo_telegram_'))).toEqual([
      'exo_telegram_status',
    ]);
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
