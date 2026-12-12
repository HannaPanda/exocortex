'use client';

import { useTranslations } from 'next-intl';

import { useAttention } from '@/lib/api/attention-queries';

import { AttentionCard } from './attention-card';
import { ChatQuestion, isChatQuestion } from './chat-question';

/**
 * The questions a chat's runs are waiting on, under its transcript (issue
 * #140). The run that asked has ended; answering here is the same act as
 * answering in the inbox, and the answer arrives in this chat as the next
 * message, which is where the work goes on. Nothing at all while nothing
 * waits. A question the chat itself asked, about no work item, is drawn as
 * a choice to click rather than as an inbox card (issue #275).
 */
export function ConversationCheckpoints({
  conversationId,
  onAnswered,
}: {
  conversationId: string | null;
  /** Hears the run a chat question's answer started (issue #275). */
  onAnswered?: (runId: string | null) => void;
}) {
  const t = useTranslations('attention.conversation');
  const open = useAttention(
    { status: 'open', conversationId: conversationId ?? undefined },
    { enabled: conversationId !== null },
  );
  const items = conversationId === null ? [] : (open.data?.attentionItems ?? []);
  if (items.length === 0) return null;
  // A proposal handed in from a chat stops nothing (issue #398): the run is
  // done, and saying it waits would be untrue.
  const waits = items.some((item) => item.blocking);

  return (
    <section
      aria-labelledby={`conversation-checkpoints-${conversationId}`}
      className="flex flex-col gap-2"
      data-testid="conversation-checkpoints"
    >
      <h2 id={`conversation-checkpoints-${conversationId}`} className="text-sm font-medium">
        {t(waits ? 'title' : 'titleOpen')}
      </h2>
      <p className="text-xs text-muted-foreground">{t(waits ? 'intro' : 'introOpen')}</p>
      {items.map((item) =>
        isChatQuestion(item) ? (
          <ChatQuestion key={item.id} item={item} onAnswered={onAnswered} />
        ) : (
          <AttentionCard key={item.id} item={item} />
        ),
      )}
    </section>
  );
}
