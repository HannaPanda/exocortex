import { z } from 'zod';

import {
  AI_AUTONOMY_REVIEW_MODES,
  AI_MUTATION_POLICIES,
  AI_WRITE_MODES,
  aiAutonomyReviewModeSchema,
  aiMutationPolicySchema,
  aiWriteModeSchema,
} from './ai-trust';
import { isContainerImageReference } from './container-image';
import { providerRoutingSchema } from './provider-routing';
import { isUsableTimeZone } from './zoned-time';

/**
 * Runtime settings, stored one row per key in the `setting` table.
 *
 * Every field has a default, so `settingsSchema.parse({})` is the full
 * fallback configuration and an empty table is a valid state. Resolution order
 * is defaults < environment < database (see `resolveSettings`), which is what
 * lets the deployment keep booting from `.env` alone.
 */
/** A model's OpenRouter slug, as a setting names one. */
const modelSlugSchema = z.string().trim().min(1).max(120);
/** No provider that stores or trains on a voice message (ADR-136). */
const TRANSCRIPTION_ROUTING = { data_collection: 'deny' as const, zdr: true };

export const settingsSchema = z.object({
  'ai.enabled': z.boolean().default(true),
  /** Slug from the `ai_model` registry. Null falls back to the env default. */
  'ai.defaultModelSlug': z.string().trim().min(1).max(120).nullable().default(null),
  /** Prepended to every run's system prompt, before any AI rule pages. */
  'ai.systemPrompt': z.string().max(8_000).default(''),
  /**
   * Upper bound is the largest output window any model in the registry offers,
   * not a policy of ours: asking a provider for more is a request it rejects.
   */
  'ai.maxOutputTokens': z.number().int().min(256).max(200_000).default(4_096),
  /** Limit for a single model answer. A run with tools may take several of these (see `ai.maxRunMs`). */
  'ai.timeoutMs': z.number().int().min(5_000).max(600_000).default(180_000),
  /** Limit for the whole run, across every turn and tool round-trip. Never allowed to undercut `ai.timeoutMs` (see `deriveAiRunTimeouts`). */
  'ai.maxRunMs': z.number().int().min(60_000).max(3_600_000).default(900_000),
  'ai.budgetMicroUsdPerRun': z.number().int().min(1_000).max(50_000_000).default(500_000),
  'ai.toolsEnabled': z.boolean().default(true),
  /**
   * Whether Jev chooses which tool domains a run starts with (issue #206,
   * ADR-089). Off is the keyword selection exactly as before.
   *
   * On by default, unlike the other settings that send something to a new
   * recipient, because the measurement decided it: the keywords offered every
   * needed domain in 14 % of the multilingual holdout and Jev in 98 %, and
   * the default model does not recover a missed domain on its own. What goes
   * to OpenRouter is the person's own last messages and nothing else, never a
   * page. A workspace may switch it off for itself, and a deployment that
   * switches it off switches every workspace off with it, which is the
   * emergency stop: no deploy, the next run is back on the keywords.
   */
  'ai.semanticToolRouting': z.boolean().default(true),
  /**
   * The kill switch for the decision engine in search and memory capture
   * (issue #108, ADR-127). Off, neither `search.rerankShadow` nor
   * `memory.captureGateShadow` sends anything, whatever a workspace says, and
   * a later productive use of either answers as if no engine existed. On by
   * default because it decides nothing by itself: both uses are off until a
   * workspace switches them on. The tool routing and the screening of
   * uploads keep their own switches (ADR-089, ADR-096).
   */
  'ai.decisionsEnabled': z.boolean().default(true),
  /** Whether the built-in AI may call tools that change data. */
  'ai.mutatingToolsEnabled': z.boolean().default(true),
  /**
   * What the built-in AI may still change after it has read text from outside
   * this deployment (issue #56, ADR-030).
   *
   * `guarded` is the default: a run writes as usual until it reads an
   * extracted document, an image description or -- once it exists -- a web
   * page, and mutating tools are refused from that point on. `deny` never
   * offers them at all; `allow` is the declared exception for a workflow whose
   * whole job is to read foreign documents and write about them.
   *
   * This is the ceiling a workspace is clamped against, and it is deliberately
   * out of reach of every tool: a setting an agent could raise is not a
   * boundary, it is a suggestion.
   */
  'ai.untrustedContentPolicy': aiMutationPolicySchema.default('guarded'),
  /**
   * The second reviewer of a granted write after foreign text (issue #397,
   * ADR-121): `review` asks one model call without tools, `propose` makes
   * every such write a proposal, `off` writes as Phase A did. A failed or
   * late review is a proposal, never a direct write.
   */
  'ai.autonomyReview': aiAutonomyReviewModeSchema.default('review'),
  /**
   * How the built-in AI may change things (issue #141, ADR-070): write pages
   * itself, only propose changes a person applies, or only read. A workspace
   * may tighten it and a work item may tighten it further; the run carries
   * the result signed in its token, so the API holds it to it too.
   */
  'ai.writeMode': aiWriteModeSchema.default('direct'),
  /**
   * Tool round-trips one run may take. Deliberately generous (issue #28): the
   * cost of a long run is already bounded by `ai.budgetMicroUsdPerRun`, checked
   * after every round, and by `ai.maxRunMs`. Those two know money and time; a
   * round counter knows only itself, so a low third brake would just pre-empt
   * the better ones. Reordering a whole page tree genuinely needs hundreds.
   */
  'ai.maxToolIterations': z.number().int().min(0).max(1_000).default(8),
  'ai.visionEnabled': z.boolean().default(true),
  /**
   * Pictures one run looks at: the open page's first ones are described (each
   * once, then kept on its row, ADR-102), a chat message may carry this many,
   * and chat and page pictures together go as pixels up to this count, the
   * chat's first. A description is a paid vision call, so the ceiling is high
   * rather than tight and the run budget does the limiting.
   */
  'ai.visionMaxImagesPerRun': z.number().int().min(0).max(64).default(4),
  /**
   * Cells one AI fill of a database column may hold (issue #237, ADR-099).
   * Each is one model call; a column with more rows is filled in several
   * batches, and the start answer says how many are left.
   */
  'ai.fillMaxRowsPerRun': z.number().int().min(1).max(500).default(100),
  /**
   * Whether a picture on a chat message, and since issue #207 a picture on
   * the open page (ADR-102), goes to a model that sees images as the picture
   * itself, on every turn it is in the context (issue #223, ADR-097). Off,
   * every model reads the stored description, which is cheaper per turn and
   * what a text-only model always gets. The description is written either
   * way: it is what compaction, the screening and a refused picture fall
   * back to.
   */
  'ai.sendImagesToModel': z.boolean().default(true),
  /**
   * Whether the open page's text is put into the system prompt directly.
   *
   * Default `false`, unlike every other AI switch here: this is the one that
   * sends document content to the provider without the user asking for it in
   * that turn. Off, the model is told which page is open and fetches it with
   * `exo_page_read` when the question needs it -- which is enough for a
   * tool-capable model and keeps the fetch per-question. On, it also gets the
   * text, which is what makes a tool-less model useful at all.
   * See docs/adr/ADR-015-page-content-in-the-prompt.md.
   */
  'ai.pageContextEnabled': z.boolean().default(false),
  /** Hard cap on the characters the open page's text may contribute. */
  'ai.pageContextMaxChars': z.number().int().min(500).max(100_000).default(12_000),
  /**
   * How many sources a conversation may pin beside the page it stands on
   * (issue #75, ADR-043). Zero switches pinning off for the workspace.
   *
   * A count rather than only a character budget, because the cost of a pinned
   * source is not only its text: every one of them is a heading the model has
   * to keep apart from the others, and a chip row nobody can read at a glance
   * stops being the promise it is meant to be.
   */
  'ai.maxPinnedSources': z.number().int().min(0).max(32).default(8),
  /**
   * Hard cap on the characters ALL embedded sources may contribute together.
   *
   * Shared rather than per source, and divided into equal shares while the
   * prompt is built: spending it in order would let the first long page eat it
   * and leave everything pinned afterwards as an empty heading, which looks
   * like a bug and cannot be explained in a chip.
   */
  'ai.pinnedContextMaxChars': z.number().int().min(0).max(200_000).default(24_000),
  /**
   * Compaction starts once the prompt passes this share of the context window.
   * Capped below 100 on purpose: at 100 the threshold is only reached once the
   * window has already overflowed, so compaction would never run in time.
   */
  'ai.compactionThresholdPercent': z.number().int().min(30).max(95).default(70),
  /**
   * Messages the compaction leaves untouched at the end of the transcript. A
   * value large enough that the tail alone fills the window turns compaction
   * into a no-op (`compactIfNeeded` logs and skips), which is why the ceiling
   * stays finite even though the useful value depends on the model.
   */
  'ai.compactionKeepRecentMessages': z.number().int().min(2).max(200).default(8),
  /** Model used to write the summary. Null reuses the conversation's model. */
  'ai.compactionModelSlug': z.string().trim().min(1).max(120).nullable().default(null),
  /**
   * OpenRouter's provider preferences for every request this deployment sends
   * (issue #135, ADR-063): `sort`, `ignore`, `only` and whatever else its
   * `provider` field accepts. A model may override single keys of it in the
   * registry. Empty is the default and leaves the choice to OpenRouter, which
   * is exactly what every request did before the setting existed.
   */
  'ai.providerRouting': providerRoutingSchema.default({}),
  /**
   * Whether a turn a subscription provider refuses before answering (quota,
   * rate limit, upstream fault) may go to OpenRouter instead (issue #187).
   * Off by default: falling back spends money on a different account, and
   * that is a decision somebody makes, never one a refusal makes for them.
   */
  'ai.subscriptionFallback': z.boolean().default(false),
  /**
   * Days after which a finished run's prompt and answer text are emptied
   * (issue #10). The metric columns survive it, so the usage history stays
   * complete for as long as the rows do; what goes is the two fat columns,
   * which are the only reason keeping months of runs would be expensive.
   *
   * Zero means "keep the texts for ever", and that is the default: dropping
   * text somebody wrote is not something an update should quietly start doing.
   * The conversation transcript is a separate table and is never touched here.
   */
  'ai.runPayloadRetentionDays': z.number().int().min(0).max(3_650).default(0),
  'ai.pdfExtractionEnabled': z.boolean().default(true),
  /**
   * Engine used first.
   *
   * `docling` is the default because it is the cheaper and the more capable of
   * the two: it runs in a local container, costs nothing per document, and is
   * the only one that reads scans. `openrouter` is a hosted chat completion
   * that returns the whole document as output tokens, so it costs real money
   * per page and still cannot read a scan. It stays selectable because a
   * deployment without the container needs some way to read a PDF at all.
   *
   * Neither engine reads the PDF's own metadata dictionary as a precondition
   * any more; `createPdfDocumentInfoReader` does that locally either way.
   *
   * Selecting an engine the deployment has not configured leaves extraction
   * unavailable rather than silently using the other one, unless the fallback
   * below is on.
   */
  'ai.pdfExtractor': z.enum(['docling', 'openrouter']).default('docling'),
  /**
   * When the engine above returns nothing (the signature of a scan meeting a
   * text-only engine) or fails, try the other engine before recording a
   * failure. No effect when only one of the two is configured.
   *
   * Off by default (issue #384): with Docling first, the fallback is the
   * hosted engine, which is paid by the length of the document and has no
   * OCR. A deployment without Docling can still switch it on deliberately;
   * every call it makes is then an `ai_run` of kind `EXTRACTION`, and an
   * answer cut at the token limit is stored as truncated rather than as the
   * whole text.
   */
  'ai.pdfExtractorFallbackEnabled': z.boolean().default(false),
  /** Model with a PDF file-parser. Null reuses `ai.defaultModelSlug`. */
  'ai.pdfExtractionModelSlug': z.string().trim().min(1).max(120).nullable().default(null),
  'ai.pdfMaxBytes': z
    .number()
    .int()
    .min(1_024)
    .max(50 * 1_024 * 1_024)
    .default(10 * 1_024 * 1_024),
  /**
   * Reading the text of a Word, Excel, PowerPoint, OpenDocument, RTF, EPUB or
   * CSV attachment (issue #38).
   *
   * A pair of its own rather than a share in the PDF keys above, because the
   * two cost entirely different things. This converter is a local library call
   * with no container, no network and no tokens, which is why it defaults to
   * on where a hosted engine could not; the switch exists for a deployment
   * that wants no text lifted out of office files at all.
   */
  'ai.officeExtractionEnabled': z.boolean().default(true),
  /**
   * Larger than the PDF limit on purpose: a spreadsheet is compressed XML, so
   * the same byte count is far more text than a PDF of that size, and the
   * conversion is milliseconds rather than a page-by-page pipeline.
   */
  'ai.officeMaxBytes': z
    .number()
    .int()
    .min(1_024)
    .max(100 * 1_024 * 1_024)
    .default(25 * 1_024 * 1_024),
  /**
   * Generating a page cover from a prompt.
   *
   * Off by default, unlike the read-only AI features: drawing an image is a
   * paid call a deployment should opt into knowingly, and it needs a second,
   * image-capable model that most deployments will not have configured.
   */
  'ai.imageGenerationEnabled': z.boolean().default(false),
  /**
   * Image-capable model, e.g. `google/gemini-2.5-flash-image`. Null means the
   * feature is unavailable however the flag above is set: there is no sensible
   * default here, because the main driver model cannot draw.
   */
  'ai.imageModelSlug': z.string().trim().min(1).max(120).nullable().default(null),
  /**
   * Searching and reading the open web (issue #26).
   *
   * Off by default, and for a reason that is not about cost: this is outgoing
   * network traffic to addresses a model picks, which is not something an
   * update may quietly start doing on somebody's server -- the same argument as
   * `ai.imageGenerationEnabled`.
   *
   * Switching it on does not make writes riskier by itself: a fetched page
   * arrives as foreign text, so `ai.untrustedContentPolicy` closes the door on
   * mutating tools for the rest of that run (ADR-030).
   */
  'ai.webResearchEnabled': z.boolean().default(false),
  /**
   * Hard cap on the characters one fetched page may contribute, like
   * `ai.pageContextMaxChars`. A news front page is 100,000 characters of
   * navigation, and paying a model to read it is the failure mode here.
   */
  'ai.webResearchMaxChars': z.number().int().min(500).max(200_000).default(20_000),
  /**
   * Pages one run may fetch, like `ai.visionMaxImagesPerRun`.
   *
   * Generous rather than tight: a real piece of research reads a search result
   * list and then four or five of the pages on it, and the run budget and the
   * time limit are the brakes that know what a round costs. What this stops is
   * the loop that walks a site.
   */
  'ai.webResearchMaxFetchesPerRun': z.number().int().min(0).max(50).default(8),
  /** Hits one search returns. Above this the engines' own long tail is noise. */
  'ai.webSearchMaxResults': z.number().int().min(1).max(50).default(8),
  /**
   * Whether web research may read a page with the stealth browser
   * (`STEALTH_FETCH_BASE_URL`, issue #407): asked for with `mode: "stealth"`,
   * or as a second attempt when Steel got a bot check instead of the page.
   *
   * Off by default, for the reason `ai.webResearchEnabled` is: a deployment
   * that never set up the service must not change behaviour on an update,
   * and getting past a site's bot check is a decision somebody makes. It
   * changes nothing about trust: the text is fenced as web text either way
   * (ADR-030), and the address checks are the same (ADR-033).
   */
  'ai.webStealthFetchEnabled': z.boolean().default(false),
  /**
   * Voice messages (issue #211, ADR-136): whether this deployment turns
   * speech into text at all, in the browser's chat and over Telegram.
   *
   * Off by default, and the deployment's alone: a voice is personal data
   * that leaves the host for a provider, so an update must never start doing
   * it on somebody's server. Off here means off everywhere, a person's own
   * provider connection included. On, it is still off in every workspace
   * until that workspace's `ai.transcriptionEnabled` says otherwise, and
   * every person still consents before their first voice message.
   */
  'ai.transcriptionAllowed': z.boolean().default(false),
  /**
   * Whether a workspace's own and the deployment's provider connection may
   * pay for voice messages in this workspace (issue #211, ADR-136). Off by
   * default in every workspace, switched on by its owner or an admin. Off, a
   * person may still transcribe with a provider connection of their own; on,
   * the workspace's connection and then the deployment's step in for people
   * without one. Never more than `ai.transcriptionAllowed` permits.
   */
  'ai.transcriptionEnabled': z.boolean().default(false),
  /** The speech-to-text model (OpenRouter slug); a new one asks every person to consent again. */
  'ai.transcriptionModel': modelSlugSchema.default('openai/whisper-large-v3-turbo'),
  /**
   * Laid over `ai.providerRouting` for voice messages (ADR-063, ADR-136); the
   * default keeps audio from providers that store or train on it.
   */
  'ai.transcriptionProviderRouting': providerRoutingSchema.default(TRANSCRIPTION_ROUTING),
  /**
   * Whether a workspace may connect somebody else's MCP server for the
   * built-in AI (issue #196, ADR-086).
   *
   * Defaults **off**, like `ai.webResearchEnabled`: a connected server is a
   * place this host sends requests to and a tool loop sends arguments to.
   * Switching it off stops every check and every call at once; the
   * configured servers stay, so switching it on again restores them.
   */
  'ai.externalMcpEnabled': z.boolean().default(false),
  /**
   * Which AI providers may see the content of a workspace (issue #406, stage
   * 4, ADR-129), one switch per connection provider. On by default, which is
   * the behaviour before: nothing set means every provider. A workspace may
   * switch a provider off for itself, and a deployment that switches one off
   * switches it off everywhere (`SETTING_CEILINGS`); a workspace can never
   * allow what the deployment refused. Checked by the resolver on every model
   * call that carries the workspace, beside the person's own list
   * (`User.aiProviderAllowlist`). A call to a provider that is off is refused
   * with a diagnosis, never moved to another provider; embeddings answer from
   * full text instead.
   */
  'ai.providerOpenrouterAllowed': z.boolean().default(true),
  'ai.providerSyntheticAllowed': z.boolean().default(true),
  'ai.providerClineAllowed': z.boolean().default(true),
  /**
   * Seconds one request to an external MCP server may take, connect and
   * handshake included. The server is somebody else's, and a call that waits
   * for it holds a worker slot the whole time.
   */
  'ai.externalMcpTimeoutSeconds': z.number().int().min(2).max(120).default(20),
  /**
   * The agents' memory area (issue #34, #52).
   *
   * Master switch for the whole feature. *Which* workspace an account writes
   * its notes into is deliberately not a setting any more: it is
   * `Workspace.isMemory` on the row itself (ADR-023). `recall` and `remember`
   * are handed a user and a project, never a workspace, so there was never a
   * context to resolve a per-workspace override against -- and one pointer for
   * the whole deployment meant one memory for everybody. Off here, capture
   * refuses politely and `recall` answers from the readable workspaces only.
   * The area is deliberately *not* the curated brain: automatically written
   * notes must never land in what a human curates.
   */
  'memory.enabled': z.boolean().default(true),
  /**
   * Model that turns a session into a handful of bullet points. Null falls
   * back to `ai.compactionModelSlug`, then to `ai.defaultModelSlug`: distilling
   * a transcript is the same kind of work compaction already does, and it
   * should not need a second model to be configured.
   */
  'memory.captureModelSlug': z.string().trim().min(1).max(120).nullable().default(null),
  /**
   * Shortest session worth remembering, in characters of transcript. The cheap
   * half of "what counts as memorable": a two-message session is noise, and
   * noise is what makes recall worse over time. The other half is the model's,
   * which may answer that there is nothing to keep.
   */
  'memory.captureMinChars': z.number().int().min(0).max(100_000).default(600),
  /**
   * Asks Jev, beside every capture, whether the session is worth distilling
   * at all, and records the answer next to what the distillation then found
   * (issue #108, ADR-127). Shadow only: the distillation runs exactly as
   * before and nothing is skipped, so the records say how often a gate would
   * have saved a call and how often it would have lost a note. Off by
   * default, because the transcript then also goes to OpenRouter's Decisions
   * API, a second recipient somebody has to choose.
   */
  'memory.captureGateShadow': z.boolean().default(false),
  /** Hard ceiling for one recall answer, whatever a caller asks for. */
  'memory.recallMaxChars': z.number().int().min(500).max(50_000).default(6_000),
  /** Hard ceiling for the number of hits in one recall answer. */
  'memory.recallMaxResults': z.number().int().min(1).max(20).default(5),
  /**
   * Days a session note survives in the memory workspace. Zero means "for
   * ever", and that is the default: deleting somebody's notes is not something
   * an update should quietly start doing.
   *
   * The memory area was separated from the curated brain precisely so that this
   * is allowed here (ADR-019). It only ever touches notes under a project page,
   * never the project pages themselves, and never another workspace.
   */
  'memory.retentionDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Consolidation: turning repeated session notes into distilled facts
   * (issue #46).
   *
   * Off by default, because switching it on means a paid model call per project
   * per night. Once on, a nightly run reads the notes nobody has consolidated
   * yet and decides, per note, whether it confirms, replaces or contradicts
   * something the memory already holds.
   */
  'memory.consolidationEnabled': z.boolean().default(false),
  /**
   * Model that judges notes against existing facts. Null falls back to
   * `memory.captureModelSlug`, then to the compaction and default models: this
   * is the same kind of reading work distillation already does.
   */
  'memory.consolidationModelSlug': z.string().trim().min(1).max(120).nullable().default(null),
  /** Projects one nightly run may work through. Bounds the spend per night. */
  'memory.consolidationProjectsPerRun': z.number().int().min(1).max(100).default(10),
  /** Notes handed to the model in one project's run. */
  'memory.consolidationNotesPerProject': z.number().int().min(1).max(100).default(25),
  /**
   * Half-life of an unconfirmed fact, in days. A fact nobody repeats loses half
   * its ranking weight over this span, then half again. Zero switches the decay
   * off, which leaves a fact from March answering as loudly as one from
   * yesterday.
   *
   * Decay is the whole reason this is not `memory.retentionDays` a second time:
   * age is not the question, "has anybody said this lately" is.
   */
  'memory.factHalfLifeDays': z.number().int().min(0).max(3_650).default(90),
  /**
   * Confidence below which a fact stops being current. It is archived, not
   * deleted: everything in the memory workspace goes through the trash first.
   */
  'memory.factConfidenceFloor': z.number().min(0).max(1).default(0.15),
  /** Facts a recall may put in front of the hits. Kept small; the hits need room. */
  'memory.recallFactLimit': z.number().int().min(0).max(20).default(5),
  /**
   * The mailbox between agents (issue #51, ADR-047).
   *
   * On by default and harmless while nobody writes: an empty inbox changes no
   * recall. Off refuses sending and stops a recall carrying mail, which is what
   * a deployment with one agent account wants.
   */
  'memory.mailboxEnabled': z.boolean().default(true),
  /**
   * Days a message waits before it stops being delivered, when the sender names
   * no span of its own. Not `memory.retentionDays`: that one defaults to "for
   * ever", which is right for notes and wrong for post.
   */
  'memory.messageExpiryDays': z.number().int().min(1).max(365).default(14),
  /**
   * Unread messages a recall may put in front of everything else. The hard
   * ceiling the issue asks for: a full mailbox must not eat the context window
   * the recall exists to improve. Zero leaves mail out of recalls entirely,
   * which still leaves `exo_agent_messages` to read it with.
   */
  'memory.recallMessageLimit': z.number().int().min(0).max(20).default(3),
  /**
   * The entity layer (issue #47).
   *
   * Off until a database is named, and that is the whole switch: without
   * `entities.databaseId` the matcher has no names to look for, so the
   * materialization pass skips the extraction entirely and costs nothing.
   */
  'entities.enabled': z.boolean().default(true),
  /**
   * The ADR-011 database whose rows are the entities. One per deployment: an
   * entity is a thing in the world, and the same host known under two names in
   * two workspaces is the failure this layer exists to prevent.
   */
  'entities.databaseId': z.string().trim().min(8).max(64).nullable().default(null),
  /**
   * Shortest alias the matcher accepts, in characters. Three, because a
   * two-letter name matches half of every German page and the noise that
   * produces is indistinguishable from the layer being broken.
   */
  'entities.minAliasLength': z.number().int().min(2).max(20).default(3),
  /** Entities one page may be linked to. Bounds the damage a glossary page does. */
  'entities.maxMentionsPerDocument': z.number().int().min(1).max(200).default(40),
  /**
   * Whether the pass also collects names that are *not* entities yet.
   *
   * Separate from the switch above because it is the half that can go wrong:
   * suggestions are cheap to produce and expensive to read, and a deployment
   * that only wants its own curated list should be able to say so.
   */
  'entities.candidatesEnabled': z.boolean().default(true),
  /**
   * Separate pages a name must appear on before it is offered as a candidate.
   * A threshold rather than automatic creation: a list nobody pruned is worse
   * than no list, and one page saying a name once is not evidence of anything.
   */
  'entities.candidateThreshold': z.number().int().min(2).max(100).default(3),
  /**
   * Whether a recall puts the profile of a named entity in front of its hits.
   * The reason the layer exists, and still a switch: it costs one more query on
   * the hot path of every session start.
   */
  'entities.recallProfileEnabled': z.boolean().default(true),
  /**
   * Semantic search over `document_embedding` (issue #34, AP4).
   *
   * Off by default, because switching it on means every indexed page becomes a
   * paid embedding call. Once on, the search box and `recall` answer from
   * full-text and vector similarity fused together, and a page nobody
   * remembers the words of is findable by what it was about.
   */
  'search.semanticEnabled': z.boolean().default(false),
  /**
   * Embedding model, an OpenRouter slug. Must return 1536 dimensions, which is
   * what the column holds: `openai/text-embedding-3-small` does natively, and
   * the larger `text-embedding-3-large` shortens to it on request. A model that
   * answers with another length is refused rather than stored.
   */
  'search.embeddingModelSlug': z
    .string()
    .trim()
    .min(1)
    .max(120)
    .default('openai/text-embedding-3-small'),
  /**
   * How much the semantic list counts against the full-text list when the two
   * are fused, in percent. Half and half is the honest starting point:
   * full-text is precise when the words match, vectors are what find the page
   * whose words nobody remembers. A percentage rather than a fraction because
   * every number in this schema is an integer an admin types into a plain
   * number field.
   */
  'search.semanticWeightPercent': z.number().int().min(0).max(100).default(50),
  /**
   * Asks Jev, after a search has answered, whether each hit is relevant to
   * the query, and records the answers beside the ranks (issue #108,
   * ADR-127). Shadow only: the order and the hits the caller got are never
   * changed and the search never waits for it. Off by default, because the
   * query, the titles and the excerpts then go to OpenRouter's Decisions API.
   * Per workspace, unlike the rest of `search.*`, because it is about whose
   * text leaves the deployment, not about the vector space.
   */
  'search.rerankShadow': z.boolean().default(false),
  'mcp.enabled': z.boolean().default(true),
  'mcp.maxSearchResults': z.number().int().min(1).max(100).default(20),
  /**
   * Whether the two-step confirmation covers *every* mutating MCP tool.
   *
   * Off by default. The calls nothing undoes (deleting a page for good, a
   * database column, a comment, an account) are confirmed either way; this
   * extends it to ordinary writes as well. That was the behaviour until
   * 2026-08-13, and it earned its retirement: the gate stops no attacker (the
   * second call costs a line of code), its prompt reaches the model rather than
   * a person, and both MCP clients here ask their human before a write anyway.
   * What it did reliably was strand models that reword their Markdown between
   * the two attempts, one of which switched from append to replace mid-loop and
   * overwrote a page.
   */
  'mcp.writeConfirmationRequired': z.boolean().default(false),
  /**
   * Master switch for appointment reminders. Off by default: a deployment that
   * mirrors a calendar has not thereby asked to be messaged about it.
   */
  'calendar.remindersEnabled': z.boolean().default(false),
  /**
   * How long before a timed appointment the reminder goes out. Zero means "when
   * it starts", which is a legitimate choice for somebody who wants the nudge at
   * the door rather than on the way.
   */
  'calendar.reminderLeadMinutes': z.number().int().min(0).max(1_440).default(30),
  /**
   * Local hour at which an all-day appointment is announced. A birthday has no
   * start time to count back from, so counting back from midnight would send the
   * reminder in the middle of the night.
   */
  'calendar.reminderAllDayHour': z.number().int().min(0).max(23).default(9),
  /**
   * The zone the two settings above are read in. An IANA name, validated here so
   * a typo is refused at the boundary instead of throwing inside the worker
   * every minute.
   */
  'calendar.timeZone': z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isUsableTimeZone, { message: 'Unbekannte Zeitzone' })
    .default('Europe/Berlin'),
  /**
   * Local hour at which a daily comment digest goes out (issue #106, ADR-053).
   *
   * Morning by default, because the mail's whole purpose is to be read once
   * rather than the moment it arrives. Deployment-wide rather than per
   * workspace: a digest is one mail per person covering every workspace they
   * are in, so a workspace-level answer would be several answers to a question
   * with one mail behind it.
   */
  'notifications.digestHour': z.number().int().min(0).max(23).default(7),
  /**
   * The zone the hour above is read in. Explicit rather than the server's, and
   * validated here so a typo is refused at the boundary instead of throwing
   * inside the sweep every minute.
   *
   * Deliberately not guessed: a process running in UTC would post everybody
   * their morning mail at two in the morning and nothing would report it as a
   * fault. There is no per-account zone in this deployment yet; when there is,
   * this becomes its fallback rather than its replacement.
   */
  'notifications.digestTimeZone': z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isUsableTimeZone, { message: 'Unbekannte Zeitzone' })
    .default('Europe/Berlin'),
  /**
   * How long `IMMEDIATE` comment mail waits before it goes out, so a burst of
   * replies becomes one message.
   *
   * Zero means no waiting, which is the literal reading of the word. The
   * default is two minutes: long enough that a thread somebody is typing into
   * arrives as one mail, short enough that nobody experiences it as a delay.
   */
  'notifications.commentMailDebounceMinutes': z.number().int().min(0).max(60).default(2),
  /**
   * Takes a `SCHEDULED` snapshot of a page somebody typed into since its last
   * snapshot, on the interval below (issue #20, "Bearbeitungen im Editor
   * verdichten"). On since issue #235: typing in the editor leaves no other
   * version at all (only API writes, restores, imports and saved versions do),
   * so without it the page history has nothing to show for an afternoon of
   * writing. It costs one snapshot per page per interval while that page is
   * being typed into, and nothing otherwise; `docs/admin.md` has the numbers.
   */
  'activity.editSessionSnapshotsEnabled': z.boolean().default(true),
  /**
   * How often `snapshot-active-documents` may take a fresh snapshot of the
   * same page. Also the window a page must have changed within to count as
   * "active" at all, so a page nobody has touched in months is never swept.
   * Ten minutes: close enough that a version is never far from what somebody
   * wants back, far enough apart that an hour of typing is six versions.
   */
  'activity.editSessionSnapshotIntervalMinutes': z.number().int().min(5).max(1_440).default(10),
  /**
   * Every snapshot younger than this is kept, whatever `reason` it has.
   * Below this age, `prune-snapshots` never removes anything. Thirty days
   * since issue #235: a month in which every version a page ever had can be
   * looked at and restored, which is what a page history promises.
   */
  'activity.snapshotRetentionFullDays': z.number().int().min(1).max(365).default(30),
  /**
   * Between the full-retention window above and this age, at most one
   * snapshot per calendar day survives (the newest of that day). Older than
   * this, at most one per calendar week survives. `MANUAL` snapshots are
   * exempt from every tier -- a deliberately named version is never thinned
   * by age alone -- and so is a snapshot a write journal still points at,
   * because that is what taking an agent's or a run's writes back restores.
   * A year since issue #235.
   */
  'activity.snapshotRetentionDailyDays': z.number().int().min(1).max(3_650).default(365),
  /**
   * Computes and logs what tiered retention would delete without deleting
   * anything. Off since issue #235, which asked for the retention to apply:
   * the dry run had been the default since issue #20 and nobody had switched
   * it off, so no snapshot had ever been thinned. What keeps the first real
   * runs from taking a year's backlog at once is the per-run limit in
   * `prune-snapshots` (`SNAPSHOT_PRUNE_MAX_PER_RUN`), not this switch.
   */
  'activity.snapshotRetentionDryRun': z.boolean().default(false),
  /**
   * Days an agent's write journal is kept (issue #49, ADR-022).
   *
   * The journal is bookkeeping *about* writes, not the writes themselves:
   * every state it points at lives in the snapshots, which age out on their own
   * schedule above. So this may be shorter than snapshot retention without
   * losing anything recoverable -- what expires is the grouping, and the
   * grouping stops being useful long before a snapshot does.
   *
   * Ninety days rather than the "0 means for ever" default the other retention
   * settings use: nobody reverts a session from last spring, and a journal that
   * only grows is a table that quietly becomes the largest one here.
   */
  'agents.journalRetentionDays': z.number().int().min(0).max(3_650).default(90),
  /**
   * The size at which an agent writing to a page is told the page is getting
   * large (issue #118).
   *
   * Nothing is refused here and nothing is split. What changes is that the
   * answer to the write names the page's new size and its biggest sections, so
   * the next decision is made by something that knows how big the page is. An
   * agent appends to a page it has never seen whole, which is exactly the
   * condition under which a page grows without anybody deciding that it should.
   *
   * 15,000 characters, because on this deployment that is roughly where a page
   * stops being one topic: 43 of 1,478 pages are above 10,000 and they are the
   * ones people describe as "that page has everything in it".
   */
  'agents.largePageChars': z.number().int().min(1_000).max(1_000_000).default(15_000),
  /**
   * The size above which an agent may no longer make a page bigger (#118).
   *
   * A refusal rather than a warning, and only for a write that *grows* the
   * page: shrinking it, rewriting it at the same size, or editing one section
   * of it stay possible, or an oversized page would be one nothing could ever
   * repair. The refusal names the page's biggest sections and the tool that
   * moves one onto its own page, because a refusal without a way out is an
   * instruction to try again in smaller pieces.
   *
   * This is not a limit on how big a page may be. A clip, an import, a person
   * in the editor and every internal path write past it untouched (ADR-005 and
   * issue #118 section 10): the thing being bounded is unattended growth, not
   * size.
   */
  'agents.oversizedPageChars': z.number().int().min(1_000).max(5_000_000).default(50_000),

  /**
   * Whether automation rules run at all (issue #50, ADR-024).
   *
   * The deployment-wide emergency stop, and the reason it exists as a setting
   * rather than only as a per-rule switch: when something is firing that should
   * not be, the person at the keyboard needs one place to stop all of it, not a
   * list of rules to work through while it keeps going.
   *
   * Defaults **off**. An automation sends data out of the deployment or spends
   * money on a model; neither should start happening because a version was
   * deployed.
   */
  'automations.enabled': z.boolean().default(false),
  /**
   * The hosts a webhook rule may point at, comma-separated, without scheme or
   * port (`hooks.example.org, 127.0.0.1`).
   *
   * Empty means no webhook rule can be created or can fire, which is the
   * default: "a webhook to any URL is a data leak", and an allowlist that ships
   * open is not an allowlist. Checked both when a rule is written and when it
   * fires, because narrowing this list has to stop the rules that already exist.
   *
   * A host matches exactly or as a subdomain (`example.org` covers
   * `hooks.example.org`), and nothing here is a wildcard: `*` is a value, not a
   * pattern, and it will simply never match a host.
   */
  'automations.webhookAllowedHosts': z.string().max(2_000).default(''),
  /**
   * Consecutive failures after which a rule switches itself off.
   *
   * A rule pointing at a host that has gone away does not get better by being
   * retried every minute for a week; it fills the run log, and the one signal
   * that something is wrong drowns in it.
   */
  'automations.maxConsecutiveFailures': z.number().int().min(1).max(100).default(5),
  /**
   * Seconds a webhook POST may take before it counts as failed. Short on
   * purpose: the receiving end is somebody else's server, and a rule that waits
   * a minute for it holds a worker slot the whole time.
   */
  'automations.webhookTimeoutSeconds': z.number().int().min(1).max(60).default(10),
  /** Days an automation run is kept. Zero keeps them for ever. */
  'automations.runRetentionDays': z.number().int().min(0).max(3_650).default(30),

  /**
   * Whether workflow runs execute at all (issue #161, ADR-076).
   *
   * The emergency stop for workflows, for the same reason as the one for
   * automations: a workflow starts agents and spends money, and when one is
   * doing what it should not, the person at the keyboard needs one switch.
   * Off means no run starts, by hand or by itself, and a run in flight stops
   * at its next step. Defaults **off**: nothing begins to run because a
   * version was deployed.
   */
  'workflows.enabled': z.boolean().default(false),
  /**
   * Node attempts one run may make, retries included. A graph may set fewer;
   * the run takes the stricter of the two when it starts.
   */
  'workflows.maxNodeExecutions': z.number().int().min(1).max(1_000).default(200),
  /** Node attempts of one run that may be in flight at once, waiting ones included. */
  'workflows.maxParallelBranches': z.number().int().min(1).max(20).default(5),
  /** Seconds a run may live, waiting included, before it is timed out. */
  'workflows.maxLifetimeSeconds': z
    .number()
    .int()
    .min(60)
    .max(30 * 24 * 3_600)
    .default(7 * 24 * 3_600),
  /**
   * What one run may spend on AI, every agent it starts included, in
   * millionths of a dollar. A graph's own budget can only be lower.
   */
  'workflows.budgetMicroUsdPerRun': z.number().int().min(1_000).max(100_000_000).default(2_000_000),

  /**
   * Whether overview pages compose their text (issue #53, ADR-028).
   *
   * Defaults **on**, and what it switches is only the composing: an overview
   * page always lists its children, because that list is read from the tree and
   * costs nothing. Off means no digest and no paragraph is produced, which is
   * the setting for a deployment that wants the navigation without the spend.
   */
  'overview.enabled': z.boolean().default(true),
  /**
   * Model that writes the digests and the compositions. Null falls back to the
   * deployment's default model.
   *
   * Worth setting to something small: the work is two or three sentences at a
   * time, hundreds of times, and it never needs the model that answers
   * questions about a codebase.
   */
  'overview.modelSlug': z.string().trim().min(1).max(120).nullable().default(null),
  /**
   * How long a page has to stay quiet before its overview is recomposed.
   *
   * Much longer than an automation's debounce, on purpose: nobody is waiting
   * for an overview paragraph, and a page being worked on for an afternoon
   * should cost one composition rather than one per pause for coffee.
   */
  'overview.debounceSeconds': z.number().int().min(30).max(3_600).default(300),
  /**
   * Children a composition may quote. Beyond it the page still lists every
   * child, and the model is not asked: a prompt with two hundred digests in it
   * is expensive, and the paragraph it produces says nothing a list does not.
   */
  'overview.maxChildren': z.number().int().min(5).max(200).default(40),
  /** Characters of a page's own text that reach its digest prompt. */
  'overview.maxPageChars': z.number().int().min(500).max(40_000).default(6_000),
  /**
   * Whether an overview page with no cover gets one drawn from its own
   * composition (ADR-028).
   *
   * Defaults on, but it can do nothing on its own: image generation is off by
   * default and needs a model slug, so this only takes effect in a deployment
   * that has already decided to pay for pictures. Offered once per page, never
   * again, so a removed cover stays removed.
   */
  'overview.generateCovers': z.boolean().default(true),

  /**
   * Whether this workspace may render pages into files (issue #44, ADR-026).
   *
   * Defaults **on**, unlike automations: a render sends nothing out of the
   * deployment and spends no money. It costs CPU on this host and nothing else,
   * and a deployment that cannot afford that turns it off in one place.
   */
  'render.enabled': z.boolean().default(true),
  /**
   * The container image the build runs in. Pandoc, TeX Live and the fonts are
   * all inside it; nothing is installed on the host.
   *
   * Deployment-wide and not workspace-overridable: which images exist on this
   * machine is a fact about the machine, the same reason `ai.pdfExtractor` sits
   * here. Changing it changes what every template can rely on, so a build's
   * input hash cannot see it -- that is what `force` on a render request is for.
   */
  'render.image': z
    .string()
    .min(1)
    .max(300)
    .refine(isContainerImageReference, { message: 'Kein gültiger Name für ein Container-Abbild' })
    .default('pandoc/extra:latest'),
  /**
   * Seconds one build may take before it is killed.
   *
   * A LaTeX run that has not finished in three minutes is usually a template
   * waiting for input on a terminal nobody can type into, and the honest
   * outcome for that is a failed job with the log attached.
   */
  'render.timeoutSeconds': z.number().int().min(10).max(900).default(180),
  /**
   * The largest file one upload may bring (issue #272).
   *
   * A file above the API's own request limit goes into the storage in parts,
   * straight from the client, so this is no longer a technical limit but a
   * decision: 10 GiB by default (Johanna, 2026-11-26), because Stefan's videos
   * are 4 to 5 GB. Deployment-wide for now; a limit per workspace follows
   * once storage use per workspace is visible.
   */
  'attachments.maxUploadBytes': z
    .number()
    .int()
    .min(1_024 * 1_024)
    .max(100 * 1_024 * 1_024 * 1_024)
    .default(10 * 1_024 * 1_024 * 1_024),
  /**
   * How much object storage one workspace may occupy, in bytes; 0 is no limit
   * (issue #272, step 1c).
   *
   * No limit by default (Johanna, 2026-12-10): a number is set once the use
   * per workspace (`/admin/speicher`) shows what one should be. Counted like
   * that page counts: every live file and preview of the workspace. A
   * workspace may set a stricter one for itself and never a looser one
   * (`SETTING_CEILINGS`, with 0 as the loosest value, not the smallest).
   */
  'attachments.workspaceStorageLimitBytes': z
    .number()
    .int()
    .min(0)
    .max(1_024 * 1_024 * 1_024 * 1_024 * 1_024)
    .default(0),
  /** The largest artifact a build may produce, in bytes. */
  'render.maxArtifactBytes': z.number().int().min(100_000).max(500_000_000).default(50_000_000),
  /** Days a finished render job is kept. Zero keeps them for ever. */
  'render.jobRetentionDays': z.number().int().min(0).max(3_650).default(30),

  /**
   * Whether this workspace may build its projects (issue #43, ADR-027).
   *
   * Defaults on, and for the same reason as `render.enabled`: a build sends
   * nothing out of the deployment and spends no money. Editing a project keeps
   * working when it is off; only the compiler stops.
   */
  'projects.enabled': z.boolean().default(true),
  /**
   * The container image a project build runs in. TeX Live, `latexmk`, `biber`
   * and the fonts are inside it; nothing is installed on the host.
   *
   * The same image the page renderer uses, which is not a coincidence worth
   * saving on: `pandoc/extra` already carries a full TeX Live with `latexmk`,
   * all three engines and `biber`, so a deployment that can publish a page as a
   * PDF can build a project with nothing further to pull. A `texlive/texlive`
   * is a perfectly good value here for somebody who wants the distribution
   * without Pandoc.
   *
   * Deployment-wide for the same reason as `render.image`: which images exist
   * on this machine is a fact about the machine. A build's input hash cannot
   * see it, which is what `force` on a build request is for.
   */
  'projects.image': z
    .string()
    .min(1)
    .max(300)
    .refine(isContainerImageReference, { message: 'Kein gültiger Name für ein Container-Abbild' })
    .default('pandoc/extra:latest'),
  /**
   * Seconds one build may take before it is killed.
   *
   * Higher than the render default because a real thesis with a bibliography
   * runs `latexmk` through several passes, and because the first build of a
   * project has no `.aux` files to shorten the second.
   */
  'projects.timeoutSeconds': z.number().int().min(10).max(1_800).default(300),
  /** The largest PDF a build may produce, in bytes. */
  'projects.maxArtifactBytes': z.number().int().min(100_000).max(500_000_000).default(100_000_000),
  /** The largest a single text file in a project may be, in characters. */
  'projects.maxFileChars': z.number().int().min(1_000).max(5_000_000).default(2_000_000),
  /** How many paths one project may hold, assets included. */
  'projects.maxFiles': z.number().int().min(1).max(5_000).default(500),
  /** Days a finished build is kept. Zero keeps them for ever. */
  'projects.buildRetentionDays': z.number().int().min(0).max(3_650).default(30),

  /*
   * Retention periods (issue #150 stage 3, ADR-132). Each one is applied by
   * the nightly `apply-retention` sweep, or by `prune-snapshots` for the
   * weekly versions, and each one defaults to 0: keep for ever, which is
   * exactly what the deployment did before the setting existed. The legal
   * periods are the deployment owner's decision; these are the mechanism.
   * Deployment-wide, because how long a deployment keeps data is a promise
   * it makes, not a preference of one workspace.
   */
  /**
   * Days after expiry before an expired session and an expired Better Auth
   * verification value (password reset, e-mail check) are deleted. Neither can
   * be used once it expired; what the row still holds is an IP address, a
   * user agent or an address.
   */
  'retention.expiredSessionDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days after revocation or expiry before a dead credential is deleted: API
   * tokens, OAuth access and refresh tokens, page shares and public links.
   * Until then the person and the admins can still read when it ended.
   */
  'retention.revokedAccessDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days an `audit_log` entry is kept. It is the record of who changed
   * memberships, shares and settings, and the only record that a page was
   * deleted for good; its metadata can hold titles and file names.
   */
  'retention.auditLogDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days a finished or cancelled account deletion's receipt
   * (`account_deletion`) is kept. The register a restore re-applies
   * deletions from is a separate table and is never pruned by this.
   */
  'retention.deletionReceiptDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days a processed `outbox_event` row is kept. Rows still waiting are never
   * touched; a processed one has done its work and holds ids only.
   */
  'retention.outboxDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days the timeline of a finished AI run (`ai_run_event`) is kept. The run
   * row itself stays with its usage figures; the prompt and answer text have
   * their own period, `ai.runPayloadRetentionDays`.
   */
  'retention.aiRunEventDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days after its last message before an AI chat is deleted for good, the way
   * its owner deletes it: messages and files go, its runs stay as usage rows
   * without their text. Archived chats count like any other.
   */
  'retention.inactiveChatDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days after which the weekly versions of a page are deleted. Only the tier
   * older than `activity.snapshotRetentionDailyDays` is touched, so a value
   * below that acts as that value. The newest version of every page always
   * stays, and so do `MANUAL` versions and those an agent's write journal
   * still points at.
   */
  'retention.weeklySnapshotDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days a page stays in the trash before it is deleted for good, with its
   * sub-pages and files, as the "Endgültig löschen" button would. Memory
   * workspaces keep their own clock (`memory.retentionDays`).
   */
  'retention.trashDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Days the row of a deleted file is kept. Its bytes and its text go at the
   * moment it is deleted; what the row still holds is the file name, size and
   * type, which a page's history and the audit log can name.
   */
  'retention.deletedFileDays': z.number().int().min(0).max(3_650).default(0),
  /**
   * Lets the Android debug build hand in a key without a hardware attestation
   * (issue #438, ADR-140), never the release build. Off; browser only
   * (`SETTING_BROWSER_ONLY`); off again takes every debug key.
   */
  'apps.debugAttestationAllowed': z.boolean().default(false),
});

