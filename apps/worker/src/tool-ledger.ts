import { createHash } from 'node:crypto';

import { type AiRunDiagnosis, type AiRunToolTally } from '@exocortex/contracts';

import { germanDiagnosis } from './diagnosis';

/**
 * What one tool cost this run (issue #118, ADR-059).
 *
 * Kept per tool rather than per call, because the diagnosis this feeds is
 * about a pattern: fourteen searches is a loop, fourteen different tools is a
 * complicated task. `chars` is the size half of it -- the run that named this
 * issue spent 1.36 million input tokens, and that came out of what the tools
 * returned, not out of what the model wrote.
 */
export type ToolCallTally = AiRunToolTally;

/** Where a call landed: its number in the run, and the earlier one it repeats. */
export interface LedgerVerdict {
  /** 1-based position of this call among all of the run's tool calls. */
  call: number;
  /** The earlier call that already answered exactly this, or `null`. */
  repeatOf: number | null;
  /**
   * For a write: how many times this run has made it with the same
   * arguments and got the same answer, this call included. 0 for a read.
   */
  sameWrites: number;
  /**
   * For a search that answered something new: how many searches this run has
   * made, this one included. 0 for every other call.
   */
  searches: number;
  /**
   * For a call of {@link FEATURES_TOOL}: how many times this run has asked
   * it, this call included, repeats too. 0 for every other tool.
   */
  featureLookups: number;
}

/**
 * The identical write at which the run is told it is going in circles
 * (issue #206, moved forward by #217). The second already: this loop has no
 * confirmation gate (that lives in the MCP protocol layer, and its first call
 * is a refusal, which is never booked as a write here anyway), so a second
 * write with the same arguments and the same answer is the loop starting.
 * In the run that moved this, the hint at the third rename was passed over
 * twice more.
 */
export const WRITE_REPEAT_HINT_AT = 2;

/**
 * The tools that look for something rather than read something named
 * (issue #216). A run that asks them over and over in different words is
 * looking for a thing that is not there, and ADR-059's comparison of answers
 * never sees it, because every reworded search answers differently.
 */
export const SEARCH_TOOLS: ReadonlySet<string> = new Set([
  'exo_search',
  'exo_chat_search',
  'exo_context_compile',
]);

/**
 * The search at which the run is told to answer with what it has (issue
 * #216). Whether a search found something *relevant* cannot be judged from
 * its answer: a semantic search always returns its nearest pages, so "no new
 * hit" would almost never be true. The count is the signal that can be read.
 * Four, because the runs that named this answered well after one or two
 * searches and went on to eight or more when they did not stop by the third;
 * a research run that has a reason to search on still can, the hint is
 * appended and refuses nothing.
 */
export const SEARCH_STREAK_HINT_AT = 4;

/** The feature registry's tool (issue #393): a list for people, not the tools' own contract. */
export const FEATURES_TOOL = 'exo_features';

/**
 * The call of {@link FEATURES_TOOL} from which a run is told where the answer
 * to a question about tools stands (issue #393). The two runs that named this
 * asked it eight and fourteen times in new words, single nouns mostly, while
 * the answer was in the database tools' own descriptions, which the run had
 * been offered since its second turn. Third, because one call for the
 * overview and one narrower one are a reasonable way in.
 */
export const FEATURE_LOOKUP_HINT_AT = 3;

interface AnsweredCall {
  call: number;
  hash: string;
}

interface Counter {
  calls: number;
  repeats: number;
  chars: number;
}

/**
 * Remembers what this run has already asked and already been told.
 *
 * The duplicate guard the issue asks for is described there as "same tool,
 * same arguments, no write in between, same page revision". All four of those
 * are conditions for one thing: that the answer would be the same. So that is
 * what is compared -- the answer itself, by hash -- and the four conditions
 * come out of it for free and without a way to get them wrong.
 *
 * It matters that it is this way round rather than a rule about arguments. A
 * run may legitimately call the same tool with the same arguments over and
 * over: a build it started, a render it is waiting for, an activity feed. A
 * rule about arguments would have to know which tools those are, would be
 * wrong about the next one somebody adds, and would break a run that is
 * waiting for something. Comparing answers refuses nothing that could still
 * tell the model something new: if the build moved on, the answer moved with
 * it.
 */
export class ToolCallLedger {
  private readonly answered = new Map<string, AnsweredCall>();
  private readonly writes = new Map<string, { hash: string; times: number }>();
  private readonly counters = new Map<string, Counter>();
  private callCount = 0;
  private searchCount = 0;
  private featureCount = 0;

