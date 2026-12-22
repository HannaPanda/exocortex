import { z } from 'zod';

import {
  blockIdSchema,
  documentBlockWriteRequestSchema,
  type DocumentGranularWriteResponse,
  documentGranularWriteResponseSchema,
  documentPatchRequestSchema,
  documentSectionWriteRequestSchema,
  extractSectionRequestSchema,
  extractSectionResponseSchema,
  idSchema,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Editing part of a page instead of rewriting it (issue #111).
 *
 * `exo_page_write` has one shape: here is what the page should say. For a page
 * of thirty thousand characters that is the wrong shape for almost everything
 * an agent does to it -- correcting a line, adding a paragraph under a heading,
 * refreshing one section -- because it costs the whole page twice in tokens,
 * gives every block on the page a new identifier on the way through, and
 * silently discards whatever somebody else wrote while the agent was thinking.
 *
 * These three do the same work through the addressing the page already has.
 * `exo_page_block_read` lists a page's block identifiers, and `exo_page_read`
 * with includeBlockIds writes them into the Markdown, so the address is always
 * one read away.
 */

/**
 * Where the concurrency guard's value comes from, said the same way on every
 * write that takes one (issue #120).
 *
 * The parameter existed before this sentence did, and the description pointed
 * at `exo_page_read` while no read returned the value. Every agent that
 * followed the description therefore sent the frontmatter's `updatedAt`, was
 * refused with `document_content_conflict`, and learned to leave the guard
 * off. So the sentence names the line the value stands on, names the value it
 * is not, and says what a conflict means. Issue #429 cut it to exactly those
 * facts: it stands five times in the tools every run of the built-in AI is
 * offered, so each word is paid for five times on every turn.
 */
export const WHERE_THE_REVISION_COMES_FROM =
  'expectedYjsUpdatedAt ist die Revision vom Ende der letzten Antwort von exo_page_read oder ' +
  'exo_page_block_read („Revision dieser Seite: …“), nicht das updatedAt aus dem Frontmatter. ' +
  'Damit schlägt der Aufruf bei einer zwischenzeitlichen Änderung fehl und nennt die aktuelle ' +
  'Revision: neu lesen, dann schreiben. Ohne den Parameter wird ohne diese Sicherung geschrieben.';

/**
 * How a link to a place on the same page is written (issue #197).
 *
 * Said on every tool that reads or writes a page's Markdown, because the agent
 * that got it wrong had the block ids in front of it and no sentence anywhere
 * telling it what they were for. Without one, a model falls back on Obsidian's
 * `[[#Überschrift]]`, which here is a reference to a page of that name. Cut
 * to its facts by issue #429, for the same reason as the revision above.
 */
export const HOW_TO_LINK_A_SECTION =
  'Ein Abschnitt oder Block derselben Seite wird als [Linktext](#blockId) verlinkt: mit der ' +
  'Kennung, die eine Leseantwort als "^blockId" hinter ihn schreibt, ohne das ^, nie aus dem ' +
  'Text der Überschrift abgeleitet. [[#Überschrift]] ist hier kein Abschnittslink, sondern ein ' +
  'Verweis auf eine Seite dieses Namens.';

/**
 * How an agent places the table of contents (issue #228): a marker, because
 * its entries are derived from the headings and a written-out list goes stale.
 */
export const HOW_TO_PLACE_A_TABLE_OF_CONTENTS =
  'Ein Inhaltsverzeichnis ist die Zeile ":::toc" mit einer Zeile ":::" darunter; es zeigt die ' +
  'Überschriften der Seite und folgt ihnen von selbst, also keine Einträge hineinschreiben.';

/** The one sentence that says where the addresses come from. */
const WHERE_BLOCK_IDS_COME_FROM =
  'Blockkennungen kommen aus exo_page_block_read (ohne blockId listet es alle Blöcke der Seite) ' +
  'oder aus exo_page_read mit includeBlockIds: true, das sie als "^kennung" hinter jeden Block ' +
  'schreibt.';

/**
 * What a block write does at a list, and what deleting means (issue #247).
 *
 * Both used to surprise: list items appended to a list arrived as a second
 * list beside it, and the only way to delete, `replace` with nothing, left an
 * empty paragraph that no later call could get rid of. The rules are the ones
 * `applyBlockRangeEditToYDoc` enforces, said where an agent decides.
 */
const LISTS_AND_DELETION =
  'Listen: Wer mit "append" oder "prepend" an eine Liste oder an einen ihrer Einträge ' +
  'schreibt und nur Listenpunkte schickt ("- drei", eingerückte Unterpunkte erlaubt), bekommt ' +
  'neue Einträge IN dieser Liste: an der Liste ans Ende bzw. an den Anfang, an einem Eintrag ' +
  'direkt dahinter bzw. davor, auf derselben Ebene. Ein Eintrag ist über seine eigene Kennung ' +
  'oder die seines Textes adressierbar (exo_page_read schreibt beide hinter die Zeile). ' +
  '"replace" an einem Eintrag ersetzt ihn durch die geschickten Listenpunkte. Benachbarte ' +
  'Listen werden nie zusammengeführt. Abgelehnt wird, ohne etwas zu schreiben: Aufgabenpunkte ' +
  '("- [ ] …") für eine gewöhnliche Liste und umgekehrt, etwas anderes als Listenpunkte neben ' +
  'einem Eintrag, und Listenpunkte gemischt mit anderen Blöcken an einer Liste. Löschen: ' +
  'mode "delete" (oder "replace" mit leerem markdown) entfernt den Block wirklich, ohne leere ' +
  'Hülle. Ein Eintrag geht mit seinen Unterpunkten, eine Liste ohne Einträge verschwindet mit. ' +
  'Den Text eines Eintrags mit Unterpunkten zu löschen wird abgelehnt; dann den Eintrag selbst ' +
  'löschen.';

/** Turns the shared response into the sentence all three answer with. */
function writtenText(
  documentId: string,
  result: DocumentGranularWriteResponse,
  label = 'Neue Blöcke',
): string {
  const live = result.appliedToLiveSession
    ? ' Die Seite war geöffnet; die Änderung ist dort sofort sichtbar.'
    : '';
  const warnings = result.warnings.length > 0 ? ` Warnungen: ${result.warnings.join('; ')}` : '';
  const blocks = result.blockIds.length === 0 ? '' : ` ${label}: ${result.blockIds.join(', ')}.`;
  return (
    `Seite ${documentId} an Ort und Stelle geändert (Snapshot ${result.snapshotId} zum ` +
    `Zurückrollen).${blocks}${live}${warnings}`
  );
}

export const pageBlockWriteTool: AnyToolDefinition = defineTool({
  name: 'exo_page_block_update',
  description:
    'Ersetzt genau einen Block einer Seite, oder setzt etwas davor oder dahinter. Der Rest der ' +
    'Seite bleibt unangetastet: gleiche Blockkennungen, gleiche Reihenfolge, und was jemand ' +
    'anderes in der Zwischenzeit geschrieben hat, bleibt stehen. Das ist der richtige Weg für ' +
    'eine kleine Änderung an einer langen Seite; exo_page_write mit "replace" schreibt dafür die ' +
    'ganze Seite neu. ' +
    'mode "replace" tauscht den Block aus, "append" setzt den neuen Inhalt dahinter, "prepend" ' +
    'davor, "delete" entfernt ihn (ohne markdown). Eine Überschrift meint hier nur sich selbst, ' +
    'nicht ihren Abschnitt; dafür gibt es exo_page_section_write. ' +
    LISTS_AND_DELETION +
    ' ' +
    WHERE_THE_REVISION_COMES_FROM +
    ' ' +
    WHERE_BLOCK_IDS_COME_FROM +
    ' ' +
    HOW_TO_LINK_A_SECTION,
  inputSchema: z
    .object({ documentId: idSchema })
    .extend(documentBlockWriteRequestSchema.shape)
    .extend({ blockId: blockIdSchema }),
  surfaces: ['mcp', 'ai'],
  domain: 'pages',
  mutating: true,
  // Not `destructive`: this replaces one block a caller named, where
  // `exo_page_write` replaces a page a caller may not have read. The
  // confirmation gate exists for the second kind (docs/mcp.md).
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/content/block`,
      body,
      responseSchema: documentGranularWriteResponseSchema,
    });
    const removed = body.mode === 'delete' ? ` Block ${body.blockId} entfernt.` : '';
    return { text: `${writtenText(documentId, result)}${removed}`, data: result };
  },
});

export const pagePatchTool: AnyToolDefinition = defineTool({
  name: 'exo_page_patch',
  description:
    'Ersetzt eine Textstelle auf einer Seite, ohne den Rest anzufassen. oldText wird im Markdown ' +
    'der Seite gesucht, also genau in dem Text, den exo_page_read ausgibt: eine Zeile von dort ' +
    'kopieren und hier einsetzen. ' +
    'Kommt oldText gar nicht oder mehrfach vor, wird NICHTS geschrieben und der Aufruf meldet, ' +
    'wie oft er den Text gefunden hat. Mehrfach ersetzen geht nur mit replaceAll: true, und das ' +
    'ist eine bewusste Entscheidung, keine Bequemlichkeit. ' +
    'Für eine Änderung, die sich nicht als eindeutige Textstelle sagen lässt, ist ' +
    'exo_page_block_update der genauere Weg. ' +
    WHERE_THE_REVISION_COMES_FROM +
    ' ' +
    HOW_TO_LINK_A_SECTION,
  inputSchema: z.object({ documentId: idSchema }).extend(documentPatchRequestSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'pages',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/content/patch`,
      body,
      responseSchema: documentGranularWriteResponseSchema,
    });
    const count = result.replacements === 1 ? '' : ` ${result.replacements} Fundstellen ersetzt.`;
    return {
      text: `${writtenText(documentId, result, 'Betroffene Blöcke')}${count}`,
      data: result,
    };
  },
});

