import { z } from 'zod';

import {
  type AiChatAttachmentTextState,
  type AiConversation,
  type AiConversationCompactionError,
  aiConversationCompactResponseSchema,
  type AiConversationDetailResponse,
  aiConversationDetailResponseSchema,
  aiConversationListResponseSchema,
  type AiConversationMessage,
  aiConversationSearchResponseSchema,
  aiConversationSourcesResponseSchema,
  combineForeignText,
  type ForeignText,
  idSchema,
} from '@exocortex/contracts';

import { renderMarkdownTable } from '../format.js';
import { type AnyToolDefinition, defineTool, foreignTextResult } from '../tool.js';

/**
 * Finding one's own chat history again (issue #69).
 *
 * The catalogue used to exempt the whole `/api/ai/conversations` family with
 * one reason: the caller of a tool is itself the assistant in a conversation.
 * That is true of *writing* -- starting a run from inside a run is a loop, and
 * posting a message into a transcript from inside that transcript is worse --
 * and it was never true of reading. An agent that cannot look up what was
 * decided three weeks ago asks the person to repeat it, which is exactly the
 * problem the `/chats` area exists to solve.
 *
 * Read-only, the first four of them. The exemption for the writing half
 * stands, and it now covers the pinned sources too (issue #75): what a conversation
 * carries with it is the person's decision about what leaves their workspace,
 * and a tool that could pin a page would be the run widening its own context.
 * Reading that list is the opposite, and `exo_chat_context` is it.
 *
 * The one writing tool is `exo_chat_compact` (issue #287): what `/compact`
 * does, for an agent working on somebody's behalf. MCP only, because the
 * built-in AI is always inside a run of its own conversation, and a run holds
 * the conversation against exactly this.
 */

const MAX_LISTED = 40;
const MAX_TRANSCRIPT_MESSAGES = 200;
/**
 * A conversation without a title carries `title: null` (issue #360); the
 * table names it so, and the structured result keeps the null.
 */
const UNTITLED = '(noch ohne Titel)';

const archivedDescription =
  'Welche Hälfte: open (Standard, nur offene), archived (nur archivierte), all.';

export const chatListTool: AnyToolDefinition = defineTool({
  name: 'exo_chat_list',
  description:
    'Listet die eigenen KI-Unterhaltungen über alle Arbeitsbereiche hinweg: Titel, erste Frage, ' +
    'Arbeitsbereich, Seite, Modell und Zeitpunkt. Ohne workspaceId kommen sie aus allen ' +
    'Arbeitsbereichen, in denen der Aufrufer Mitglied ist.',
  inputSchema: z.object({
    workspaceId: idSchema.optional().describe('Nur Unterhaltungen dieses Arbeitsbereichs.'),
    documentId: idSchema.optional().describe('Nur Unterhaltungen zu dieser Seite.'),
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'Nur Unterhaltungen, deren Titel dies enthält (ohne Groß- und Kleinschreibung). ' +
          'Für Inhalte des Verlaufs ist exo_chat_search da.',
      ),
    archived: z.enum(['open', 'archived', 'all']).optional().describe(archivedDescription),
    limit: z.number().int().min(1).max(100).optional().describe('Höchstzahl der Einträge'),
    cursor: z.string().min(1).max(200).optional().describe('Weiterblättern: nextCursor von zuvor.'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/ai/conversations',
      query: {
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
        ...(input.documentId === undefined ? {} : { documentId: input.documentId }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.archived === undefined ? {} : { archived: input.archived }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      },
      responseSchema: aiConversationListResponseSchema,
    });
    if (result.conversations.length === 0) {
      return { text: 'Keine Unterhaltungen gefunden.', data: result };
    }
    const table = renderMarkdownTable(
      ['id', 'Titel', 'Erste Frage', 'Seite', 'Modell', 'Zuletzt', 'Nachrichten'],
      result.conversations
        .slice(0, MAX_LISTED)
        .map((conversation) => [
          conversation.id,
          conversation.title ?? UNTITLED,
          conversation.preview,
          conversation.documentTitle ?? '—',
          conversation.modelSlug ?? '—',
          conversation.lastMessageAt,
          String(conversation.messageCount),
        ]),
    );
    const more =
      result.nextCursor === null ? '' : `\n\nWeitere Seiten: cursor=${result.nextCursor}`;
    return { text: `${table}${more}`, data: result };
  },
});

