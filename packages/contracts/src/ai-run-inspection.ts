import { z } from 'zod';

import { toolDomainSchema } from './agent-profiles';
import { aiRunSchema, aiRunStatusSchema } from './ai';
import { autonomousPageSchema } from './ai-autonomy';
import { storedMutationRefusalSchema } from './ai-foreign-marks';
import { aiWriteModeSchema } from './ai-trust';
import { contentOriginSchema, untrustedOriginSchema } from './ai-trust';
import { attentionKindSchema, attentionStatusSchema } from './attention';
import { changesetStatusSchema } from './changesets';
import { aiRunCodeExecutionSchema } from './code-execution';
import { AI_CONNECTION_SCOPES, INFERENCE_ROUTING_REASONS } from './inference-connections';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * What a run did and what it was built from (issue #145, ADR-073).
 *
 * Two halves. The worker records a run's steps as `AiRunEvent` rows while it
 * happens; the API reads them back, joins in what other tables already know
 * about the run (a human checkpoint it raised, a change it proposed, the run
 * it was carried on in) and answers with one timeline.
 *
 * Every field below is an id, a count, a size, a name, a duration or an
 * outcome. Never a prompt, a message, a tool result or the text of a page:
 * the observability rule for spans (`docs/observability.md`) holds here too,
 * and it is what lets the timeline outlive the retention sweep that empties
 * a run's texts.
 */

const count = z.number().int().nonnegative();

/**
 * The parts a run's prompt is made of, in the order it is assembled.
 *
 * `conversation_*` split the transcript by who wrote it; `conversation_summary`
 * is what an earlier compaction left in place of the messages it summarised.
 * `tool_schemas` is the catalogue the first turn was offered, which travels in
 * front of every exchange without being a message at all (issue #121).
 */
export const AI_RUN_CONTEXT_SECTIONS = [
  'base_prompt',
  'formatting',
  'trust_rules',
  'always_rules',
  'on_demand_rules',
  'invoked_rules',
  'open_page',
  'pinned_sources',
  'linked_pages',
  'closing',
  'agent_role',
  'write_mode',
  'tool_offer',
  'reply_language',
  'images',
  'chat_images',
  'page_images',
  'conversation_summary',
  'conversation_user',
  'conversation_assistant',
  'conversation_tool',
  'tool_schemas',
] as const;
export const aiRunContextSectionKeySchema = z.enum(AI_RUN_CONTEXT_SECTIONS);
export type AiRunContextSectionKey = z.infer<typeof aiRunContextSectionKeySchema>;

export const AI_RUN_CONTEXT_SOURCE_KINDS = [
  'page',
  'rule',
  'database_view',
  'saved_query',
  'attachment_images',
] as const;
export const aiRunContextSourceKindSchema = z.enum(AI_RUN_CONTEXT_SOURCE_KINDS);

/**
 * How a source reached the prompt: named only (`reference`), with its text
 * (`embedded`), or for the open page, as a pointer or with its content.
 */
export const aiRunContextSourceModeSchema = z.enum(['reference', 'embedded', 'pointer', 'content']);

/** One concrete thing a section was built from, as recorded. */
export const aiRunContextSourceSchema = z.object({
  kind: aiRunContextSourceKindSchema,
  documentId: idSchema.nullable(),
  databaseViewId: idSchema.nullable(),
  savedQueryId: idSchema.nullable(),
  mode: aiRunContextSourceModeSchema.nullable(),
  /** Characters it put into the prompt. */
  chars: count,
  /** What it would have put there without the budget; null where no budget applied. */
  fullChars: count.nullable(),
  truncated: z.boolean(),
  /** Where its text came from (ADR-030). */
  origin: contentOriginSchema,
});
export type AiRunContextSource = z.infer<typeof aiRunContextSourceSchema>;

export const aiRunContextSectionSchema = z.object({
  key: aiRunContextSectionKeySchema,
  chars: count,
  /** Estimated with the same arithmetic the route planner uses, not counted by a tokenizer. */
  estimatedTokens: count,
  /** Messages, rule pages or sources it holds, where counting them says something. */
  items: count.nullable(),
  truncated: z.boolean(),
  sources: z.array(aiRunContextSourceSchema),
});
export type AiRunContextSection = z.infer<typeof aiRunContextSectionSchema>;

/** The stored payload of each event kind. */
export const aiRunContextEventDataSchema = z.object({
  sections: z.array(aiRunContextSectionSchema),
  /**
   * Foreign text this run found in its conversation before its first turn
   * (issue #397): tool answers, summaries and reports of earlier runs that
   * had read it. Absent on runs recorded before it was counted.
   */
  carriedForeignOrigins: z.array(untrustedOriginSchema).optional(),
});

export const aiRunCompactionEventDataSchema = z.object({
  /** Messages folded into the summary. */
  summarizedMessages: count,
  /** `prepare` before the first turn, `route` when no provider could take a later one. */
  trigger: z.enum(['prepare', 'route']),
});

/**
 * The tool descriptions one turn carried, split by the part of the catalogue
 * they belong to (issue #393). `external` is every approved tool of the
 * workspace's MCP servers together. Each part is measured on its own, so the
 * parts add up to the turn's `toolSchemaChars` give or take the separators.
 */
export const aiRunTurnSchemaDomainSchema = z.object({
  domain: toolDomainSchema,
  tools: count,
  chars: count,
});

/**
 * What one turn's request was made of, in characters (issue #393): the part
 * that every later turn sends again. Facts only, measured from the messages
 * that went out, never their text (ADR-073). The provider's token figures
 * beside it say what the request cost; these say where it came from.
 */
export const aiRunTurnPromptSchema = z.object({
  /** The system prompt with its notes, and a compaction's summary. */
  systemChars: count,
  /** What the person wrote and what the model answered, its tool-call arguments included. */
  conversationChars: count,
  /** Tool answers so far, as the model was handed them. */
  toolResultChars: count,
  /** The serialized tool list of this turn. */
  toolSchemaChars: count,
  toolsOffered: count,
  toolSchemaDomains: z.array(aiRunTurnSchemaDomainSchema),
});
export type AiRunTurnPrompt = z.infer<typeof aiRunTurnPromptSchema>;

export const aiRunTurnEventDataSchema = z.object({
  index: z.number().int().positive(),
  /** The model that answered, which differs from the run's for an alias. */
  model: z.string(),
  /** The upstream provider that served the turn, when the gateway said. */
  servedBy: z.string().nullable(),
  /**
   * The eXocortex provider that answered (`openrouter`, `cline`), which
   * differs from the run's when a subscription fell back (issue #187). Absent
   * on turns recorded before it was kept.
   */
  provider: z.string().nullable().optional(),
  /** Milliseconds to the first fragment of the answer; absent when not streamed or not measured. */
  firstTokenMs: count.nullable().optional(),
  /** How many providers the route plan allowed; null when the model had no endpoint snapshot. */
  eligibleProviders: count.nullable(),
  finishReason: z.string(),
  inputTokens: count.nullable(),
  outputTokens: count.nullable(),
  cachedInputTokens: count.nullable(),
  /**
   * The thinking inside `outputTokens`, as the provider reported it (issue
   * #392). Null when it did not say; absent on turns recorded before it was
   * kept, which equally means nobody knows.
   */
  reasoningTokens: count.nullable().optional(),
  /** Prompt tokens written into the provider's cache, when it said. */
  cacheWriteTokens: count.nullable().optional(),
  costMicroUsd: count.nullable(),
  toolCalls: count,
  /** Whether the model thought before answering. The thinking itself is never kept. */
  reasoned: z.boolean(),
  outputChars: count,
  failureCode: z.string().nullable(),
  /** What the request was made of (issue #393); absent on turns recorded before it was kept. */
  prompt: aiRunTurnPromptSchema.optional(),
});

export const AI_RUN_TOOL_CALL_STATUSES = [
  'succeeded',
  'failed',
  'refused',
  /** Not executed: an earlier call of the same turn paused the run on a question. */
  'skipped',
  /** Never executed: the provider did not deliver it whole. */
  'undelivered',
] as const;
export const aiRunToolCallStatusSchema = z.enum(AI_RUN_TOOL_CALL_STATUSES);

/**
 * Where foreign text came from, as facts (issue #397): an address, a file and
 * the stretch of it that was read, a server. Never the text, never a quote
 * (ADR-073). Filled in by the tool from the API's answer, not from arguments.
 */
export const toolSourceFactsSchema = z.object({
  /** The address a page was read from, after redirects. */
  url: z.string().max(2048).optional(),
  /** The addresses a search answered with, at most ten. */
  urls: z.array(z.string().max(2048)).max(10).optional(),
  attachmentId: idSchema.optional(),
  /** The pages of the file that were read, as the API answered them. */
  fromPage: z.number().int().positive().nullable().optional(),
  toPage: z.number().int().positive().nullable().optional(),
  fromChar: count.optional(),
  toChar: count.optional(),
  /** The external MCP server that answered (ADR-086). */
  server: z.string().max(120).optional(),
});
export type ToolSourceFacts = z.infer<typeof toolSourceFactsSchema>;

/** One foreign source a run read, numbered in the order it read them. */
export const aiRunToolSourceSchema = toolSourceFactsSchema.extend({
  index: z.number().int().positive(),
  origin: untrustedOriginSchema,
});
export type AiRunToolSource = z.infer<typeof aiRunToolSourceSchema>;

/**
 * What the second reviewer made of a granted write after foreign text (issue
 * #397, ADR-121). `passed` wrote; everything else became a proposal or, when
 * none could be filed, a refusal: `doubted` (the reviewer was not sure),
 * `unavailable` (no answer, an error or a timeout), `limit` (the run had used
 * its reviews), `policy` (`ai.autonomyReview` is `propose`, nobody asked).
 */
export const AUTONOMY_REVIEW_VERDICTS = [
  'passed',
  'doubted',
  'unavailable',
  'limit',
  'policy',
] as const;
export const aiRunAutonomyReviewSchema = z.object({
  verdict: z.enum(AUTONOMY_REVIEW_VERDICTS),
  /** What the review cost, as the provider reported it; null when nothing was asked or reported. */
  costMicroUsd: count.nullable(),
  /** The proposal the write became, when it became one. */
  changesetId: idSchema.optional(),
});
export type AiRunAutonomyReview = z.infer<typeof aiRunAutonomyReviewSchema>;

export const aiRunToolCallEventDataSchema = z.object({
  /** The tool round it arrived in (`AiRun.toolIterations`). */
  iteration: count,
  toolName: z.string(),
  status: aiRunToolCallStatusSchema,
  /** What it touched, as the catalogue names it (`document:<id>`), never its arguments. */
  target: z.string().nullable(),
  /**
   * The page it was about, read or written (`document:<id>`), the same id the
   * live `ai.run.tool_call` event carries as `subject`. What lets the knowledge
   * map replay a run's reads as well as its writes (issue #191). Absent on
   * rows written before it existed and for calls about no page.
   */
  subject: z.string().max(80).optional(),
  /** Characters its answer added to the context. */
  resultChars: count,
  /** The answer was cut at the loop's cap before it reached the model. */
  resultTruncated: z.boolean(),
  /** Foreign text this call brought into the run (ADR-030), null for the deployment's own. */
  untrustedOrigin: contentOriginSchema.nullable(),
  /**
   * Its answer was the requester's own upload, screened clean (ADR-096):
   * fenced, but it did not close writing. Absent on older rows and otherwise.
   */
  ownScreenedSource: z.boolean().optional(),
  /** It answered exactly what the same call answered earlier in the run (ADR-059). */
  repeated: z.boolean(),
  /** It raised a blocking human checkpoint and paused the run (ADR-068). */
  pausedRun: z.boolean(),
  /**
   * Why it was refused or failed, as a closed code of ours (issue #196): the
   * mutation decision's code, `profile_domain`, `revoked`, or an external MCP
   * client error such as `timeout`. Absent on rows written before it existed.
   */
  failureCode: z.string().max(64).nullable().optional(),
  /**
   * The domain an `exo_toolbox` call opened (issue #206). The next run of the
   * conversation is offered it from the start. Absent when nothing was opened.
   */
  openedDomain: toolDomainSchema.optional(),
  /** How the program of an `exo_code_execute` call ran (issue #209); absent for everything else. */
  execution: aiRunCodeExecutionSchema.optional(),
  /** The foreign source this call read (issue #397); absent for everything else. */
  source: aiRunToolSourceSchema.optional(),
  /**
   * The sources the run had read when this call changed something (issue
   * #397): every one before it, by `source.index`. Which of them the change
   * rests on only the model knows; these are the candidates, and a change
   * with none rests on nothing foreign. Absent when there were none.
   */
  afterSources: z.array(z.number().int().positive()).max(200).optional(),
  /** The second reviewer's verdict on this granted write (issue #397); absent when nobody reviewed it. */
  review: aiRunAutonomyReviewSchema.optional(),
  /**
   * Why the trust boundary refused it, as key and arguments (issue #428):
   * which text marked the run and the ways out that existed for this call
   * (`mutationRefusalDetailSchema`). Stored open, so a newer key does not
   * hide the row from an older reader. Absent for every other call.
   */
  refusal: storedMutationRefusalSchema.optional(),
});

/** Who chose a run's first tool offer (issue #206, ADR-089). */
export const TOOL_ROUTING_DECIDERS = ['jev', 'keywords', 'fallback'] as const;
export const toolRoutingDeciderSchema = z.enum(TOOL_ROUTING_DECIDERS);

/**
 * Why Jev was asked and the keywords chose anyway: no OpenRouter key, the call
 * took longer than the run waits, it failed, its answer did not have the
 * shape asked for, or it came back without a single probability.
 */
export const TOOL_ROUTING_FALLBACK_REASONS = [
  'unavailable',
  'timeout',
  'error',
  'invalid',
  'empty',
] as const;
export const toolRoutingFallbackReasonSchema = z.enum(TOOL_ROUTING_FALLBACK_REASONS);
export type ToolRoutingFallbackReason = z.infer<typeof toolRoutingFallbackReasonSchema>;

/** What the open page is known to carry before anybody asks. */
export const TOOL_ROUTING_SIGNALS = ['page_images', 'page_pdfs'] as const;
export const toolRoutingSignalSchema = z.enum(TOOL_ROUTING_SIGNALS);
export type ToolRoutingSignal = z.infer<typeof toolRoutingSignalSchema>;

export const aiRunToolRoutingEventDataSchema = z.object({
  decider: toolRoutingDeciderSchema,
  /** Set exactly when `decider` is `fallback`. */
  fallbackReason: toolRoutingFallbackReasonSchema.nullable(),
  /** The domains the first turn was offered, `core` and `pages` included. */
  domains: z.array(toolDomainSchema),
  /** Of those, the ones carried over from the conversation's last runs. */
  carried: z.array(toolDomainSchema),
  signals: z.array(toolRoutingSignalSchema),
  /** The build that answered, when Jev did. */
  model: z.string().nullable(),
  costMicroUsd: count.nullable(),
});
export type AiRunToolRoutingEventData = z.infer<typeof aiRunToolRoutingEventDataSchema>;

export const aiRunTruncationEventDataSchema = z.object({
  attempt: z.number().int().positive(),
  /** A tool call was cut mid-arguments, rather than a text answer mid-sentence. */
  toolCall: z.boolean(),
});

/**
 * Which provider connection answered (issue #406, stage 2, ADR-129): the one a
 * run started on (`chosen`), and every one of the person's own that stepped in
 * after another refused before its answer began (`fallback`). Facts only: the
 * scope, the provider, the connection's id and, for a fallback, who refused
 * with which status. Never a key or a hint of one.
 */
export const aiRunConnectionEventDataSchema = z.object({
  /**
   * `chosen` for the run's own turns, `fallback` for one that stepped in, and
   * since stage 4 `companion` for what the run's companions (tool routing, the
   * second reviewer, pictures described) are paid with.
   */
  step: z.enum(['chosen', 'fallback', 'companion']),
  scope: z.enum(AI_CONNECTION_SCOPES),
  provider: z.string(),
  /** Null only for a `companion` nobody may pay for: the companions were left out. */
  connectionId: z.string().nullable(),
  /**
   * `policy` when the purpose's policy chose it, `explicit` when the person's
   * order or the connection pinned when the run was queued named it,
   * `fallback` when one of the person's own stepped in, and
   * `subscription_fallback` when a workspace's or the deployment's
   * subscription refused and the same payer's OpenRouter answered (ADR-083).
   */
  reason: z.enum(['policy', 'explicit', 'fallback', 'subscription_fallback']),
  /** For a fallback: the provider that refused. */
  fromProvider: z.string().nullable(),
  /** For a fallback: the refusal's HTTP status, null for no answer at all. */
  status: z.number().int().nullable(),
  /** The model asked, when it is not the run's own (a fallback on another provider). */
  model: z.string().nullable(),
  /** For `chosen`: how many of the person's ordered connections may step in. */
  fallbacks: count,
  /** For `chosen`: how many ordered ones may not (switched off, revoked, gone). */
  skipped: count,
});
export type AiRunConnectionEventData = z.infer<typeof aiRunConnectionEventDataSchema>;

export const aiRunEventDataSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('context'), data: aiRunContextEventDataSchema }),
  z.object({ kind: z.literal('compaction'), data: aiRunCompactionEventDataSchema }),
  z.object({ kind: z.literal('turn'), data: aiRunTurnEventDataSchema }),
  z.object({ kind: z.literal('tool_call'), data: aiRunToolCallEventDataSchema }),
  z.object({ kind: z.literal('truncation_retry'), data: aiRunTruncationEventDataSchema }),
  z.object({ kind: z.literal('tool_routing'), data: aiRunToolRoutingEventDataSchema }),
  z.object({ kind: z.literal('connection'), data: aiRunConnectionEventDataSchema }),
]);
export type AiRunEventData = z.infer<typeof aiRunEventDataSchema>;
export type AiRunEventKind = AiRunEventData['kind'];

