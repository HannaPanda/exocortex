import { type AiConversation } from '@exocortex/contracts';

/**
 * Which conversations the panel's dropdown lists (issue #377).
 *
 * Without a search the loaded pages, plus the open conversation when it is not
 * among them: it is older than the five the list loads, or archived, and
 * either way the person is looking at it and should find it marked. Sorted
 * the way the route sorts, newest activity first, so it stands where "Mehr
 * anzeigen" would have brought it, and it is not listed twice once it has.
 *
 * With a search only the matches: the open chat is not a match just because
 * it is open, and a row that does not contain the typed words reads as a
 * wrong answer.
 */
export function switcherRows(input: {
  loaded: readonly AiConversation[];
  active: AiConversation | null;
  searching: boolean;
}): AiConversation[] {
  const seen = new Set<string>();
  const rows: AiConversation[] = [];
  for (const conversation of input.loaded) {
    if (seen.has(conversation.id)) continue;
    seen.add(conversation.id);
    rows.push(conversation);
  }
  if (input.searching || input.active === null || seen.has(input.active.id)) return rows;
  return [...rows, input.active].sort(newestFirst);
}

function newestFirst(a: AiConversation, b: AiConversation): number {
  const byTime = new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
