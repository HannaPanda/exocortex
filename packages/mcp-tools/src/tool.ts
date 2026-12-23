import { z } from 'zod';

import {
  type AttachmentTrust,
  combineAttachmentTrust,
  type ExcerptAttachmentTrust,
  type ForeignText,
  type ToolDomain,
  type ToolSourceFacts,
  type ToolWriteClass,
  type UntrustedOrigin,
} from '@exocortex/contracts';

import { type ExocortexApiClient } from './client.js';

/**
 * Where a tool is offered.
 *
 * `mcp` is the full catalogue an agent gets, over stdio or over the HTTP
 * endpoint. `ai` is the built-in tool loop in the worker. `research` is the
 * two-tool surface ChatGPT's deep research connector insists on: it requires
 * tools named exactly `search` and `fetch` and works badly when it is handed
 * dozens of others, so it gets a deliberately tiny catalogue of its own.
 * `memory` is the same argument applied to an ordinary chat connector: three
 * tools (`recall`, `remember`, `fetch`) that make eXocortex a memory rather
 * than a reference work (issue #34).
 */
export type ToolSurface = 'mcp' | 'ai' | 'research' | 'memory';

/**
 * The parts of the product the catalogue is divided into (issue #121).
 *
 * The vocabulary lives in the contracts since issue #143, because an agent
 * profile names the domains its runs may use and the API validates that list
 * without depending on the catalogue. A new tool still cannot be written
 * without saying where it belongs: `domain` is required, and the compiler is
 * the coverage gate. What each one means, which words switch it on and which
 * are always offered is in `domains.ts`.
 *
 * For the keyword selection it is a description, never a permission (see
 * `domains.ts`); a profile's list is the one place it becomes a limit.
 */
export { TOOL_DOMAINS, type ToolDomain } from '@exocortex/contracts';