export const chatSearchTool: AnyToolDefinition = defineTool({
  name: 'exo_chat_search',
  description:
    'Durchsucht den Verlauf der eigenen KI-Unterhaltungen im Volltext und antwortet je ' +
    'Unterhaltung mit der passendsten Stelle. Damit lässt sich ein Chat von vor Wochen über ' +
    'ein Stichwort wiederfinden, statt die Frage neu zu stellen. Der richtige erste Schritt, ' +
    'wenn die Person auf ein früheres Gespräch mit dir verweist ("was hatten wir zu X ' +
    'besprochen", "worüber haben wir letzte Woche geredet", "du hattest mir mal erklärt"): ' +
    'exo_search und exo_context_compile durchsuchen nur Seiten, keine Chats. Mit der id eines ' +
    'Treffers liest exo_chat_read den ganzen Verlauf; nenne in der Antwort den Titel des Chats.',
  inputSchema: z.object({
    query: z.string().trim().min(1).max(200).describe('Suchbegriffe'),
    workspaceId: idSchema.optional().describe('Nur in diesem Arbeitsbereich suchen.'),
    archived: z
      .enum(['open', 'archived', 'all'])
      .optional()
      .describe(
        'Welche Hälfte; Standard hier: all, archivierte Chats sind oft genau die gesuchten.',
      ),
    limit: z.number().int().min(1).max(100).optional().describe('Höchstzahl der Treffer'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: '/api/ai/conversations/search',
      query: {
        q: input.query,
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
        ...(input.archived === undefined ? {} : { archived: input.archived }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      },
      responseSchema: aiConversationSearchResponseSchema,
    });
    if (result.hits.length === 0) {
      return { text: `Keine Unterhaltung enthält „${input.query}“.`, data: result };
    }
    const table = renderMarkdownTable(
      ['id', 'Titel', 'Stelle', 'Treffer', 'Zuletzt'],
      result.hits.map((hit) => [
        hit.conversation.id,
        hit.conversation.title ?? UNTITLED,
        hit.snippet.replace(/\s+/g, ' '),
        String(hit.matchCount),
        hit.conversation.lastMessageAt,
      ]),
    );
    // A snippet out of a fenced tool answer is that answer's text (issue
    // #425): the built-in AI reads it as foreign, as the run that first read
    // it did.
    const foreign = combineForeignText(
      result.hits.map((hit) =>
        hit.messageUntrustedOrigin === null
          ? null
          : { origin: hit.messageUntrustedOrigin, trusted: false },
      ),
    );
    return { text: table, data: result, ...foreignTextResult(foreign) };
  },
});

export const chatReadTool: AnyToolDefinition = defineTool({
  name: 'exo_chat_read',
  description:
    'Liest den Verlauf einer eigenen KI-Unterhaltung: alle Nachrichten in ihrer Reihenfolge, ' +
    'inklusive der Nachrichten, die eine Verdichtung aus dem Kontext genommen hat, und mit den ' +
    'Bildern und Dateien, die eine Nachricht mitgebracht hat (Bilder lesbar mit ' +
    'exo_attachment_read_image, Dokumente mit exo_attachment_read_text), dazu die Checkliste ' +
    'jedes Laufs, wie sie zuletzt stand.',
  inputSchema: z.object({
    conversationId: idSchema,
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/ai/conversations/${input.conversationId}`,
      responseSchema: aiConversationDetailResponseSchema,
    });
    const header =
      `**${result.conversation.title ?? UNTITLED}** · ${String(result.conversation.messageCount)} Nachrichten · ` +
      `zuletzt ${result.conversation.lastMessageAt} · ${contextLine(result.conversation)}` +
      compactionLine(result.conversation);
    const shown = result.messages.slice(0, MAX_TRANSCRIPT_MESSAGES);
    const body = shown
      .map((message) => {
        const retired = message.superseded ? ' (nicht mehr im Kontext)' : '';
        const tool = message.toolName === null ? '' : ` ${message.toolName}`;
        return `**${message.role}${tool}**${retired}\n${message.content}${attachmentLines(message)}`;
      })
      .join('\n\n');
    const cut =
      result.messages.length > MAX_TRANSCRIPT_MESSAGES
        ? `\n\n_${String(result.messages.length - MAX_TRANSCRIPT_MESSAGES)} weitere Nachrichten nicht gezeigt._`
        : '';
    return {
      text: `${header}\n\n${body}${cut}${checklistLines(result)}${pictureLines(result)}${lastRunLine(result.lastRun)}`,
      data: result,
      ...foreignTextResult(transcriptForeignText(shown)),
    };
  },
});

/**
 * What a transcript shows from outside this deployment (issue #425): the
 * tool answers and summaries a run read as foreign, retired ones included,
 * and the descriptions of the pictures sent with a message. A chat and its
 * files are the reader's own (ADR-095), so a picture whose screening came
 * back clean is the reader's own screened upload (ADR-096): fenced, but not
 * closing writing; so is one the reader marked as safe (`markedSafe`, issue
 * #430). Read from the API's fields, never from the text.
 */
export function transcriptForeignText(messages: readonly AiConversationMessage[]): ForeignText {
  return combineForeignText(
    messages.flatMap((message): ForeignText[] => [
      message.untrustedOrigin === null || message.untrustedOrigin === undefined
        ? null
        : { origin: message.untrustedOrigin, trusted: false },
      ...message.attachments.map((file): ForeignText =>
        file.description === null
          ? null
          : { origin: 'attachment', trusted: file.screening === 'clean' || file.markedSafe },
      ),
    ]),
  );
}

const CHECKLIST_MARK = { open: '[ ]', doing: '[>]', done: '[x]' } as const;

/** Each run's checklist as it last stood (issue #275); empty without one. */
function checklistLines(result: AiConversationDetailResponse): string {
  return result.runChecklists
    .map(
      (list) =>
        `\n\n**Checkliste von Lauf ${list.runId}**\n` +
        list.steps.map((step) => `${CHECKLIST_MARK[step.status]} ${step.text}`).join('\n'),
    )
    .join('');
}

/**
 * The pictures each run drew (issue #350), named with their id so one is an
 * `exo_attachment_read_image` or an `exo_attachment_copy` away.
 */
function pictureLines(result: AiConversationDetailResponse): string {
  return result.runPictures
    .map(
      (run) =>
        `\n\n**Bilder von Lauf ${run.runId}**` +
        run.pictures
          .map((file) => `\n- ${file.filename} (${file.mimeType}, id ${file.id})`)
          .join(''),
    )
    .join('');
}

/**
 * The files a person sent with a message (issue #223): named with their id,
 * so a picture is one `exo_attachment_read_image` and a document one
 * `exo_attachment_read_text` away, with what the built-in assistant was told:
 * a picture's description, or whether a document's text could be read.
 */
function attachmentLines(message: AiConversationMessage): string {
  return message.attachments
    .map((file) => `\n- Anhang ${file.filename} (${file.mimeType}, id ${file.id}); ${seenAs(file)}`)
    .join('');
}

const TEXT_STATE_LINE: Record<AiChatAttachmentTextState, string> = {
  none: 'Text nicht lesbar',
  pending: 'Text wird gelesen',
  ready: 'Text gelesen (exo_attachment_read_text)',
  failed: 'Text nicht lesbar',
};

function seenAs(file: AiConversationMessage['attachments'][number]): string {
  if (!file.mimeType.startsWith('image/')) return TEXT_STATE_LINE[file.textState];
  return file.description === null ? 'noch nicht beschrieben' : `Beschreibung: ${file.description}`;
}

/** How a requested compaction ended, for a reader of the conversation. */
const COMPACTION_ERROR_LINE: Record<AiConversationCompactionError, string> = {
  nothing_to_compact: 'es gab nichts zusammenzufassen',
  provider_failed: 'das Modell hat nicht geantwortet',
  own_key_required:
    'der Schlüssel der Installation darf hier nicht zahlen, und es gibt keinen eigenen (Einstellungen, KI-Anbieter, oder Arbeitsbereich-Einstellungen, KI)',
  key_unreadable: 'der eigene KI-Schlüssel des Arbeitsbereichs ist nicht lesbar',
  abandoned: 'abgebrochen',
};

/** Whether a requested compaction is running or how the last one failed; empty otherwise. */
function compactionLine(conversation: AiConversation): string {
  if (conversation.compactRequestedAt !== null) {
    return ` · Zusammenfassung läuft seit ${conversation.compactRequestedAt}`;
  }
  if (conversation.compactionError !== null) {
    return ` · letzte angeforderte Zusammenfassung ohne Ergebnis: ${COMPACTION_ERROR_LINE[conversation.compactionError]}`;
  }
  return '';
}

export const chatCompactTool: AnyToolDefinition = defineTool({
  name: 'exo_chat_compact',
  description:
    'Fasst den bisherigen Verlauf einer eigenen KI-Unterhaltung jetzt zusammen, wie /compact im ' +
    'Chat: alle Nachrichten im Kontext werden durch eine Zusammenfassung ersetzt, bleiben aber ' +
    'lesbar. Läuft im Hintergrund und braucht einige Sekunden; das Ergebnis zeigt exo_chat_read ' +
    '(eine Nachricht als Zusammenfassung, oder ein Fehler am Kopf). Auch wenn das Fenster noch nicht ' +
    'voll ist; die Antwort sagt dazu, ob die automatische Verdichtung schon gegriffen hätte.',
  inputSchema: z.object({
    conversationId: idSchema,
  }),
  // Not on the built-in AI's surface: a run holds its own conversation, and a
  // compaction is refused while a run is open on it (SURFACE_EXEMPT).
  surfaces: ['mcp'],
  domain: 'chats',
  mutating: true,
  target: (input) => `conversation:${input.conversationId}`,
  async execute(client, input) {
    const result = await client.request({
      method: 'POST',
      path: `/api/ai/conversations/${input.conversationId}/compact`,
      responseSchema: aiConversationCompactResponseSchema,
    });
    const fill =
      result.contextUsagePercent === null
        ? 'Füllstand unbekannt'
        : `Kontext zu ${String(result.contextUsagePercent)} % gefüllt`;
    const automatic = result.wouldCompactAutomatically
      ? 'die automatische Verdichtung hätte ohnehin gegriffen'
      : `automatisch erst ab ${String(result.thresholdPercent)} %`;
    const text =
      result.status === 'queued'
        ? `${String(result.messagesToSummarize)} Nachrichten werden zusammengefasst (${fill}, ${automatic}). ` +
          'Das Ergebnis zeigt exo_chat_read in einigen Sekunden.'
        : result.status === 'already_queued'
          ? 'Für diese Unterhaltung läuft schon eine Zusammenfassung.'
          : 'Nichts zusammenzufassen: im Kontext steht höchstens eine Nachricht.';
    return { text, data: result };
  },
});

/**
 * The context meter the browser shows, in words: how full the window is and
 * whether the number was counted by the provider or only estimated.
 */
function contextLine(conversation: AiConversation): string {
  const tokens = String(conversation.contextTokens);
  const how = conversation.contextTokensMeasured ? 'gemessen' : 'geschätzt, nur Verlauf';
  if (conversation.contextUsagePercent === null || conversation.contextWindowTokens === null) {
    return `Kontext ${tokens} Tokens (${how}), Fenster unbekannt`;
  }
  return (
    `Kontext ${String(conversation.contextUsagePercent)} % ` +
    `(${tokens} von ${String(conversation.contextWindowTokens)} Tokens, ${how})`
  );
}

/**
 * How the newest run ended, when it ended without an answer. A failed run
 * leaves nothing in the transcript itself, so a reader of the messages alone
 * would see the work stop and not learn why.
 */
function lastRunLine(run: AiConversationDetailResponse['lastRun']): string {
  if (run === null || (run.status !== 'failed' && run.status !== 'timed_out')) return '';
  const when = run.finishedAt ?? run.createdAt;
  const detail = run.errorDetail === null ? '' : `\n${run.errorDetail}`;
  return `\n\n**Letzter Lauf ${run.id}** endete ohne Antwort (${run.errorCode ?? run.status}, ${when}).${detail}`;
}

const SOURCE_KIND_LABEL: Record<string, string> = {
  PAGE: 'Seite',
  DATABASE_VIEW: 'Datenbankansicht',
  SAVED_QUERY: 'Gespeicherte Suche',
};

export const chatContextTool: AnyToolDefinition = defineTool({
  name: 'exo_chat_context',
  description:
    'Zeigt, welche Quellen an eine KI-Unterhaltung angeheftet sind: Titel, Art, ob ihr Text ' +
    'mitgeschickt oder nur ihr Name genannt wird, und wie viele Zeichen sie im nächsten Zug ' +
    'kosten. Damit sieht ein Agent denselben Kontext wie die Chip-Zeile über dem Eingabefeld.',
  inputSchema: z.object({
    conversationId: idSchema,
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'chats',
  mutating: false,
  async execute(client, input) {
    const result = await client.request({
      method: 'GET',
      path: `/api/ai/conversations/${input.conversationId}/sources`,
      responseSchema: aiConversationSourcesResponseSchema,
    });

    if (result.sources.length === 0) {
      return { text: 'An diese Unterhaltung ist keine Quelle angeheftet.', data: result };
    }

    const table = renderMarkdownTable(
      ['Titel', 'Art', 'Modus', 'Zeichen', 'Hinweis'],
      result.sources.map((source) => [
        source.subtitle === null ? source.title : `${source.title} (${source.subtitle})`,
        SOURCE_KIND_LABEL[source.kind] ?? source.kind,
        source.mode === 'EMBED' ? 'Inhalt geht mit' : 'nur genannt',
        String(source.chars),
        source.empty ? 'leer' : source.truncated ? `gekürzt von ${String(source.fullChars)}` : '',
      ]),
    );
    const budget =
      `\n\n_Budget: ${String(result.budget.usedChars)} von ${String(result.budget.maxChars)} Zeichen ` +
      `belegt, höchstens ${String(result.budget.maxSources)} Quellen je Unterhaltung._`;
    return { text: `${table}${budget}`, data: result };
  },
});

export const CHAT_TOOLS: readonly AnyToolDefinition[] = [
  chatListTool,
  chatSearchTool,
  chatReadTool,
  chatContextTool,
  chatCompactTool,
];