export type Settings = z.infer<typeof settingsSchema>;

/**
 * The semantic half of search, as the running deployment has it set.
 *
 * Lives here rather than in either composition root because both of them need
 * exactly this reading: the API searches with it and the worker writes with
 * it, and a deployment that embedded under one model and searched under
 * another would return nothing while looking perfectly healthy. `null` is the
 * ordinary "off" answer, not an error: search then behaves as it always did.
 *
 * The return shape is what `HybridSearchAdapter` in `@exocortex/database`
 * declares as `SemanticOptions`; this package cannot import it (contracts is a
 * leaf), so the two are matched structurally at the call sites.
 */
export function semanticSearchOptions(
  settings: Settings,
): { model: string; weight: number } | null {
  if (!settings['search.semanticEnabled']) return null;
  return {
    model: settings['search.embeddingModelSlug'],
    weight: settings['search.semanticWeightPercent'] / 100,
  };
}

export const SETTING_KEYS = Object.keys(settingsSchema.shape) as readonly (keyof Settings)[];
export const settingKeySchema = z.enum(SETTING_KEYS as [keyof Settings, ...(keyof Settings)[]]);
export type SettingKey = z.infer<typeof settingKeySchema>;

/**
 * Where a setting may be set (issue #52, ADR-023).
 *
 * `deployment` is the old behaviour and stays the default reading of a key:
 * one value for the installation, changed by a global admin. `workspace` marks
 * a key a workspace OWNER or ADMIN may override for their own area, because it
 * describes a way of working rather than a property of the deployment.
 *
 * The line between the two is not "how risky is it" but "who can answer it".
 * A prompt, a model, a budget: the person running that workspace knows what
 * they want and lives with the result. Whether semantic search is on, which
 * PDF engine exists, how long the agent journal is kept: nobody working inside
 * a single workspace can answer that, because it is a fact about the machine.
 */
