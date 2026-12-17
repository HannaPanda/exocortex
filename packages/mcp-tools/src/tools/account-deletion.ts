import { z } from 'zod';

import {
  type AccountDeletion,
  accountDeletionListResponseSchema,
  type AccountDeletionPreview,
  accountDeletionPreviewSchema,
  accountDeletionSchema,
  idSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Deleting an account, from an agent's side (issue #150 stage 2, ADR-131).
 *
 * What an agent can do here is read and administer, never delete itself:
 * deleting one's own account takes the password at the browser, and the API
 * refuses every token for it (`account_deletion_browser_only`). An admin's
 * agent may ask for another account's deletion (`exo_user_delete`, MCP only,
 * because no run of the built-in AI deletes an account), list deletions and
 * take a waiting one back.
 */

const STATUS_LABEL: Record<AccountDeletion['status'], string> = {
  scheduled: 'geplant',
  running: 'läuft',
  blocked: 'blockiert',
  failed: 'fehlgeschlagen',
  done: 'gelöscht',
  cancelled: 'zurückgenommen',
};

export function describeAccountDeletion(entry: AccountDeletion): string {
  const who = entry.account === null ? entry.userId : `${entry.account.email} (${entry.userId})`;
  const lines = [
    `Löschung ${entry.id} für ${who}: ${STATUS_LABEL[entry.status]}, ` +
      `angefordert ${entry.requestedAt} (${entry.origin === 'self' ? 'selbst' : 'durch Admin'}), ` +
      `fällig ${entry.scheduledFor}.`,
  ];
  if (entry.blockingWorkspaces.length > 0) {
    lines.push(
      `Blockiert, bis jemand anderes Eigentümer ist: ${entry.blockingWorkspaces
        .map((workspace) => `${workspace.name} (${workspace.id})`)
        .join(', ')}.`,
    );
  }
  if (entry.completedSteps.length > 0) {
    lines.push(`Erledigte Schritte: ${entry.completedSteps.join(', ')}.`);
  }
  return lines.join('\n');
}

function describePreview(preview: AccountDeletionPreview): string {
  const lines: string[] = [];
  lines.push(
    preview.allowed
      ? `Eine Löschung ist möglich. Das Konto wird sofort gesperrt und nach ${preview.graceDays} Tagen gelöscht.`
      : 'Eine Löschung ist gerade nicht möglich.',
  );
  if (preview.lastAdmin) lines.push('Das Konto ist der letzte aktive Admin dieser Installation.');
  if (preview.pending !== null) lines.push(describeAccountDeletion(preview.pending));
  if (preview.blockingWorkspaces.length > 0) {
    lines.push(
      `Erst Eigentümerschaft übertragen in: ${preview.blockingWorkspaces
        .map((workspace) => workspace.name)
        .join(', ')}.`,
    );
  }
  lines.push(
    preview.deletedWorkspaces.length === 0
      ? 'Kein Arbeitsbereich wird komplett gelöscht.'
      : `Komplett gelöscht (einziges Mitglied): ${preview.deletedWorkspaces
          .map((workspace) => `${workspace.name} (${workspace.pageCount} Seiten)`)
          .join(', ')}.`,
  );
  if (preview.keptWorkspaces.length > 0) {
    lines.push(
      `Bleibt für die anderen Mitglieder, Autor wird „Gelöschtes Konto“: ${preview.keptWorkspaces
        .map((workspace) => `${workspace.name} (${workspace.authoredPageCount} eigene Seiten)`)
        .join(', ')}.`,
    );
  }
  return lines.join('\n');
}

export const accountDeletionPreviewTool: AnyToolDefinition = defineTool({
  name: 'exo_account_deletion_preview',
  description:
    'Zeigt, was das Löschen eines Kontos bewirken würde, ohne etwas zu ändern: welche ' +
    'Arbeitsbereiche komplett verschwinden (die Person ist dort einziges Mitglied), in welchen ' +
    'ihre Seiten unter „Gelöschtes Konto“ bleiben, welche die Löschung blockieren (einzige ' +
    'Eigentümerin) und ob schon eine Löschung wartet. Ohne userId das eigene Konto; mit userId ' +
    'ein anderes, das braucht globale Administratorrechte. Löschen kann man das eigene Konto nur ' +
    'im Browser unter Einstellungen → Meine Daten.',
  inputSchema: z.object({
    userId: idSchema.optional().describe('Ein anderes Konto (nur für Admins)'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path:
        input.userId === undefined
          ? '/api/me/account-deletion/preview'
          : `/api/admin/users/${input.userId}/deletion-preview`,
      responseSchema: accountDeletionPreviewSchema,
    });
    return { text: describePreview(result), data: result };
  },
});

export const accountDeletionListTool: AnyToolDefinition = defineTool({
  name: 'exo_account_deletion_list',
  description:
    'Listet die Kontolöschungen dieser Installation, neueste zuerst: geplant, laufend, ' +
    'blockiert, fehlgeschlagen, erledigt oder zurückgenommen, mit Fälligkeit und erledigten ' +
    'Schritten. Name und Adresse nur, solange das Konto noch existiert. Braucht globale ' +
    'Administratorrechte.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client) {
    const result = await client.request({
      method: 'GET',
      path: '/api/admin/account-deletions',
      responseSchema: accountDeletionListResponseSchema,
    });
    if (result.deletions.length === 0) {
      return { text: 'Keine Kontolöschungen.', data: result };
    }
    return { text: result.deletions.map(describeAccountDeletion).join('\n\n'), data: result };
  },
});

export const accountDeletionCancelTool: AnyToolDefinition = defineTool({
  name: 'exo_account_deletion_cancel',
  description:
    'Nimmt eine Kontolöschung zurück, solange noch nichts gelöscht ist (geplant, blockiert oder ' +
    'fehlgeschlagen vor dem ersten Löschschritt). Das Konto wird wieder angeschaltet, ' +
    'Sitzungen und Tokens bleiben aber beendet. Braucht globale Administratorrechte.',
  inputSchema: z.object({ deletionId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: true,
  target: (input) => `account-deletion:${input.deletionId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/admin/account-deletions/${input.deletionId}/cancel`,
      body: {},
      responseSchema: accountDeletionSchema,
    });
    return { text: describeAccountDeletion(result), data: result };
  },
});

export const ACCOUNT_DELETION_TOOLS: readonly AnyToolDefinition[] = [
  accountDeletionPreviewTool,
  accountDeletionListTool,
  accountDeletionCancelTool,
];
