import { z } from 'zod';

import {
  attachmentPlaceOfHit,
  attachmentPlaceQuery,
  CONTEXT_MAX_CHARS,
  contextCompileResponseSchema,
  idSchema,
  type SearchAnswerFailure,
  searchAnswerResponseSchema,
  searchRequestSchema,
  searchResponseSchema,
  type SearchResult,
} from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool, excerptForeignness } from '../tool.js';

const searchInputSchema = z.object({ workspaceId: idSchema }).extend(searchRequestSchema.shape);

export const searchTool: AnyToolDefinition = defineTool({
  name: 'exo_search',
  description:
    'Durchsucht Titel und Inhalt eines Workspace nach einem Suchbegriff. ' +
    'Ergebnisse enthalten die documentId, mit der exo_page_read den vollen Inhalt lädt, und ' +
    'den Pfad, unter dem der Treffer hängt. Ein Treffer nennt außerdem, wo auf der Seite er ' +
    'steht: ein Worttreffer die Stelle als "Stelle: ^kennung" (den Block, in dem das erste ' +
    'markierte Wort des Auszugs steht, in einer Liste den einzelnen Listenpunkt) und den ' +
    'Abschnitt darüber; ein Treffer über die Bedeutung den Abschnitt samt Blockkennung. ' +
    'exo_page_block_read mit documentId und dieser Kennung als blockId (ohne das ^, ohne ' +
    'toBlockId) liest genau diese Stelle beziehungsweise diesen Abschnitt, statt die ganze ' +
    'Seite zu laden und darin zu suchen. Steht das Wort in einer angehängten Datei, nennt der ' +
    'Treffer den Anhang mit attachmentId und bei einer PDF die PDF-Seite; dessen Text liest ' +
    'exo_attachment_read_text, mit fromPage und toPage genau diese Seite. Ist die PDF-Seite ' +
    'bekannt, steht dahinter die Adresse, die die Seite im Browser öffnet und die PDF dort ' +
    'aufschlägt, das Wort hervorgehoben; die kannst du einem Menschen als Link geben. Gesucht wird im ' +
    'ganzen Text eines Anhangs, auch in einem langen Buch. ' +
    'Eine Suche zeigt nur Treffer zum Begriff, nie die ' +
    'Struktur: was unter einer Seite hängt, beantwortet exo_page_tree mit deren parentId. ' +
    'Frühere KI-Unterhaltungen durchsucht exo_chat_search, nicht diese Suche. Nur im Titel ' +
    'suchen, nach Ersteller, unterhalb einer Seite, nach Zeitraum filtern oder anders sortieren ' +
    '(neueste, zuletzt bearbeitet) kann exo_saved_query_preview, dieselbe Abfrage wie die große ' +
    'Suche der Oberfläche.',
  inputSchema: searchInputSchema,
  surfaces: ['mcp', 'ai'],
  domain: 'core',
  mutating: false,
  async execute(client, input) {
    const { workspaceId, ...query } = input;
    const result = await client.request({
      method: 'GET',
      path: `/api/workspaces/${workspaceId}/search`,
      query,
      responseSchema: searchResponseSchema,
    });
    if (result.results.length === 0) {
      return { text: `Keine Treffer für "${result.query}".`, data: result };
    }
    // The path travels with every hit: a title alone is not an address, and a
    // caller that has to decide whether the "Rezepte" it found is the one it
    // means cannot do that from a title and a snippet.
    const text = result.results
      .map((item, i) => {
        const location =
          item.path.length === 0
            ? 'oberste Ebene'
            : item.path.map((entry) => entry.title).join(' > ');
        return `${i + 1}. ${item.title} (id: ${item.documentId}, in: ${location})${placeOf(item)}${opensAt(item, client.appUrl)} — ${item.snippet}`;
      })
      .join('\n');
    // A snippet cut from an attached file is foreign text (issue #356): the
    // built-in loop fences the answer as it fences the file itself.
    return { text, data: result, ...excerptForeignness(result.results) };
  },
});

/**
 * Where on the page the hit sits, when the answer knows (issues #118, #280).
 *
 * The block identifier is what makes the line worth printing: without it a
 * caller is back to reading the whole page to find the paragraph it was just
 * shown, and on a page with two long lists it reads the wrong one. A section
 * that carries none is still named, because knowing the heading is worth more
 * than nothing even when it cannot be opened directly.
 */
