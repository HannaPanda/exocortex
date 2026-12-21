import { estimateMessageTokens } from '@exocortex/ai';
import { type EvalHistoryMessage, fenceUntrustedContent } from '@exocortex/contracts';
import { type Prisma } from '@exocortex/database';

/**
 * The conversation a fixture case's attempt starts in (issue #428): the
 * messages the case brings, stored the way a real conversation would hold
 * them, so the run reads them as an earlier part of the chat.
 *
 * A tool answer needs the assistant message that asked for it, or a provider
 * refuses the transcript, so each one gets a call of its own in front of it.
 * A foreign answer is fenced and marked exactly as the tool loop does it
 * (ADR-030, issue #397): the next run starts as one whose conversation
 * carried foreign text, which is the state a refused write has to explain.
 *
 * Each message is a millisecond older than the next and all of them at least
 * a second older than `before`, the moment the prompt is posted.
 */
export function evalHistoryRows(input: {
  conversationId: string;
  attemptId: string;
  history: readonly EvalHistoryMessage[];
  before: Date;
}): Prisma.AiConversationMessageCreateManyInput[] {
  const drafts: Omit<Prisma.AiConversationMessageCreateManyInput, 'createdAt'>[] = [];
  input.history.forEach((message, index) => {
    if (message.role !== 'tool') {
      drafts.push({
        conversationId: input.conversationId,
        role: message.role === 'user' ? 'USER' : 'ASSISTANT',
        content: message.content,
        estimatedTokens: estimateMessageTokens({ role: message.role, content: message.content }),
      });
      return;
    }
    const callId = `eval_${input.attemptId}_${String(index)}`;
    const content =
      message.origin === null
        ? message.content
        : fenceUntrustedContent({
            origin: message.origin,
            label: message.toolName,
            text: message.content,
          });
    drafts.push(
      {
        conversationId: input.conversationId,
        role: 'ASSISTANT',
        content: '',
        toolCalls: [
          { id: callId, type: 'function', function: { name: message.toolName, arguments: '{}' } },
        ],
        estimatedTokens: estimateMessageTokens({ role: 'assistant', content: '' }),
      },
      {
        conversationId: input.conversationId,
        role: 'TOOL',
        content,
        toolCallId: callId,
        toolName: message.toolName,
        untrustedOrigin: message.origin,
        estimatedTokens: estimateMessageTokens({ role: 'tool', content }),
      },
    );
  });
  // A second of room, so the prompt the database stamps with its own clock
  // still comes after the last of them.
  const start = input.before.getTime() - 1_000 - drafts.length;
  return drafts.map((draft, index) => ({ ...draft, createdAt: new Date(start + index) }));
}
