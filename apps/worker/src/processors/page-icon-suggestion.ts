import { type AiProvider } from '@exocortex/ai';
import {
  type AiUsage,
  DOCUMENT_ICON_NAME_PREFIX,
  DOCUMENT_ICON_NAMES,
  type InferencePurpose,
  isLucideIconName,
  isSingleEmoji,
  PAGE_ICON_SUGGESTION_MAX,
  type PageIconSuggestion,
  type PageIconSuggestionJob,
  type QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import { type JobHandler } from '@exocortex/queue';

import { type ResolvedAiKey, WorkspaceKeyUnreadableError } from '../ai-key';

import { type ImageRunRecorder } from './image-run';

/**
 * Suggests page symbols from what a page is about (issue #351).
 *
 * The model reads what the API handed over and nothing else: the title, the
 * headings as topics and the summary or opening, each already cut short
 * (`cover-context.ts`). It answers with a handful of emoji and Lucide names;
 * what is not a single emoji or a name Lucide draws is dropped, so the picker
 * never shows a symbol that renders as nothing.
 *
 * Nothing is written to the page. The call is one `ai_run` of kind
 * SUGGESTION, written once when it is over through the recorder a cover uses,
 * so the usage report counts it without a second source (ADR-090). Every
 * failure is an answer rather than a throw: the request waiting for it should
 * hear why.
 */

export interface PageIconSuggestionDependencies {
  settings: (workspaceId?: string) => Promise<Settings>;
  /** The same resolution an AI run uses, so the same key pays (ADR-090, ADR-091). */
  providerFor: (
    workspaceId: string,
    providerId: string | undefined,
    purpose: InferencePurpose,
  ) => Promise<{ provider: AiProvider; key: ResolvedAiKey; openRouter?: AiProvider }>;
  recordRun: ImageRunRecorder;
}

/** How many symbols the model is asked for; the picker shows what survives. */
export const PAGE_ICON_SUGGESTION_ASK = 8;

const ICON_PROMPT =
  'Du schlägst Symbole für eine Seite in einem persönlichen Wissensspeicher vor. ' +
  `Antworte mit genau ${PAGE_ICON_SUGGESTION_ASK} Vorschlägen, einer pro Zeile, ohne ` +
  'Nummern und ohne Erklärung. Jede Zeile ist entweder genau ein Emoji oder der Name ' +
  'eines Lucide-Symbols in kebab-case, wie auf lucide.dev (zum Beispiel book-open). ' +
  'Etwa die Hälfte Emoji, die Hälfte Lucide-Namen. Die Symbole sollen das Thema der ' +
  'Seite treffen, nicht ihre Form. Gebräuchliche Lucide-Namen sind: ' +
  `${DOCUMENT_ICON_NAMES.join(', ')}.`;

/** The user message: what the page is about, in the API's words. */
export function pageIconPromptText(
  payload: Pick<PageIconSuggestionJob, 'title' | 'topics' | 'passage'>,
): string {
  return [
    payload.title.length > 0 ? `Titel: ${payload.title}` : null,
    payload.topics.length > 0 ? `Hauptthemen: ${payload.topics.join(', ')}` : null,
    payload.passage.length > 0 ? `Worum es geht: ${payload.passage}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

/**
 * Turns what the model said into page symbols: one per line, lead-ins,
 * bullets, numbers, quotes and backticks removed, a `lucide:` prefix accepted,
 * duplicates dropped, at most `PAGE_ICON_SUGGESTION_MAX`. A line may also
 * carry several candidates separated by commas.
 */
export function parseSuggestedIcons(raw: string): string[] {
  const icons: string[] = [];
  const candidates = raw
    .split(/[\n,]/)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*•]\s*|\d+[.)]\s*)/, '')
        .replace(/[`"'„“”«»]/g, '')
        .trim(),
    )
    .filter((line) => line.length > 0);

  for (const candidate of candidates) {
    const name = candidate.toLowerCase().startsWith(DOCUMENT_ICON_NAME_PREFIX)
      ? candidate.slice(DOCUMENT_ICON_NAME_PREFIX.length).trim().toLowerCase()
      : candidate.toLowerCase();
    let icon: string | null = null;
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && isLucideIconName(name)) {
      icon = `${DOCUMENT_ICON_NAME_PREFIX}${name}`;
    } else {
      // An emoji may come with a word behind it ("🚀 Rakete"): its first word counts.
      const first = candidate.split(/\s+/)[0] ?? '';
      if (isSingleEmoji(first)) icon = first;
    }
    if (icon !== null && !icons.includes(icon)) icons.push(icon);
    if (icons.length >= PAGE_ICON_SUGGESTION_MAX) break;
  }
  return icons;
}

