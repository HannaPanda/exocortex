import { type AiToolDefinition } from '@exocortex/ai';
import {
  decideMutation,
  isAutonomousCreateTool,
  isAutonomousWriteTool,
} from '@exocortex/contracts';
import {
  type AnyToolDefinition,
  findTool,
  mentionsFigures,
  modelToolParameters,
  OPENABLE_DOMAINS,
  selectToolDomains,
  type ToolDomain,
  toolSchemaChars,
  toolsFor,
  withCompanionDomains,
} from '@exocortex/mcp-tools';

import { type ExternalToolBinding } from './external-mcp-tools';
import {
  closedExternalServers,
  externalOpenedUpFront,
  usableExternalTools,
} from './external-offer';
import { EXTERNAL_DOMAIN, externalToolDefinition } from './external-tool-call';
import { offeredWithoutWebBudget } from './tool-gate';
import { type CreateToolRunnerInput, type ToolContext } from './tool-runner';
import { schemaByDomain } from './tool-schema-parts';

/*
 * The part of the catalogue one run hears about (issues #121, #196, #393),
 * split out of `tool-runner.ts`: what is offered is an efficiency, never a
 * permission, so nothing here decides whether a call may run.
 */

/** What a run is told about, and how that set can still grow (issue #121). */
export interface ToolOffer {
  tools: () => readonly AnyToolDefinition[];
  /**
   * The external tools in this turn's request (issue #196): the ones the run
   * has open, all of a small set, of a large one only what was carried or
   * opened by name (issues #393 and #429, ADR-124).
   */
  external: () => readonly ExternalToolBinding[];
  /** The external tools the run may use but has not opened yet. */
  closedExternal: () => readonly ExternalToolBinding[];
  /**
   * Puts these external tools into the next request, as far as the run may
   * use them; returns the ones that were not open before.
   */
  openExternal: (bindings: readonly ExternalToolBinding[]) => ExternalToolBinding[];
  /** `true` when this call widened the set; `false` when the domain was already open. */
  open: (domain: ToolDomain) => boolean;
  domains: () => ToolDomain[];
  /** Openable, allowed and not yet offered. */
  closed: () => ToolDomain[];
}

/**
 * The part of the catalogue one run hears about.
 *
 * Chosen once from the task, and widened only by `exo_toolbox`, which is the
 * model saying it needs something the words did not name. Its own function
 * because it is the one piece of `createToolRunner` that is about the
 * catalogue rather than about executing a call.
 *
 * Nothing here is an authorization. Every tool of the `ai` surface stays
 * executable through `findTool` (one off it is refused as `person_only`), and
 * whether a call may run is still decided by `decideMutation` and by what the
 * service token can reach.
 */
export function createToolOffer(input: CreateToolRunnerInput): ToolOffer {
  // `deny` takes the mutating tools out of the catalogue entirely rather than
  // refusing them one by one: a model that is never offered a write does not
  // spend a turn proposing one. `guarded` keeps them, because whether they are
  // allowed depends on what the run reads next. A restricted write mode
  // (issue #141) keeps only what that mode may call.
  const includeMutating = input.includeMutating && input.mutationPolicy !== 'deny';
  const pages = input.autonomousPageIds?.length ?? 0;
  const subtrees = input.autonomousSubtreeIds?.length ?? 0;
  const scoped = pages + subtrees > 0 && input.writeMode === 'propose';
  const offeredInMode = (tool: AnyToolDefinition): boolean =>
    !tool.mutating ||
    // A scoped run is offered the page writes its grant can use (issue #208),
    // and with a subtree the page creation (issue #397); which page one may
    // touch is decided per call.
    (scoped && isAutonomousWriteTool(tool.name)) ||
    (scoped && subtrees > 0 && isAutonomousCreateTool(tool.name)) ||
    decideMutation({
      mutatingToolsEnabled: input.includeMutating,
      policy: 'allow',
      mutating: true,
      untrustedOrigins: [],
      writeMode: input.writeMode,
      writeClass: tool.writeClass,
    }).allowed;
  const allowed = (domain: ToolDomain): boolean =>
    (domain !== 'code' || input.codeExecution != null) &&
    (input.allowedDomains === null || input.allowedDomains.includes(domain));
  const domains = new Set<ToolDomain>(
    withCompanionDomains([
      ...(input.offeredDomains ??
        selectToolDomains({ text: input.taskText, required: input.requiredDomains })),
      // Whoever chose the rest: the routing is not asked about it (issue #424).
      ...(mentionsFigures(input.taskText) ? (['figures'] as const) : []),
      // One tool, there from the start wherever it may be used (ADR-144).
      'code',
    ]).filter(allowed),
  );
  // Approved by a person for this workspace (issue #196); in the request from
  // the start when they are small, otherwise the ones the conversation's last
  // runs called, and the rest once the run opens them by name (issues #393
  // and #429, ADR-124).
  const usable = usableExternalTools(input);
  const openNames = externalOpenedUpFront({
    bindings: usable,
    carried: input.carriedExternalTools ?? [],
  });
  const syncExternalDomain = (): void => {
    if (openNames.size > 0) domains.add(EXTERNAL_DOMAIN);
    else domains.delete(EXTERNAL_DOMAIN);
  };
  syncExternalDomain();

  return {
    external: () => usable.filter((binding) => openNames.has(binding.functionName)),
    closedExternal: () => usable.filter((binding) => !openNames.has(binding.functionName)),
    openExternal: (bindings) => {
      const opened = bindings.filter(
        (binding) =>
          !openNames.has(binding.functionName) &&
          usable.some((candidate) => candidate.functionName === binding.functionName),
      );
      for (const binding of opened) openNames.add(binding.functionName);
      syncExternalDomain();
      return opened;
    },
    tools: () =>
      toolsFor('ai', { includeMutating, domains: [...domains] }).filter(
        (tool) =>
          (input.webFetchesPerRun > 0 || offeredWithoutWebBudget(tool.name)) && offeredInMode(tool),
      ),
    // A companion opens with its domain (issue #401): building a database
    // needs the schema read that lives with its entries.
    open: (domain) => {
      if (domains.has(domain) || !allowed(domain)) return false;
      for (const opened of withCompanionDomains([domain])) {
        if (allowed(opened)) domains.add(opened);
      }
      return true;
    },
    domains: () => [...domains],
    closed: () => OPENABLE_DOMAINS.filter((domain) => !domains.has(domain) && allowed(domain)),
  };
}

/** The offer as the provider request carries it: the catalogue's part, then the external tools. */
export function offerDefinitions(offer: ToolOffer): AiToolDefinition[] {
  return [
    ...offer.tools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: modelToolParameters(tool.jsonSchema),
    })),
    ...offer.external().map(externalToolDefinition),
  ];
}

export function offerContext(offer: ToolOffer): ToolContext {
  const tools = offer.tools();
  const external = offer.external().map(externalToolDefinition);
  return {
    offered: tools.length + external.length,
    schemaChars:
      toolSchemaChars(tools) + (external.length === 0 ? 0 : JSON.stringify(external).length),
    domains: offer.domains(),
    closedDomains: offer.closed(),
    closedExternal: closedExternalServers(offer.closedExternal()),
    byDomain: schemaByDomain(tools, external),
  };
}

/** Whether a call changes something, for the duplicate guard: an external tool by its approval. */
export function isMutating(offer: ToolOffer, name: string): boolean {
  const external = offer.external().find((binding) => binding.functionName === name);
  if (external !== undefined) return external.access === 'write';
  return findTool(name)?.mutating ?? true;
}