/**
 * Upper bound on stored events per run. A run is bounded by its tool limit
 * already; this is the floor under a misconfiguration, and the inspector says
 * when it was reached rather than showing a timeline that silently stops.
 */
export const AI_RUN_EVENT_LIMIT = 600;

/* -------------------------------------------------------------------------- */
/* What the API answers with                                                  */
/* -------------------------------------------------------------------------- */

/** A source as read back: the recorded facts plus the title the reader may see. */
export const aiRunInspectionSourceSchema = aiRunContextSourceSchema.extend({
  /** Null when the page is gone, or lies outside what the reader may open. */
  title: z.string().nullable(),
});

export const aiRunInspectionSectionSchema = aiRunContextSectionSchema.extend({
  sources: z.array(aiRunInspectionSourceSchema),
});

const entryBase = {
  at: isoDateTimeSchema,
  durationMs: count.nullable(),
};

export const aiRunTimelineEntrySchema = z.discriminatedUnion('kind', [
  z.object({ ...entryBase, kind: z.literal('created') }),
  z.object({ ...entryBase, kind: z.literal('started') }),
  z.object({
    ...entryBase,
    kind: z.literal('context'),
    chars: count,
    estimatedTokens: count,
  }),
  z.object({
    ...entryBase,
    kind: z.literal('compaction'),
    ...aiRunCompactionEventDataSchema.shape,
  }),
  z.object({ ...entryBase, kind: z.literal('turn'), ...aiRunTurnEventDataSchema.shape }),
  z.object({
    ...entryBase,
    kind: z.literal('tool_call'),
    ...aiRunToolCallEventDataSchema.shape,
    /** The target page's title, when the target is one the reader may open. */
    targetTitle: z.string().nullable(),
    /** The name of the file `source` read, when it is one of the run's workspace. */
    sourceFilename: z.string().nullable().optional(),
    /** `refusal` in the reader's language; absent when there is none or the key is unknown. */
    refusalText: z.string().optional(),
  }),
  z.object({
    ...entryBase,
    kind: z.literal('truncation_retry'),
    ...aiRunTruncationEventDataSchema.shape,
  }),
  z.object({
    ...entryBase,
    kind: z.literal('tool_routing'),
    ...aiRunToolRoutingEventDataSchema.shape,
  }),
  z.object({
    ...entryBase,
    kind: z.literal('connection'),
    ...aiRunConnectionEventDataSchema.shape,
    /** Null unless the reader owns the connection: an id is theirs to know. */
    connectionId: z.string().nullable(),
    /** The owner's name for it, for the owner alone. */
    label: z.string().nullable(),
    /** For a `companion` step: nobody could pay, so the companions were left out (stage 4). */
    leftOut: z.boolean().optional(),
  }),
  z.object({
    ...entryBase,
    kind: z.literal('attention_raised'),
    attentionItemId: idSchema,
    attentionKind: attentionKindSchema,
    title: z.string(),
    blocking: z.boolean(),
  }),
  z.object({
    ...entryBase,
    kind: z.literal('attention_settled'),
    attentionItemId: idSchema,
    status: attentionStatusSchema,
  }),
  z.object({
    ...entryBase,
    kind: z.literal('changeset'),
    changesetId: idSchema,
    title: z.string(),
    status: changesetStatusSchema,
  }),
  z.object({
    ...entryBase,
    kind: z.literal('work_checkpoint'),
    checkpointId: idSchema,
    trigger: z.string(),
  }),
  /** This run carries on an earlier one that paused on a question. */
  z.object({ ...entryBase, kind: z.literal('resumed_from'), runId: idSchema }),
  /** The answer to this run's question carried the work on in another run. */
  z.object({ ...entryBase, kind: z.literal('resumed_as'), runId: idSchema }),
  z.object({
    ...entryBase,
    kind: z.literal('finished'),
    status: aiRunStatusSchema,
    errorCode: z.string().nullable(),
  }),
]);
export type AiRunTimelineEntry = z.infer<typeof aiRunTimelineEntrySchema>;

