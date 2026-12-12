'use client';

import { useTranslations } from 'next-intl';

import { SectionRule } from '@exocortex/ui';

import { useAttention } from '@/lib/api/attention-queries';

import { AttentionCard } from './attention-card';

/**
 * What one run asked and still waits on, in the run inspector (issue #398).
 * The same cards as the inbox and the chat, so a proposal is decided here the
 * way it is decided there; nothing at all while nothing waits.
 */
export function RunAttention({ runId }: { runId: string }) {
  const t = useTranslations('attention.run');
  const open = useAttention({ status: 'open', runId });
  const items = open.data?.attentionItems ?? [];
  if (items.length === 0) return null;

  return (
    <section className="flex flex-col gap-3" data-testid="run-attention">
      <SectionRule trailing={items.length}>{t('title')}</SectionRule>
      <p className="text-sm text-muted-foreground">{t('intro')}</p>
      {items.map((item) => (
        <AttentionCard key={item.id} item={item} />
      ))}
    </section>
  );
}
