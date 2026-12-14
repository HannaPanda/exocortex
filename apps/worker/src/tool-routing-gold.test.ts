import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { JEV_DECISION_MODEL } from '@exocortex/ai';
import {
  domainsFromProbabilities,
  ROUTED_DOMAINS,
  type RoutingContext,
  routingQuestions,
  routingState,
  type ToolDomain,
} from '@exocortex/mcp-tools';

/**
 * The router the worker runs is the router that was measured (ADR-089).
 *
 * `scripts/tool-routing-eval.mjs` asks Jev about every sentence of the gold
 * standard and commits the answers, keyed by the hash of the model, the
 * question and the state. So a reworded routing question, a new gold case or
 * a new model pin without a fresh measurement shows up here as a missing
 * answer, and a measurement that got worse shows up as a coverage below the
 * floor. Nothing here calls a model: it reads the committed evidence.
 */

const EVALS = join(__dirname, '../../../evals/tool-routing');

interface GoldGroup {
  id: string;
  split: 'dev' | 'holdout';
  expected: string[];
  context?: RoutingContext;
  texts: Record<string, string | string[]>;
}

interface CachedAnswer {
  probabilities: Record<string, number>;
}

const gold = JSON.parse(readFileSync(join(EVALS, 'gold.json'), 'utf8')) as {
  groups: GoldGroup[];
};
const answers = JSON.parse(readFileSync(join(EVALS, 'results/jev-answers.json'), 'utf8')) as Record<
  string,
  CachedAnswer
>;

const questions = routingQuestions();

const cases = gold.groups.flatMap((group) =>
  Object.entries(group.texts).flatMap(([language, text]) =>
    (Array.isArray(text) ? text : [text]).map((sentence) => ({
      id: `${group.id}/${language}`,
      split: group.split,
      expected: group.expected,
      context: group.context ?? {},
      sentence,
    })),
  ),
);

function answerFor(sentence: string, context: RoutingContext): CachedAnswer | undefined {
  const key = createHash('sha256')
    .update(
      JSON.stringify({
        model: JEV_DECISION_MODEL,
        state: routingState(sentence, context),
        questions,
      }),
    )
    .digest('hex');
  return answers[key];
}

/** What the worker adds whoever chooses: an open database view, a page with pictures or PDFs. */
function contextDomains(context: RoutingContext): ToolDomain[] {
  const domains: ToolDomain[] = [];
  if (context.databaseViewOpen === true) domains.push('databases');
  if ((context.pageAttachments ?? []).length > 0) domains.push('attachments');
  return domains;
}

function coverage(split: 'dev' | 'holdout'): number {
  const part = cases.filter((entry) => entry.split === split);
  const covered = part.filter((entry) => {
    const answer = answerFor(entry.sentence, entry.context);
    if (answer === undefined) return false;
    const offered = new Set<string>(
      domainsFromProbabilities(answer.probabilities, contextDomains(entry.context)),
    );
    return entry.expected.every((domain) => offered.has(domain));
  });
  return covered.length / part.length;
}

describe('the measured tool router (gold standard, ADR-089)', () => {
  it('has a committed Jev answer for every gold sentence under the current questions', () => {
    const unmeasured = cases
      .filter((entry) => answerFor(entry.sentence, entry.context) === undefined)
      .map((entry) => entry.id);
    // A reworded routing question, a new gold group or a new model pin is an
    // unmeasured router. Measure it and commit the answers:
    //   node scripts/tool-routing-eval.mjs --router jev+context --split dev
    //   node scripts/tool-routing-eval.mjs --router jev+context --split holdout
    expect(unmeasured).toEqual([]);
  });

  it('answers every routed domain in each committed measurement', () => {
    for (const entry of cases) {
      const answer = answerFor(entry.sentence, entry.context);
      if (answer === undefined) continue;
      expect(Object.keys(answer.probabilities).sort()).toEqual([...ROUTED_DOMAINS].sort());
    }
  });

  it('offers every needed domain in nearly every case at the production threshold', () => {
    // Measured on 2026-12-03: dev 100 %, holdout 98.4 %. The floors leave
    // room for one or two cases moving, not for a different router.
    //
    // Issue #401 split the database domain in three and added eight groups for
    // the tools that moved. One of them, "create a database for my recipes and
    // add lasagne", is read as page work by Jev in ten languages of eleven,
    // with the old single database question as with the new ones (0.27 to
    // 0.50), so the dev floor is lowered by that group and nothing else. On
    // the extended set the router before the split covers 96.9 % / 96.9 %
    // (no calendar question, the recipe group), the one after 97.9 % / 98.3 %
    // (measured 2026-12-14). The toolbox names "neue Datenbank anlegen" for
    // the case it misses. With the calendar, workflow-run and changeset
    // questions sharpened the same day: 98.4 % / 99.5 %.
    expect(coverage('dev')).toBeGreaterThanOrEqual(0.975);
    expect(coverage('holdout')).toBeGreaterThanOrEqual(0.97);
  });
});