/**
 * Who paid for a run and why (issue #406, stage 4, ADR-129), from the run's
 * own columns and its `connection` events: facts, never a key. A person's
 * own connection is named (id and name) to that person alone; anybody else
 * reading the run learns that a person paid, not which connection.
 */
export const aiRunBillingSchema = z.object({
  /** The provider the run's model is registered under. */
  provider: z.string(),
  /** Who carried the cost: the paying connection's scope. Null when it was not recorded. */
  scope: z.enum(AI_CONNECTION_SCOPES).nullable(),
  /** Whether the reader is the person whose own connection paid. */
  paidByReader: z.boolean(),
  /** Null for somebody else's personal connection, and when nothing was recorded. */
  connectionId: z.string().nullable(),
  /** The connection's name, under the same rule; null too when it was deleted since. */
  label: z.string().nullable(),
  /** The provider of the connection that paid, which differs after a fallback. */
  connectionProvider: z.string().nullable(),
  /** `INFERENCE_ROUTING_REASONS`; null on rows from before it was recorded. */
  routingReason: z.enum(INFERENCE_ROUTING_REASONS).nullable(),
  /** How many connections stepped in after another refused. */
  fallbackSteps: count,
  /** What the run's companions were paid with; null when the run recorded nothing about it. */
  companion: z
    .object({
      leftOut: z.boolean(),
      scope: z.enum(AI_CONNECTION_SCOPES),
      provider: z.string(),
      connectionId: z.string().nullable(),
      label: z.string().nullable(),
    })
    .nullable(),
});
export type AiRunBilling = z.infer<typeof aiRunBillingSchema>;

