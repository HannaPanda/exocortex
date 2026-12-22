'use client';

import { MessageSquareIcon, SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { Button, LoadingState } from '@exocortex/ui';

import { useChatStart } from '@/components/ai/chat-start';
import { useSearchAnswer } from '@/lib/api/saved-query-queries';
import { documentHref } from '@/lib/document-href';

/** How long the words have to stand still before an answer is paid for. */
const SETTLE_MS = 1_200;
/** Shorter words are still being typed, or too vague to answer. */
const MIN_QUESTION_LENGTH = 3;

/** The words once they have stopped changing for `SETTLE_MS`; `null` while typing. */
function useSettledText(text: string): string | null {
  const [settled, setSettled] = React.useState<{ text: string } | null>(null);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSettled({ text }), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
  return settled !== null && settled.text === text ? text : null;
}

/**
 * The short AI answer above the hits (issue #298), off until the reader
 * switches it on.
 *
 * It answers the words, not the filters: a paid call per keystroke would be
 * the wrong price, so it waits until the words have stood still, and the same
 * words are never asked twice in a tab. The answer is drawn as plain text,
 * never as Markdown, because it is made of what the pages say. "Im Chat
 * weiterfragen" hands the words to the AI panel the way the start page does.
 */
export function SearchAnswer({
  workspaceId,
  text,
  leave = (go) => go(),
}: {
  workspaceId: string;
  text: string;
  /** Lets a dialog close and give the focus back before the chat takes it. */
  leave?: (go: () => void) => void;
}) {
  const trimmed = text.trim();
  const settled = useSettledText(trimmed);
  const question = settled !== null && settled.length >= MIN_QUESTION_LENGTH ? settled : null;
  const answer = useSearchAnswer(workspaceId, question);
  const t = useTranslations('search.answer');
  const { start } = useChatStart();

  if (question === null && answer.data === undefined) return null;

  return (
    <section
      aria-label={t('label')}
      aria-live="polite"
      data-testid="search-answer"
      className="rounded-md border border-border bg-muted/40 px-4 py-3 text-sm"
    >
      <div className="mb-1.5 flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <SparklesIcon aria-hidden className="size-3.5" />
        {t('label')}
      </div>
      {answer.isPending ? (
        <LoadingState label={t('loading')} className="justify-start p-0" />
      ) : answer.isError ? (
        <p className="text-muted-foreground" data-testid="search-answer-failed">
          {t('failure.error')}
        </p>
      ) : answer.data.answer.outcome === 'failed' ? (
        <p className="text-muted-foreground" data-testid="search-answer-failed">
          {t(`failure.${answer.data.answer.reason}`)}
        </p>
      ) : (
        <>
          <p className="max-w-measure whitespace-pre-line" data-testid="search-answer-text">
            {answer.data.answer.text}
          </p>
          <ol className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {answer.data.answer.sources.map((source) => (
              <li key={source.documentId}>
                <Link
                  className="underline-offset-2 hover:text-foreground hover:underline"
                  href={documentHref(workspaceId, source.documentId, 'PAGE')}
                >
                  {`[${source.number}] ${source.title.length === 0 ? t('untitled') : source.title}`}
                </Link>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t('note')}</p>
        <Button
          variant="ghost"
          size="sm"
          data-testid="search-answer-chat"
          disabled={answer.data === undefined && question === null}
          onClick={() => {
            const asked = answer.data?.query ?? question ?? trimmed;
            leave(() => start({ workspaceId, text: asked, focus: true }));
          }}
        >
          <MessageSquareIcon aria-hidden />
          {t('continueInChat')}
        </Button>
      </div>
    </section>
  );
}
