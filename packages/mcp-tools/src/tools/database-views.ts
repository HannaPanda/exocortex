import { z } from 'zod';

import {
  createDatabaseViewRequestSchema,
  type DatabaseProperty,
  type DatabaseView,
  databaseViewConfigUpdateSchema,
  databaseViewSchema,
  idSchema,
  reorderDatabaseViewRequestSchema,
  updateDatabaseViewRequestSchema,
} from '@exocortex/contracts';

import {
  databasePropertyListResponseSchema,
  databaseViewListResponseSchema,
  deletedResultSchema,
} from '../local-schemas.js';
import { type AnyToolDefinition, defineTool } from '../tool.js';

import { describeProperty } from './database-cells.js';

/**
 * The view tools of a database, split out of `databases.ts` when reading a
 * view back arrived (issue #340).
 */

const databaseViewCreateInputSchema = z
  .object({ documentId: idSchema })
  .extend(createDatabaseViewRequestSchema.shape);

export const databaseViewCreateTool: AnyToolDefinition = defineTool({
  name: 'exo_database_view_create',
  description:
    'Legt eine neue Ansicht (Tabelle, Board, Galerie oder Kalender) für eine Datenbank an.',
  inputSchema: databaseViewCreateInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/views`,
      body,
      responseSchema: databaseViewSchema,
    });
    return {
      text: `Ansicht erstellt: ${result.name} (${result.type}, id: ${result.id})`,
      data: result,
    };
  },
});

/**
 * A view's column list as the tools take it (issue #340). `orderKey` is what
 * the API stores and the browser writes ("0000", "0001", ...); a model should
 * not have to invent one, so the tool takes the list in display order and
 * works the keys out itself whenever one is missing.
 */
const viewVisiblePropertyInputSchema = z.object({
  propertyId: idSchema,
  visible: z.boolean(),
  orderKey: z.string().min(1).max(64).optional(),
});

const VISIBLE_PROPERTIES_DESCRIPTION = [
  'Spalten der Ansicht in Anzeigereihenfolge, ersetzt die ganze Liste.',
  'Jeder Eintrag: { "propertyId": "<Spalten-id>", "visible": true|false }.',
  'orderKey darfst du weglassen: dann zählt die Reihenfolge im Array und das Werkzeug vergibt',
  'die Schlüssel "0000", "0001", "0002" ... selbst. Gibst du orderKey bei jedem Eintrag an, wird',
  'er als Text verglichen (Zeichen für Zeichen, "0010" vor "0100", aber "10" nach "1");',
  'fehlt er bei einem, gilt für alle die Array-Reihenfolge.',
  'Eine Spalte, die in der Liste fehlt, wird hinten angehängt und angezeigt. Die Titelspalte',
  'steht immer vorne und gehört nicht in die Liste.',
].join(' ');

const viewConfigInputSchema = databaseViewConfigUpdateSchema.extend({
  visibleProperties: z
    .array(viewVisiblePropertyInputSchema)
    .optional()
    .describe(VISIBLE_PROPERTIES_DESCRIPTION),
});

/** The stored list: every entry keyed, by its position unless all of them carry one. */
export function withOrderKeys(
  entries: readonly z.infer<typeof viewVisiblePropertyInputSchema>[],
): DatabaseView['config']['visibleProperties'] {
  const keyed = entries.every((entry) => entry.orderKey !== undefined);
  return entries.map((entry, index) => ({
    propertyId: entry.propertyId,
    visible: entry.visible,
    orderKey: keyed && entry.orderKey !== undefined ? entry.orderKey : positionKey(index),
  }));
}

/** The browser's own key for a position (`table-columns.ts`). */
function positionKey(index: number): string {
  return String(index).padStart(4, '0');
}

/**
 * `.extend()` drops the base schema's own `.refine()` (zod rebuilds a plain
 * object from the merged shape), so the "at least one field" rule is applied
 * again, as the REST endpoint enforces it.
 */
const databaseViewUpdateInputSchema = z
  .object({ documentId: idSchema, viewId: idSchema })
  .extend(updateDatabaseViewRequestSchema.shape)
  .extend({ config: viewConfigInputSchema.optional() })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.filters !== undefined ||
      value.sorts !== undefined ||
      value.groupByPropertyId !== undefined ||
      value.config !== undefined,
    { message: 'At least one field must be provided' },
  );

export const databaseViewUpdateTool: AnyToolDefinition = defineTool({
  name: 'exo_database_view_update',
  description:
    'Ändert Name, Filter, Sortierung oder Konfiguration einer Ansicht. sorts ersetzt die ganze ' +
    'Liste und ist nach Priorität geordnet: die erste Regel entscheidet, jede weitere nur bei ' +
    'Gleichstand. propertyId ist eine Spalte der Datenbank oder "title" für den Zeilennamen, ' +
    'z. B. [{propertyId:<Datum>,direction:"desc"},{propertyId:"title",direction:"asc"}]. ' +
    'config.columnWidths ersetzt die Spaltenbreiten der Tabelle (Pixel, 80 bis 1600, Schlüssel ' +
    'ist die Spalten-id oder "title"); so lassen sich auch alle Spalten auf einmal an ihren ' +
    'Inhalt anpassen, wie es der Knopf im Ansichtsmenü tut. config.visibleProperties legt ' +
    'fest, welche Spalten in welcher Reihenfolge erscheinen (siehe dort). ' +
    'config.showRowIcons (Tabelle, Standard true) zeigt das Symbol einer Zeilenseite vor ihrem ' +
    'Namen, false blendet es in dieser Ansicht aus. config.colorPropertyId (Kalender) färbt ' +
    'jeden Eintrag in der Optionsfarbe einer Auswahlspalte (SELECT oder MULTI_SELECT dieser ' +
    'Datenbank, sonst Ablehnung mit den passenden Spalten); null schaltet die Farbe ab, leere ' +
    'Zellen und mehrere Werte bleiben neutral. config.boardColumns (Board) ersetzt die ' +
    'Einstellungen aller Board-Spalten: Schlüssel ist die Options-id, "__no_value__" für Karten ' +
    'ohne Wert, Inhalt {hidden, limit, sort:{propertyId,direction}}, alles optional. Was angekommen ist, ' +
    'zeigt exo_database_view_get im selben Format.',
  inputSchema: databaseViewUpdateInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: true,
  destructive: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, viewId, config, ...rest } = input;
    const body =
      config === undefined
        ? rest
        : {
            ...rest,
            config: {
              ...config,
              ...(config.visibleProperties === undefined
                ? {}
                : { visibleProperties: withOrderKeys(config.visibleProperties) }),
            },
          };
    const result = await client.request({
      method: 'PATCH',
      path: `/api/documents/${documentId}/views/${viewId}`,
      body,
      responseSchema: databaseViewSchema,
    });
    return { text: `Ansicht aktualisiert: ${result.name} (id: ${result.id})`, data: result };
  },
});

/**
 * The view's settings in exactly the shape `exo_database_view_update` takes,
 * so an agent can check that a write arrived and send back a changed copy
 * (issue #340). The stored config is the read shape, with its defaults.
 */
export function viewSettingsOf(view: DatabaseView) {
  return {
    name: view.name,
    filters: view.filters,
    sorts: view.sorts,
    groupByPropertyId: view.groupByPropertyId,
    config: view.config,
  };
}

/**
 * The columns a view shows, in its order, by the browser's rule
 * (`visibleTableProperties`): no list means every column in the database's
 * order; with a list, the listed ones by key and the unlisted ones behind
 * them, visible.
 */
export function viewColumnsOf(
  view: DatabaseView,
  properties: readonly DatabaseProperty[],
): { property: DatabaseProperty; visible: boolean }[] {
  const entries = view.config.visibleProperties;
  const byId = new Map(entries.map((entry) => [entry.propertyId, entry] as const));
  const listed = properties
    .filter((property) => byId.has(property.id))
    .sort((left, right) => {
      const leftKey = byId.get(left.id)?.orderKey ?? '';
      const rightKey = byId.get(right.id)?.orderKey ?? '';
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    })
    .map((property) => ({ property, visible: byId.get(property.id)?.visible !== false }));
  const unlisted = properties
    .filter((property) => !byId.has(property.id))
    .map((property) => ({ property, visible: true }));
  return [...listed, ...unlisted];
}

export const databaseViewGetTool: AnyToolDefinition = defineTool({
  name: 'exo_database_view_get',
  description:
    'Liest die vollständigen Einstellungen einer Ansicht: Filter, Sortierung, Gruppierung, ' +
    'Spaltenreihenfolge, ausgeblendete Spalten, Breiten, Zeilenhöhe und Kalender- bzw. ' +
    'Galerie-Einstellungen (beim Kalender Datums- und Farbspalte), im selben Format, das exo_database_view_update annimmt. Dazu die ' +
    'Spalten der Ansicht in Anzeigereihenfolge mit Typ und Einstellungen. Ohne viewId die erste ' +
    'Ansicht, die beim Öffnen der Datenbank erscheint.',
  inputSchema: z.object({ documentId: idSchema, viewId: idSchema.optional() }),
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: false,
  async execute(client, input) {
    const [properties, views] = await Promise.all([
      client.request({
        method: 'GET',
        path: `/api/documents/${input.documentId}/properties`,
        responseSchema: databasePropertyListResponseSchema,
      }),
      client.request({
        method: 'GET',
        path: `/api/documents/${input.documentId}/views`,
        responseSchema: databaseViewListResponseSchema,
      }),
    ]);
    const view =
      input.viewId === undefined
        ? views.views[0]
        : views.views.find((candidate) => candidate.id === input.viewId);
    if (view === undefined) {
      const known = views.views.map((v) => `${v.name} (id: ${v.id})`).join(', ');
      return {
        text:
          input.viewId === undefined
            ? 'Die Datenbank hat keine Ansicht.'
            : `Ansicht ${input.viewId} gibt es in dieser Datenbank nicht. Vorhanden: ${known || 'keine'}.`,
        data: { view: null, views: views.views.map((v) => ({ id: v.id, name: v.name })) },
        isError: true,
      };
    }
    const columns = viewColumnsOf(view, properties.properties);
    const settings = viewSettingsOf(view);
    const text = [
      `Ansicht: ${view.name} (${view.type}, id: ${view.id})`,
      'Spalten in Anzeigereihenfolge (die Titelspalte steht immer vorne):',
      ...columns.map(
        (column) => `${describeProperty(column.property)}${column.visible ? '' : ', ausgeblendet'}`,
      ),
      'Einstellungen im Format von exo_database_view_update:',
      JSON.stringify(settings, null, 2),
    ].join('\n');
    return {
      text,
      data: {
        view,
        settings,
        columns: columns.map((column) => ({
          propertyId: column.property.id,
          name: column.property.name,
          type: column.property.type,
          visible: column.visible,
        })),
      },
    };
  },
});

const databaseViewReorderInputSchema = z
  .object({ documentId: idSchema, viewId: idSchema })
  .extend(reorderDatabaseViewRequestSchema.shape);

export const databaseViewReorderTool: AnyToolDefinition = defineTool({
  name: 'exo_database_view_reorder',
  description:
    'Verschiebt eine Ansicht in der Leiste über der Datenbank. afterViewId ist die Ansicht, ' +
    'hinter die sie rutscht, oder null für ganz nach vorne. Die erste Ansicht ist die, die ' +
    'beim Öffnen der Datenbank gezeigt wird.',
  inputSchema: databaseViewReorderInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, viewId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/views/${viewId}/reorder`,
      body,
      responseSchema: databaseViewSchema,
    });
    return { text: `Ansicht verschoben: ${result.name} (id: ${result.id})`, data: result };
  },
});

export const databaseViewDeleteTool: AnyToolDefinition = defineTool({
  name: 'exo_database_view_delete',
  description: 'Löscht eine Ansicht einer Datenbank.',
  inputSchema: z.object({ documentId: idSchema, viewId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'databaseStructure',
  mutating: true,
  destructive: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/documents/${input.documentId}/views/${input.viewId}`,
      responseSchema: deletedResultSchema,
    });
    return { text: `Ansicht ${input.viewId} gelöscht.`, data: result };
  },
});

export const DATABASE_VIEW_TOOLS: readonly AnyToolDefinition[] = [
  databaseViewCreateTool,
  databaseViewGetTool,
  databaseViewUpdateTool,
  databaseViewReorderTool,
  databaseViewDeleteTool,
];
