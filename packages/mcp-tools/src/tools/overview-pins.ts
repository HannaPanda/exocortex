import { z } from 'zod';

import {
  createOverviewPinRequestSchema,
  createOverviewPinResponseSchema,
  idSchema,
  isOverviewPinKey,
  type OverviewBlock,
  type OverviewPin,
  removeOverviewPinResponseSchema,
  type WorkspaceOverviewLayout,
  workspaceOverviewLayoutPatchSchema,
  workspaceOverviewLayoutSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

import { OVERVIEW_BLOCK_WORDS, OVERVIEW_WIDTH_WORDS } from './preferences.js';

/**
 * Boxes pinned to a workspace's start page (issue #432).
 *
 * A box belongs to the person and to one workspace, and it is a reference:
 * reading the layout names each target only while the caller may read it,
 * and the content is read with the tools of the target itself. Every answer
 * says which one that is, so an agent never has to guess.
 */

const VIEW_TYPE_WORDS: Record<NonNullable<OverviewPin['viewType']>, string> = {
  TABLE: 'Tabelle',
  BOARD: 'Board',
  GALLERY: 'Galerie',
  CALENDAR: 'Kalender',
};

/** One pinned box, with the tool that reads what it shows. */
export function describePin(pin: OverviewPin): string {
  const id = `(${pin.key})`;
  if (!pin.available) {
    return `Angeheftet, nicht mehr verfügbar ${id}: gelöscht, im Papierkorb oder ohne Leserecht. Mit exo_overview_unpin entfernen.`;
  }
  const title = `„${pin.title ?? ''}“`;
  switch (pin.target.kind) {
    case 'database_view':
      return (
        `Angeheftet: Ansicht „${pin.detail ?? ''}“ (${VIEW_TYPE_WORDS[pin.viewType ?? 'TABLE']}) ` +
        `der Datenbank ${title} ${id}; lesen mit exo_database_query, documentId ` +
        `${pin.target.databaseId}, viewId ${pin.target.viewId}`
      );
    case 'saved_query':
      return (
        `Angeheftet: gespeicherte Suche ${title} ${id}; lesen mit exo_saved_query_run, ` +
        `savedQueryId ${pin.target.savedQueryId}`
      );
    case 'page':
      return pin.target.blockId === null
        ? `Angeheftet: Seite ${title} ${id}; lesen mit exo_page_read, documentId ${pin.target.documentId}`
        : `Angeheftet: Abschnitt der Seite ${title} ${id}; lesen mit exo_page_block_read, ` +
            `documentId ${pin.target.documentId}, blockId ${pin.target.blockId}`;
  }
}

/** The whole start page, box by box, in the order it is drawn. */
export function describeOverviewLayout(layout: WorkspaceOverviewLayout): string {
  const pins = new Map(layout.pins.map((pin) => [pin.key, pin]));
  const lines = layout.blocks.map((entry, index) => {
    const state = `${entry.size}${entry.hidden ? ', ausgeblendet' : ''}`;
    if (isOverviewPinKey(entry.block)) {
      const pin = pins.get(entry.block);
      return `${index + 1}. ${pin === undefined ? entry.block : describePin(pin)} [${state}]`;
    }
    return `${index + 1}. ${OVERVIEW_BLOCK_WORDS[entry.block as OverviewBlock]} [${state}]`;
  });
  return [
    `Breite ${OVERVIEW_WIDTH_WORDS[layout.width]}. Boxen in ihrer Reihenfolge:`,
    ...lines,
  ].join('\n');
}

export const overviewLayoutTool: AnyToolDefinition = defineTool({
  name: 'exo_overview_layout',
  description:
    'Liest die Startseite eines Arbeitsbereichs so, wie diese Person sie eingerichtet hat: ' +
    'Breite und alle Boxen in ihrer Reihenfolge, die festen (recent, upcoming, chats, ' +
    'attention, databases, sections) und die angehefteten (pin:<id>). Eine angeheftete Box ' +
    'zeigt genau eins: eine Ansicht einer Datenbank, eine gespeicherte Suche oder eine Seite ' +
    'oder einen Abschnitt davon. Die Antwort nennt je Box, mit welchem Werkzeug ihr Inhalt ' +
    'zu lesen ist. Ein Ziel, das gelöscht, im Papierkorb oder ohne Leserecht ist, steht als ' +
    '„nicht mehr verfügbar“ da und wird nicht benannt.',
  inputSchema: z.object({ workspaceId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/workspaces/${encodeURIComponent(input.workspaceId)}/overview/layout`,
      responseSchema: workspaceOverviewLayoutSchema,
    });
    return { text: describeOverviewLayout(result), data: result };
  },
});

export const overviewPinTool: AnyToolDefinition = defineTool({
  name: 'exo_overview_pin',
  description:
    'Heftet eine Box an die Startseite eines Arbeitsbereichs, nur für diese Person. target ' +
    'ist eins von: {kind: "database_view", databaseId, viewId} für eine Ansicht einer ' +
    'Datenbank (Tabelle, Board, Galerie, Kalender; die Ansichten nennt exo_database_schema), ' +
    '{kind: "saved_query", savedQueryId} für eine gespeicherte Suche oder Smart View, ' +
    '{kind: "page", documentId, blockId} für eine Seite (blockId null) oder einen Abschnitt ' +
    '(blockId einer Überschrift, aus exo_page_read mit includeBlockIds). Das Ziel muss im ' +
    'selben Arbeitsbereich liegen und lesbar sein. size: small, medium, large oder full ' +
    '(Standard: full für eine Ansicht, sonst medium). Die neue Box steht am Ende; ' +
    'exo_overview_arrange verschiebt sie. Schon angeheftet: bleibt, wo sie ist. Die Box ' +
    'speichert nur den Verweis, der Inhalt wird bei jedem Aufruf neu gelesen.',
  inputSchema: createOverviewPinRequestSchema.extend({ workspaceId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: (input) => `overview:${input.workspaceId}`,
  async execute(client, input) {
    const { workspaceId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/workspaces/${encodeURIComponent(workspaceId)}/overview/pins`,
      body,
      responseSchema: createOverviewPinResponseSchema,
    });
    const lead = result.created ? 'Angeheftet.' : 'War schon angeheftet; nichts geändert.';
    return { text: `${lead} ${describePin(result.pin)}`, data: result };
  },
});