  /**
   * Books one finished call and says whether its answer is one the run has.
   *
   * `comparable` is false for a write, for a refusal and for an error: a write
   * is allowed to be repeated (the confirmation gate is built on exactly
   * that), and two identical failures are two failures rather than a loop.
   *
   * A write is still counted (`write`), because it can loop too: on
   * 2026-10-23 a run renamed a page fifteen times to the title it already had,
   * each time with the same answer, and nothing said so (issue #206). It is
   * never swapped for a hint, only reported, so the gate keeps its second call.
   */
  record(input: {
    name: string;
    argumentsJson: string;
    resultText: string;
    comparable: boolean;
    /** A successful write: counted for `sameWrites`, never compared away. */
    write?: boolean;
  }): LedgerVerdict {
    this.callCount += 1;
    const call = this.callCount;
    const counter = this.counterFor(input.name);
    counter.calls += 1;

    const featureLookups = input.name === FEATURES_TOOL ? ++this.featureCount : 0;
    const quiet = { sameWrites: 0, searches: 0, featureLookups };

    const key = `${input.name}\u0000${argumentKey(input.argumentsJson)}`;
    const hash = createHash('sha256').update(input.resultText).digest('hex');

    if (!input.comparable) {
      if (input.write !== true) return { call, repeatOf: null, ...quiet };
      const before = this.writes.get(key);
      const times = before !== undefined && before.hash === hash ? before.times + 1 : 1;
      this.writes.set(key, { hash, times });
      if (times >= WRITE_REPEAT_HINT_AT) counter.repeats += 1;
      return { call, repeatOf: null, ...quiet, sameWrites: times };
    }

    const earlier = this.answered.get(key);
    if (earlier !== undefined && earlier.hash === hash) {
      counter.repeats += 1;
      return { call, repeatOf: earlier.call, ...quiet };
    }

    this.answered.set(key, { call, hash });
    counter.chars += input.resultText.length;
    if (!SEARCH_TOOLS.has(input.name)) return { call, repeatOf: null, ...quiet };
    this.searchCount += 1;
    return { call, repeatOf: null, ...quiet, searches: this.searchCount };
  }

  /** The most-used tools first, so the diagnosis leads with what the run spent itself on. */
  tallies(): ToolCallTally[] {
    return [...this.counters.entries()]
      .map(([name, counter]) => ({ name, ...counter }))
      .sort((left, right) => right.calls - left.calls || right.chars - left.chars);
  }

  private counterFor(name: string): Counter {
    const existing = this.counters.get(name);
    if (existing !== undefined) return existing;
    const created: Counter = { calls: 0, repeats: 0, chars: 0 };
    this.counters.set(name, created);
    return created;
  }
}

/**
 * The arguments in a form two equal calls agree on.
 *
 * Key order is the model's, not the payload's meaning: `{a,b}` and `{b,a}` are
 * the same question asked twice. Anything that is not JSON is compared as the
 * string it arrived as, because a call whose arguments do not parse never
 * reaches a tool anyway.
 */