export type SettingScope = 'deployment' | 'workspace';

/**
 * The scope of every key. Exhaustive by construction: `satisfies` makes a new
 * key in `settingsSchema` a type error here until somebody decides what it is,
 * which is the whole point -- an unclassified key silently defaulting to
 * "overridable" is how a budget ceiling gets handed to the wrong person.
 *
 * Three groups are deployment-wide for reasons that are written down elsewhere
 * and must not be quietly reversed here:
 *
 * - `search.*`: ADR-020 wants one vector space. Index and query have to agree
 *   on the model, so splitting this group across scopes would produce empty
 *   result lists that look exactly like a healthy deployment.
 * - `entities.*`: `entities.databaseId` is documented as one per deployment,
 *   because an entity is a thing in the world and the same host known under
 *   two names in two workspaces is the failure that layer exists to prevent.
 * - `mcp.*` and `agents.journalRetentionDays`: these decide what agents may do
 *   and how long the evidence of what they did is kept. Same reason
 *   `/api/admin/settings` is out of reach of a tool.
 *
 * The two page-size keys under `agents.*` are the exception to that last one
 * and are overridable, because they are not about authority: how large a page
 * may grow before an agent is warned off it is a fact about what a workspace
 * keeps. A memory area of session notes and a curated brain disagree about it,
 * and the ceiling means a workspace can only ever be stricter than the
 * deployment (issue #118).
 */