export function createPageIconSuggestionProcessor(
  dependencies: PageIconSuggestionDependencies,
): JobHandler<typeof QUEUE_NAMES.pageIconSuggestion> {
  return async ({ payload, logger }): Promise<PageIconSuggestion> => {
    const text = pageIconPromptText(payload);
    if (text.length === 0) return { outcome: 'failed', reason: 'nothing_to_suggest' };

    let resolved: Awaited<ReturnType<PageIconSuggestionDependencies['providerFor']>>;
    try {
      resolved = await dependencies.providerFor(payload.workspaceId, payload.provider, 'icon');
    } catch (error) {
      if (error instanceof WorkspaceKeyUnreadableError) {
        logger.warn('Icon suggestion refused: the workspace key cannot be read', {
          documentId: payload.documentId,
          reason: error.reason,
        });
        return { outcome: 'failed', reason: 'key_unreadable' };
      }
      throw error;
    }

    // A title suggestion's choice (issue #233): the model configured for
    // summaries is the small one, and a configured slug is an OpenRouter one.
    const settings = await dependencies.settings(payload.workspaceId);
    const smallModel = settings['ai.compactionModelSlug'];
    const provider =
      smallModel === null ? resolved.provider : (resolved.openRouter ?? resolved.provider);
    const model = smallModel ?? payload.model;

    const startedAt = new Date();
    let usage: AiUsage | null = null;
    const record = (
      status: 'COMPLETED' | 'FAILED' | 'TIMED_OUT',
      errorCode: string | null,
    ): Promise<void> =>
      dependencies.recordRun({
        kind: 'SUGGESTION',
        workspaceId: payload.workspaceId,
        documentId: payload.documentId,
        userId: payload.userId,
        prompt: text,
        provider: provider.id,
        model,
        usage,
        usedOwnKey: resolved.key.usedOwnKey,
        status,
        errorCode,
        diagnosis: null,
        startedAt,
        finishedAt: new Date(),
        correlationId: payload.correlationId,
      });

    let raw: string;
    try {
      const result = await provider.generate({
        messages: [
          { role: 'system', content: ICON_PROMPT },
          { role: 'user', content: text },
        ],
        model,
        // A few short lines, with room for a model that thinks first.
        maxOutputTokens: 500,
        temperature: 0.5,
        correlationId: payload.correlationId,
        timeoutMs: 20_000,
      });
      usage = result.usage;
      raw = result.text;
    } catch (error) {
      logger.warn('Icon suggestion failed at the model', {
        documentId: payload.documentId,
        reason: error instanceof Error ? error.message : String(error),
      });
      await record('FAILED', 'provider_failed');
      return { outcome: 'failed', reason: 'provider_failed' };
    }

    const icons = parseSuggestedIcons(raw);
    if (icons.length === 0) {
      logger.warn('Icon suggestion came back without a usable symbol', {
        documentId: payload.documentId,
      });
      await record('FAILED', 'no_usable_symbol');
      return { outcome: 'failed', reason: 'provider_failed' };
    }
    await record('COMPLETED', null);
    logger.info('Icons suggested for page', {
      documentId: payload.documentId,
      count: icons.length,
      usedOwnKey: resolved.key.usedOwnKey,
    });
    return { outcome: 'suggested', icons };
  };
}