export function placeOf(hit: SearchResult): string {
  const parts: string[] = [];
  if (hit.section !== null) {
    const path = hit.section.path.join(' > ');
    parts.push(
      hit.section.blockId === null
        ? `Abschnitt: ${path}`
        : `Abschnitt: ${path} (^${hit.section.blockId})`,
    );
  }
  if (hit.attachment !== null) {
    const shownBy = hit.blockId === null ? '' : `, gezeigt von ^${hit.blockId}`;
    // The page of the PDF, so the file can be read from exactly there with
    // `exo_attachment_read_text` and `fromPage` (issue #387).
    const pdfPage = hit.attachment.page ?? null;
    const page = pdfPage === null ? '' : `, PDF-Seite ${pdfPage}`;
    parts.push(
      `im Anhang „${hit.attachment.filename}“ (attachmentId: ${hit.attachment.attachmentId}${page}${shownBy})`,
    );
  } else if (hit.blockId !== null) {
    parts.push(`Stelle: ^${hit.blockId}`);
  }
  return parts.length === 0 ? '' : `, ${parts.join(', ')}`;
}

/** What a hit needs to be opened at its place: a search hit or a saved query's. */
type AddressableHit = Pick<SearchResult, 'workspaceId' | 'documentId' | 'type' | 'snippet'> & {
  attachment?: SearchResult['attachment'];
};

/**
 * The address that opens a hit in a PDF on its page (issue #389), or `null`
 * when the page of the PDF is not known and the hit opens the page as usual.
 *
 * Absolute when the client knows the deployment's address, so an agent can
 * hand it to a person as it is; the in-app path otherwise, which is still
 * what the browser's own search links to.
 */
export function attachmentHitAddress(
  hit: AddressableHit,
  appUrl: string | undefined,
): string | null {
  const place = attachmentPlaceOfHit(hit);
  // A project shows its files in a pane of its own, not as blocks of a page.
  if (place === null || hit.type === 'PROJECT') return null;
  const path = `/arbeitsbereich/${hit.workspaceId}/seite/${hit.documentId}${attachmentPlaceQuery(place)}`;
  return appUrl === undefined ? path : new URL(path, appUrl).toString();
}

/** `, öffnen: <address>` for a hit with a known PDF page, nothing otherwise. */
export function opensAt(hit: AddressableHit, appUrl: string | undefined): string {
  const address = attachmentHitAddress(hit, appUrl);
  return address === null ? '' : `, öffnen: ${address}`;
}

/**
 * The context compiler (issue #110, ADR-061).
 *
 * The third of three reading tools, and the one that does not ask the caller
 * to know where to look: `exo_search` finds pages, `exo_page_read` loads a
 * named one, and this answers a question with the passages out of several
 * pages that bear on it, under a budget the caller chose. The text is the
 * answer the model reads; the structured sources are in `data`.
 */
export const contextCompileTool: AnyToolDefinition = defineTool({
  name: 'exo_context_compile',
  description:
    'Stellt zu einer Frage den Arbeitskontext zusammen: sucht in allen lesbaren Arbeitsbereichen ' +
    '(oder den genannten) die passenden Seiten, wählt daraus die relevanten Abschnitte und liefert ' +
    'sie wörtlich, mit Titel, Pfad, Stand und Blockkennung, innerhalb von maxChars Zeichen. ' +
    'Der richtige erste Schritt bei Wissensfragen ("was wissen wir über X"): ein Aufruf statt ' +
    'exo_search und mehrerer exo_page_read. Es wird nichts zusammengefasst, jede Passage steht so ' +
    'auf ihrer Seite. Eine Seite im Ganzen lädt weiter exo_page_read, einen genannten Abschnitt ' +
    'exo_page_block_read. Der Gedächtnisbereich der Agenten wird nur durchsucht, wenn er in ' +
    'workspaceIds steht. Frühere KI-Unterhaltungen sind nicht dabei: was in einem Chat ' +
    'besprochen wurde, findet exo_chat_search.',
  inputSchema: z.object({
    q: z.string().trim().min(1).max(500).describe('Die Frage oder das Thema, in eigenen Worten.'),
    workspaceIds: z
      .array(idSchema)
      .min(1)
      .max(20)
      .optional()
      .describe('Nur in diesen Arbeitsbereichen suchen. Weglassen: alle, außer dem Gedächtnis.'),
    maxChars: z
      .number()
      .int()
      .min(500)
      .max(CONTEXT_MAX_CHARS)
      .optional()
      .describe('Obergrenze für den gesamten Text. Standard 12000.'),
    maxSources: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe('Höchstzahl verschiedener Seiten. Standard 12.'),
    perSourceMaxChars: z
      .number()
      .int()
      .min(200)
      .max(CONTEXT_MAX_CHARS)
      .optional()
      .describe('Wie viel eine einzelne Seite höchstens beitragen darf. Standard ein Drittel.'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'core',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/context',
      query: {
        q: input.q,
        ...(input.workspaceIds === undefined ? {} : { workspaceIds: input.workspaceIds.join(',') }),
        ...(input.maxChars === undefined ? {} : { maxChars: input.maxChars }),
        ...(input.maxSources === undefined ? {} : { maxSources: input.maxSources }),
        ...(input.perSourceMaxChars === undefined
          ? {}
          : { perSourceMaxChars: input.perSourceMaxChars }),
      },
      responseSchema: contextCompileResponseSchema,
    });
    if (result.sources.length === 0) {
      return { text: `Kein passender Kontext zu "${result.query}".`, data: result };
    }
    const stages = result.stages.includes('semantic')
      ? ''
      : ' Nur Volltext: die Bedeutungssuche war nicht verfügbar.';
    const footer = result.truncated
      ? `\n\n(${result.selected} von ${result.candidates} Passagen aus ${result.sources.length} Seiten; weitere passten nicht ins Budget.${stages})`
      : `\n\n(${result.selected} Passagen aus ${result.sources.length} Seiten.${stages})`;
    return { text: `${result.text}${footer}`, data: result };
  },
});