export const SETTING_SCOPES = {
  'ai.enabled': 'deployment',
  'ai.defaultModelSlug': 'workspace',
  'ai.systemPrompt': 'workspace',
  'ai.maxOutputTokens': 'workspace',
  'ai.timeoutMs': 'workspace',
  'ai.maxRunMs': 'workspace',
  'ai.budgetMicroUsdPerRun': 'workspace',
  'ai.toolsEnabled': 'workspace',
  'ai.semanticToolRouting': 'workspace',
  // The kill switch is the deployment's: a workspace must not be able to
  // turn back on what the deployment stopped (issue #108).
  'ai.decisionsEnabled': 'deployment',
  'ai.mutatingToolsEnabled': 'workspace',
  'ai.untrustedContentPolicy': 'workspace',
  'ai.autonomyReview': 'workspace',
  'ai.writeMode': 'workspace',
  'ai.maxToolIterations': 'workspace',
  'ai.visionEnabled': 'workspace',
  'ai.visionMaxImagesPerRun': 'workspace',
  'ai.fillMaxRowsPerRun': 'workspace',
  'ai.sendImagesToModel': 'workspace',
  'ai.pageContextEnabled': 'workspace',
  'ai.pageContextMaxChars': 'workspace',
  'ai.maxPinnedSources': 'workspace',
  'ai.pinnedContextMaxChars': 'workspace',
  'ai.compactionThresholdPercent': 'workspace',
  'ai.compactionKeepRecentMessages': 'workspace',
  'ai.compactionModelSlug': 'workspace',
  // Which providers may serve a request is a decision about the account that
  // pays and the data it sends, and it is made once per deployment.
  'ai.providerRouting': 'deployment',
  // Falling back pays the deployment's OpenRouter account, so it is the
  // deployment's decision.
  'ai.subscriptionFallback': 'deployment',
  // Data retention is a promise the deployment makes, not a preference.
  'ai.runPayloadRetentionDays': 'deployment',
  'ai.pdfExtractionEnabled': 'workspace',
  // Which engine exists is a fact about the machine (a container or not).
  'ai.pdfExtractor': 'deployment',
  'ai.pdfExtractorFallbackEnabled': 'deployment',
  'ai.pdfExtractionModelSlug': 'workspace',
  'ai.pdfMaxBytes': 'workspace',
  'ai.officeExtractionEnabled': 'workspace',
  'ai.officeMaxBytes': 'workspace',
  'ai.imageGenerationEnabled': 'workspace',
  'ai.imageModelSlug': 'workspace',
  /**
   * A workspace may switch web research off for itself, and a deployment that
   * switches it off switches every workspace off with it (`SETTING_CEILINGS`).
   * It may not switch it on against a deployment that said no: whether this
   * host reaches out to the open web at all is a fact about the host.
   */
  'ai.webResearchEnabled': 'workspace',
  'ai.webResearchMaxChars': 'workspace',
  'ai.webResearchMaxFetchesPerRun': 'workspace',
  'ai.webSearchMaxResults': 'workspace',
  /** Like `ai.webResearchEnabled`: a workspace may only switch it off. */
  'ai.webStealthFetchEnabled': 'workspace',
  /** Whether voice messages exist at all is a fact about the host (ADR-136). */
  'ai.transcriptionAllowed': 'deployment',
  /**
   * Who pays for a workspace's voice messages is its owner's or admin's
   * decision, off unless they switch it on (ADR-136). The deployment's
   * `ai.transcriptionAllowed` is the ceiling, read beside it, because a
   * ceiling on this key would also be its default and switch every
   * workspace on at once.
   */
  'ai.transcriptionEnabled': 'workspace',
  'ai.transcriptionModel': 'deployment',
  'ai.transcriptionProviderRouting': 'deployment',
  /** Which hosts this deployment talks to is a fact about the host, not a workspace's choice. */
  'ai.externalMcpEnabled': 'deployment',
  /**
   * Which providers may see a workspace's content (issue #406, stage 4): a
   * workspace's owner or admin may switch one off for it, never on against
   * the deployment (`SETTING_CEILINGS`).
   */
  'ai.providerOpenrouterAllowed': 'workspace',
  'ai.providerSyntheticAllowed': 'workspace',
  'ai.providerClineAllowed': 'workspace',
  'ai.externalMcpTimeoutSeconds': 'deployment',
  'memory.enabled': 'deployment',
  'memory.captureModelSlug': 'workspace',
  'memory.captureMinChars': 'workspace',
  'memory.captureGateShadow': 'workspace',
  'memory.recallMaxChars': 'workspace',
  'memory.recallMaxResults': 'workspace',
  'memory.retentionDays': 'workspace',
  'memory.consolidationEnabled': 'workspace',
  'memory.consolidationModelSlug': 'workspace',
  // How much work one nightly run does is load on this host, not a preference.
  'memory.consolidationProjectsPerRun': 'deployment',
  'memory.consolidationNotesPerProject': 'deployment',
  'memory.factHalfLifeDays': 'workspace',
  'memory.factConfidenceFloor': 'workspace',
  'memory.recallFactLimit': 'workspace',
  'memory.mailboxEnabled': 'workspace',
  'memory.messageExpiryDays': 'workspace',
  'memory.recallMessageLimit': 'workspace',
  'entities.enabled': 'deployment',
  'entities.databaseId': 'deployment',
  'entities.minAliasLength': 'deployment',
  'entities.maxMentionsPerDocument': 'deployment',
  'entities.candidatesEnabled': 'deployment',
  'entities.candidateThreshold': 'deployment',
  'entities.recallProfileEnabled': 'deployment',
  'search.semanticEnabled': 'deployment',
  'search.embeddingModelSlug': 'deployment',
  'search.semanticWeightPercent': 'deployment',
  // Whose text goes to the decision engine is the workspace's question.
  'search.rerankShadow': 'workspace',
  'mcp.enabled': 'deployment',
  'mcp.maxSearchResults': 'deployment',
  'mcp.writeConfirmationRequired': 'deployment',
  'calendar.remindersEnabled': 'workspace',
  'calendar.reminderLeadMinutes': 'workspace',
  'calendar.reminderAllDayHour': 'workspace',
  'calendar.timeZone': 'workspace',
  // One mail per person covers every workspace they are in, so the hour it
  // goes out cannot be a workspace's answer (issue #106).
  'notifications.digestHour': 'deployment',
  'notifications.digestTimeZone': 'deployment',
  'notifications.commentMailDebounceMinutes': 'deployment',
  'activity.editSessionSnapshotsEnabled': 'deployment',
  'activity.editSessionSnapshotIntervalMinutes': 'deployment',
  /**
   * How long a workspace keeps its pages' versions is a workspace's choice,
   * below the deployment's: the deployment pays for the storage, so its
   * number is a ceiling (`SETTING_CEILINGS`). Whether thinning deletes at all
   * stays the deployment's, like the sampler.
   */
  'activity.snapshotRetentionFullDays': 'workspace',
  'activity.snapshotRetentionDailyDays': 'workspace',
  'activity.snapshotRetentionDryRun': 'deployment',
  'agents.journalRetentionDays': 'deployment',
  'agents.largePageChars': 'workspace',
  'agents.oversizedPageChars': 'workspace',
  /**
   * A workspace may switch its own automations off, and a deployment that
   * switches them off switches every workspace off with it (`SETTING_CEILINGS`
   * below). It may not switch them *on* against a deployment that said no,
   * which is the whole point of a ceiling on a boolean.
   */
  'automations.enabled': 'workspace',
  /** Where data may leave the deployment is never a workspace's decision. */
  'automations.webhookAllowedHosts': 'deployment',
  'automations.maxConsecutiveFailures': 'deployment',
  'automations.webhookTimeoutSeconds': 'deployment',
  'automations.runRetentionDays': 'deployment',
  /**
   * A workspace may switch its own workflows off and narrow every limit, and
   * a deployment that switches them off or lowers a limit pulls every
   * workspace with it (`SETTING_CEILINGS`).
   */
  'workflows.enabled': 'workspace',
  'workflows.maxNodeExecutions': 'workspace',
  'workflows.maxParallelBranches': 'workspace',
  'workflows.maxLifetimeSeconds': 'workspace',
  'workflows.budgetMicroUsdPerRun': 'workspace',
  /**
   * A workspace may switch its own overviews off, and a deployment that
   * switches them off switches every workspace off with it.
   */
  'overview.enabled': 'workspace',
  'overview.modelSlug': 'workspace',
  /** How often this host pays for a composition is load on the host. */
  'overview.debounceSeconds': 'deployment',
  'overview.maxChildren': 'deployment',
  'overview.maxPageChars': 'deployment',
  'overview.generateCovers': 'workspace',
  /**
   * A workspace may switch its own rendering off, and a deployment that
   * switches it off switches every workspace off with it.
   */
  'render.enabled': 'workspace',
  /** Which container images exist is a fact about the machine. */
  'render.image': 'deployment',
  'render.timeoutSeconds': 'deployment',
  'render.maxArtifactBytes': 'deployment',
  /** What a file may cost the deployment's storage is the deployment's call. */
  'attachments.maxUploadBytes': 'deployment',
  /**
   * The deployment's number is a ceiling every workspace stays under; a
   * workspace may only hold itself to less (issue #272, step 1c).
   */
  'attachments.workspaceStorageLimitBytes': 'workspace',
  'render.jobRetentionDays': 'deployment',
  /**
   * A workspace may switch its own project builds off, and a deployment that
   * switches them off switches every workspace off with it.
   */
  'projects.enabled': 'workspace',
  /** Which container images exist is a fact about the machine. */
  'projects.image': 'deployment',
  'projects.timeoutSeconds': 'deployment',
  'projects.maxArtifactBytes': 'deployment',
  'projects.maxFileChars': 'deployment',
  'projects.maxFiles': 'deployment',
  'projects.buildRetentionDays': 'deployment',
  // Retention is a promise the deployment makes, not a preference (ADR-132).
  'retention.expiredSessionDays': 'deployment',
  'retention.revokedAccessDays': 'deployment',
  'retention.auditLogDays': 'deployment',
  'retention.deletionReceiptDays': 'deployment',
  'retention.outboxDays': 'deployment',
  'retention.aiRunEventDays': 'deployment',
  'retention.inactiveChatDays': 'deployment',
  'retention.weeklySnapshotDays': 'deployment',
  'retention.trashDays': 'deployment',
  'retention.deletedFileDays': 'deployment',
  /** Which builds of the app may hold a key is a fact about the installation (ADR-140). */
  'apps.debugAttestationAllowed': 'deployment',
} satisfies Record<SettingKey, SettingScope>;

