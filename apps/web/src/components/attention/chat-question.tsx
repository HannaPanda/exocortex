'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AttentionItem,
  CATALOGUED_ATTENTION_OPTIONS,
  type CataloguedAttentionOption,
  isApprovalAttention,
} from '@exocortex/contracts';
import { Button, Textarea } from '@exocortex/ui';

import { useResolveAttention } from '@/lib/api/attention-queries';

import { AttentionCheckpoint } from './attention-checkpoint';

/**
 * A question a run of this chat asked the person in it (issue #275,
 * ADR-103), answered with one click.
 *
 * It sits at the end of the transcript, where the run stopped, and reads as
 * part of the conversation rather than as an inbox card: the question in the
 * chat's own type size, the answers as a column of choices the width of the
 * panel, and the free answer one click further, because the offered answers
 * are what the model expects and words are for when none of them fit. The
 * chosen answer is posted into the chat as the person's next message, which
 * is where the conversation goes on; the composer below stays open too, and
 * writing there instead overtakes the question. An approval it only lets go
 * of (issue #211): the card moves to what waits, still open.
 */

/**
 * Whether an item is a chat's own question rather than one about work. An
 * approval of a proposal is decided on its own card (issue #398), even when
 * the chat waits on it.
 */
export function isChatQuestion(item: AttentionItem): boolean {
  return (
    !item.system &&
    item.workItem === null &&
    item.changeset === null &&
    item.blocking &&
    item.run?.conversationId != null
  );
}

export function ChatQuestion({
  item,
  onAnswered,
}: {
  item: AttentionItem;
  /** The run the answer started, for a panel that wants to follow it. */
  onAnswered?: (runId: string | null) => void;
}) {
  const t = useTranslations('attention.chatQuestion');
  const tItem = useTranslations('attention.item');
  const tOption = useTranslations('attention.option');
  // A click and never words, like an approval of a refused call (issue #427).
  const takesWords = item.noteMode !== 'none';
  const optionLabel = (option: AttentionItem['options'][number]): string =>
    option.label ??
    ((CATALOGUED_ATTENTION_OPTIONS as readonly string[]).includes(option.id)
      ? tOption(option.id as CataloguedAttentionOption)
      : option.id);
  const resolve = useResolveAttention();
  const wordsOnly = item.options.length === 0;
  const [writing, setWriting] = React.useState(wordsOnly);
  const [note, setNote] = React.useState('');
  const fieldId = `chat-question-${item.id}-answer`;
  const trimmed = note.trim();
  // Writing on overtakes a question but only lets go of an approval, which
  // nothing but this answer gives (issue #211).
  const approval = isApprovalAttention({
    kind: item.kind,
    action: item.action,
    bound: item.subject !== null || item.changeset !== null || item.call !== null,
    workflow: item.workflow !== null,
  });

  // Not `mutate`'s own `onSuccess`: that one is dropped once this card has
  // unmounted, and it does, because the item is settled (and the list read
  // again) before the answer has started the next run (issue #345). The
  // promise still resolves, and the panel that wants the run is still there.
  // A failure is shown from `resolve.error`, so the rejection is not needed.
  const answer = (request: { optionId?: string; note?: string }) => {
    resolve
      .mutateAsync({ attentionItemId: item.id, request })
      .then((response) => onAnswered?.(response.attentionItem.resolution?.resumedRunId ?? null))
      .catch(() => undefined);
  };

  return (
    <article
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3"
      data-testid="chat-question"
      aria-labelledby={`chat-question-${item.id}-title`}
    >
      <div className="flex flex-col gap-1">
        <h3 id={`chat-question-${item.id}-title`} className="text-sm font-medium text-pretty">
          {item.title}
        </h3>
        {item.reason === null ? null : (
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">{item.reason}</p>
        )}
        <AttentionCheckpoint item={item} />
      </div>

      {wordsOnly ? null : (
        <div role="group" aria-label={t('optionsLabel')} className="flex flex-col gap-1.5">
          {item.options.map((option) => (
            <Button
              key={option.id}
              variant="outline"
              size="sm"
              className="h-auto min-h-8 w-full justify-start py-1.5 text-left whitespace-normal"
              disabled={resolve.isPending}
              onClick={() => answer({ optionId: option.id })}
              data-testid={`chat-question-option-${option.id}`}
            >
              {optionLabel(option)}
            </Button>
          ))}
        </div>
      )}

      {!takesWords ? null : writing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed.length > 0) answer({ note: trimmed });
          }}
        >
          <label htmlFor={fieldId} className="text-xs font-medium">
            {t('freeAnswerLabel')}
          </label>
          <Textarea
            id={fieldId}
            rows={2}
            value={note}
            autoFocus={!wordsOnly}
            placeholder={t(wordsOnly ? 'wordsPlaceholder' : 'freeAnswerPlaceholder')}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (trimmed.length > 0) answer({ note: trimmed });
              }
            }}
            data-testid="chat-question-note"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={trimmed.length === 0 || resolve.isPending}
              data-testid="chat-question-send"
            >
              {t('send')}
            </Button>
            {wordsOnly ? null : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setWriting(false);
                  setNote('');
                }}
              >
                {t('cancel')}
              </Button>
            )}
          </div>
        </form>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          className="w-fit"
          onClick={() => setWriting(true)}
          data-testid="chat-question-free"
        >
          {t('freeAnswer')}
        </Button>
      )}

      <p className="text-xs text-muted-foreground">{t(approval ? 'hintApproval' : 'hint')}</p>
      {resolve.isError ? (
        <p role="alert" className="text-sm text-destructive-text">
          {resolve.error.message || tItem('failed')}
        </p>
      ) : null}
    </article>
  );
}