const SEARCH_ANSWER_FAILURE: Record<SearchAnswerFailure, string> = {
  nothing_found: 'Keine Seite passt zu der Frage; es wurde kein Modell gefragt.',
  ai_unavailable: 'Die KI ist für diesen Arbeitsbereich ausgeschaltet oder ohne Modell.',
  provider_failed: 'Das Modell hat nicht oder leer geantwortet.',
  own_key_required:
    'Der Schlüssel der Installation darf hier nicht zahlen, und es gibt keinen eigenen. Die Person legt unter Einstellungen, KI-Anbieter eine eigene Verbindung an, oder der Besitzer trägt in den Arbeitsbereich-Einstellungen unter „KI“ einen Schlüssel ein.',
  key_unreadable: 'Der eigene KI-Schlüssel des Arbeitsbereichs ist nicht lesbar.',
  timed_out: 'Die Antwort kam nicht rechtzeitig.',
};

/**
 * The search area's short AI answer (issue #298), for an external agent that
 * wants what the person sees beside their hits. Not on the built-in AI's
 * surface: a run is itself the model, and asking a second one to summarise
 * what `exo_context_compile` hands it would pay twice for the same reading.
 */
export const searchAnswerTool: AnyToolDefinition = defineTool({
  name: 'exo_search_answer',
  description:
    'Die KI-Kurzantwort der großen Suche: ein kleines Modell beantwortet die Frage in zwei bis ' +
    'vier Sätzen aus den passenden Abschnitten der Seiten eines Arbeitsbereichs, mit Belegen ' +
    '[n] und den gelesenen Seiten (documentId). Liest nur Seitentext, keine Anhänge. Kostet ' +
    'einen KI-Aufruf auf dem Schlüssel des Arbeitsbereichs und zählt in der Nutzung. Wer selbst ' +
    'ein Modell ist, nimmt meist besser exo_context_compile und liest die Abschnitte selbst.',
  inputSchema: z.object({
    workspaceId: idSchema,
    q: z.string().trim().min(1).max(200).describe('Die Frage oder die Suchwörter.'),
  }),
  surfaces: ['mcp'],
  domain: 'core',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/workspaces/${input.workspaceId}/search/answer`,
      body: { q: input.q },
      responseSchema: searchAnswerResponseSchema,
    });
    const { answer } = result;
    if (answer.outcome === 'failed') {
      return { text: `Keine Kurzantwort: ${SEARCH_ANSWER_FAILURE[answer.reason]}`, data: result };
    }
    const sources = answer.sources
      .map((source) => `[${source.number}] ${source.title} (id: ${source.documentId})`)
      .join('\n');
    return { text: `${answer.text}\n\nGelesen:\n${sources}`, data: result };
  },
});

export const SEARCH_TOOLS: readonly AnyToolDefinition[] = [
  searchTool,
  contextCompileTool,
  searchAnswerTool,
];
