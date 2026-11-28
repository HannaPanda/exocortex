'use client';

import { CircleCheckIcon, CircleDotIcon, CircleIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { type AiChecklistStepStatus, type AiRunChecklist } from '@exocortex/contracts';
import { cn } from '@exocortex/ui';

/**
 * A run's plan, ticked off while it works (issue #275, ADR-104).
 *
 * It belongs to the answer, not to what the run did on the way: it stands
 * right under the run's folded section and above its text, always open, so
 * whoever watches sees which step is in hand without unfolding anything, and
 * reads it again after the run as the outline of what was done. The list is
 * whatever the run last wrote; the panel reloads the conversation after
 * every tool call, which is what ticks a step off live.
 */

const ICON: Record<AiChecklistStepStatus, typeof CircleIcon> = {
  open: CircleIcon,
  doing: CircleDotIcon,
  done: CircleCheckIcon,
};

const ICON_CLASS: Record<AiChecklistStepStatus, string> = {
  open: 'text-muted-foreground',
  doing: 'text-primary-text',
  done: 'text-success',
};

export function RunChecklist({ checklist }: { checklist: AiRunChecklist }) {
  const t = useTranslations('ai.checklist');
  const done = checklist.steps.filter((step) => step.status === 'done').length;
  const titleId = `run-checklist-${checklist.runId}`;

  return (
    <section
      aria-labelledby={titleId}
      className="rounded-lg border border-border bg-card px-3 py-2"
      data-testid="ai-run-checklist"
    >
      <h3 id={titleId} className="text-xs text-muted-foreground">
        {t('title')} · {t('progress', { done, total: checklist.steps.length })}
      </h3>
      <ol className="mt-1.5 flex flex-col gap-1">
        {checklist.steps.map((step, index) => {
          const Icon = ICON[step.status];
          return (
            <li
              // The list is rewritten whole on every call; its order is its identity.
              key={`${String(index)}:${step.text}`}
              className="flex items-start gap-2 text-sm"
              data-testid="ai-run-checklist-step"
              data-status={step.status}
            >
              <Icon className={cn('mt-0.5 size-4 shrink-0', ICON_CLASS[step.status])} aria-hidden />
              <span
                className={cn(
                  'min-w-0 break-words',
                  step.status === 'done' && 'text-muted-foreground',
                  step.status === 'doing' && 'font-medium',
                )}
              >
                <span className="sr-only">{t(`status.${step.status}`)}: </span>
                {step.text}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