/** A key a workspace may override. Derived from `SETTING_SCOPES`, not repeated. */
export type WorkspaceSettingKey = {
  [K in SettingKey]: (typeof SETTING_SCOPES)[K] extends 'workspace' ? K : never;
}[SettingKey];

export const WORKSPACE_SETTING_KEYS = SETTING_KEYS.filter(
  (key) => SETTING_SCOPES[key] === 'workspace',
) as readonly WorkspaceSettingKey[];

export const workspaceSettingKeySchema = z.enum(
  WORKSPACE_SETTING_KEYS as [WorkspaceSettingKey, ...WorkspaceSettingKey[]],
);

/**
 * Keys where the deployment value is a ceiling, not a starting point.
 *
 * Every one of these buys something that costs money, time or memory on this
 * host. A workspace may spend less than the deployment allows, never more.
 *
 * The clamp happens while resolving, not while writing, and that ordering is
 * the point: when a global admin lowers the ceiling later, every workspace
 * follows on the next read. Writing also rejects an over-value, but only so
 * the form can say so -- the resolve-time clamp is what actually holds.
 *
 * A boolean is clamped the same way, with `false` as the floor: a workspace may
 * switch a capability off for itself, and a deployment that switched it off
 * switches it off everywhere. Without that, the deployment-wide emergency stop
 * for automations would be one a workspace could simply override.
 */