function argumentKey(argumentsJson: string): string {
  try {
    return stableJson(JSON.parse(argumentsJson) as unknown);
  } catch {
    return argumentsJson;
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => stableJson(entry)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * What a repeated call is told instead of the answer it already has.
 *
 * Not an error: nothing failed, and calling it one would invite a retry, which
 * is the behaviour this replaces. It is a statement of fact plus the three
 * ways to ask something the run does not already know -- naming them, because
 * the failing run did not repeat itself out of laziness, it repeated itself
 * because it did not know there was another way in.
 */
export function repeatHint(input: { name: string; repeatOf: number }): string {
  return [
    `${input.name} antwortet hier Zeichen für Zeichen dasselbe wie Aufruf ${String(input.repeatOf)} ` +
      'in diesem Lauf. Die Antwort steht dort und wird deshalb nicht wiederholt.',
    'Seither hat sich nichts geändert, ein weiterer gleicher Aufruf ändert das auch nicht. ' +
      'Es gibt drei Wege zu etwas Neuem:',
    '- exo_search nennt bei einem semantischen Treffer den Abschnitt samt Blockkennung.',
    '- exo_page_read antwortet bei einer großen Seite mit einer Karte; wähle daraus einen Abschnitt.',
    '- exo_page_block_read öffnet genau einen Abschnitt über seine Blockkennung.',
  ].join('\n');
}

/**
 * What a write is told on top of its answer once it has made the same change
 * with the same answer a second time (issues #206, #217).
 *
 * Appended, never instead: whatever happened, the model has to read it. The
 * point is the second half, because the runs that named this did not loop for
 * want of trying. They wanted a page gone and reached for the closest tool in
 * hand, once without an archive tool and once with one on offer, so the hint
 * names the tools for the likely intent instead of only the toolbox.
 */
export function writeRepeatHint(input: { name: string; times: number }): string {
  return [
    `Stopp: ${input.name} ist jetzt ${String(input.times)}-mal mit denselben ` +
      'Argumenten aufgerufen worden und hat jedes Mal dasselbe geantwortet. Wiederhole diesen ' +
      'Aufruf nicht, er ändert nichts mehr.',
    'Willst du eigentlich etwas anderes erreichen, nimm das Werkzeug dafür: eine Seite ' +
      'wegräumen exo_page_archive (Papierkorb), verschieben exo_page_move. Fehlt es in deinem ' +
      'Angebot, schaltet exo_toolbox den Bereich frei.',
  ].join('\n');
}

/**
 * What a search is told on top of its answer once the run has searched
 * {@link SEARCH_STREAK_HINT_AT} times (issue #216).
 *
 * Appended, never instead, like the write hint: the answer may hold the one
 * thing the run was looking for. The run that named this had been told by
 * the list that owns the thing (`exo_workflow_list`: no workflows) and then
 * searched pages, chats, tasks and evals in ever new words until the limit
 * ended it without an answer. So the hint says what an empty list means and
 * what to answer, and leaves one way on: a concrete lead the run has found.
 */
export function searchStreakHint(input: { searches: number }): string {
  return [
    `Hinweis: Das war die ${String(input.searches)}. Suche in diesem Lauf. Hat keine davon ` +
      'gezeigt, wonach gefragt ist, gibt es es hier sehr wahrscheinlich nicht, und weitere ' +
      'Suchen mit anderen Worten ändern das nicht.',
    'Antworte jetzt: sag ehrlich, dass du es nicht gefunden hast, nenne, wo du nachgesehen ' +
      'hast, und frag höchstens einmal nach, ob etwas anderes gemeint ist. Such nur weiter, ' +
      'wenn ein Treffer dir einen konkreten neuen Anhaltspunkt gegeben hat (einen Titel, eine ' +
      'Kennung), und lies dann genau den.',
  ].join('\n');
}

/**
 * What a call of {@link FEATURES_TOOL} is told on top of its answer from the
 * {@link FEATURE_LOOKUP_HINT_AT}th call on (issue #393). Appended, never
 * instead, and nothing is refused: the list may still be what the person
 * asked about.
 */
export function featureLookupHint(input: { lookups: number }): string {
  return [
    `Hinweis: Das war die ${String(input.lookups)}. Abfrage der Funktionsliste in diesem Lauf. ` +
      'Sie beschreibt die Installation für Menschen; ob und wie ein Werkzeug etwas kann, steht ' +
      'maßgeblich in seiner Beschreibung und seinem Eingabeschema in deinen ' +
      'Werkzeugdefinitionen. Fehlt dir der Bereich, schalte ihn mit exo_toolbox frei und lies dort.',
    'Frag die Funktionsliste nicht mit weiteren Wörtern. Antworte mit dem, was die ' +
      'Werkzeugbeschreibungen sagen, und nenne, was davon unsicher bleibt.',
  ].join('\n');
}

/**
 * The hint a finished call carries on top of its answer, if any, and the log
 * line that says so: a write repeated (ADR-059, issue #217), the feature list
 * asked again (issue #393), a search streak (issue #216). One at most, in that
 * order. `repeated` marks the call as a repeat on the timeline.
 */
export function appendedHint(
  verdict: LedgerVerdict,
  name: string,
): { hint: string; log: string; facts: Record<string, number>; repeated: boolean } | null {
  if (verdict.sameWrites >= WRITE_REPEAT_HINT_AT) {
    return {
      hint: writeRepeatHint({ name, times: verdict.sameWrites }),
      log: 'Told a run that repeats the same write',
      facts: { times: verdict.sameWrites },
      repeated: true,
    };
  }
  if (verdict.featureLookups >= FEATURE_LOOKUP_HINT_AT && verdict.repeatOf === null) {
    return {
      hint: featureLookupHint({ lookups: verdict.featureLookups }),
      log: 'Told a run that keeps asking the feature list where tool answers stand',
      facts: { lookups: verdict.featureLookups },
      repeated: false,
    };
  }
  if (verdict.searches >= SEARCH_STREAK_HINT_AT) {
    return {
      hint: searchStreakHint({ searches: verdict.searches }),
      log: 'Told a run that keeps searching to answer with what it has',
      facts: { searches: verdict.searches },
      repeated: false,
    };
  }
  return null;
}

/**
 * Why the run ran out of tool calls, in the words of what it actually did.
 *
 * The message this replaces said "Reached the tool iteration limit of 8" and
 * nothing else, which is the one fact the person already had. What they could
 * not see is that fourteen of the twenty calls were the same search reworded,
 * and that is what decides whether the answer is a higher limit (it is not) or
 * a different way in. Stored as facts; the words are the `diagnostics`
 * namespace's, in each reader's language (issue #98).
 */
export function toolLoopDiagnosis(input: {
  limit: number;
  tallies: readonly ToolCallTally[];
}): AiRunDiagnosis {
  return {
    key: 'toolLoop',
    args: { limit: input.limit, tallies: input.tallies.map((tally) => ({ ...tally })) },
  };
}

/** The same diagnosis in German, as `AiRun.errorDetail` stores it. */
export function describeToolLoop(input: {
  limit: number;
  tallies: readonly ToolCallTally[];
}): string {
  return germanDiagnosis(toolLoopDiagnosis(input));
}
