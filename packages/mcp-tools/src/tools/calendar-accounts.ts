import { z } from 'zod';

import {
  type CalendarAccount,
  calendarAccountListResponseSchema,
  calendarAccountResponseSchema,
  calendarAccountSyncResponseSchema,
  calendarConnectionCredentialsSchema,
  calendarConnectionTestResponseSchema,
  calendarUpdateLacksPassword,
  connectCalendarAccountRequestSchema,
  deleteCalendarAccountResponseSchema,
  idSchema,
  updateCalendarAccountFieldsSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * One's own calendar connections (issue #379, ADR-109).
 *
 * A token may hand a password in, never get one out: no answer here carries
 * it, because the REST routes behind them have no field that could. The
 * tools that take a password stay off the built-in AI's surface
 * (`SURFACE_EXEMPT`): a password typed into a chat would sit in a
 * conversation, a run's context and a provider's logs.
 */

const PROBLEM_WORDS: Record<string, string> = {
  auth: 'Benutzername oder Passwort stimmen nicht',
  address: 'die Adresse ist nicht öffentlich erreichbar oder nicht https',
  redirect: 'der Server leitet auf einen anderen Rechner weiter, dorthin geht das Passwort nicht',
  unreachable: 'der Server antwortet nicht',
  not_caldav: 'unter der Adresse antwortet kein CalDAV-Server',
};

function describeAccount(account: CalendarAccount): string {
  const source = account.source === 'deployment' ? ', vom Server eingerichtet' : '';
  const status =
    account.lastError !== null
      ? `Fehler: ${account.lastError}`
      : account.lastSyncedAt === null
        ? 'noch nicht abgeglichen'
        : `zuletzt abgeglichen ${account.lastSyncedAt}`;
  const calendars =
    account.calendars.length === 0
      ? '  (noch keine Kalender gefunden)'
      : account.calendars
          .map(
            (calendar) =>
              `  - ${calendar.name} (${calendar.component === 'VTODO' ? 'Aufgaben' : 'Termine'}, ` +
              `Datenbank ${calendar.documentId}${calendar.enabled ? '' : ', ruht'})`,
          )
          .join('\n');
  return (
    `- ${account.displayName} (${account.id}${source}): ${account.username} bei ` +
    `${account.baseUrl ?? 'Standardadresse'}, Arbeitsbereich ${account.workspaceName ?? account.workspaceId}` +
    `${account.enabled ? '' : ', abgeschaltet'} · ${status}\n${calendars}`
  );
}

export const calendarAccountsTool: AnyToolDefinition = defineTool({
  name: 'exo_calendar_accounts',
  description:
    'Listet die eigenen Kalender-Verbindungen (CalDAV) dieses Kontos: Adresse, Benutzername, ' +
    'Arbeitsbereich der Spiegel-Datenbanken, Stand des letzten Abgleichs und die gefundenen ' +
    'Kalender mit der Datenbank, in der ihre Termine stehen. Ein Passwort steht nie darin. Die ' +
    'vom Server eingerichtete Verbindung erscheint mit, lässt sich hier aber nicht ändern.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/me/calendars',
      responseSchema: calendarAccountListResponseSchema,
    });
    return {
      text:
        result.accounts.length === 0
          ? 'Keine Kalender verbunden. Verbinden geht unter Einstellungen → Kalender oder mit exo_calendar_account_connect.'
          : `${result.accounts.length} Kalender-Verbindung(en):\n${result.accounts.map(describeAccount).join('\n')}`,
      data: result,
    };
  },
});

export const calendarAccountTestTool: AnyToolDefinition = defineTool({
  name: 'exo_calendar_account_test',
  description:
    'Prüft Adresse, Benutzernamen und Passwort eines CalDAV-Kalenders, ohne etwas zu speichern, ' +
    'und nennt die Kalender, die gespiegelt würden. Nur https-Adressen im öffentlichen Netz; ' +
    'eine Weiterleitung auf einen anderen Rechner wird abgelehnt.',
  inputSchema: calendarConnectionCredentialsSchema,
  surfaces: ['mcp'],
  domain: 'databases',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: '/api/me/calendars/test',
      body: input,
      responseSchema: calendarConnectionTestResponseSchema,
    });
    if (!result.ok) {
      return {
        text: `Verbindung klappt nicht: ${PROBLEM_WORDS[result.problem ?? ''] ?? result.problem}.`,
        data: result,
      };
    }
    const names = result.calendars.map((calendar) => `- ${calendar.name} (${calendar.component})`);
    return {
      text:
        names.length === 0
          ? 'Verbindung klappt, aber der Server bietet keinen Kalender an.'
          : `Verbindung klappt. Gespiegelt würden:\n${names.join('\n')}`,
      data: result,
    };
  },
});

