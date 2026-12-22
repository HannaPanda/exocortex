'use client';

import { CheckIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AiConversation, type AiConversationMessage } from '@exocortex/contracts';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

import { useLatest, usePaletteContribution } from '@/components/palette/contributions';
import { keywordsOf, type PaletteCommand } from '@/components/palette/palette-command';
import { useImportMarkdown } from '@/lib/api/markdown-queries';

import {
  type AnswerInsertMode,
  answerInsertMode,
  AnswerInsertProvider,
  latestAnswer,
  titleForAnswer,
  useAnswerInsertContext,
  usePageInsertTargets,
} from './page-insert';
import { ReadLatestAnswerCommand } from './read-aloud';

const INSERTED_FEEDBACK_MS = 2000;

interface CreatedPage {
  workspaceId: string;
  documentId: string;
  title: string;
}

/**
 * The one way an answer goes into a page, shared by the button under each
 * answer and the palette command for the latest one (issue #308).
 *
 * Into the open page it is an edit in the browser's own editing session; with
 * no page open it is a new page through the Markdown import, the route
 * `exo_page_create` uses, at the top of the chat's workspace.
 */
export function useInsertAnswer(): {
  mode: AnswerInsertMode | null;
  insert: (markdown: string) => Promise<{ inserted: boolean; created: CreatedPage | null }>;
} {
  const context = useAnswerInsertContext();
  const targets = usePageInsertTargets()?.targets;
  const importMarkdown = useImportMarkdown(context?.workspaceId);
  const mode =
    context === null || targets === undefined ? null : answerInsertMode(context, targets);
  const latest = useLatest({ mode, context });

  const insert = React.useCallback(
    async (markdown: string) => {
      const { mode: current, context: around } = latest.current;
      if (current === null || around === null) return { inserted: false, created: null };
      if (current.kind === 'page') {
        return { inserted: current.target.insert(markdown), created: null };
      }
      if (current.kind !== 'newPage') return { inserted: false, created: null };
      const response = await importMarkdown.mutateAsync({
        markdown,
        title: titleForAnswer(markdown, around.fallbackTitle),
        parentId: null,
      });
      return {
        inserted: true,
        created: {
          workspaceId: response.document.workspaceId,
          documentId: response.document.id,
          title: response.document.title,
        },
      };
    },
    [importMarkdown, latest],
  );

  return { mode, insert };
}

/**
 * The actions under a finished answer: what the caller passes (copy, the run
 * link) and "In Seite einfügen" (issue #308).
 *
 * The row shows on hover like before; what the insert answered (the new
 * page's link, a failure) stands below it and stays visible, since it is the
 * answer to a click and not an offer.
 *
 * The button is left out where no chat stands beside a page (the `/chats`
 * reader). On a page the reader may only read, and on one without text (a
 * database, a project), it stays and says why it does nothing: a button that
 * is there on one page and gone on the next reads as a fault.
 */
export function AnswerActions({
  markdown,
  finished,
  children,
}: {
  markdown: string;
  /** Only a finished answer is offered: half a sentence is not content yet. */
  finished: boolean;
  children: React.ReactNode;
}) {
  const t = useTranslations('ai.message');
  const { mode, insert } = useInsertAnswer();
  const [state, setState] = React.useState<
    | { kind: 'idle' }
    | { kind: 'busy' }
    | { kind: 'inserted' }
    | { kind: 'created'; page: CreatedPage }
    | { kind: 'failed' }
  >({ kind: 'idle' });

  const blocked = mode?.kind === 'readOnly' || mode?.kind === 'noText';
  const tooltip = mode === null ? '' : tooltipFor(mode, state.kind === 'inserted', t);

  const run = async (): Promise<void> => {
    if (blocked || state.kind === 'busy') return;
    setState({ kind: 'busy' });
    try {
      const result = await insert(markdown);
      if (result.created !== null) {
        setState({ kind: 'created', page: result.created });
        return;
      }
      setState(result.inserted ? { kind: 'inserted' } : { kind: 'failed' });
      if (result.inserted) {
        window.setTimeout(
          () => setState((now) => (now.kind === 'inserted' ? { kind: 'idle' } : now)),
          INSERTED_FEEDBACK_MS,
        );
      }
    } catch {
      setState({ kind: 'failed' });
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100 pointer-coarse:opacity-100">
        {children}
        {finished && mode !== null ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tooltip}
                  // Not `disabled`: a disabled button takes no pointer and no
                  // focus, so its reason could never be read.
                  aria-disabled={blocked || state.kind === 'busy' ? true : undefined}
                  className={blocked ? 'opacity-50' : undefined}
                  data-testid="chat-insert-answer"
                  data-insert-mode={mode.kind}
                  onClick={() => void run()}
                >
                  {state.kind === 'inserted' ? <CheckIcon /> : <PlusIcon />}
                </Button>
              }
            />
            <TooltipContent>{tooltip}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {state.kind === 'created' ? (
        <p className="text-xs text-muted-foreground" data-testid="chat-insert-created">
          {t.rich('insertCreated', {
            title: state.page.title,
            link: (chunks) => (
              <Link
                href={`/arbeitsbereich/${state.page.workspaceId}/seite/${state.page.documentId}`}
                className="text-foreground underline underline-offset-2"
              >
                {chunks}
              </Link>
            ),
          })}
        </p>
      ) : null}
      {state.kind === 'failed' ? (
        <p role="alert" className="text-xs text-destructive-text">
          {t('insertFailed')}
        </p>
      ) : null}
    </>
  );
}