export const SETTING_CEILINGS: readonly WorkspaceSettingKey[] = [
  'automations.enabled',
  'workflows.enabled',
  'workflows.maxNodeExecutions',
  'workflows.maxParallelBranches',
  'workflows.maxLifetimeSeconds',
  'workflows.budgetMicroUsdPerRun',
  'overview.enabled',
  'render.enabled',
  'projects.enabled',
  'ai.maxOutputTokens',
  'ai.timeoutMs',
  'ai.maxRunMs',
  'ai.budgetMicroUsdPerRun',
  'ai.maxToolIterations',
  'ai.untrustedContentPolicy',
  'ai.autonomyReview',
  'ai.writeMode',
  'ai.visionMaxImagesPerRun',
  'ai.fillMaxRowsPerRun',
  'ai.pageContextMaxChars',
  'ai.maxPinnedSources',
  'ai.pinnedContextMaxChars',
  'ai.pdfMaxBytes',
  'ai.officeMaxBytes',
  'ai.webResearchEnabled',
  'ai.semanticToolRouting',
  /* Which providers may see the content: a workspace may only switch one off. */
  'ai.providerOpenrouterAllowed',
  'ai.providerSyntheticAllowed',
  'ai.providerClineAllowed',
  'ai.webResearchMaxChars',
  'ai.webResearchMaxFetchesPerRun',
  'ai.webSearchMaxResults',
  'ai.webStealthFetchEnabled',
  'memory.recallMaxChars',
  'memory.recallMaxResults',
  /*
   * Lower is stricter for both, so the clamp reads the right way round: a
   * workspace may warn and refuse earlier than the deployment does, never
   * later. A deployment that tightens its own number pulls every workspace
   * that had set a laxer one down with it on the next write (issue #118).
   */
  'agents.largePageChars',
  'agents.oversizedPageChars',
  /*
   * Higher keeps more and costs the deployment more, so a workspace may keep
   * its versions for a shorter time than the deployment does, never longer
   * (issue #235).
   */
  'activity.snapshotRetentionFullDays',
  'activity.snapshotRetentionDailyDays',
  /*
   * The storage the deployment pays for (issue #272, step 1c). Its 0 means no
   * limit, so the clamp reads it as the loosest value (`clampToCeiling`).
   */
  'attachments.workspaceStorageLimitBytes',
];

