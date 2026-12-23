import { type AiMessage, type AiUsage, type ProviderRoutingOverride } from '@exocortex/contracts';

/**
 * Provider-neutral AI contract.
 *
 * Nothing in the application depends on OpenRouter, Anthropic or OpenAI: services
 * talk to `AiProvider` only. Adding a provider means implementing this interface
 * and registering it (see docs/ai-architecture.md).
 */

export interface AiProviderCapabilities {
  textGeneration: boolean;
  vision: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  streaming: boolean;
  /** Context window in tokens of the default model. */
  contextWindowTokens: number;
  usageReporting: boolean;
  /** Provider reports the cost of a request. */
  costReporting: boolean;
  /** Models the provider exposes. Empty means "provider decides". */
  models: readonly string[];
  /** Provider accepts an explicit `reasoning.effort` control. */
  reasoningControl: boolean;
}

/** One tool the model may call, in provider-neutral form. */
export interface AiToolDefinition {
  name: string;
  description: string;
  /** JSON Schema (draft 2020-12) of the tool's arguments. */
  parameters: unknown;
}

/** A tool call the model asked for. */
export interface AiToolCall {
  id: string;
  name: string;
  /** Raw JSON argument string as the model produced it. Parsed by the caller,
   *  because a model can emit invalid JSON and the caller must report that back
   *  as a tool result rather than crashing the run. */
  argumentsJson: string;
}

/**
 * Technical requirements this request places on whoever serves it (ADR-032).
 *
 * Provider-neutral on purpose: a caller says what the request needs and which
 * providers may serve it, and the adapter for a provider that can route
 * translates that into its own wire format. A caller never builds a provider's
 * routing object itself.
 */
export interface AiRoutingRequirements {
  /** Minimum total context window this request needs, for diagnostics and adapters that can ask for it. */
  minimumContextTokens?: number;
  /**
   * Opaque provider keys that may serve this request, as the model registry's
   * endpoint snapshot named them. An empty or absent list means "no preference":
   * the provider routes as it normally would.
   */
  allowedProviderKeys?: readonly string[];
  /**
   * Routing keys laid over the configured preferences for this one request
   * (issue #143): an agent profile's, merged key by key like a model's
   * override (ADR-063). Absent changes nothing.
   */
  preferences?: ProviderRoutingOverride;
}

export interface AiReasoningOptions {
  /** OpenRouter `reasoning.effort`, sent as it is, `none` included. */
  effort: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

/**
 * A picture that goes to the model with a user message (issue #223, ADR-097):
 * already scaled, base64 without the `data:` prefix. Request-only: it is read
 * from storage for the turn and never written into a stored message.
 */
export interface AiImageInput {
  mimeType: string;
  data: string;
  /**
   * Where the picture comes from, sent as a text part right before it
   * (issue #346): a user message can carry the person's own pictures and the
   * open page's, and without a line in front the model takes every picture
   * for one the person sent.
   */
  label?: string;
}

/**
 * A message as it goes to a provider: the contract's message, plus pictures on
 * a user message for a model that sees them (ADR-097). The contract's
 * `AiMessage` stays text, because that is what is stored and what the API
 * accepts; a provider that cannot send pictures ignores `images`.
 */
export type AiPromptMessage = AiMessage & { images?: readonly AiImageInput[] };

export interface AiGenerateRequest {
  messages: readonly AiPromptMessage[];
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  /** Aborts the request; providers must honour it. */
  signal?: AbortSignal;
  /** Hard timeout in milliseconds. */
  timeoutMs?: number;
  /** Cost ceiling in micro-USD. A provider must refuse to exceed it. */
  budgetMicroUsd?: number;
  correlationId: string;
  tools?: readonly AiToolDefinition[];
  /** 'auto' lets the model decide, 'none' forbids calls. Default 'auto' when
   *  tools are present. */
  toolChoice?: 'auto' | 'none';
  reasoning?: AiReasoningOptions;
  /** What this request needs from whoever serves it (ADR-032). Ignored by providers that cannot route. */
  routing?: AiRoutingRequirements;
}

export interface AiGenerateResult {
  text: string;
  usage: AiUsage;
  finishReason: 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'cancelled' | 'error';
  toolCalls: readonly AiToolCall[];
}

export type AiStreamEvent =
  | { type: 'start'; model: string; provider: string }
  | { type: 'delta'; text: string; sequence: number }
  /**
   * The model is thinking, with the fragment it streamed (issue #195,
   * ADR-087). Reasoning is not the answer and never joins `text`; a consumer
   * may show it live to the person who asked, but must not store it, log it or
   * broadcast it beyond that person. Consumers that only need the fact use it
   * to say that a silence is thinking rather than a stall (issue #6).
   */
  | { type: 'reasoning'; text: string }
  /**
   * The first fragment of the answer's first tool call has arrived. The calls
   * themselves follow in one `tool_calls` event at the end, which can be
   * minutes later for a long page write; until then this is the only sign that
   * the provider is working. Sent at most once per stream.
   */
  | { type: 'tool_call_started' }
  | { type: 'tool_calls'; toolCalls: readonly AiToolCall[] }
  | { type: 'usage'; usage: AiUsage }
  | { type: 'done'; text: string; finishReason: AiGenerateResult['finishReason'] }
  /**
   * `status` is the upstream's HTTP status when it refused before answering,
   * which is what decides whether another provider may take the turn
   * (`withFallback`). Absent for a failure that is not an HTTP refusal.
   */
  | { type: 'error'; code: string; message: string; status?: number };

export interface AiProvider {
  readonly id: string;
  readonly capabilities: AiProviderCapabilities;
  generate(request: AiGenerateRequest): Promise<AiGenerateResult>;
  stream(request: AiGenerateRequest): AsyncIterable<AiStreamEvent>;
}

export class AiProviderError extends Error {
  public readonly code: string;
  /** The upstream's HTTP status, when the failure was one. See the `error` stream event. */
  public readonly status: number | null;

