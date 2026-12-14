import {
  CHARS_PER_TOKEN_ESTIMATE,
  estimateTokens,
  IMAGE_INPUT_TOKEN_ESTIMATE,
} from '@exocortex/ai';
import {
  type AiMessage,
  type AiRunContextSection,
  type AiRunContextSectionKey,
  type AiRunEventData,
  type UntrustedOrigin,
} from '@exocortex/contracts';

import { type PromptSection } from '../../system-prompt';
import { type ToolContext } from '../../tool-runner';

import { imageInputCount, type RunPromptMessage } from './chat-images';
import { type PagePicturesForPrompt } from './page-pictures';

const CONVERSATION_SECTION: Record<AiMessage['role'], AiRunContextSectionKey> = {
  system: 'conversation_summary',
  user: 'conversation_user',
  assistant: 'conversation_assistant',
  tool: 'conversation_tool',
};

function measured(
  key: AiRunContextSectionKey,
  text: string,
  rest: Partial<Omit<AiRunContextSection, 'key' | 'chars' | 'estimatedTokens'>> = {},
): AiRunContextSection {
  return {
    key,
    chars: text.length,
    estimatedTokens: estimateTokens(text),
    items: null,
    truncated: false,
    sources: [],
    ...rest,
  };
}

/** A system message the worker adds after the prompt, measured as its own section. */
export interface RunNote {
  key: 'agent_role' | 'write_mode' | 'tool_offer' | 'reply_language';
  message: AiMessage;
}

/**
 * What the first turn's prompt was built from, as the run inspector records
 * it (issue #145): every part measured, every source named by id, no text.
 *
 * Measured from the very messages that go to the provider, so the sizes are
 * the ones the run paid for rather than a second estimate of them.
 */
export function contextEvent(input: {
  promptSections: readonly PromptSection[];
  notes: readonly RunNote[];
  /** The open page's pictures: the note is measured as text, the pixels as pictures (ADR-102). */
  pagePictures: Pick<PagePicturesForPrompt, 'note' | 'images'> | null;
  documentId: string | null;
  conversation: readonly RunPromptMessage[];
  tools: ToolContext | null;
  /** Foreign text already in the conversation before the first turn (issue #397). */
  carriedForeignOrigins?: readonly UntrustedOrigin[];
}): AiRunEventData {
  const sections: AiRunContextSection[] = input.promptSections.map((section) =>
    measured(section.key, section.text, {
      items: section.items,
      truncated: section.truncated,
      sources: section.sources,
    }),
  );
  for (const note of input.notes) sections.push(measured(note.key, note.message.content));
  if (input.pagePictures !== null) {
    const text = input.pagePictures.note.content;
    sections.push(
      measured('images', text, {
        sources: [
          {
            kind: 'attachment_images',
            documentId: input.documentId,
            databaseViewId: null,
            savedQueryId: null,
            mode: 'embedded',
            chars: text.length,
            fullChars: null,
            truncated: false,
            origin: 'attachment',
          },
        ],
      }),
    );
  }

  const byRole = new Map<AiRunContextSectionKey, { text: string; items: number }>();
  for (const message of input.conversation) {
    const key = CONVERSATION_SECTION[message.role];
    const entry = byRole.get(key) ?? { text: '', items: 0 };
    entry.text += message.content;
    entry.items += 1;
    byRole.set(key, entry);
  }
  for (const [key, entry] of byRole) {
    sections.push(measured(key, entry.text, { items: entry.items }));
  }

  // Pictures that go as pixels have no characters, only tokens, and those
  // are an estimate until the provider reports the turn (ADR-097). The
  // conversation here is the transcript without the page's pictures, which
  // are counted on their own (ADR-102).
  const pixelSections = [
    { key: 'chat_images' as const, count: imageInputCount(input.conversation) },
    { key: 'page_images' as const, count: input.pagePictures?.images.length ?? 0 },
  ];
  for (const { key, count } of pixelSections) {
    if (count === 0) continue;
    sections.push({
      key,
      chars: 0,
      estimatedTokens: count * IMAGE_INPUT_TOKEN_ESTIMATE,
      items: count,
      truncated: false,
      sources: [],
    });
  }

  if (input.tools !== null && input.tools.schemaChars > 0) {
    sections.push({
      key: 'tool_schemas',
      chars: input.tools.schemaChars,
      estimatedTokens: Math.ceil(input.tools.schemaChars / CHARS_PER_TOKEN_ESTIMATE),
      items: input.tools.offered,
      truncated: false,
      sources: [],
    });
  }

  return {
    kind: 'context',
    data: {
      sections: sections.filter((section) => section.chars > 0 || section.estimatedTokens > 0),
      ...(input.carriedForeignOrigins === undefined || input.carriedForeignOrigins.length === 0
        ? {}
        : { carriedForeignOrigins: [...input.carriedForeignOrigins] }),
    },
  };
}
