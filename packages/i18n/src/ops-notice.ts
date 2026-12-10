import { type OpsNoticeMessage } from '@exocortex/contracts';

import type { Messages } from './catalog.js';

/**
 * An operational notice in the reader's language (issue #385, ADR-111).
 *
 * The worker stores the facts of what it told the admins (`ops_notice`); the
 * push, the Telegram line and the API's list for agents render them through
 * this one function, each with its own translator for the `push` namespace,
 * so a notice reads the same wherever it is read.
 */

type Leaves<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Leaves<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

type PushMessageKey = Leaves<Messages['push']>;

/** Satisfied by `serverTranslator(locale, 'push')`. */
export type OpsNoticeTranslator = (
  key: PushMessageKey,
  values?: Record<string, string | number>,
) => string;

export interface OpsNoticeFacts {
  message: OpsNoticeMessage;
  model: string | null;
  count: number;
  costMicroUsd: number | null;
}

export function opsNoticeWords(
  t: OpsNoticeTranslator,
  facts: OpsNoticeFacts,
  locale: string,
): { title: string; body: string } {
  const cost =
    facts.costMicroUsd === null
      ? ''
      : new Intl.NumberFormat(locale, {
          style: 'currency',
          currency: 'USD',
          maximumFractionDigits: 2,
        }).format(facts.costMicroUsd / 1_000_000);
  const values = {
    count: facts.count,
    model: facts.model ?? '',
    cost,
    hasCost: facts.costMicroUsd === null ? 'no' : 'yes',
  };
  const titleKey: PushMessageKey = `${facts.message}Title`;
  const bodyKey: PushMessageKey = `${facts.message}Body`;
  return { title: t(titleKey, values), body: t(bodyKey, values) };
}