  constructor(code: string, message: string, options?: { cause?: unknown; status?: number }) {
    super(message, options);
    this.name = 'AiProviderError';
    this.code = code;
    this.status = options?.status ?? null;
  }
}

export class AiCancelledError extends AiProviderError {
  constructor(message = 'AI run was cancelled') {
    super('ai_cancelled', message);
    this.name = 'AiCancelledError';
  }
}

export class AiTimeoutError extends AiProviderError {
  constructor(timeoutMs: number) {
    super('ai_timeout', `AI run exceeded its timeout of ${timeoutMs}ms`);
    this.name = 'AiTimeoutError';
  }
}

export class AiBudgetExceededError extends AiProviderError {
  constructor(budgetMicroUsd: number) {
    super('ai_budget_exceeded', `AI run would exceed its budget of ${budgetMicroUsd} micro-USD`);
    this.name = 'AiBudgetExceededError';
  }
}

/**
 * Default limits applied when a caller does not specify them.
 *
 * `maxOutputTokens` matches the default of the `ai.maxOutputTokens` setting on
 * purpose: an agent that writes a page through a tool call needs the arguments
 * of that call to fit in one answer, and 2048 tokens truncated real writes
 * mid-argument. Callers that know they need less (the compaction summary, an
 * image description) still pass their own, smaller limit.
 */
export const AI_DEFAULT_LIMITS = {
  timeoutMs: 60_000,
  maxOutputTokens: 4_096,
  budgetMicroUsd: 50_000,
} as const;

/**
 * What the provider layer tells the deployment about its own health (issue
 * #385, ADR-111): the refusals only the application sees and nobody else is
 * told about. Every method is fire and forget and must never throw: an
 * observer that fails cannot be allowed to fail the answer it observes.
 */
export interface AiOpsObserver {
  /** A subscription refused a model its plan does not include (a 403 naming the plan). */
  modelNotCovered(event: { provider: string; model: string }): void;
  /** No provider was left to serve the model (`ai_no_eligible_provider`). */
  modelUnavailable(event: { provider: string; model: string }): void;
  /** The model answered, so whatever was said about it being unreachable is over. */
  modelAnswered(event: { provider: string; model: string }): void;
  /** A subscription refused the turn and OpenRouter answered it instead (ADR-083). */
  fellBack(event: {
    from: string;
    to: string;
    model: string;
    fallbackModel: string;
    /** The HTTP status the subscription refused with; null when it never answered. */
    status: number | null;
    /** What the answering provider charged, in micro-USD, when it said. */
    costMicroUsd: number | null;
  }): void;
}
