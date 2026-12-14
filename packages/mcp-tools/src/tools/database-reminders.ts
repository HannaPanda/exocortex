import { z } from 'zod';

import {
  type DatabaseDateReminder,
  databaseDateReminderSchema,
  databaseDateRemindersResponseSchema,
  idSchema,
  setDatabaseDateReminderRequestSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Push reminders on a database's DATE columns (issue #372), for an agent:
 * the same three things a person does in a column's menu. Every tool acts on
 * the caller's own reminder; none names another person.
 */

function describe(reminder: DatabaseDateReminder): string {
  const lead =
    reminder.leadMinutes === 0
      ? 'pünktlich zur Uhrzeit'
      : `${String(reminder.leadMinutes)} Minuten vorher`;
  return `Datum mit Uhrzeit: ${lead}; ganztägiges Datum: um ${String(reminder.allDayHour)} Uhr am Tag.`;
}

export const databaseRemindersTool: AnyToolDefinition = defineTool({
  name: 'exo_database_reminders',
  description:
    'Nennt deine Push-Erinnerungen an den Datumsspalten einer Datenbank: welche Spalte, wie ' +
    'lange vorher bei einem Datum mit Uhrzeit (leadMinutes) und um welche Stunde bei einem ' +
    'ganztägigen Datum (allDayHour). Nur die eigenen, nie die anderer Personen.',
  inputSchema: z.object({ documentId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: false,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/documents/${input.documentId}/date-reminders`,
      responseSchema: databaseDateRemindersResponseSchema,
    });
    if (result.reminders.length === 0) {
      return { text: 'Keine Erinnerungen an Datumsspalten dieser Datenbank.', data: result };
    }
    const lines = result.reminders.map(
      (reminder) => `- Spalte ${reminder.propertyId}: ${describe(reminder)}`,
    );
    return { text: lines.join('\n'), data: result };
  },
});

export const databaseReminderSetTool: AnyToolDefinition = defineTool({
  name: 'exo_database_reminder_set',
  description:
    'Schaltet eine Push-Erinnerung an einer Datumsspalte ein oder ändert sie. Danach bekommst ' +
    'du (die Person, deren Zugang das ist, nie jemand anderes) eine Benachrichtigung auf deine ' +
    'Geräte, wenn das Datum einer Zeile in dieser Spalte erreicht ist: bei einem Datum mit ' +
    'Uhrzeit leadMinutes Minuten vorher (0 = pünktlich, höchstens 1440), bei einem ganztägigen ' +
    'Datum um allDayHour Uhr (0 bis 23) am Tag, in deiner Zeitzone. Standard: 0 und 8. Jedes ' +
    'Datum wird einmal gemeldet, ein verschobenes noch einmal. Ob ein Gerät es hört, ' +
    'entscheidet dessen Schalter für Termine. Lesen der Datenbank genügt.',
  inputSchema: z
    .object({ documentId: idSchema, propertyId: idSchema })
    .extend(setDatabaseDateReminderRequestSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, propertyId, ...body } = input;
    const reminder = await client.request({
      method: 'PATCH',
      path: `/api/documents/${documentId}/properties/${propertyId}/reminder`,
      body,
      responseSchema: databaseDateReminderSchema,
    });
    return { text: `Erinnerung eingeschaltet. ${describe(reminder)}`, data: reminder };
  },
});

export const databaseReminderRemoveTool: AnyToolDefinition = defineTool({
  name: 'exo_database_reminder_remove',
  description:
    'Schaltet deine Push-Erinnerung an einer Datumsspalte aus. Gibt es keine, ändert sich nichts.',
  inputSchema: z.object({ documentId: idSchema, propertyId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/documents/${input.documentId}/properties/${input.propertyId}/reminder`,
      responseSchema: z.object({ removed: z.boolean() }),
    });
    return {
      text: result.removed ? 'Erinnerung ausgeschaltet.' : 'Es war keine Erinnerung eingeschaltet.',
      data: result,
    };
  },
});

export const DATABASE_REMINDER_TOOLS: readonly AnyToolDefinition[] = [
  databaseRemindersTool,
  databaseReminderSetTool,
  databaseReminderRemoveTool,
];