const CEILING_KEYS = new Set<string>(SETTING_CEILINGS);

/**
 * Workspace-scoped keys whose per-workspace value only a deployment admin
 * sets, changes or removes (issue #272, step 1d; ADR-023 amendment).
 *
 * The scope still resolves as for any workspace key: a row per workspace,
 * the deployment's value as the ceiling. What differs is who writes the row.
 * A workspace's own settings show the value and refuse to touch it
 * (`setting_admin_only`), for its owner and an admin alike; the one way in is
 * the key's own admin route, which says so with `heldBy: 'admin'`. Without
 * this, an owner could remove the limit an admin set for their workspace and
 * fall back to the deployment's, which is no limit by default.
 */
export const SETTING_ADMIN_HELD: readonly WorkspaceSettingKey[] = [
  /* What a workspace may cost the deployment's storage (Johanna, 2026-12-11). */
  'attachments.workspaceStorageLimitBytes',
];

const ADMIN_HELD_KEYS = new Set<string>(SETTING_ADMIN_HELD);

/**
 * Keys an admin changes only at the browser, never with a token of any scope
 * (issue #438): they widen what may decide in a person's name. The settings
 * route refuses them otherwise with `setting_browser_only`.
 */
export const SETTING_BROWSER_ONLY: readonly SettingKey[] = ['apps.debugAttestationAllowed'];

/** Whether a workspace's own value of `key` is an admin's to write, not the workspace's. */
export function isAdminHeldSetting(key: string): boolean {
  return ADMIN_HELD_KEYS.has(key);
}

/**
 * Keys whose values are ordered words rather than numbers, strictest first.
 *
 * A ceiling only means something on a value that can be compared, and a plain
 * string cannot be. Numbers and booleans compare themselves; an enum needs
 * somebody to say which end is the strict one, and this is where that is said.
 * A key listed in `SETTING_CEILINGS` but not comparable at all silently passes
 * through, which is why this table exists next to the clamp rather than inside
 * the schema.
 */
export const SETTING_VALUE_RANKS: Readonly<Partial<Record<SettingKey, readonly string[]>>> = {
  'ai.untrustedContentPolicy': AI_MUTATION_POLICIES,
  'ai.autonomyReview': AI_AUTONOMY_REVIEW_MODES,
  'ai.writeMode': AI_WRITE_MODES,
};

/** The inclusive bounds of one numeric setting. */
export interface SettingNumberRange {
  readonly min: number;
  readonly max: number;
}

/**
 * The bounds of every numeric setting, read off `settingsSchema` itself.
 *
 * The admin form needs them twice -- as `min`/`max` on the input, so the
 * browser refuses an out-of-range value before it is ever sent, and as the
 * range printed in the help text. Deriving them here means neither copy can
 * drift from the schema the API actually validates against (issue #27).
 */
export const SETTING_NUMBER_RANGES: Readonly<Partial<Record<SettingKey, SettingNumberRange>>> =
  Object.fromEntries(
    SETTING_KEYS.flatMap((key) => {
      const inner = settingsSchema.shape[key].unwrap();
      if (!(inner instanceof z.ZodNumber)) return [];
      const { minValue, maxValue } = inner;
      if (minValue === null || maxValue === null) return [];
      return [[key, { min: minValue, max: maxValue }] as const];
    }),
  );

/**
 * What a stored 0 means for the numeric settings where 0 is no amount at all
 * (issue #202): a retention that never clears, a half-life with no decay.
 *
 * Listed by key rather than read off a `*Days` suffix, because other day
 * counts know no such zero. The form shows these as a switch beside the
 * number, so nobody reads 0 as "delete at once"; storage and API keep the 0.
 */
export type SettingZeroMeaning = 'unlimited' | 'noDecay';

export const SETTING_ZERO_MEANS: Readonly<Partial<Record<SettingKey, SettingZeroMeaning>>> = {
  'ai.runPayloadRetentionDays': 'unlimited',
  'memory.retentionDays': 'unlimited',
  'agents.journalRetentionDays': 'unlimited',
  'automations.runRetentionDays': 'unlimited',
  'render.jobRetentionDays': 'unlimited',
  'projects.buildRetentionDays': 'unlimited',
  'memory.factHalfLifeDays': 'noDecay',
  'attachments.workspaceStorageLimitBytes': 'unlimited',
  'retention.expiredSessionDays': 'unlimited',
  'retention.revokedAccessDays': 'unlimited',
  'retention.auditLogDays': 'unlimited',
  'retention.deletionReceiptDays': 'unlimited',
  'retention.outboxDays': 'unlimited',
  'retention.aiRunEventDays': 'unlimited',
  'retention.inactiveChatDays': 'unlimited',
  'retention.weeklySnapshotDays': 'unlimited',
  'retention.trashDays': 'unlimited',
  'retention.deletedFileDays': 'unlimited',
};

/**
 * What switching "unlimited" off gives a setting whose default is the 0
 * itself, when 30 of its unit would be nonsense: 30 bytes of storage are no
 * limit anybody means.
 */
const ZERO_MEANS_LIMITED: Readonly<Partial<Record<SettingKey, number>>> = {
  'attachments.workspaceStorageLimitBytes': 10 * 1_024 * 1_024 * 1_024,
};

/** The amount a setting of `SETTING_ZERO_MEANS` gets back when its switch goes off. */
const ZERO_MEANS_FALLBACK = 30;

/**
 * The value a zero-meaning setting takes when somebody switches "unlimited"
 * off: its default, unless that default is the 0 itself, then 30.
 */
export function limitedValueOf(key: SettingKey): number {
  const fallback: unknown = settingsSchema.shape[key].parse(undefined);
  if (typeof fallback === 'number' && fallback !== 0) return fallback;
  return ZERO_MEANS_LIMITED[key] ?? ZERO_MEANS_FALLBACK;
}

/**
 * Environment variables that seed a setting when its row is absent. The `.env`
 * file stays the bootstrap configuration; the database overrides it at runtime.
 */
export const SETTING_ENV_MAP: Readonly<Partial<Record<SettingKey, string>>> = {
  'ai.defaultModelSlug': 'OPENROUTER_DEFAULT_MODEL',
};

/**
 * Merges defaults, environment, deployment rows and workspace rows into one
 * validated object (ADR-013, extended for scopes by ADR-023).
 *
 * Four layers now, in this order: zod defaults < environment < `setting` rows <
 * `workspace_setting` rows. The fourth is optional and is the only one that
 * ever depends on who is asking; without it this behaves exactly as it did
 * before, which is what every deployment-wide caller still wants.
 *
 * A row whose value fails validation is dropped with the key reported in
 * `invalidKeys` rather than throwing, so one bad hand-edited row can never stop
 * a process from booting.
 */
