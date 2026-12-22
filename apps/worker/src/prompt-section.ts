import {
  type AiRunContextSectionKey,
  type AiRunContextSource,
  type UntrustedOrigin,
} from '@exocortex/contracts';

/** One part of the system prompt and what it was built from. */
export interface PromptSection {
  key: AiRunContextSectionKey;
  text: string;
  items: number | null;
  truncated: boolean;
  sources: AiRunContextSource[];
  /** See `SystemPromptResult.foreignOrigins`; absent for a part of our own text. */
  foreignOrigins?: UntrustedOrigin[];
}

/** A recorded source with the fields a given kind does not use left empty. */
export function contextSource(
  fields: Partial<AiRunContextSource> & Pick<AiRunContextSource, 'kind' | 'chars'>,
): AiRunContextSource {
  return {
    documentId: null,
    databaseViewId: null,
    savedQueryId: null,
    mode: null,
    fullChars: null,
    truncated: false,
    origin: 'internal',
    ...fields,
  };
}