export interface ToolDefinition<TInput> {
  /**
   * Stable, namespaced name. `exo_` prefix so it cannot collide with the other
   * MCP servers Hermes spawns (flauschibrain, flauschi-mcp, health-app).
   */
  name: string;
  /** German one-liner shown to the model and in `tools/list`. */
  description: string;
  inputSchema: z.ZodType<TInput>;
  /** Surfaces this tool is offered on. */
  surfaces: readonly ToolSurface[];
  /**
   * Which part of the product this belongs to (issue #121).
   *
   * Required, because the built-in loop is offered a subset of the catalogue
   * and a tool with no domain would be a tool no run ever hears about. There
   * is no gate script for it: the type is the gate.
   */
  domain: ToolDomain;
  /**
   * True when the tool changes data. Drives the confirmation gate and the
   * `ai.mutatingToolsEnabled` setting.
   */
  mutating: boolean;
  /**
   * What a mutating tool changes, beside data in general (issue #141):
   * `report` says how delegated work is going, `proposal` puts a change
   * forward without making it. A run held to `propose` or `read_only` is
   * offered only those, and the API enforces the same split by route, so a
   * tool marked here has to call a route of its class. Absent means
   * `content`, which is what every other mutating tool is.
   */
  writeClass?: ToolWriteClass;
  /**
   * True when the write can take something away that was there before: a
   * deletion, or an overwrite of content a person authored. Creating,
   * uploading, moving and restoring stay `false`, and so do the reversible
   * metadata switches (layout, cover, AI rule, resolving a comment): flipping
   * one back costs a click, so treating them as dangerous only teaches people
   * to click past the warning that matters.
   *
   * It is reported to MCP clients as `destructiveHint`, which is how a client
   * decides whether to ask a human before running the tool. The distinction is
   * per tool, not per call, so a tool that can overwrite depending on its
   * arguments (`exo_page_write` with `mode: 'replace'`) counts as destructive
   * even when this particular call only appends.
   */
  destructive?: boolean;
  /**
   * True when nothing brings the data back: no snapshot, no trash, no restore.
   *
   * This is what the two-step confirmation gate still applies to. Almost
   * always a subset of `destructive`, but not by definition: `exo_share_create`
   * takes nothing away and is still irreversible, because the address of a
   * public link is out the moment it is made and withdrawing it afterwards does
   * not unread the page. What the two flags share is the question they answer
   * for a caller -- "can I undo this" -- and the gate keys on that one. The distinction matters because the gate is a weak
   * control: anyone holding the bearer token simply sends the call twice, and
   * the prompt is read by the model, never by a person -- both MCP clients this
   * deployment serves already ask their human before a write. What it costs is
   * real, though: a model that rewords its Markdown between the two attempts
   * hashes differently, never confirms, and loops. So the gate is spent where
   * the snapshot cannot save the day afterwards, and nowhere else.
   */
  irreversible?: boolean;
  /**
   * The view an MCP host may draw for a call (`app-view.ts`, ADR-154). It is
   * shown to the person and never called back: the tool stays the model's alone.
   */
  viewUri?: string;
  /**
   * Where the text this tool returns comes from, when that is not this
   * deployment (issue #56, ADR-030).
   *
   * Absent means `internal`: pages, comments, rows, anything a member of this
   * workspace wrote. Set it on a tool whose result carries text somebody
   * outside could have authored -- an extracted PDF, a fetched web page, a
   * mail body -- and the built-in AI's loop fences the result as data and
   * stops writing for the rest of the run (`decideMutation`).
   *
   * Per tool, not per call, for the same reason `destructive` is: a tool that
   * can return foreign text counts as one even on the call that happens to
   * return nothing.
   */
  untrustedOutput?: UntrustedOrigin;
  /**
   * Identifies the write target for the destination-keyed confirmation gate.
   * Required for every mutating tool, absent for read-only tools.
   */
  target?: (input: TInput) => string;
  /**
   * What this call would do, read before it is confirmed.
   *
   * The confirmation gate can only say "this changes data" -- it knows the tool
   * name and the payload, not the consequences. For an operation that cannot be
   * undone, that is not enough: "delete page X" hides that X has eleven pages
   * under it. A tool that can say so implements this, and the sentence it
   * returns is put in front of the confirmation prompt. Read-only, and its
   * failure is not the caller's problem: a preview that cannot be fetched is
   * left out rather than turned into an error, because the confirmation itself
   * still has to be offered.
   */
  preview?: (client: ExocortexApiClient, input: TInput) => Promise<string>;
  execute: (client: ExocortexApiClient, input: TInput) => Promise<ToolResult>;
}

/**
 * A picture a tool hands back beside its text (issue #204): Base64 bytes of a
 * PNG, JPEG or WebP, never a URL.
 */
export interface ToolImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string;
}

/** What a tool returns. `text` is what the model or the MCP client sees. */
export interface ToolResult {
  text: string;
  /** Structured payload, mirrored into MCP `structuredContent`. */
  data?: unknown;
  /**
   * Pictures, sent over MCP as `image` content elements after the text
   * (issue #204). The built-in loop's messages are text by design (ADR-009),
   * so the worker turns each one into a fenced description by a vision model
   * instead. Keep the bytes out of `data`: a client mirrors that into
   * `structuredContent`, and a model reading it would get the picture twice,
   * once of it as a megabyte of Base64.
   */
  images?: readonly ToolImage[];
  isError?: boolean;
  /**
   * True when this call made the work wait on a person (issue #140): a
   * blocking human checkpoint. The built-in loop ends the run after the turn
   * instead of going on, so no worker sits open waiting for an answer that
   * may take days; the answer carries the work on in a new run. An external
   * client has no loop of ours and is told so in `text`.
   */
  pausesRun?: boolean;
  /**
   * The API said the foreign text in this result is the caller's own upload,
   * screened and found clean (ADR-096). The built-in loop still fences it, but
   * reading it does not close writing for the run. Only ever copied from an
   * API answer, which computed it for the caller; never derived from the
   * input or from the text itself.
   */
  ownScreenedSource?: boolean;
  /**
   * Foreign text in this one answer of a tool that otherwise returns this
   * deployment's own (issue #356): a search hit whose snippet is a stretch of
   * an attached file. The built-in loop treats it exactly like
   * `untrustedOutput`, fenced and closing writing unless `ownScreenedSource`.
   * Per call rather than per tool because the tool is the one every run
   * starts with, and declaring it foreign would close writing after every
   * search. Only ever set from what the API answered, like
   * `ownScreenedSource`.
   */
  untrustedOrigin?: UntrustedOrigin;
  /**
   * Where the foreign text of this answer came from (issue #397): the address
   * after redirects, the file and the pages read. Facts from the API's
   * answer, never text; the built-in loop records them in the run's timeline
   * so the inspector can say which source a change followed.
   */
  source?: ToolSourceFacts;
}