export function resolveSettings(input: {
  rows: readonly { key: string; value: unknown }[];
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * The workspace's own overrides. A key that is absent here is inherited --
   * there is deliberately no third state in the table, because "set to the
   * same value as the deployment" and "not set" have to stay distinguishable
   * without a sentinel nobody remembers the meaning of.
   */
  workspaceRows?: readonly { key: string; value: unknown }[];
}): { settings: Settings; invalidKeys: SettingKey[]; overriddenKeys: WorkspaceSettingKey[] } {
  const candidate: Record<string, unknown> = {};

  for (const [settingKey, envVariable] of Object.entries(SETTING_ENV_MAP)) {
    const envValue = input.env?.[envVariable];
    if (envValue !== undefined && envValue.length > 0) {
      candidate[settingKey] = envValue;
    }
  }

  for (const row of input.rows) {
    if ((SETTING_KEYS as readonly string[]).includes(row.key)) {
      candidate[row.key] = row.value;
    }
  }

  const invalidKeys: SettingKey[] = [];
  const parsed = settingsSchema.safeParse(candidate);
  let settings: Settings;
  if (parsed.success) {
    settings = parsed.data;
  } else {
    for (const key of Object.keys(candidate)) {
      if (!(SETTING_KEYS as readonly string[]).includes(key)) continue;
      const shape = settingsSchema.shape[key as SettingKey];
      const fieldResult = shape.safeParse(candidate[key]);
      if (!fieldResult.success) {
        // Narrowed by the guard above: only a known key ever gets this far, which
        // is what lets the admin API report these as settings rather than strings.
        invalidKeys.push(key as SettingKey);
        delete candidate[key];
      }
    }
    // Every remaining value has already been validated individually, so this
    // second parse can only fail if `settingsSchema` itself is inconsistent.
    settings = settingsSchema.parse(candidate);
  }

  const overriddenKeys = applyWorkspaceOverrides({
    settings,
    rows: input.workspaceRows ?? [],
    invalidKeys,
  });

  return { settings, invalidKeys, overriddenKeys };
}

/**
 * Lays a workspace's rows over an already resolved deployment configuration.
 *
 * Applied key by key onto the finished object rather than merged into the
 * candidate and re-parsed, for two reasons. The deployment value has to survive
 * as the ceiling to clamp against, which a merge would have thrown away. And
 * every field of `settingsSchema` validates independently, so a per-key parse
 * is exactly as strict as a whole-object one while letting a single bad row be
 * dropped the same way a bad deployment row is.
 *
 * Mutates `settings` and `invalidKeys` and returns what it actually changed.
 */
function applyWorkspaceOverrides(input: {
  settings: Settings;
  rows: readonly { key: string; value: unknown }[];
  invalidKeys: SettingKey[];
}): WorkspaceSettingKey[] {
  const overriddenKeys: WorkspaceSettingKey[] = [];
  const writable = input.settings as Record<string, unknown>;

  for (const row of input.rows) {
    // A key that lost its `workspace` scope since the row was written is
    // ignored rather than reported: the row is stale, not wrong, and the
    // deployment value is the right answer for it now.
    if (!(WORKSPACE_SETTING_KEYS as readonly string[]).includes(row.key)) continue;
    const key = row.key as WorkspaceSettingKey;
    const result = settingsSchema.shape[key].safeParse(row.value);
    if (!result.success) {
      input.invalidKeys.push(key);
      continue;
    }

    const value = result.data;
    const ceiling = writable[key];
    const clamped = CEILING_KEYS.has(key) ? clampToCeiling(key, value, ceiling) : value;
    writable[key] = clamped;
    overriddenKeys.push(key);
  }

  return overriddenKeys;
}

/**
 * A workspace value held under the deployment's.
 *
 * Numbers take the smaller of the two; booleans take the conjunction, which is
 * the same statement for a value that is only ever "allowed" or "not". An
 * ordered enum (`SETTING_VALUE_RANKS`) takes whichever of the two sits further
 * towards the strict end. Any other type passes through: a ceiling on a free
 * string would have to mean something before it could be enforced, and none of
 * them do.
 */
function clampToCeiling(key: SettingKey, value: unknown, ceiling: unknown): unknown {
  if (typeof value === 'number' && typeof ceiling === 'number') {
    // A 0 that means "no limit" is the loosest value there is, not the
    // smallest: a deployment without a limit leaves the workspace's, and a
    // workspace asking for none gets the deployment's.
    if (SETTING_ZERO_MEANS[key] === 'unlimited') {
      if (ceiling === 0) return value;
      if (value === 0) return ceiling;
    }
    return Math.min(value, ceiling);
  }
  if (typeof value === 'boolean' && typeof ceiling === 'boolean') return value && ceiling;

  const ranks = SETTING_VALUE_RANKS[key];
  if (ranks !== undefined && typeof value === 'string' && typeof ceiling === 'string') {
    const valueRank = ranks.indexOf(value);
    const ceilingRank = ranks.indexOf(ceiling);
    if (valueRank === -1 || ceilingRank === -1) return value;
    return valueRank <= ceilingRank ? value : ceiling;
  }
  return value;
}

/**
 * Whether a workspace value is looser than the deployment's for a key whose
 * deployment value is a ceiling. The write-time twin of the clamp above, so a
 * form refuses exactly what resolving would have cut down.
 */
export function exceedsSettingCeiling(key: SettingKey, value: unknown, ceiling: unknown): boolean {
  // Numbers only, as before: a boolean or an ordered word is clamped while
  // resolving and never refused here.
  if (typeof value !== 'number' || typeof ceiling !== 'number') return false;
  if (!CEILING_KEYS.has(key)) return value > ceiling;
  return clampToCeiling(key, value, ceiling) !== value;
}

export const settingsResponseSchema = z.object({
  settings: settingsSchema,
  /**
   * Stored rows that failed validation and are therefore being ignored, the
   * running deployment using the default in their place.
   *
   * Dropping them rather than throwing is deliberate (see `resolveSettings`): one
   * hand-edited row must never stop a process from booting. But until this list
   * reached the admin area, the only trace was a log line, so the form showed a
   * default while the table held something else and said nothing about it
   * (issue #27). Empty is the ordinary case.
   */
  invalidKeys: z.array(settingKeySchema),
});
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

/**
 * A genuine partial: keys the caller did not send stay absent.
 *
 * `settingsSchema.partial()` cannot be used here. Zod keeps each field's
 * `.default()` inside the resulting optional, so parsing
 * `{ 'ai.maxToolIterations': 6 }` returns all twenty keys filled with their
 * defaults. `SettingsService.update` writes one row per key it receives, so a
 * single edit would materialize every default as an explicit `setting` row and
 * pin `ai.defaultModelSlug` to `null`, silently shadowing
 * `OPENROUTER_DEFAULT_MODEL` -- destroying exactly the defaults < env < database
 * order ADR-013 promises. Unwrapping the default before making the field
 * optional keeps absent keys absent while still validating present values.
 */
type UpdateSettingsShape = {
  [K in SettingKey]: z.ZodOptional<ReturnType<(typeof settingsSchema.shape)[K]['unwrap']>>;
};

// `Object.fromEntries` widens the keys to `string` and collapses the values into
// a union, so the per-key mapping has to be restated for the type system. The
// double assertion is the narrowing TypeScript asks for; `UpdateSettingsShape`
// is derived from `settingsSchema.shape` itself, so it cannot drift from the
// runtime shape built directly above it, and the tests in `settings.test.ts`
// pin the resulting parse behaviour.
const updateSettingsShape = Object.fromEntries(
  SETTING_KEYS.map((key) => [key, settingsSchema.shape[key].unwrap().optional()]),
) as unknown as UpdateSettingsShape;

export const updateSettingsRequestSchema = z.object(updateSettingsShape);
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;

/**
 * A workspace's own patch: the overridable keys, plus the list to unset.
 *
 * `reset` exists because "no override" cannot be expressed as a value. Several
 * keys are nullable, so `null` already means something (`ai.defaultModelSlug:
 * null` is "fall back to the env default"), and sending a key at all creates
 * the row. Unsetting is therefore a separate verb over a separate list, which
 * is also the shape the delete has in the database.
 *
 * Same real-partial construction as `updateSettingsRequestSchema` above, and
 * for the same reason: `settingsSchema.partial()` would fill every absent key
 * with its default and write a full set of override rows on the first save.
 */
type UpdateWorkspaceSettingsShape = {
  [K in WorkspaceSettingKey]: z.ZodOptional<ReturnType<(typeof settingsSchema.shape)[K]['unwrap']>>;
};

const updateWorkspaceSettingsShape = Object.fromEntries(
  WORKSPACE_SETTING_KEYS.map((key) => [key, settingsSchema.shape[key].unwrap().optional()]),
) as unknown as UpdateWorkspaceSettingsShape;

export const updateWorkspaceSettingsRequestSchema = z
  .object({
    ...updateWorkspaceSettingsShape,
    reset: z.array(workspaceSettingKeySchema).max(WORKSPACE_SETTING_KEYS.length).optional(),
  })
  .refine((patch) => (patch.reset ?? []).every((key) => !Object.hasOwn(patch, key)), {
    message: 'A key cannot be set and reset in the same request',
  });
export type UpdateWorkspaceSettingsRequest = z.infer<typeof updateWorkspaceSettingsRequestSchema>;

/**
 * What a workspace sees of its own configuration.
 *
 * Three lists rather than one object, because "what is in force here" and
 * "what did we decide here" are different questions and the form needs both:
 * `settings` is the effective answer after the four layers and the ceilings,
 * `overriddenKeys` is what this workspace has actually set, and
 * `deploymentSettings` is what it would fall back to on reset. Without the
 * third, a reset button cannot say what it would do.
 */
export const workspaceSettingsResponseSchema = z.object({
  settings: settingsSchema,
  deploymentSettings: settingsSchema,
  overriddenKeys: z.array(workspaceSettingKeySchema),
  /** The keys this workspace is allowed to touch at all. Derived, but sent so the form cannot drift. */
  editableKeys: z.array(workspaceSettingKeySchema),
  /**
   * Keys the workspace sees but only a deployment admin sets for it
   * (`SETTING_ADMIN_HELD`, issue #272 step 1d). Never in `editableKeys`.
   */
  adminHeldKeys: z.array(workspaceSettingKeySchema),
  invalidKeys: z.array(settingKeySchema),
});
export type WorkspaceSettingsResponse = z.infer<typeof workspaceSettingsResponseSchema>;