export const overviewUnpinTool: AnyToolDefinition = defineTool({
  name: 'exo_overview_unpin',
  description:
    'Entfernt eine angeheftete Box (pinId, die Id hinter pin: aus exo_overview_layout) von ' +
    'der Startseite eines Arbeitsbereichs. Das Ziel selbst bleibt unberührt. Geht auch, wenn ' +
    'das Ziel gelöscht ist oder die Person es nicht mehr lesen kann.',
  inputSchema: z.object({ workspaceId: idSchema, pinId: idSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: (input) => `overview:${input.workspaceId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'DELETE',
      path: `/api/workspaces/${encodeURIComponent(input.workspaceId)}/overview/pins/${encodeURIComponent(input.pinId)}`,
      responseSchema: removeOverviewPinResponseSchema,
    });
    return {
      text: result.removed
        ? 'Die Box ist von der Startseite entfernt.'
        : 'Diese Box gab es auf der Startseite nicht; nichts geändert.',
      data: result,
    };
  },
});

export const overviewArrangeTool: AnyToolDefinition = defineTool({
  name: 'exo_overview_arrange',
  description:
    'Ordnet die Startseite eines Arbeitsbereichs für diese Person an, feste und angeheftete ' +
    'Boxen zusammen. Eine Box heißt recent, upcoming, chats, attention, databases, sections ' +
    'oder pin:<id> (aus exo_overview_layout). width: narrow, wide oder full. blocks: Liste ' +
    'von {block, size, hidden}; size small (ein Drittel der Zeile), medium (die Hälfte), ' +
    'large (zwei Drittel) oder full; hidden true blendet aus. blocks verschiebt nichts. ' +
    'order: Liste von Boxen, die genannten kommen in dieser Reihenfolge nach vorn, der Rest ' +
    'folgt in seiner bisherigen. Die festen Boxen sind für alle Arbeitsbereiche gleich ' +
    'angeordnet; eine angeheftete Box bleibt hinter der festen, der sie folgt.',
  inputSchema: z.object({ workspaceId: idSchema, change: workspaceOverviewLayoutPatchSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'notifications',
  mutating: true,
  target: (input) => `overview:${input.workspaceId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'PATCH',
      path: `/api/workspaces/${encodeURIComponent(input.workspaceId)}/overview/layout`,
      body: input.change,
      responseSchema: workspaceOverviewLayoutSchema,
    });
    return { text: describeOverviewLayout(result), data: result };
  },
});

export const OVERVIEW_PIN_TOOLS: readonly AnyToolDefinition[] = [
  overviewLayoutTool,
  overviewPinTool,
  overviewUnpinTool,
  overviewArrangeTool,
];