/**
 * What a list of hits says about the foreign text in its snippets (issue
 * #356): nothing when every snippet is a page's own text, otherwise
 * `attachment`, and the person's own screened files keep writing open
 * (ADR-096). Read from the API's `snippetAttachmentTrust`, never the text.
 */
export function excerptForeignness(
  hits: readonly { snippetAttachmentTrust: ExcerptAttachmentTrust }[],
): Pick<ToolResult, 'untrustedOrigin' | 'ownScreenedSource'> {
  const foreign = hits
    .map((hit) => hit.snippetAttachmentTrust)
    .filter((trust): trust is AttachmentTrust => trust !== null);
  if (foreign.length === 0) return {};
  return combineAttachmentTrust(foreign).trusted
    ? { untrustedOrigin: 'attachment', ownScreenedSource: true }
    : { untrustedOrigin: 'attachment' };
}

/**
 * What an answer's stored text says about where it came from (issue #425): a
 * calendar mirror's rows, a value an AI fill wrote from a file. Nothing for
 * this deployment's own text; otherwise the origin, and the person's own
 * screened upload keeps writing open (ADR-096). Read from the API's
 * `foreignText`, never from the text, like `excerptForeignness`.
 */
export function foreignTextResult(
  foreignText: ForeignText | undefined,
): Pick<ToolResult, 'untrustedOrigin' | 'ownScreenedSource'> {
  if (foreignText === null || foreignText === undefined) return {};
  return foreignText.trusted
    ? { untrustedOrigin: foreignText.origin, ownScreenedSource: true }
    : { untrustedOrigin: foreignText.origin };
}

/**
 * What a work item's reports say about foreign text (issue #397): a result,
 * note or working state a run wrote after it had read some. Read from the
 * API's `foreignOrigins`, never from the text, like `excerptForeignness`.
 */
export function reportForeignness(
  origins: readonly UntrustedOrigin[],
): Pick<ToolResult, 'untrustedOrigin'> {
  const [first] = origins;
  return first === undefined ? {} : { untrustedOrigin: first };
}

/** Existential wrapper so a heterogeneous catalogue stays typed without `any`. */
export interface AnyToolDefinition {
  name: string;
  description: string;
  surfaces: readonly ToolSurface[];
  /** See `ToolDefinition.domain`. */
  domain: ToolDomain;
  mutating: boolean;
  /** See `ToolDefinition.writeClass`. `content` for every mutating tool that says nothing. */
  writeClass: ToolWriteClass;
  /** See `ToolDefinition.destructive`. Always `false` for a read-only tool. */
  destructive: boolean;
  /** See `ToolDefinition.irreversible`. Always `false` for a read-only tool. */
  irreversible: boolean;
  /** See `ToolDefinition.viewUri`. */
  viewUri?: string;
  /** See `ToolDefinition.untrustedOutput`. `null` when the tool returns this deployment's own text. */
  untrustedOutput: UntrustedOrigin | null;
  jsonSchema: unknown;
  /** True when the underlying `ToolDefinition` declared a `target` function. */
  hasTarget: boolean;
  targetOf: (input: unknown) => string | null;
  /** See `ToolDefinition.preview`. `null` when the tool has none, or it failed. */
  previewOf: (client: ExocortexApiClient, rawInput: unknown) => Promise<string | null>;
  run: (client: ExocortexApiClient, rawInput: unknown) => Promise<ToolResult>;
}

