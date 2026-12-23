import { type AiProvider, chargedProvider, withFixedModel } from '@exocortex/ai';
import { type Settings } from '@exocortex/contracts';
import { type AiSideCharge } from '@exocortex/database';

import { type resolveRunProvider } from './connection';

type ResolvedForRun = NonNullable<Awaited<ReturnType<typeof resolveRunProvider>>>;

/**
 * Who writes a summary, and whose account it is counted on.
 *
 * The conversation's own model unless a compaction model is configured, and that
 * one is an OpenRouter slug: a subscription endpoint would bill it outside the
 * plan, or refuse it. Nobody to pay OpenRouter: the run's own model
 * summarises (#406).
 */
export function summaryProviderFor(input: {
  dependencies: { charge?: AiSideCharge };
  run: { model: string };
  settings: Settings;
  resolution: ResolvedForRun;
}): AiProvider {
  const { provider, key, openRouter, billing } = input.resolution;
  const byOwnModel = input.settings['ai.compactionModelSlug'] === null;
  const scope = (byOwnModel ? billing : key.connection)?.scope ?? 'SYSTEM';
  // A summary is no turn of the run, so its cost is counted beside it (#462).
  const onCharge = input.dependencies.charge?.('compaction', scope !== 'SYSTEM');
  const counted = (writer: AiProvider): AiProvider =>
    onCharge === undefined ? writer : chargedProvider(writer, onCharge);
  if (byOwnModel) return counted(provider);
  if (openRouter) return counted(openRouter);
  // Counted inside, so the model written down is the one that was called.
  return withFixedModel(counted(provider), input.run.model);
}
