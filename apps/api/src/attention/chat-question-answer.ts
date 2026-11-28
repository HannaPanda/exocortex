/**
 * How the answer to a chat's question goes back into that chat (issue #275,
 * ADR-103).
 *
 * Two messages, the way a handed-over selection travels: a muted system line
 * naming the question, so the transcript still says what was asked once the
 * card is gone, and the answer itself as the person's own message. The answer
 * is the chosen option's words and the free text, nothing around them, because
 * it stands in the chat as something the person said; the model asked the
 * question in the turn before and reads it as the reply. The system line is
 * German like every other line the conversation itself writes.
 */

export interface ChatQuestionAnswer {
  title: string;
  /** The words of the chosen option; null for an answer in words alone. */
  optionLabel: string | null;
  note: string | null;
}

/** The muted line above the answer. */
export function chatAnswerPrelude(answers: readonly ChatQuestionAnswer[]): string {
  const titles = answers.map((answer) => `„${answer.title}“`).join(', ');
  return answers.length === 1
    ? `↳ Antwort auf die Rückfrage ${titles}`
    : `↳ Antworten auf die Rückfragen ${titles}`;
}

function answerText(answer: ChatQuestionAnswer): string {
  return [answer.optionLabel, answer.note]
    .filter((part): part is string => part !== null && part.length > 0)
    .join('\n\n');
}

/** The person's message: the answer alone, or each answer under its question. */
export function chatAnswerContent(answers: readonly ChatQuestionAnswer[]): string {
  const [only] = answers;
  if (answers.length === 1 && only !== undefined) return answerText(only);
  return answers.map((answer) => `„${answer.title}“\n${answerText(answer)}`).join('\n\n');
}
