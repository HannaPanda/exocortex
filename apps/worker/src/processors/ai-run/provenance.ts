import {
  type AiRunToolSource,
  type ToolSourceFacts,
  toolSourceFactsSchema,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { findTool } from '@exocortex/mcp-tools';

import { type ToolCallOutcome } from '../../tool-runner';

/**
 * Which foreign sources a run read, and which of them each change followed
 * (issue #397, ADR-121). Facts only: an address, a file and its pages, a
 * server, numbered in the order the run read them; never their text
 * (ADR-073).
 *
 * A change records every source read before it. That is an honest answer
 * and not a precise one: which sentence rests on which source only the model
 * knows, and a model's own claim would be one more thing a source could
 * write. A change with no sources before it rests on nothing foreign.
 */
export interface CallProvenance {
  source?: AiRunToolSource;
  afterSources?: number[];
}

const MAX_URL_CHARS = 2048;

export class RunProvenance {
  private readonly read: number[] = [];

  /** The sources read so far, by index. */
  get sources(): readonly number[] {
    return this.read;
  }

  observe(toolName: string, outcome: ToolCallOutcome): CallProvenance {
    if (outcome.refused || outcome.isError) return {};
    const origin = foreignOrigin(outcome);
    if (origin !== null) {
      const index = this.read.length + 1;
      this.read.push(index);
      return { source: { index, origin, ...cleanFacts(outcome.source) } };
    }
    if (this.read.length > 0 && findTool(toolName)?.mutating === true) {
      return { afterSources: [...this.read].slice(-200) };
    }
    return {};
  }
}

/** A foreign answer, or the person's own screened file, which is a source all the same. */
function foreignOrigin(outcome: ToolCallOutcome): UntrustedOrigin | null {
  if (outcome.untrustedOrigin !== undefined) return outcome.untrustedOrigin;
  return outcome.ownScreenedSource === true ? 'attachment' : null;
}

/** The facts cut to what the timeline keeps, so an odd address never costs the event. */
function cleanFacts(facts: ToolSourceFacts | undefined): ToolSourceFacts {
  if (facts === undefined) return {};
  const cut = {
    ...facts,
    ...(facts.url === undefined ? {} : { url: facts.url.slice(0, MAX_URL_CHARS) }),
    ...(facts.urls === undefined
      ? {}
      : { urls: facts.urls.slice(0, 10).map((url) => url.slice(0, MAX_URL_CHARS)) }),
    ...(facts.server === undefined ? {} : { server: facts.server.slice(0, 120) }),
  };
  const parsed = toolSourceFactsSchema.safeParse(cut);
  return parsed.success ? parsed.data : {};
}