export const aiRunInspectionSchema = z.object({
  run: aiRunSchema,
  /** Who paid, with which connection and why (issue #406, stage 4). */
  billing: aiRunBillingSchema,
  /**
   * What the run was allowed to change, as it started (issues #141, #208):
   * its write mode and the pages a person granted it to write by itself,
   * titled where the reader can see them. Its refusals, with their codes,
   * and the foreign text it read are tool calls in the timeline.
   */
  policy: z.object({
    writeMode: aiWriteModeSchema.nullable(),
    autonomousPages: z.array(autonomousPageSchema),
    /** The subtrees it was granted with everything under them (issue #397). */
    autonomousSubtrees: z.array(autonomousPageSchema),
    /** New pages it created in those subtrees, as the API counted them. */
    autonomousPagesCreated: z.number().int().nonnegative(),
  }),
  /** Where the logs and the trace of this run are, for whoever runs the deployment. */
  trace: z.object({
    correlationId: z.string().nullable(),
    traceId: z.string().nullable(),
  }),
  /** False for a run from before the timeline was recorded: only the joined entries exist. */
  recorded: z.boolean(),
  /** The run hit `AI_RUN_EVENT_LIMIT`; later steps were not recorded. */
  eventsCapped: z.boolean(),
  summary: z.object({
    durationMs: count.nullable(),
    turns: count,
    toolCalls: count,
    failedToolCalls: count,
    /** Upstream providers that served a turn, in the order they first did. */
    providers: z.array(z.string()),
    /** Turns served by a different provider than the turn before (a gateway fallback or a re-plan). */
    providerSwitches: count,
    inputTokens: count.nullable(),
    outputTokens: count.nullable(),
    cachedInputTokens: count.nullable(),
    /**
     * The thinking inside `outputTokens` over the whole run (issue #392);
     * null when any turn's provider did not report it, and on every run
     * recorded before it was kept.
     */
    reasoningTokens: count.nullable(),
    /** Cost as the provider reported it. */
    providerCostMicroUsd: count.nullable(),
    /** Cost from the price list, only where the provider reported none. */
    estimatedCostMicroUsd: count.nullable(),
    /**
     * Where the input went, summed over every turn that recorded it (issue
     * #393): each turn sends the whole prompt again, so a part that is small
     * once can be most of the run. Null when no turn recorded it.
     */
    inputComposition: z
      .object({
        /** Turns that recorded what they sent; fewer than `turns` on a run from before. */
        turns: count,
        systemChars: count,
        conversationChars: count,
        toolResultChars: count,
        toolSchemaChars: count,
        /** The tool descriptions by part of the catalogue, largest first. */
        toolSchemaDomains: z.array(aiRunTurnSchemaDomainSchema),
        /** Tools the largest turn was offered, and how many characters that turn's list weighed. */
        maxToolsOffered: count,
        maxToolSchemaChars: count,
      })
      .nullable(),
  }),
  /** What the prompt was built from before the first turn; null when it was not recorded. */
  context: z
    .object({
      chars: count,
      estimatedTokens: count,
      sections: z.array(aiRunInspectionSectionSchema),
      /** Foreign text inherited from earlier runs of the conversation (issue #397). */
      carriedForeignOrigins: z.array(untrustedOriginSchema),
    })
    .nullable(),
  /** What tool answers added to the context while the run went on, by origin. */
  toolResults: z.array(z.object({ origin: contentOriginSchema, calls: count, chars: count })),
  timeline: z.array(aiRunTimelineEntrySchema),
});
export type AiRunInspection = z.infer<typeof aiRunInspectionSchema>;
