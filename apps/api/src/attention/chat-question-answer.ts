import { type CallApprovalOutcome } from '@exocortex/contracts';

/**
 * How the answer to a chat's question goes back into that chat (issue #275,
 * ADR-103), and the decision on a chat's proposal with it (issue #400).
 *
 * Two messages, the way a handed-over selection travels: a muted system line
 * naming the question, so the transcript still says what was asked once the
 * card is gone, and the answer itself as the person's own message. The answer
 * is the chosen option's words and the free text, nothing around them, because
 * it stands in the chat as something the person said; the model asked the
 * question in the turn before and reads it as the reply. The system line is
 * German like every other line the conversation itself writes.
 *
 * A proposal's decision travels the same way: the system line names the
 * proposal with what became of its changes, counted, and the person's message
 * is the decision in a few words of their own language plus the notes they
 * gave while deciding.
 */

export interface ChatQuestionAnswer {
  kind: 'question';
  title: string;
  /** The words of the chosen option; null for an answer in words alone. */
  optionLabel: string | null;
  note: string | null;
}

export interface ChatProposalDecision {
  kind: 'proposal';
  title: string;
  applied: number;
  rejected: number;
  stale: number;
  /** The decision in the person's words, e.g. "Übernommen." (`chatDecisionOutcome`). */
  decision: string;
  /** The notes the person gave on the changes, each once. */
  notes: readonly string[];
}

/**
 * The decision on a refused call laid before the person (issue #427): run or
 * not, and what became of it. Its answer, when it ran, travels as its own
 * system message with its origin (`ChatAnswerPrelude.results`).
 */
export interface ChatCallDecision {
  kind: 'call';
  title: string;
  tool: string;
  /** The decision in the person's words, e.g. "Ausführen." */
  decision: string;
  /** Null when the person chose not to run it. */
  outcome: CallApprovalOutcome | null;
  code: string | null;
  /** True when the call ended after the wait (issue #441); the line says so. */
  late: boolean;
}

export type ChatCarryOn = ChatQuestionAnswer | ChatProposalDecision | ChatCallDecision;

/**
 * What became of a call, as the system line says it. German like every line
 * the chat writes; the resume message of a work item says it the same way
 * (issue #441).
 */
export function callWords(decision: ChatCallDecision): string {
  const words = outcomeWords(decision);
  return decision.late
    ? `${words}; das Ergebnis kam erst nach der Wartezeit von zwei Minuten`
    : words;
}

function outcomeWords(decision: ChatCallDecision): string {
  const code = decision.code === null ? '' : ` (Code ${decision.code})`;
  switch (decision.outcome) {
    case null:
      return 'nicht ausgeführt, die Person hat ihn abgelehnt';
    case 'executed':
      return 'ausgeführt';
    case 'failed':
      return `ausgeführt, das Werkzeug meldet einen Fehler${code}`;
    case 'refused':
      return `nicht ausgeführt, eine Prüfung hat ihn beim Ausführen abgelehnt${code}`;
    case 'not_started':
      return 'nicht ausgeführt, er kam nicht rechtzeitig an die Reihe';
    case 'lost':
      return (
        'freigegeben, hat sich aber nicht zurückgemeldet; ob er etwas bewirkt hat, ist nicht ' +
        'bekannt. Lege ihn nicht noch einmal vor, ohne die Person zu fragen'
      );
    case 'pending':
    case 'running':
      // Not posted while it runs (issue #441); said only if it ever is.
      return 'freigegeben und läuft noch. Lege ihn nicht noch einmal vor';
  }
}

/** Which message key words a decision: the counts decide, nothing else. */
export type ChatDecisionOutcome = 'applied' | 'rejected' | 'stale' | 'partial' | 'notApplied';

export function chatDecisionOutcome(counts: {
  applied: number;
  rejected: number;
  stale: number;
}): ChatDecisionOutcome {
  const { applied, rejected, stale } = counts;
  if (applied > 0) return rejected + stale === 0 ? 'applied' : 'partial';
  if (rejected > 0 && stale === 0) return 'rejected';
  if (stale > 0 && rejected === 0) return 'stale';
  return 'notApplied';
}

function countWords(decision: ChatProposalDecision): string {
  const parts = [
    decision.applied > 0 ? `${String(decision.applied)} übernommen` : null,
    decision.rejected > 0 ? `${String(decision.rejected)} abgelehnt` : null,
    decision.stale > 0
      ? `${String(decision.stale)} veraltet, weil die Seite sich inzwischen geändert hatte`
      : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

function titles(entries: readonly ChatCarryOn[]): string {
  return entries.map((entry) => `„${entry.title}“`).join(', ');
}

/** The muted line above the answer. */
export function chatAnswerPrelude(answers: readonly ChatCarryOn[]): string {
  const questions = answers.filter((answer) => answer.kind === 'question');
  const proposals = answers.filter((answer) => answer.kind === 'proposal');
  const parts: string[] = [];
  if (questions.length > 0) {
    parts.push(
      questions.length === 1
        ? `Antwort auf die Rückfrage ${titles(questions)}`
        : `Antworten auf die Rückfragen ${titles(questions)}`,
    );
  }
  if (proposals.length > 0) {
    const named = proposals.map((entry) => `„${entry.title}“${countWords(entry)}`).join(', ');
    parts.push(
      proposals.length === 1
        ? `Entscheidung über den Vorschlag ${named}`
        : `Entscheidungen über die Vorschläge ${named}`,
    );
  }
  for (const call of answers.filter((answer) => answer.kind === 'call')) {
    parts.push(`Freigabe des gesperrten Aufrufs ${call.tool}: ${callWords(call)}`);
  }
  return `↳ ${parts.join(' und ')}`;
}

function answerText(answer: ChatCarryOn): string {
  const parts =
    answer.kind === 'question'
      ? [answer.optionLabel, answer.note]
      : answer.kind === 'call'
        ? [answer.decision]
        : [answer.decision, ...answer.notes];
  return parts.filter((part): part is string => part !== null && part.length > 0).join('\n\n');
}

/** The person's message: the answer alone, or each answer under its question. */
export function chatAnswerContent(answers: readonly ChatCarryOn[]): string {
  const [only] = answers;
  if (answers.length === 1 && only !== undefined) return answerText(only);
  return answers.map((answer) => `„${answer.title}“\n${answerText(answer)}`).join('\n\n');
}
