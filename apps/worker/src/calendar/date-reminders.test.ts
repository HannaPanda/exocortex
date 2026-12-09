import { describe, expect, it } from 'vitest';

import { type PrismaClient } from '@exocortex/database';
import { createLogger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';

import { sendDueDateReminders } from './date-reminders';

const NOW = new Date('2026-12-10T09:00:00.000Z');
const logger = createLogger({ name: 'date-reminders-test', level: 'silent' });

interface Cell {
  documentId: string;
  dateValue: Date;
  dateAllDay: boolean;
  announced: Date | null;
}

function harness(input: { cells: Cell[]; leadMinutes: number; readable?: boolean }) {
  const pushed: { userId: string; title: string; body: string; tag: string }[] = [];
  const marked: { rowId: string; remindedFor: Date }[] = [];
  const prisma = {
    databaseDateReminder: {
      findMany: async () => [
        {
          id: 'rem1',
          userId: 'user1',
          propertyId: 'prop1',
          leadMinutes: input.leadMinutes,
          allDayHour: 8,
          user: { locale: 'de', timeZone: 'Europe/Berlin' },
          property: { name: 'Abgabe', document: { workspaceId: 'ws1' } },
        },
      ],
    },
    documentPropertyValue: {
      findMany: async () =>
        input.cells.map((cell) => ({
          documentId: cell.documentId,
          dateValue: cell.dateValue,
          dateAllDay: cell.dateAllDay,
          document: {
            dateReminderDeliveries:
              cell.announced === null ? [] : [{ remindedFor: cell.announced }],
          },
        })),
    },
    databaseDateReminderDelivery: {
      upsert: async (args: { create: { rowId: string; remindedFor: Date } }) => {
        marked.push(args.create);
        return args.create;
      },
    },
  } as unknown as PrismaClient;

  const client = {
    request: async (request: { path: string }) => {
      if (input.readable === false) throw new Error('not_found');
      const rowId = request.path.split('/')[3] ?? '';
      const cell = input.cells.find((entry) => entry.documentId === rowId);
      return {
        row: {
          document: { id: rowId, title: `Zeile ${rowId}` },
          values: [
            {
              propertyId: 'prop1',
              value: {
                start: cell?.dateValue.toISOString(),
                end: null,
                allDay: cell?.dateAllDay ?? false,
              },
            },
          ],
        },
        properties: [],
      };
    },
  } as unknown as ExocortexApiClient;

  const run = () =>
    sendDueDateReminders({
      prisma,
      apiClientFor: () => client,
      pushTo: async (notification) => {
        pushed.push(notification);
      },
      timeZoneFor: async () => 'Europe/Berlin',
      appUrl: 'https://example.test/',
      logger,
      now: NOW,
    });
  return { run, pushed, marked };
}

describe('sendDueDateReminders', () => {
  it('announces a timed date once its lead time has come, and marks it', async () => {
    const start = new Date(NOW.getTime() + 20 * 60_000);
    const { run, pushed, marked } = harness({
      leadMinutes: 30,
      cells: [{ documentId: 'row1', dateValue: start, dateAllDay: false, announced: null }],
    });
    const result = await run();
    expect(result).toEqual({ sent: 1, pending: 0, failed: 0 });
    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.userId).toBe('user1');
    expect(pushed[0]?.title).toContain('Zeile row1');
    expect(pushed[0]?.body).toContain('Abgabe');
    expect(pushed[0]?.tag).toBe('date-reminder:row1:prop1');
    expect(marked).toEqual([{ reminderId: 'rem1', rowId: 'row1', remindedFor: start }]);
  });

  it('leaves a date alone that is not due yet, or was already announced', async () => {
    const later = new Date(NOW.getTime() + 3 * 60 * 60_000);
    const soon = new Date(NOW.getTime() + 5 * 60_000);
    const { run, pushed } = harness({
      leadMinutes: 30,
      cells: [
        { documentId: 'later', dateValue: later, dateAllDay: false, announced: null },
        { documentId: 'soon', dateValue: soon, dateAllDay: false, announced: soon },
      ],
    });
    const result = await run();
    expect(result).toEqual({ sent: 0, pending: 1, failed: 0 });
    expect(pushed).toHaveLength(0);
  });

  it('announces a moved date again', async () => {
    const moved = new Date(NOW.getTime() + 5 * 60_000);
    const { run, pushed } = harness({
      leadMinutes: 10,
      cells: [
        {
          documentId: 'row1',
          dateValue: moved,
          dateAllDay: false,
          announced: new Date('2026-12-01T09:00:00.000Z'),
        },
      ],
    });
    await run();
    expect(pushed).toHaveLength(1);
  });

  it('announces an all-day date at the hour on its day, in the person zone', async () => {
    // 2026-12-10 is the date; 08:00 in Berlin is 07:00 UTC, before NOW.
    const { run, pushed } = harness({
      leadMinutes: 0,
      cells: [
        {
          documentId: 'row1',
          dateValue: new Date('2026-12-10T00:00:00.000Z'),
          dateAllDay: true,
          announced: null,
        },
      ],
    });
    await run();
    expect(pushed).toHaveLength(1);
  });

  it('sends nothing and marks nothing for a row the person can no longer read', async () => {
    const { run, pushed, marked } = harness({
      leadMinutes: 30,
      readable: false,
      cells: [
        {
          documentId: 'row1',
          dateValue: new Date(NOW.getTime() + 10 * 60_000),
          dateAllDay: false,
          announced: null,
        },
      ],
    });
    const result = await run();
    expect(result.sent).toBe(0);
    expect(pushed).toHaveLength(0);
    expect(marked).toHaveLength(0);
  });
});
