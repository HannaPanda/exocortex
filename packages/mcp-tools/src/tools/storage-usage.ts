import { z } from 'zod';

import { type StorageUsageFigures, storageUsageResponseSchema } from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * The object storage each workspace occupies (issue #272, step 1b), so an
 * agent asked "who stores how much" reads the admin page's figures. Needs
 * deployment administrator rights, which the API checks.
 */

const KIB = 1_024;
const UNITS = ['KiB', 'MiB', 'GiB', 'TiB'] as const;

export function describeBytes(bytes: number): string {
  if (bytes < KIB) return `${bytes} B`;
  let value = bytes / KIB;
  let unit = 0;
  while (value >= KIB && unit < UNITS.length - 1) {
    value /= KIB;
    unit += 1;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}

function describeFigures(files: StorageUsageFigures, previews: StorageUsageFigures): string {
  const head = `${files.count} Dateien, ${describeBytes(files.bytes)}`;
  return previews.count === 0
    ? head
    : `${head}; ${previews.count} Vorschaubilder, ${describeBytes(previews.bytes)}`;
}

const storageUsageTool = defineTool({
  name: 'exo_storage_usage',
  description:
    'Zeigt, wie viel Speicher jeder Arbeitsbereich mit seinen Dateien belegt, größter zuerst: ' +
    'Anzahl und Größe der Dateien, getrennt davon die Vorschaubilder, die Summe und die ' +
    'Eigentümer. Gezählt werden alle nicht gelöschten Anhänge, auch solche auf Seiten im ' +
    'Papierkorb. Braucht globale Administratorrechte.',
  inputSchema: z.object({}),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: false,
  async execute(client) {
    const usage = await client.request({
      method: 'GET',
      path: '/api/admin/storage',
      responseSchema: storageUsageResponseSchema,
    });
    const lines = [
      `Insgesamt ${describeBytes(usage.total.totalBytes)} (${describeFigures(usage.total.files, usage.total.previews)}).`,
      ...usage.workspaces.map((workspace) => {
        const marks = [
          workspace.isMemory ? 'Gedächtnis' : null,
          workspace.archived ? 'archiviert' : null,
        ].filter((mark): mark is string => mark !== null);
        const owners = workspace.owners.map((owner) => owner.name).join(', ');
        return (
          `- ${workspace.name} (${workspace.workspaceId}${marks.length > 0 ? `, ${marks.join(', ')}` : ''}): ` +
          `${describeBytes(workspace.totalBytes)}, ${describeFigures(workspace.files, workspace.previews)}` +
          (owners === '' ? '' : `; Eigentümer: ${owners}`)
        );
      }),
    ];
    return { text: lines.join('\n'), data: usage };
  },
});

export const STORAGE_USAGE_TOOLS: readonly AnyToolDefinition[] = [storageUsageTool];
