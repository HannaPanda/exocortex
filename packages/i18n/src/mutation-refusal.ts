import { type ForeignMark, type MutationRefusalDetail } from '@exocortex/contracts';

import type { DiagnosisTranslator } from './diagnosis.js';

/**
 * A refused write in the reader's language (issue #428): which text marked
 * the run and what still helps for exactly this call, from the facts the
 * refusal carries (ADR-059). Three readers render it: the worker (German, for
 * the model that has to pass it on), the API (the requester's locale, for the
 * run inspection) and through it the browser.
 */
export function renderMutationRefusal(
  t: DiagnosisTranslator,
  detail: MutationRefusalDetail,
): string {
  const { args } = detail;
  const lines = [
    t('untrustedRefusal.headline', { tool: args.tool }),
    t('untrustedRefusal.sourcesTitle'),
    ...args.sources.map((source) => `- ${describeSource(t, source)}`),
  ];
  if (args.moreSources > 0) {
    lines.push(`- ${t('untrustedRefusal.moreSources', { count: args.moreSources })}`);
  }
  lines.push(t('untrustedRefusal.waysTitle'));
  for (const way of args.ways) lines.push(`- ${t(`untrustedRefusal.way.${way}`)}`);
  return lines.join('\n');
}

/** A stored time as the number the ICU date format takes; 0 for one that does not parse. */
function epoch(at: string): number {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? 0 : ms;
}

function describeSource(t: DiagnosisTranslator, source: ForeignMark): string {
  const origin = t(`untrustedRefusal.origin.${source.origin}`);
  const more = source.count - 1;
  switch (source.via) {
    case 'tool_call':
      return t('untrustedRefusal.source.toolCall', {
        call: source.call,
        tool: source.tool,
        origin,
        more,
      });
    case 'context':
      return t('untrustedRefusal.source.context', {
        part: t(`untrustedRefusal.part.${source.part}`),
        origin,
      });
    case 'conversation': {
      const at = epoch(source.at);
      if (source.message === 'tool_answer') {
        return t('untrustedRefusal.source.conversationToolAnswer', {
          tool: source.tool ?? '?',
          at,
          origin,
          more,
        });
      }
      if (source.message === 'summary') {
        return t('untrustedRefusal.source.conversationSummary', { at, origin });
      }
      return t('untrustedRefusal.source.conversationMessage', { at, origin, more });
    }
    case 'work_item':
      return t('untrustedRefusal.source.workItem', { at: epoch(source.at), origin });
  }
}