export const pageSectionWriteTool: AnyToolDefinition = defineTool({
  name: 'exo_page_section_write',
  description:
    'Schreibt unter eine Überschrift, ohne den Rest der Seite anzufassen. Der Abschnitt ist die ' +
    'Überschrift und alles darunter bis zur nächsten Überschrift derselben oder einer höheren ' +
    'Ebene. ' +
    'mode "replace" ersetzt den Inhalt des Abschnitts und lässt die Überschrift stehen (sie ist ' +
    'die Adresse), "append" hängt ans Ende des Abschnitts an, "prepend" setzt direkt unter die ' +
    'Überschrift. "replace" mit leerem markdown leert den Abschnitt, ohne leeren Absatz; die ' +
    'Überschrift bleibt. ' +
    'Der Text der Überschrift wird ohne Rücksicht auf Groß- und Kleinschreibung verglichen. ' +
    'Kommt er mehrfach vor, wird nichts geschrieben und der Aufruf nennt die Blockkennungen der ' +
    'Kandidaten; dann ist exo_page_block_update mit einer davon der eindeutige Weg. ' +
    WHERE_THE_REVISION_COMES_FROM +
    ' ' +
    HOW_TO_LINK_A_SECTION,
  inputSchema: z.object({ documentId: idSchema }).extend(documentSectionWriteRequestSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'pages',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/content/section`,
      body,
      responseSchema: documentGranularWriteResponseSchema,
    });
    return { text: writtenText(documentId, result), data: result };
  },
});

export const pageExtractSectionTool: AnyToolDefinition = defineTool({
  name: 'exo_page_extract_section',
  description:
    'Verschiebt einen Abschnitt einer Seite auf eine eigene Seite: legt die neue Seite an, ' +
    'nimmt den Inhalt aus der alten heraus und hinterlässt dort einen Verweis. Ein Aufruf statt ' +
    'sechs, und die Seiteninhalte laufen dabei nicht durch den Kontext. ' +
    'blockId ist die Kennung der Überschrift, die den Abschnitt benennt; sie adressiert alles ' +
    'darunter bis zur nächsten Überschrift derselben oder einer höheren Ebene. Für ein Stück ohne ' +
    'Überschrift zusätzlich toBlockId angeben, dann werden genau diese Blöcke verschoben. Beide ' +
    'Kennungen stehen in der Karte, die exo_page_block_read ausgibt. ' +
    'Die Überschrift bleibt auf der alten Seite stehen und trägt darunter den Verweis, damit die ' +
    'Gliederung erhalten bleibt. replacement "link" hinterlässt einen Seitenverweis (Standard), ' +
    '"transclusion" bettet die neue Seite ein, sodass Lesende denselben Text weiter an derselben ' +
    'Stelle sehen, "remove" nimmt Abschnitt und Überschrift ersatzlos heraus. ' +
    'Ohne title heißt die neue Seite wie die Überschrift; ohne parentId hängt sie unter der ' +
    'Seite, aus der der Abschnitt stammt. Mit targetDocumentId wandert der Abschnitt stattdessen ' +
    'ans Ende einer vorhandenen Seite. ' +
    'Vor dem Schreiben wird ein Snapshot der Quellseite angelegt; der Aufruf nennt ihn. ' +
    WHERE_THE_REVISION_COMES_FROM,
  inputSchema: z.object({ documentId: idSchema }).extend(extractSectionRequestSchema.shape),
  surfaces: ['mcp', 'ai'],
  domain: 'pages',
  mutating: true,
  target: (input) => `document:${input.documentId}`,
  async execute(client, input) {
    const { documentId, ...body } = input;
    const result = await client.request({
      method: 'POST',
      path: `/api/documents/${documentId}/content/extract-section`,
      body,
      responseSchema: extractSectionResponseSchema,
    });
    const where = result.created
      ? `Neue Seite „${result.document.title}“ (${result.document.id})`
      : `An Seite „${result.document.title}“ (${result.document.id}) angehängt`;
    const left =
      result.replacement === 'remove'
        ? 'Auf der Quellseite steht an der Stelle nichts mehr.'
        : result.replacement === 'transclusion'
          ? 'Die Quellseite bindet den Abschnitt jetzt von dort ein.'
          : 'Die Quellseite verweist jetzt dorthin.';
    const warnings = result.warnings.length > 0 ? ` Warnungen: ${result.warnings.join('; ')}` : '';
    return {
      text:
        `${where}: ${result.movedBlocks} Blöcke, ${result.movedChars} Zeichen. ${left} ` +
        `Snapshot ${result.snapshotId} rollt die Quellseite zurück.${warnings}`,
      data: result,
    };
  },
});

export const PAGE_EDIT_TOOLS: readonly AnyToolDefinition[] = [
  pageBlockWriteTool,
  pagePatchTool,
  pageSectionWriteTool,
  pageExtractSectionTool,
];