/**
 * A zod validation failure, surfaced the same way an `ExocortexApiError` is:
 * as a tool result with `isError: true`, never as a thrown JSON-RPC error, so
 * the calling model can read the issue and retry.
 */
export class ToolInputValidationError extends Error {
  constructor(public readonly issues: readonly z.core.$ZodIssue[]) {
    super('Tool input validation failed');
    this.name = 'ToolInputValidationError';
  }
}

/** `(?=`, `(?!`, `(?<=`, `(?<!` — the constructs OpenAI's schema validator rejects. */
const LOOKAROUND = /\(\?[=!]|\(\?<[=!]/;

/**
 * Strips every `pattern` that uses a regex lookaround.
 *
 * OpenAI (and Azure behind it) validate the whole `tools` array against a
 * dialect that has no lookaround, and reject the *entire request* when one
 * pattern uses it — not the offending tool, the request. `z.email()` in zod 4
 * emits `^(?!\.)(?!.*\.\.)…`, so adding a single tool that takes an email
 * address silently disabled the built-in AI's tool loop altogether: every run
 * came back `ai_provider_unavailable`, with nothing naming the tool that did it.
 *
 * Dropping the pattern costs nothing that matters. This schema is what the model
 * is *told* about the arguments; what actually guards the call is
 * `definition.inputSchema.safeParse` in `run` below, and then the API's own
 * validation behind that. A model that invents a malformed address now gets a
 * readable validation error back instead of every tool disappearing.
 */
function withoutLookaroundPatterns(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutLookaroundPatterns);
  if (schema === null || typeof schema !== 'object') return schema;

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'pattern' && typeof value === 'string' && LOOKAROUND.test(value)) continue;
    result[key] = withoutLookaroundPatterns(value);
  }
  return result;
}

/**
 * MCP requires `inputSchema.type` to be "object". A union of object schemas
 * converts to a bare `anyOf`, which strict clients (Hermes validates with
 * pydantic) reject, and with it every other tool of the server.
 */
function withObjectType(schema: unknown): unknown {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  if ('type' in schema) return schema;
  return { type: 'object', ...schema };
}

/**
 * Erases the input type while keeping validation. `run` parses `rawInput` with
 * the tool's own schema before calling `execute`, so an unvalidated value can
 * never reach a tool body — this is the one place a cast happens, and it is
 * guarded by the parse immediately above it.
 */
export function defineTool<TInput>(definition: ToolDefinition<TInput>): AnyToolDefinition {
  const jsonSchema = withObjectType(
    withoutLookaroundPatterns(
      z.toJSONSchema(definition.inputSchema, {
        target: 'draft-2020-12',
        io: 'input',
        unrepresentable: 'any',
      }),
    ),
  );

  return {
    name: definition.name,
    description: definition.description,
    surfaces: definition.surfaces,
    domain: definition.domain,
    mutating: definition.mutating,
    writeClass: definition.writeClass ?? 'content',
    // A tool that changes nothing cannot destroy anything, whatever it claims.
    destructive: definition.mutating && (definition.destructive ?? false),
    irreversible: definition.mutating && (definition.irreversible ?? false),
    ...(definition.viewUri === undefined ? {} : { viewUri: definition.viewUri }),
    untrustedOutput: definition.untrustedOutput ?? null,
    jsonSchema,
    hasTarget: definition.target !== undefined,
    targetOf(rawInput: unknown): string | null {
      if (definition.target === undefined) return null;
      const parsed = definition.inputSchema.safeParse(rawInput);
      if (!parsed.success) return null;
      return definition.target(parsed.data);
    },
    async previewOf(client: ExocortexApiClient, rawInput: unknown): Promise<string | null> {
      if (definition.preview === undefined) return null;
      const parsed = definition.inputSchema.safeParse(rawInput);
      if (!parsed.success) return null;
      try {
        return await definition.preview(client, parsed.data);
      } catch {
        return null;
      }
    },
    async run(client: ExocortexApiClient, rawInput: unknown): Promise<ToolResult> {
      const parsed = definition.inputSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new ToolInputValidationError(parsed.error.issues);
      }
      return definition.execute(client, parsed.data);
    },
  };
}
