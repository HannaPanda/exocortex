import { type AiToolDefinition } from '@exocortex/ai';
import { issueServiceToken } from '@exocortex/auth';
import {
  type AiMutationPolicy,
  type AiRunAutonomyReview,
  type AiWriteMode,
  decideMutation,
  fenceUntrustedContent,
  FOREIGN_ORIGINS_HEADER,
  isAutonomousCreateTool,
  isAutonomousWriteTool,
  parseExternalMcpFunctionName,
  type ToolSourceFacts,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { currentTraceCarrier, type Logger, withSpan } from '@exocortex/logger';
import {
  type AnyToolDefinition,
  createFetchApiClient,
  describeApiError,
  type ExocortexApiClient,
  ExocortexApiError,
  findTool,
  OPENABLE_DOMAINS,
  openedDomain,
  selectToolDomains,
  type ToolDomain,
  ToolInputValidationError,
  type ToolResult,
  toolSchemaChars,
  toolsFor,
  withCompanionDomains,
} from '@exocortex/mcp-tools';

import { type AutonomyReviewer } from './autonomy-review';
import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';
import {
  type ClosedExternalServer,
  closedExternalServers,
  externalOfferedUpFront,
  openExternalTools,
  usableExternalTools,
} from './external-offer';
import { EXTERNAL_DOMAIN, externalToolDefinition, runExternalToolCall } from './external-tool-call';
import { createToolGate, type GatePass, WEB_FETCH_TOOL } from './tool-gate';
import { describeToolImages, type ToolImageDescriber } from './tool-images';
import { appendedHint, repeatHint, ToolCallLedger, type ToolCallTally } from './tool-ledger';
import { schemaByDomain, type ToolSchemaPart } from './tool-schema-parts';
import { type AncestorChain } from './tool-scope';

/** Every tool result is capped here so a single call can never eat the run's whole context. */
const MAX_RESULT_CHARS = 30_000;

/** A service token is re-minted once it is within this margin of expiring. */
const REISSUE_MARGIN_MS = 30_000;

/**
 * The tool that opens a domain of the catalogue (issue #121).
 *
 * Named here for the same reason `WEB_FETCH_TOOL` is: what it does belongs to
 * the loop, not to the catalogue. The catalogue can describe the domains and
 * list one; only the loop can decide what the next turn is offered.
 */
const TOOLBOX_TOOL = 'exo_toolbox';

/**
 * The cut, and what it has to say about itself (issue #118).
 *
 * A bare `… (gekürzt)` is what produced the failure this envelope exists for.
 * A model that is handed a prefix and no numbers cannot tell a page that ends
 * there from a page that was cut, so it keeps asking: the run that named this
 * issue spent twenty calls looking for a section that sat three thousand
 * characters past the cut, and never learned there was a past the cut.
 *
 * So the note states how much was shown of how much, and that there is no
 * continuation *here*: this cap is the last resort under every tool, and it
 * has no cursor to offer. The tools that can be narrowed say so themselves,
 * and the ones that read pages now answer with a map long before they reach
 * this line.
 */
function truncate(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return (
    `${text.slice(0, MAX_RESULT_CHARS)}\n\n` +
    `… gekürzt: ${MAX_RESULT_CHARS} von ${text.length} Zeichen stehen hier, der Rest fehlt. ` +
    'Es gibt dafür keine Fortsetzung: derselbe Aufruf liefert wieder denselben Anfang. ' +
    'Frage enger an (einzelner Abschnitt, Filter, kleinere Grenze), statt es zu wiederholen.'
  );
}

/** What the run was offered, and what that cost it (issue #121). */
export interface ToolContext {
  /** Tools in the request, this turn. */
  offered: number;
  /** Characters the serialized tool list weighs, this turn. */
  schemaChars: number;
  /** The domains behind that number, including any `exo_toolbox` opened. */
  domains: ToolDomain[];
  /**
   * The same characters split by domain (issue #393), each measured on its
   * own; `external` is every external tool together. Largest first.
   */
  byDomain: ToolSchemaPart[];
  /**
   * What `exo_toolbox` could still open for this run: not offered, not
   * `external`, and allowed by the agent profile (issue #206).
   */
  closedDomains: ToolDomain[];
  /** The external tools the run may open, by server (issue #393, ADR-124). */
  closedExternal: ClosedExternalServer[];
}

/**
 * Executes tool calls for an AI run.
 *
 * Every call goes through the REST API with a short-lived service token minted
 * for the run's own user, so the model can do exactly what that human could do
 * and not one thing more. There is no privileged path: authorization stays in
 * `apps/api`, and the catalogue is the same one the external MCP server serves.
 *
 * It is also the run's trust boundary (issue #56, ADR-030). Every tool call of
 * the built-in loop passes through `run`, which makes this the one place that
 * can see both what the run has read and what it is about to change -- so the
 * decision lives here rather than in each of the eighty tools.
 */
export interface ToolRunner {
  /**
   * The tools this turn is offered. A getter, not a value: `exo_toolbox` can
   * open a domain mid-run, and the loop reads this again before every turn.
   */
  readonly definitions: readonly AiToolDefinition[];
  /** The same set, measured, for the run's row and its log line. */
  toolContext(): ToolContext;
  /** Tool calls this run has made, across every tool. */
  callCount(): number;
  /** Origins of the foreign text this run has read, in the order it arrived. */
  readonly untrustedOrigins: readonly UntrustedOrigin[];
  /**
   * Records foreign text that reached the context without passing through a
   * tool call. The vision preprocessor is the case that exists today: it
   * describes images out of an uploaded file before the loop starts, and a
   * description is as good a place to hide an instruction as the file is.
   */
  noteUntrustedContent(origin: UntrustedOrigin): void;
  /**
   * What this run has spent its tool calls on, per tool (issue #118,
   * ADR-059). Read when the run ends badly, so the abort names what happened
   * instead of only the limit it hit.
   */
  tallies(): ToolCallTally[];
  run(input: {
    name: string;
    argumentsJson: string;
    correlationId: string;
  }): Promise<ToolCallOutcome>;
}

export interface ToolCallOutcome {
  text: string;
  isError: boolean;
  /** `true` when the trust boundary refused the call; nothing was executed. */
  refused: boolean;
  /** `true` when the call raised a blocking human checkpoint (issue #140). */
  pausesRun?: boolean;
  /**
   * What the run inspector records about the answer (issue #145): the foreign
   * text it brought in, whether the cap cut it, whether it repeated an
   * earlier answer. Facts about the text, never the text.
   */
  untrustedOrigin?: UntrustedOrigin;
  /**
   * The answer was foreign text the API vouched for as the requester's own,
   * screened upload (ADR-096): fenced, but it did not close writing.
   */
  ownScreenedSource?: boolean;
  /** Where its foreign text came from, as facts (issue #397); the timeline keeps them. */
  source?: ToolSourceFacts;
  resultTruncated?: boolean;
  repeated?: boolean;
  /** Why it was refused or failed, as a closed code (issue #196); the timeline keeps it. */
  failureCode?: string;
  /**
   * The domain an `exo_toolbox` call opened, when it widened the offer. The
   * timeline keeps it, so the next run of the conversation can be offered it
   * from the start (issue #206).
   */
  openedDomain?: ToolDomain;
  /** The second reviewer's verdict on a granted write (issue #397); the timeline keeps it. */
  review?: AiRunAutonomyReview;
}

export interface CreateToolRunnerInput {
  apiUrl: string;
  serviceTokenSecret: string;
  serviceTokenTtlSeconds: number;
  userId: string;
  /**
   * `ai.mutatingToolsEnabled`. Off leaves the mutating tools out of the offer
   * and, because an offer is no permission (ADR-060), refuses every call to
   * one in `decideMutation` as well.
   */
  includeMutating: boolean;
  /** `ai.untrustedContentPolicy`: what this run may still change after reading foreign text. */
  mutationPolicy: AiMutationPolicy;
  /**
   * The write mode this run is held to (issue #141): decided here per call,
   * and signed into the service token so the API holds the run to it too.
   */
  writeMode: AiWriteMode;
  /**
   * The pages a person granted this run to write by itself (issue #208,
   * ADR-118), from the run's snapshot. Only meaningful in the proposing
   * mode; absent or empty is Strict. The API checks the same grant on every
   * write, so this is the loop's half, not the only one.
   */
  autonomousPageIds?: readonly string[];
  /**
   * The subtrees a person granted this run with everything under them
   * (issue #397, ADR-121): their pages' text, and new ordinary pages under
   * them up to `MAX_AUTONOMOUS_NEW_PAGES_PER_RUN`. Same rules as the pages.
   */
  autonomousSubtreeIds?: readonly string[];
  /**
   * Where a page stands in the tree, read at each call that needs it; only
   * asked when the run holds a subtree. Absent: no page is under any subtree.
   */
  ancestorChain?: AncestorChain;
  /**
   * `ai.webResearchMaxFetchesPerRun`: web pages this run may read (issue #26).
   *
   * Counted here rather than in the API because only the loop knows what a run
   * is; the API sees one request at a time and could not tell the fifth fetch
   * of one run from the first of five. Zero takes the tool out of the
   * catalogue entirely, the same move `deny` makes for the mutating ones:
   * a tool that will refuse every call is a tool worth not offering.
   */
  webFetchesPerRun: number;
  /**
   * What the run was asked to do, in the user's own words (issue #121).
   *
   * The only input the domain selection has, and deliberately so: the system
   * prompt names every ON_DEMAND rule page in the workspace, so feeding it in
   * would switch half the domains on for every run.
   */
  taskText: string;
  /**
   * Domains this run needs whatever its words say. One case today: the open
   * page is a database view, so the database tools are needed before anybody
   * mentions a database.
   */
  requiredDomains: readonly ToolDomain[];
  /**
   * The domains the run starts with, when somebody already chose them (issue
   * #206): the tool routing, which asks Jev or falls back to the keywords.
   * When absent the keywords choose here from `taskText` and
   * `requiredDomains`, which is what every caller before the routing did.
   */
  offeredDomains?: readonly ToolDomain[];
  /**
   * The domains this run may use at all (issue #143), from its agent
   * profile; null when it has none. Unlike the offer above this *is* a
   * limit: a domain outside it is never offered, `exo_toolbox` cannot open
   * it, and a call to one of its tools is refused here.
   */
  allowedDomains: readonly ToolDomain[] | null;
  /**
   * The workspace the run's profile confines it to (issue #143), signed into
   * its service token so the API answers every other workspace as foreign.
   */
  confinedWorkspaceId: string | null;
  /**
   * The page an eval attempt's run is confined to with everything under it
   * (issue #146), signed into its service token like the workspace above.
   */
  confinedPageRootId: string | null;
  /**
   * The approved tools of the run's workspace's external MCP servers (issue
   * #196, ADR-086), or null when it has none or may use none.
   */
  externalTools: ExternalToolSource | null;
  logger: Logger;
  /** Ceiling for one tool call; see `AI_TOOL_CALL_TIMEOUT_MS`. */
  toolCallTimeoutMs: number;
  /**
   * The run this loop belongs to, recorded with everything it writes
   * (ADR-022). The built-in AI is an agent like any other: what it changed in
   * one run has to be findable, and undoable, as one thing.
   */
  agentSession: { externalId: string; label: string };
  /**
   * The run itself, signed into every service token this loop mints (issue
   * #140), so a checkpoint it raises names this run without the model ever
   * handling the id.
   */
  runId: string;
  /**
   * Who looks at a picture a tool returned (issue #204); `null` when nobody
   * may, which the model is then told instead of seeing nothing.
   */
  describeImage?: ToolImageDescriber | null;
  /**
   * The second reviewer of a granted write after foreign text (issue #397):
   * built per run, null when `ai.autonomyReview` is `off`.
   */
  reviewer?: AutonomyReviewer | null;
}

/**
 * What one run tells the factory. The deployment-wide half (API URL, token
 * secret, logger) is bound once in `runtime.ts`; this is the part that differs
 * per run, and naming it keeps the three declarations of it from drifting.
 */
export type ToolRunnerFactoryInput = Pick<
  CreateToolRunnerInput,
  | 'userId'
  | 'includeMutating'
  | 'mutationPolicy'
  | 'writeMode'
  | 'autonomousPageIds'
  | 'autonomousSubtreeIds'
  | 'ancestorChain'
  | 'webFetchesPerRun'
  | 'taskText'
  | 'requiredDomains'
  | 'offeredDomains'
  | 'allowedDomains'
  | 'confinedWorkspaceId'
  | 'confinedPageRootId'
  | 'externalTools'
  | 'toolCallTimeoutMs'
  | 'agentSession'
  | 'runId'
  | 'describeImage'
  | 'reviewer'
>;

export type ToolRunnerFactory = (input: ToolRunnerFactoryInput) => ToolRunner;

/** What a run is told about, and how that set can still grow (issue #121). */
interface ToolOffer {
  tools: () => readonly AnyToolDefinition[];
  /**
   * The external tools in this turn's request (issue #196): all the run may
   * use once they are open, none before (issue #393, ADR-124).
   */
  external: () => readonly ExternalToolBinding[];
  /** The external tools the run may use but has not opened yet. */
  closedExternal: () => readonly ExternalToolBinding[];
  /** Puts the external tools into the next request; `false` when there was nothing to open. */
  openExternal: () => boolean;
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
function createToolOffer(input: CreateToolRunnerInput): ToolOffer {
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
    input.allowedDomains === null || input.allowedDomains.includes(domain);
  const domains = new Set<ToolDomain>(
    withCompanionDomains(
      input.offeredDomains ??
        selectToolDomains({ text: input.taskText, required: input.requiredDomains }),
    ).filter(allowed),
  );
  // Approved by a person for this workspace (issue #196); in the request from
  // the start when they are small, named or carried, otherwise once the run
  // opens them (issue #393, ADR-124).
  const usable = usableExternalTools(input);
  let externalOpen = externalOfferedUpFront({
    bindings: usable,
    taskText: input.taskText,
    carriedDomains: [...domains],
  });
  domains.delete(EXTERNAL_DOMAIN);
  if (externalOpen) domains.add(EXTERNAL_DOMAIN);

  return {
    external: () => (externalOpen ? usable : []),
    closedExternal: () => (externalOpen ? [] : usable),
    openExternal: () => {
      if (externalOpen || usable.length === 0) return false;
      externalOpen = true;
      domains.add(EXTERNAL_DOMAIN);
      return true;
    },
    tools: () =>
      toolsFor('ai', { includeMutating, domains: [...domains] }).filter(
        (tool) =>
          (tool.name !== WEB_FETCH_TOOL || input.webFetchesPerRun > 0) && offeredInMode(tool),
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

/**
 * Books the finished call, and swaps the answer for a hint when the run
 * already has that exact answer (issue #118, ADR-059).
 *
 * After the call rather than before it: what makes a repeat pointless is that
 * the answer is the same, and only the answer can say that. A page the model
 * re-read because somebody changed it comes back changed and passes through
 * untouched; the fourteenth search that finds what the first one found does
 * not.
 */
function bookCall(
  ledger: ToolCallLedger,
  logger: Logger,
  call: { name: string; argumentsJson: string; mutating: boolean },
  result: ToolCallOutcome,
): ToolCallOutcome {
  const { name, argumentsJson, mutating } = call;
  const verdict = ledger.record({
    name,
    argumentsJson,
    resultText: result.text,
    comparable: !mutating && !result.isError && !result.refused,
    write: mutating && !result.isError && !result.refused,
  });
  const appended = appendedHint(verdict, name);
  if (appended !== null) {
    logger.info(appended.log, { tool: name, call: verdict.call, ...appended.facts });
    return {
      ...result,
      text: `${result.text}\n\n${appended.hint}`,
      ...(appended.repeated ? { repeated: true } : {}),
    };
  }
  if (verdict.repeatOf === null) return result;
  logger.info('Answered a repeated tool call with a hint instead of the same text', {
    tool: name,
    call: verdict.call,
    repeatOf: verdict.repeatOf,
    savedChars: result.text.length,
  });
  return {
    text: repeatHint({ name, repeatOf: verdict.repeatOf }),
    isError: false,
    refused: false,
    repeated: true,
  };
}

/**
 * The tool a call names, or why it cannot be called at all: it does not
 * exist, or it lies outside the run's agent profile (issue #143). Decided by
 * the tool's domain, before anything about the call itself.
 */
function usableTool(
  input: CreateToolRunnerInput,
  name: string,
  correlationId: string,
): { tool: AnyToolDefinition } | { refusal: ToolCallOutcome } {
  const tool = findTool(name);
  if (tool === null) {
    return { refusal: { text: `Unbekanntes Werkzeug: ${name}`, isError: true, refused: false } };
  }
  // A tool kept off the built-in AI's surface is a person's (ADR-070,
  // ADR-093, ADR-109, ADR-134): deciding a proposal, deleting for good,
  // handing in a password, changing a messenger link. Leaving it out of the
  // offer is an efficiency (ADR-060); this is the authorization, because a
  // model can name a tool it was never offered.
  if (!tool.surfaces.includes('ai')) {
    input.logger.warn('Refused a tool that is not on the built-in AI surface', {
      tool: tool.name,
      correlationId,
    });
    return {
      refusal: {
        text:
          `Das Werkzeug ${tool.name} steht der eingebauten KI nicht zur Verfügung: Das tut eine ` +
          'Person selbst, im Browser oder mit ihrem eigenen Zugang. Sage in deiner Antwort, was ' +
          'zu tun wäre.',
        isError: true,
        refused: true,
        failureCode: 'person_only',
      },
    };
  }
  if (input.allowedDomains === null || input.allowedDomains.includes(tool.domain)) return { tool };
  input.logger.warn('Refused a tool outside the run profile', {
    tool: tool.name,
    domain: tool.domain,
    correlationId,
  });
  return {
    refusal: {
      text:
        `Das Werkzeug ${tool.name} gehört zum Bereich „${tool.domain}“, den das Agentenprofil ` +
        `dieses Laufs nicht erlaubt. Erlaubt sind: ${input.allowedDomains.join(', ')}. Arbeite ` +
        'mit diesen, oder sage in deiner Antwort, was du sonst bräuchtest.',
      isError: true,
      refused: true,
      failureCode: 'profile_domain',
    },
  };
}

/**
 * Opens the domain an `exo_toolbox` call asked for (issue #121), or says why
 * it stays shut: the run's agent profile does not allow it (issue #143). The
 * toolbox itself cannot know the profile, so without this its answer would
 * tell the model a domain is open that the next turn still lacks.
 */
function openFromToolbox(context: {
  input: CreateToolRunnerInput;
  offer: ToolOffer;
  /** The tool that was called; anything but a successful `exo_toolbox` opens nothing. */
  name: string;
  isError: boolean;
  argumentsJson: string;
  correlationId: string;
}): { refusal: ToolCallOutcome } | { opened: ToolDomain | null } {
  const { input, offer, correlationId } = context;
  if (context.name !== TOOLBOX_TOOL || context.isError) return { opened: null };
  const opened = openedDomain(context.argumentsJson);
  if (opened === null) return { opened: null };
  if (input.allowedDomains !== null && !input.allowedDomains.includes(opened)) {
    return {
      refusal: {
        text:
          `Den Bereich „${opened}“ erlaubt das Agentenprofil dieses Laufs nicht, er bleibt ` +
          `geschlossen. Erlaubt sind: ${input.allowedDomains.join(', ')}.`,
        isError: true,
        refused: true,
      },
    };
  }
  if (!offer.open(opened)) return { opened: null };
  input.logger.info('Run opened another tool domain', {
    domain: opened,
    correlationId,
    offered: offer.tools().length,
  });
  return { opened };
}

/**
 * An external MCP tool (issue #196). Only a tool the run was offered can be
 * called: a name the model made up, or one the profile or the mode kept out
 * of the offer, is an unknown tool here, never a lookup in the database.
 */
function executeExternalCall(context: {
  input: CreateToolRunnerInput;
  offer: ToolOffer;
  call: { name: string; argumentsJson: string; correlationId: string };
  untrustedOrigins: readonly UntrustedOrigin[];
  noteUntrustedContent: (origin: UntrustedOrigin) => void;
}): Promise<ToolCallOutcome> {
  const { input, call } = context;
  const binding = context.offer
    .external()
    .find((candidate) => candidate.functionName === call.name);
  if (input.externalTools === null || binding === undefined) {
    return Promise.resolve({
      text: `Unbekanntes Werkzeug: ${call.name}`,
      isError: true,
      refused: false,
    });
  }
  return runExternalToolCall({
    source: input.externalTools,
    binding,
    argumentsJson: call.argumentsJson,
    correlationId: call.correlationId,
    policy: input.mutationPolicy,
    includeMutating: input.includeMutating,
    writeMode: input.writeMode,
    allowedDomains: input.allowedDomains,
    untrustedOrigins: context.untrustedOrigins,
    noteUntrustedContent: context.noteUntrustedContent,
    timeoutMs: input.toolCallTimeoutMs,
    truncate,
    maxResultChars: MAX_RESULT_CHARS,
    logger: input.logger,
  });
}

/** The offer as the provider request carries it: the catalogue's part, then the external tools. */
function offerDefinitions(offer: ToolOffer): AiToolDefinition[] {
  return [
    ...offer.tools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.jsonSchema,
    })),
    ...offer.external().map(externalToolDefinition),
  ];
}

function offerContext(offer: ToolOffer): ToolContext {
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
function isMutating(offer: ToolOffer, name: string): boolean {
  const external = offer.external().find((binding) => binding.functionName === name);
  if (external !== undefined) return external.access === 'write';
  return findTool(name)?.mutating ?? true;
}

/**
 * Runs a catalogue tool and turns any picture in its answer into text
 * (issue #204), before anything is measured or fenced: the loop's messages are
 * text, and the description is what the run actually reads.
 */
async function runWithImagesDescribed(
  input: CreateToolRunnerInput,
  tool: AnyToolDefinition,
  client: ExocortexApiClient,
  args: unknown,
  correlationId: string,
): Promise<ToolResult> {
  return describeToolImages({
    result: await tool.run(client, args),
    describe: input.describeImage ?? null,
    label: tool.name,
    onFailure: (reason) => {
      input.logger.warn('A tool image could not be described', {
        tool: tool.name,
        correlationId,
        reason,
      });
    },
  });
}

/**
 * Where a successful answer's foreign text came from, if it carries any.
 *
 * A tool declared foreign always is; a tool that usually returns our own text
 * can still say that this one answer carries foreign text (issue #356,
 * ADR-107): a search snippet cut from an attached file is the file's text,
 * and is fenced and counted exactly like reading the file.
 */
function foreignOriginOf(tool: AnyToolDefinition, result: ToolResult): UntrustedOrigin | null {
  return tool.untrustedOutput ?? result.untrustedOrigin ?? null;
}

/**
 * A foreign answer as the model reads it: cut, then fenced, so the closing
 * marker survives the cap. The person's own upload, screened clean, is still
 * fenced -- it is still a document, not an instruction -- but reading it is
 * what the person meant to happen, so it does not close writing (ADR-096).
 * Only the API's answer can say so, never the arguments or the text.
 */
function fencedOutcome(input: {
  origin: UntrustedOrigin;
  name: string;
  result: ToolResult;
  resultTruncated: boolean;
  noteUntrustedContent: (origin: UntrustedOrigin) => void;
}): ToolCallOutcome {
  const text = fenceUntrustedContent({
    origin: input.origin,
    label: input.name,
    text: truncate(input.result.text),
  });
  const shared = {
    text,
    isError: false,
    refused: false,
    resultTruncated: input.resultTruncated,
    ...(input.result.source === undefined ? {} : { source: input.result.source }),
  };
  if (input.result.ownScreenedSource === true) return { ...shared, ownScreenedSource: true };
  input.noteUntrustedContent(input.origin);
  return { ...shared, untrustedOrigin: input.origin };
}

export function createToolRunner(input: CreateToolRunnerInput): ToolRunner {
  const offer = createToolOffer(input);

  let tokenExpiresAt = 0;
  let client: ExocortexApiClient | null = null;
  const untrustedOrigins: UntrustedOrigin[] = [];
  const gate = createToolGate(input);
  const ledger = new ToolCallLedger();

  /** Mints (or re-mints, close to expiry) the service token and its client. */
  function ensureClient(): ExocortexApiClient {
    const now = Date.now();
    if (client === null || tokenExpiresAt - now <= REISSUE_MARGIN_MS) {
      const issued = issueServiceToken({
        secret: input.serviceTokenSecret,
        userId: input.userId,
        purpose: 'ai-tools',
        ttlSeconds: input.serviceTokenTtlSeconds,
        runId: input.runId,
        ...(input.writeMode === 'direct' ? {} : { writeMode: input.writeMode }),
        ...(input.confinedWorkspaceId === null ? {} : { workspaceId: input.confinedWorkspaceId }),
        ...(input.confinedPageRootId === null ? {} : { pageRootId: input.confinedPageRootId }),
      });
      tokenExpiresAt = issued.expiresAt;
      client = createFetchApiClient({
        baseUrl: input.apiUrl,
        token: issued.token,
        timeoutMs: input.toolCallTimeoutMs,
        agentSession: input.agentSession,
        // Read per call, not per client: the client is minted once per run and
        // the span it belongs under is the tool call being made right now.
        traceparent: () => currentTraceCarrier()?.traceparent,
        // What this run has read from outside so far (issue #397): the API
        // marks a report the run writes on its work item with it, so the
        // next run that is handed the report reads it as foreign too.
        dynamicHeaders: (): Record<string, string> =>
          untrustedOrigins.length === 0
            ? {}
            : { [FOREIGN_ORIGINS_HEADER]: untrustedOrigins.join(',') },
      });
    }
    return client;
  }

  function noteUntrustedContent(origin: UntrustedOrigin): void {
    if (untrustedOrigins.includes(origin)) return;
    untrustedOrigins.push(origin);
    input.logger.info('Run has read content from outside this deployment', {
      origin,
      mutationPolicy: input.mutationPolicy,
    });
  }

  /**
   * The call itself, without the span around it.
   *
   * Split out so `run` below stays the two things it is about: what the trace
   * records, and what the loop gets back. Every return path here is a result
   * the model is meant to read, including the failures -- see the comment on
   * the `try` further down.
   */
  async function executeToolCall(
    name: string,
    argumentsJson: string,
    correlationId: string,
  ): Promise<ToolCallOutcome> {
    if (parseExternalMcpFunctionName(name) !== null) {
      return executeExternalCall({
        input,
        offer,
        call: { name, argumentsJson, correlationId },
        untrustedOrigins,
        noteUntrustedContent,
      });
    }
    if (name === TOOLBOX_TOOL && openedDomain(argumentsJson) === EXTERNAL_DOMAIN) {
      return openExternalTools(offer, input.logger, correlationId);
    }
    const found = usableTool(input, name, correlationId);
    if ('refusal' in found) return found.refusal;
    const { tool } = found;

    // Before the arguments are even parsed: whether this call may run
    // depends on the tool, on the workspace's switch for writing tools and on
    // what the run has read, never on what the model put in the payload, and
    // never on whether the tool was offered.
    // The one exception is scoped autonomy (issues #208 and #397): which page
    // the call names is read from the payload, and only ever compared with
    // the grant and the tree.
    const pass = await gate.check({
      tool,
      argumentsJson,
      untrustedOrigins,
      correlationId,
      client: ensureClient,
    });
    if ('refused' in pass) return pass;

    let args: unknown;
    try {
      args = JSON.parse(argumentsJson) as unknown;
    } catch (error) {
      return {
        text: `Die Argumente waren kein gültiges JSON: ${
          error instanceof Error ? error.message : String(error)
        }`,
        isError: true,
        refused: false,
      };
    }

    args = withinFetchBudget(pass, args);

    // A tool error is never a thrown exception out of `run` -- the loop must
    // be able to hand the failure back to the model as a `tool` message
    // instead of crashing the whole run.
    try {
      const result = await runWithImagesDescribed(input, tool, ensureClient(), args, correlationId);
      const isError = result.isError ?? false;
      gate.settle(pass, isError, result.data);
      // The catalogue can say what a domain holds; only the loop can hand its
      // tools to the next turn (issue #121).
      const toolbox = openFromToolbox({
        input,
        offer,
        name,
        isError,
        argumentsJson,
        correlationId,
      });
      if ('refusal' in toolbox) return toolbox.refusal;
      // The document is cut first and fenced afterwards, so the closing
      // marker survives a result that ran into `MAX_RESULT_CHARS`: a fence
      // the truncation ate is a fence that is not there. A failed call
      // carries an error message of ours, not the document, so it is neither
      // fenced nor counted.
      const resultTruncated = result.text.length > MAX_RESULT_CHARS;
      const origin = isError ? null : foreignOriginOf(tool, result);
      if (origin !== null) {
        return fencedOutcome({
          origin,
          name,
          result,
          resultTruncated,
          noteUntrustedContent,
        });
      }
      return {
        text: truncate(result.text),
        isError,
        refused: false,
        resultTruncated,
        ...(result.pausesRun === true && !isError ? { pausesRun: true } : {}),
        ...(toolbox.opened === null ? {} : { openedDomain: toolbox.opened }),
        ...(pass.review === undefined ? {} : { review: pass.review }),
      };
    } catch (error) {
      if (error instanceof ExocortexApiError) {
        return {
          text: describeApiError(error),
          isError: true,
          refused: false,
        };
      }
      if (error instanceof ToolInputValidationError) {
        const paths = error.issues.map((issue) => issue.path.join('.') || '(root)').join(', ');
        return {
          text: `Die Argumente waren ungültig (Felder: ${paths}).`,
          isError: true,
          refused: false,
        };
      }
      input.logger.warn('Tool call failed with an unexpected error', {
        tool: name,
        correlationId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return {
        text: `Unerwarteter Fehler beim Aufruf von ${name}.`,
        isError: true,
        refused: false,
      };
    }
  }

  return {
    get definitions(): readonly AiToolDefinition[] {
      return offerDefinitions(offer);
    },
    toolContext: () => offerContext(offer),
    callCount: () => ledger.tallies().reduce((total, tally) => total + tally.calls, 0),
    untrustedOrigins,
    noteUntrustedContent,
    tallies: () => ledger.tallies(),
    async run({ name, argumentsJson, correlationId }) {
      // Every tool call of the built-in loop passes through here, which makes
      // this the place for its span too (issue #57). The name and the outcome
      // are recorded; the arguments and the result never are, because both are
      // somebody's page content.
      return withSpan(
        `ai.tool ${name}`,
        async (span) => {
          const result = bookCall(
            ledger,
            input.logger,
            { name, argumentsJson, mutating: isMutating(offer, name) },
            await executeToolCall(name, argumentsJson, correlationId),
          );
          span.setAttributes({
            'ai.tool.refused': result.refused,
            'ai.tool.error': result.isError,
          });
          // A failed tool call is a result the loop hands back to the model,
          // never a thrown error, so the status has to be set here or a run
          // that spent four iterations failing would look untroubled.
          if (result.isError) span.setStatus('error', result.refused ? 'refused' : 'tool_error');
          return result;
        },
        { correlationId, attributes: { 'ai.tool.name': name } },
      );
    },
  };
}

/**
 * The last fetch of a run's budget renders one page (issue #407): `auto`,
 * which could ask a second browser after a bot check, becomes `standard`.
 * An explicit `stealth` stays, because that is still one render.
 */
function withinFetchBudget(pass: GatePass, args: unknown): unknown {
  if (pass.webFetchSingleAttempt !== true) return args;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return args;
  const mode = 'mode' in args ? args.mode : undefined;
  return mode === undefined || mode === 'auto' ? { ...args, mode: 'standard' } : args;
}
