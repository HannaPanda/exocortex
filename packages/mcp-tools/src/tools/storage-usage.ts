import { z } from 'zod';

import {
  type StorageUsageFigures,
  type StorageUsageResponse,
  storageUsageResponseSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * The object storage each workspace occupies (issue #272, step 1b), so an
 * agent asked "who stores how much" reads the admin page's figures. Needs
 * deployment administrator rights, which the API checks.
 *
 * Beside the figures, each workspace's storage limit (issue #272, step 1c),
 * and `exo_storage_limit_set` to change one.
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

function describeLimit(limitBytes: number | null): string {
  return limitBytes === null ? 'keine' : describeBytes(limitBytes);
}

function renderUsage(usage: StorageUsageResponse, prefix = ''): string {
  const lines = [
    `${prefix}Insgesamt ${describeBytes(usage.total.totalBytes)} (${describeFigures(usage.total.files, usage.total.previews)}).`,
    `Speichergrenze je Arbeitsbereich für die ganze Installation: ${describeLimit(usage.deploymentLimitBytes)}.`,
    ...usage.workspaces.map((workspace) => {
      const marks = [
        workspace.isMemory ? 'Gedächtnis' : null,
        workspace.archived ? 'archiviert' : null,
      ].filter((mark): mark is string => mark !== null);
      const owners = workspace.owners.map((owner) => owner.name).join(', ');
      const limit =
        workspace.limitBytes === null
          ? 'keine Grenze'
          : `Grenze ${describeBytes(workspace.limitBytes)}` +
            (workspace.ownLimit ? ' (eigene)' : ' (der Installation)');
      return (
        `- ${workspace.name} (${workspace.workspaceId}${marks.length > 0 ? `, ${marks.join(', ')}` : ''}): ` +
        `${describeBytes(workspace.totalBytes)}, ${describeFigures(workspace.files, workspace.previews)}; ${limit}` +
        (owners === '' ? '' : `; Eigentümer: ${owners}`)
      );
    }),
  ];
  return lines.join('\n');
}

const storageUsageTool = defineTool({
  name: 'exo_storage_usage',
  description:
    'Zeigt, wie viel Speicher jeder Arbeitsbereich mit seinen Dateien belegt, größter zuerst: ' +
    'Anzahl und Größe der Dateien, getrennt davon die Vorschaubilder, die Summe und die ' +
    'Eigentümer, dazu die Speichergrenze jedes Arbeitsbereichs. Gezählt werden alle nicht ' +
    'gelöschten Anhänge, auch solche auf Seiten im Papierkorb. Braucht globale ' +
    'Administratorrechte.',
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
    return { text: renderUsage(usage), data: usage };
  },
});

const GIB = 1_024 * 1_024 * 1_024;

const storageLimitSetTool = defineTool({
  name: 'exo_storage_limit_set',
  description:
    'Setzt die Speichergrenze für Dateien: ohne workspaceId die Grenze der ganzen Installation, ' +
    'die jeder Arbeitsbereich erbt und kein Arbeitsbereich überschreiten kann; mit workspaceId ' +
    'die eigene Grenze dieses Arbeitsbereichs (nur strenger als die der Installation). ' +
    'limitGb: null entfernt die Grenze (ein Arbeitsbereich erbt dann wieder die der ' +
    'Installation). Ein Upload, der den Arbeitsbereich über seine Grenze brächte, wird ' +
    'abgelehnt; schon gespeicherte Dateien bleiben. Antwortet mit Verbrauch und Grenzen aller ' +
    'Arbeitsbereiche. Braucht globale Administratorrechte.',
  inputSchema: z.object({
    workspaceId: z
      .string()
      .optional()
      .describe('Arbeitsbereich (aus exo_storage_usage); weglassen für die ganze Installation'),
    limitGb: z
      .number()
      .positive()
      .max(1_024 * 1_024)
      .nullable()
      .describe('Grenze in GiB (1 GiB = 1024³ Byte, Bruchteile erlaubt); null: keine Grenze'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'admin',
  mutating: true,
  target: (input) =>
    input.workspaceId === undefined
      ? 'setting:attachments.workspaceStorageLimitBytes'
      : `workspace:${input.workspaceId}`,
  async execute(client, input) {
    const usage = await client.request({
      method: 'PATCH',
      path: '/api/admin/storage/limit',
      body: {
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
        limitBytes: input.limitGb === null ? null : Math.round(input.limitGb * GIB),
      },
      responseSchema: storageUsageResponseSchema,
    });
    return { text: renderUsage(usage, 'Gespeichert. '), data: usage };
  },
});

export const STORAGE_USAGE_TOOLS: readonly AnyToolDefinition[] = [
  storageUsageTool,
  storageLimitSetTool,
];