export const calendarAccountConnectTool: AnyToolDefinition = defineTool({
  name: 'exo_calendar_account_connect',
  description:
    'Verbindet einen eigenen CalDAV-Kalender: prüft die Verbindung, speichert das Passwort ' +
    'verschlüsselt und legt die Kalender als Datenbanken in der obersten Ebene des genannten ' +
    'Arbeitsbereichs an (das passiert kurz danach im Hintergrund). Termine erinnern per Push nach ' +
    'den eigenen Benachrichtigungs-Einstellungen. Das Passwort lässt sich danach nicht mehr lesen.',
  inputSchema: connectCalendarAccountRequestSchema,
  surfaces: ['mcp'],
  domain: 'databases',
  mutating: true,
  target: (input) => `calendar-account:${input.workspaceId}/${input.username}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: '/api/me/calendars',
      body: input,
      responseSchema: calendarAccountResponseSchema,
    });
    return {
      text: `Verbunden: ${result.account.displayName} (${result.account.id}). Die Kalender erscheinen nach dem ersten Abgleich.`,
      data: result,
    };
  },
});

export const calendarAccountUpdateTool: AnyToolDefinition = defineTool({
  name: 'exo_calendar_account_update',
  description:
    'Ändert eine eigene Kalender-Verbindung: Namen, an/aus, oder Adresse, Benutzername und ' +
    'Passwort. Wer Adresse oder Benutzernamen ändert, muss das Passwort mitschicken; ein neues ' +
    'Passwort wird vor dem Speichern geprüft.',
  inputSchema: updateCalendarAccountFieldsSchema
    .extend({ accountId: idSchema })
    .refine((value) => !calendarUpdateLacksPassword(value), {
      message: 'password_required',
      path: ['password'],
    }),
  surfaces: ['mcp'],
  domain: 'databases',
  mutating: true,
  target: (input) => `calendar-account:${input.accountId}`,
  async execute(client, input) {
    const { accountId, ...body } = input;
    const result = await client.request({
      method: 'PATCH',
      path: `/api/me/calendars/${encodeURIComponent(accountId)}`,
      body,
      responseSchema: calendarAccountResponseSchema,
    });
    return { text: `Geändert:\n${describeAccount(result.account)}`, data: result };
  },
});

export const calendarAccountDisconnectTool: AnyToolDefinition = defineTool({
  name: 'exo_calendar_account_disconnect',
  description:
    'Trennt eine eigene Kalender-Verbindung und löscht das gespeicherte Passwort. Die ' +
    'Spiegel-Datenbanken bleiben als gewöhnliche Seiten stehen, werden aber nicht mehr ' +
    'abgeglichen. Am Kalender auf dem Server ändert sich nichts.',
  inputSchema: z.object({ accountId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: true,
  destructive: true,
  target: (input) => `calendar-account:${input.accountId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/me/calendars/${encodeURIComponent(input.accountId)}`,
      responseSchema: deleteCalendarAccountResponseSchema,
    });
    return {
      text:
        `Getrennt. ${result.keptDocumentIds.length} Datenbank(en) bleiben stehen` +
        (result.keptDocumentIds.length === 0 ? '.' : `: ${result.keptDocumentIds.join(', ')}.`),
      data: result,
    };
  },
});

export const calendarAccountSyncTool: AnyToolDefinition = defineTool({
  name: 'exo_calendar_account_sync',
  description:
    'Stößt den Abgleich einer eigenen Kalender-Verbindung sofort an, statt auf die nächsten fünf ' +
    'Minuten zu warten; neue Kalender auf dem Server werden dabei als Datenbanken angelegt. Das ' +
    'Ergebnis steht danach in exo_calendar_accounts.',
  inputSchema: z.object({ accountId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'databases',
  mutating: true,
  target: (input) => `calendar-account:${input.accountId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/me/calendars/${encodeURIComponent(input.accountId)}/sync`,
      responseSchema: calendarAccountSyncResponseSchema,
    });
    return { text: 'Abgleich angestoßen.', data: result };
  },
});

export const CALENDAR_ACCOUNT_TOOLS: readonly AnyToolDefinition[] = [
  calendarAccountsTool,
  calendarAccountTestTool,
  calendarAccountConnectTool,
  calendarAccountUpdateTool,
  calendarAccountDisconnectTool,
  calendarAccountSyncTool,
];