function tooltipFor(
  mode: AnswerInsertMode,
  inserted: boolean,
  t: ReturnType<typeof useTranslations<'ai.message'>>,
): string {
  if (inserted) return t('inserted');
  switch (mode.kind) {
    case 'page':
      return t('insertIntoPage');
    case 'newPage':
      return t('insertAsNewPage');
    case 'readOnly':
      return t('insertReadOnly');
    case 'noText':
      return t('insertNoText');
  }
}

/**
 * "Letzte KI-Antwort in die Seite einfügen" in `Strg + K` (issue #308, rule
 * 16), for the newest finished answer of the chat beside the page. Without a
 * page it makes the new page and goes there, since the palette has no line
 * under an answer to show the link on.
 */
export function LatestAnswerCommand({ markdown }: { markdown: string | null }) {
  const t = useTranslations('shell.paletteCommands.page');
  const router = useRouter();
  const { mode, insert } = useInsertAnswer();
  const kind = mode?.kind ?? null;
  const handlers = useLatest({ markdown, insert, router });
  const offered = markdown !== null && (kind === 'page' || kind === 'newPage');

  const commands = React.useMemo<readonly PaletteCommand[]>(
    () =>
      !offered
        ? []
        : [
            {
              id: 'page-answer-insert',
              group: kind === 'page' ? 'page' : 'create',
              label: kind === 'page' ? t('answerToPage') : t('answerToNewPage'),
              icon: <PlusIcon className="size-4 text-muted-foreground" />,
              keywords: keywordsOf(t('answerToPageKeywords')),
              run: () => {
                const current = handlers.current;
                if (current.markdown === null) return;
                void current.insert(current.markdown).then(({ created }) => {
                  if (created === null) return;
                  current.router.push(
                    `/arbeitsbereich/${created.workspaceId}/seite/${created.documentId}`,
                  );
                });
              },
            },
          ],
    [offered, kind, handlers, t],
  );
  usePaletteContribution('ai-answer-insert', commands);
  return null;
}

/**
 * Where an answer of this chat can go (issue #308): the page beside it, or a
 * new page in the chat's own workspace when there is none. Wraps the
 * transcript, and offers the newest finished answer in the palette.
 */
export function AnswerInsertScope({
  documentId,
  workspaceId,
  conversation,
  messages,
  running,
  children,
}: {
  documentId: string | null;
  workspaceId: string;
  conversation: AiConversation | null;
  messages: readonly AiConversationMessage[];
  /** While a run writes, its answer is not finished and is not offered. */
  running: boolean;
  children: React.ReactNode;
}) {
  const t = useTranslations('ai.panel');
  const conversationTitle = conversation?.title ?? null;
  const value = React.useMemo(
    () => ({
      documentId,
      workspaceId,
      fallbackTitle: conversationTitle ?? t('answerPageTitle'),
    }),
    [documentId, workspaceId, conversationTitle, t],
  );
  return (
    <AnswerInsertProvider value={value}>
      <LatestAnswerCommand markdown={running ? null : latestAnswer(messages)} />
      <ReadLatestAnswerCommand
        runId={
          running
            ? null
            : (messages.findLast(
                ({ role, content }) => role === 'assistant' && content.trim() !== '',
              )?.runId ?? null)
        }
      />
      {children}
    </AnswerInsertProvider>
  );
}
