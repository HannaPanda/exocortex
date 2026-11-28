'use client';

import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AiConversationMessage } from '@exocortex/contracts';
import { Badge, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

import { runInspectorShortHref } from '@/components/runs/run-links';

import { ChatMarkdown, CopyMarkdownButton } from './chat-markdown';
import { ChatMessagePictures } from './chat-message-pictures';
import { QUESTION_ATTRIBUTE } from './use-transcript-follow';

export interface ChatMessageProps {
  message: AiConversationMessage;
  /** True while this is the trailing, not-yet-persisted assistant reply. */
  streaming?: boolean;
  /**
   * A system bubble whose text is the chat's Markdown subset: the answer of a
   * listing command (`/help`, `/tools`, `/rules`, issue #300). Short system
   * hints stay plain text.
   */
  markdown?: boolean;
}

/**
 * One bubble for all four conversation roles (`user`, `assistant`, `system`,
 * `tool`). Assistant content and summaries (`isSummary`) are model text and
 * are rendered as the chat's limited Markdown subset (issue #21, see
 * `chat-markdown.tsx`); a user's own message stays plain text, and a tool
 * result stays monospace -- neither is prose the model formatted.
 */
export function ChatMessage({ message, streaming = false, markdown = false }: ChatMessageProps) {
  const t = useTranslations('ai.message');
  // An assistant turn that only calls a tool carries no text (issue #86). The
  // row is persisted because the next request has to repeat it together with
  // its `toolCalls` (`ai-run/preparation.ts`), but a bubble for it would say
  // "the model answered nothing" at the exact moment it was working. What ran
  // is visible in the tool message below it and in `ai-run-activity`.
  //
  // The bubble that is still being filled is the one exception: it starts out
  // empty and is where the cursor belongs.
  if (message.role === 'assistant' && message.content.length === 0 && !streaming) return null;

  const body = <ChatMessageBody message={message} streaming={streaming} markdown={markdown} />;

  if (!message.superseded) return body;

  return (
    <Tooltip>
      <TooltipTrigger render={<div className="opacity-60">{body}</div>} />
      <TooltipContent>{t('superseded')}</TooltipContent>
    </Tooltip>
  );
}

function ChatMessageBody({ message, streaming, markdown }: ChatMessageProps) {
  switch (message.role) {
    case 'user':
      return (
        // Where "Zum Anfang der Antwort" lands (issue #242), and the question
        // "Am Antwortanfang bleiben" brings to the top, found by its id (#282).
        <div className="flex flex-col items-end gap-1" {...{ [QUESTION_ATTRIBUTE]: message.id }}>
          <ChatMessagePictures attachments={message.attachments} />
          {/* A picture can be the whole question; then there are no words to show. */}
          {message.content.length === 0 ? null : (
            <p
              data-testid="ai-question"
              className="max-w-[85%] rounded-md bg-primary px-3 py-2 text-sm whitespace-pre-wrap break-words text-primary-foreground"
            >
              {message.content}
            </p>
          )}
        </div>
      );

    case 'assistant':
      return (
        <div className="group/message flex justify-start">
          <div className="flex min-w-0 max-w-[85%] flex-col items-start gap-1">
            <div
              data-testid="ai-answer"
              className="max-w-full min-w-0 rounded-md bg-muted px-3 py-2 text-sm break-words"
            >
              <ChatMarkdown content={message.content} streaming={streaming} />
              {streaming ? (
                <span className="ml-0.5 inline-block h-3.5 w-1 animate-pulse bg-primary align-middle" />
              ) : null}
            </div>
            {message.content.length > 0 ? (
              <div className="flex items-center gap-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100 pointer-coarse:opacity-100">
                <CopyMarkdownButton markdown={message.content} />
                {/* The run behind the answer (issue #145), once it is one. */}
                {message.runId === null || streaming ? null : <RunLink runId={message.runId} />}
              </div>
            ) : null}
          </div>
        </div>
      );

    case 'system':
      return <SystemMessage message={message} markdown={markdown === true} />;

    case 'tool':
      return <ToolMessage message={message} />;

    default:
      return null;
  }
}

function RunLink({ runId }: { runId: string }) {
  const t = useTranslations('runInspector.links');
  return (
    <Link
      href={runInspectorShortHref(runId)}
      className="text-xs text-muted-foreground hover:text-foreground hover:underline"
    >
      {t('fromChat')}
    </Link>
  );
}

function SystemMessage({
  message,
  markdown,
}: {
  message: AiConversationMessage;
  markdown: boolean;
}) {
  const t = useTranslations('ai.message');
  const [expanded, setExpanded] = React.useState(!message.isSummary);

  if (markdown && !message.isSummary) {
    return (
      <div
        data-testid="ai-command-answer"
        className="border-l-2 border-border pl-2 text-xs text-muted-foreground"
      >
        <ChatMarkdown content={message.content} />
      </div>
    );
  }

  if (!message.isSummary) {
    return (
      <p className="border-l-2 border-border pl-2 text-xs text-muted-foreground">
        {message.content}
      </p>
    );
  }

  return (
    <div className="border-l-2 border-border pl-2 text-xs text-muted-foreground">
      <div className="flex items-center gap-2">
        <Badge variant="muted">{t('summary')}</Badge>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? (
            <ChevronDownIcon className="size-3" />
          ) : (
            <ChevronRightIcon className="size-3" />
          )}
          {t('showHistory')}
        </button>
        {expanded ? <CopyMarkdownButton markdown={message.content} /> : null}
      </div>
      {expanded ? (
        <div className="mt-1">
          <ChatMarkdown content={message.content} />
        </div>
      ) : null}
    </div>
  );
}

function ToolMessage({ message }: { message: AiConversationMessage }) {
  const t = useTranslations('ai.message');
  const [expanded, setExpanded] = React.useState(false);

  return (
    <div className="font-mono text-xs">
      <button
        type="button"
        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
        onClick={() => setExpanded((current) => !current)}
      >
        {expanded ? (
          <ChevronDownIcon className="size-3" />
        ) : (
          <ChevronRightIcon className="size-3" />
        )}
        {t('showToolResult', { tool: message.toolName ?? t('toolFallback') })}
      </button>
      {expanded ? <ToolResultContent content={message.content} /> : null}
    </div>
  );
}

/**
 * What a tool answered, as the model read it: monospace, never formatted.
 * Shared with the run's folded section, where a result unfolds under the line
 * of the call that produced it (issue #273).
 */
export function ToolResultContent({ content, id }: { content: string; id?: string }) {
  return (
    <p
      id={id}
      className="mt-1 rounded-md border border-border bg-card p-2 font-mono text-xs whitespace-pre-wrap break-words"
      data-testid="ai-tool-result"
    >
      {content}
    </p>
  );
}
