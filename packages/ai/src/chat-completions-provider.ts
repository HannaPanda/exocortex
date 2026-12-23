import { z } from 'zod';

import { type AiUsage, mergeProviderRouting, type ProviderRouting } from '@exocortex/contracts';
import { type Logger, withSpan } from '@exocortex/logger';

import {
  type CompletionUsage,
  readCompletionTokens,
  type ReasoningTokenSemantics,
} from './completion-usage';
import {
  AI_DEFAULT_LIMITS,
  type AiGenerateRequest,
  type AiGenerateResult,
  type AiOpsObserver,
  type AiProvider,
  type AiProviderCapabilities,
  AiProviderError,
  type AiStreamEvent,
  type AiToolCall,
} from './provider';

/**
 * What sets one Chat Completions endpoint apart from another (issue #187).
 *
 * The wire format is OpenAI's everywhere; what differs is small and declared
 * here rather than in a subclass per vendor: how the answer is wrapped, how
 * usage is asked for, and whether OpenRouter's routing object exists at all.
 * A vendor whose protocol differs beyond these fields gets an adapter of its
 * own, not another flag.
 */
export interface ChatCompletionsDialect {
  /** `AiProvider.id`, and the value of `AiModel.provider` that selects it. */
  id: string;
  /** The vendor's name in error messages. */
  label: string;
  /** The environment variable the key comes from, named when it is missing. */
  keyName: string;
  capabilities: AiProviderCapabilities;
  /**
   * Whether the endpoint understands OpenRouter's `provider` object (ADR-032,
   * ADR-063) and answers an unsatisfiable `only` with a 404. Off means neither
   * is sent nor interpreted: routing keys are OpenRouter's vocabulary.
   */
  providerRouting: boolean;
  /**
   * How usage is requested: OpenRouter's `usage.include`, or the OpenAI
   * `stream_options.include_usage` on a stream.
   */
  usageRequest: 'openrouter' | 'stream-options';
  /** The key a non-streamed answer is wrapped in (`{ "data": … }`), or null for none. */
  envelope: string | null;
  /**
   * Whether `completion_tokens` already holds the thinking its
   * `reasoning_tokens` names (issue #392). Measured per endpoint, never
   * assumed: see `ReasoningTokenSemantics`.
   */
  reasoningTokens: ReasoningTokenSemantics;
  /** Headers beside authorization and content type. */
  headers: (appUrl: string) => Record<string, string>;
  /**
   * How a thinking level is asked for: OpenRouter's `reasoning.effort`
   * object, sent as it is with `none` included (`openrouter`, also Cline), or
   * the OpenAI `reasoning_effort` field with the efforts the endpoint
   * documents (`reasoning-effort`, Synthetic). Absent means `openrouter`.
   */
  reasoningRequest?: 'openrouter' | 'reasoning-effort';
  /**
   * The model id the endpoint expects for a registry slug, where the two
   * differ (Synthetic's ids carry `hf:` and capitals, which would make the
   * model menu group them under `hf:deepseek-ai`). The answer's `model` is
   * read back to the slug, so a run records the name it was asked under.
   */
  wireModels?: Readonly<Record<string, string>>;
}

/**
 * The effort a `reasoning_effort` endpoint is sent for a requested level
 * (issue #405): it documents `low`, `medium` and `high`. `none` sends no field
 * at all, because the endpoint does not document how it would take one; the
 * registry row therefore offers no `none` for such a model. Unmeasured.
 */
const REASONING_EFFORT_FIELD: Readonly<Record<string, 'low' | 'medium' | 'high' | null>> = {
  none: null,
  minimal: 'low',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'high',
  max: 'high',
};

export interface ChatCompletionsProviderOptions {
  apiKey: string;
  baseUrl: string;
  defaultModel?: string;
  logger: Logger;
  /** Public application URL, sent as `HTTP-Referer` as OpenRouter recommends. */
  appUrl: string;
  /**
   * The provider preferences in force for one model: the setting
   * `ai.providerRouting` with that model's override laid over it (issue #135,
   * ADR-063). Asked once per request, so it applies to every caller of this
   * adapter rather than to the ones that remembered to pass it. Absent means
   * no preferences, which is how every request went out before it existed.
   * Ignored by a dialect without `providerRouting`.
   */
  providerRoutingFor?: (model: string) => Promise<ProviderRouting>;
  /** Told about a model refused or answered (issue #385); absent observes nothing. */
  ops?: AiOpsObserver;
}

/**
 * Whether a refusal says the subscription's plan lacks the model (issue #385,
 * made preset-neutral in issue #406).
 *
 * A 403 from a subscription endpoint (a dialect without OpenRouter's routing)
 * whose message speaks of a plan, a subscription, a tier or a model the
 * account does not include. Cline says "not subscribed to required model
 * plan"; Synthetic's wording is unmeasured (issue #405), so the words are the
 * ones a plan refusal has in common rather than one vendor's sentence. A 403
 * from OpenRouter is about its key or its account, never a plan, and a
 * reworded refusal degrades to the general one rather than to a wrong
 * diagnosis.
 */
export function isPlanRefusal(
  status: number,
  message: string,
  dialect: Pick<ChatCompletionsDialect, 'providerRouting'> = { providerRouting: false },
): boolean {
  if (status !== 403 || dialect.providerRouting) return false;
  return /not subscribed|model plan|\bplan\b|subscription|\btier\b|not (?:included|available) (?:in|on|for)|upgrade/i.test(
    message,
  );
}

/** Shape of an assistant `toolCalls` field once it round-trips through the contract's `unknown`. */
const assistantToolCallsSchema = z.array(
  z.object({
    id: z.string(),
    type: z.literal('function'),
    function: z.object({ name: z.string(), arguments: z.string() }),
  }),
);

/**
 * The error code for a request no allowed provider could serve.
 *
 * OpenRouter answers a `provider.only` list it cannot satisfy with a 404 and a
 * message naming the providers it does have. That is a routing outcome, not an
 * outage, and the caller can do something about it (compact and re-plan), so it
 * must not arrive as the same `ai_provider_unavailable` as a dead upstream.
 */
export const AI_NO_ELIGIBLE_PROVIDER = 'ai_no_eligible_provider';

/**
 * The stream ended before the upstream said the answer was finished: no
 * `finish_reason` ever arrived. A subscription endpoint that drops the
 * connection mid-thought does exactly this, and taking the silence for a
 * clean `stop` turned it into a completed run with an empty answer.
 */
export const AI_STREAM_INTERRUPTED = 'ai_stream_interrupted';

/**
 * Whether a refusal names the settings of the account behind the key: its
 * guardrails (a model or provider allowlist on the account or the key) or its
 * data policy. OpenRouter says so in the message and nowhere else, so the
 * message is what is read; a reworded message makes this answer `false`,
 * which degrades to the general refusal and never to a wrong diagnosis.
 */
export function isAccountRestriction(message: string): boolean {
  return /guardrail|data policy/i.test(message);
}

/**
 * Whether a failed response is OpenRouter refusing every endpoint it was
 * asked for rather than failing: our allowlist, or the account's own
 * restrictions, which refuse a request without an allowlist just the same.
 */
function isRoutingRefusal(
  dialect: ChatCompletionsDialect,
  status: number,
  request: AiGenerateRequest,
  message: string,
): boolean {
  return (
    dialect.providerRouting &&
    status === 404 &&
    ((request.routing?.allowedProviderKeys?.length ?? 0) > 0 || isAccountRestriction(message))
  );
}

function mapFinishReason(raw: string | undefined): AiGenerateResult['finishReason'] {
  if (raw === 'tool_calls' || raw === 'stop' || raw === 'length' || raw === 'content_filter') {
    return raw;
  }
  return 'stop';
}

/**
 * One OpenAI-shaped Chat Completions endpoint (issue #187).
 *
 * OpenRouter is one dialect of it (`OpenRouterProvider`), a subscription
 * endpoint such as Cline Pass another (`provider-presets.ts`). Every method
 * refuses to run unless an API key is configured, so it can never silently
 * start making paid calls. The messages a user typed are the only per-request
 * content; document images may additionally reach a configured vision model as
 * a separate preprocessing step (ADR-012), never through this class (see
 * docs/ai-architecture.md).
 */
export class ChatCompletionsProvider implements AiProvider {
  public readonly id: string;
  public readonly capabilities: AiProviderCapabilities;

  private readonly options: ChatCompletionsProviderOptions;
  private readonly dialect: ChatCompletionsDialect;

  constructor(dialect: ChatCompletionsDialect, options: ChatCompletionsProviderOptions) {
    this.dialect = dialect;
    this.options = options;
    this.id = dialect.id;
    this.capabilities = dialect.capabilities;
  }

  private assertConfigured(): void {
    if (this.options.apiKey.length === 0) {
      throw new AiProviderError(
        'ai_provider_unavailable',
        `${this.dialect.label} is selected but ${this.dialect.keyName} is empty. Set the key or use AI_PROVIDER=mock.`,
      );
    }
  }

  /**
   * Maps contract messages onto the OpenAI-shaped wire format. Tool turns need
   * extra fields the base `{ role, content }` shape does not carry.
   * `toolCalls` arrives as `unknown` (it is provider-shaped and only passed
   * through by the contract), so it is parsed defensively: a malformed value
   * is dropped with a warning rather than sent upstream or cast away.
   */
  private mapMessages(request: AiGenerateRequest): unknown[] {
    return request.messages.map((message) => {
      if (message.role === 'tool') {
        return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
      }
      if (message.role === 'assistant' && message.toolCalls !== undefined) {
        const parsed = assistantToolCallsSchema.safeParse(message.toolCalls);
        if (parsed.success) {
          return { role: 'assistant', content: message.content, tool_calls: parsed.data };
        }
        this.options.logger.warn('Dropping malformed assistant tool_calls', {
          correlationId: request.correlationId,
          issues: parsed.error.issues.map((issue) => issue.path.join('.')),
        });
      }
      if (message.role === 'user' && message.images !== undefined && message.images.length > 0) {
        // The OpenAI-shaped multimodal content (ADR-097): the text first, then
        // each picture as a data URI, behind its label when it has one
        // (issue #346). Only a user turn may carry one.
        return {
          role: 'user',
          content: [
            { type: 'text', text: message.content },
            ...message.images.flatMap((image) => [
              ...(image.label === undefined ? [] : [{ type: 'text', text: image.label }]),
              {
                type: 'image_url',
                image_url: { url: `data:${image.mimeType};base64,${image.data}` },
              },
            ]),
          ],
        };
      }
      return { role: message.role, content: message.content };
    });
  }

  private modelOf(request: AiGenerateRequest): string {
    return request.model ?? this.options.defaultModel ?? 'anthropic/claude-sonnet-4.5';
  }

  /** The id the endpoint is sent for this request's model (`wireModels`). */
  private wireModelOf(request: AiGenerateRequest): string {
    const slug = this.modelOf(request);
    return this.dialect.wireModels?.[slug] ?? slug;
  }

  /** The thinking level in the dialect's words, or nothing at all. */
  private reasoningField(request: AiGenerateRequest): Record<string, unknown> {
    if (request.reasoning === undefined) return {};
    if (this.dialect.reasoningRequest === 'reasoning-effort') {
      const effort = REASONING_EFFORT_FIELD[request.reasoning.effort] ?? null;
      return effort === null ? {} : { reasoning_effort: effort };
    }
    // `none` is sent rather than left out: leaving it out means the model's
    // default, which for DeepSeek V4.1 Flash is thousands of reasoning
    // tokens (measured 2026-10-14). A model that cannot stop thinking never
    // offers `none` (`deriveReasoningLevels`).
    return { reasoning: { effort: request.reasoning.effort } };
  }

  /**
   * The configured preferences for this request's model, or none.
   *
   * A lookup that fails is logged and costs the request its preferences, never
   * the request itself: a model that answered yesterday must not stop
   * answering because a settings read timed out.
   */
  private async preferencesFor(request: AiGenerateRequest): Promise<ProviderRouting> {
    const configured = await this.configuredPreferencesFor(request);
    // An agent profile's keys go on top (issue #143), the same way a model's
    // override goes on top of the global object.
    const own = request.routing?.preferences;
    return own === undefined ? configured : mergeProviderRouting(configured, own);
  }

  private async configuredPreferencesFor(request: AiGenerateRequest): Promise<ProviderRouting> {
    if (this.options.providerRoutingFor === undefined) return {};
    try {
      return await this.options.providerRoutingFor(this.modelOf(request));
    } catch (error) {
      this.options.logger.warn('Provider preferences unavailable; sending none', {
        correlationId: request.correlationId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  /**
   * The request's `provider` object, or `undefined` for none (ADR-032, ADR-063).
   *
   * Two sources, with separate jobs. The configuration says how to choose
   * (`sort`, `ignore`, and anything else OpenRouter accepts), verbatim. The
   * plan says who *can* serve this prompt, and where there is one its list
   * replaces a configured `only`: the plan was computed from endpoints the
   * configuration had already narrowed, so it is the same list minus the
   * providers too small for this turn. `allow_fallbacks` stays on unless the
   * configuration says otherwise, so failover between the eligible providers
   * keeps working.
   */
  private providerField(
    request: AiGenerateRequest,
    preferences: ProviderRouting,
  ): Record<string, unknown> | undefined {
    const allowed = request.routing?.allowedProviderKeys ?? [];
    const field: Record<string, unknown> = { ...preferences };
    if (allowed.length > 0) {
      field.only = [...allowed];
      field.allow_fallbacks = preferences.allow_fallbacks ?? true;
    }
    return Object.keys(field).length === 0 ? undefined : field;
  }

  private async buildBody(request: AiGenerateRequest, stream: boolean): Promise<string> {
    const preferences = this.dialect.providerRouting ? await this.preferencesFor(request) : {};
    const provider = this.dialect.providerRouting
      ? this.providerField(request, preferences)
      : undefined;
    // Configured preferences are logged per request, so which routing a run
    // actually asked for can be read beside OpenRouter's own activity log. A
    // plan alone is already recorded by the worker at debug level.
    if (provider !== undefined && Object.keys(preferences).length > 0) {
      this.options.logger.info('OpenRouter provider preferences for request', {
        correlationId: request.correlationId,
        model: this.modelOf(request),
        provider,
      });
    }
    return JSON.stringify({
      model: this.wireModelOf(request),
      messages: this.mapMessages(request),
      max_tokens: request.maxOutputTokens ?? AI_DEFAULT_LIMITS.maxOutputTokens,
      temperature: request.temperature ?? 0.3,
      stream,
      ...this.usageRequestField(stream),
      ...(request.tools === undefined || request.tools.length === 0
        ? {}
        : {
            tools: request.tools.map((tool) => ({
              type: 'function' as const,
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
            tool_choice: request.toolChoice ?? 'auto',
          }),
      ...this.reasoningField(request),
      ...(provider === undefined ? {} : { provider }),
    });
  }

  private usageRequestField(stream: boolean): Record<string, unknown> {
    if (this.dialect.usageRequest === 'openrouter') return { usage: { include: true } };
    return stream ? { stream_options: { include_usage: true } } : {};
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.options.apiKey}`,
      'Content-Type': 'application/json',
      ...this.dialect.headers(this.options.appUrl),
    };
  }

  /**
   * The request to the endpoint, with the span that measures it (issue #57).
   *
   * Only up to the response headers on purpose: for a streamed answer the rest
   * of the time is the model writing, and that is what the `ai.turn` span
   * above already measures. What this one adds is the part nobody can see from
   * the outside -- how long the provider took to say anything at all, and what
   * it answered when it refused.
   */
  private async postCompletions(request: AiGenerateRequest, streaming: boolean): Promise<Response> {
    return withSpan(
      'ai.provider.request',
      async (span) => {
        const response = await fetch(`${this.options.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: this.headers(),
          body: await this.buildBody(request, streaming),
          signal: request.signal ?? null,
        });
        span.setAttribute('http.response.status_code', response.status);
        if (!response.ok) span.setStatus('error', `http_${response.status}`);
        return response;
      },
      {
        kind: 'client',
        correlationId: request.correlationId,
        attributes: {
          'ai.provider': this.id,
          'ai.model': request.model ?? this.options.defaultModel,
          'ai.stream': streaming,
        },
      },
    );
  }

  /**
   * What the provider said when it refused, for the log and the run's error.
   *
   * Both paths read it: the streamed one used to keep only the status, so a 400
   * such as "Reasoning is mandatory" could only be found by calling the
   * provider by hand (issue #214). An OpenAI-shaped `error.message` is taken
   * out of the JSON; anything else is kept as text. Cut at 200 characters, and
   * never part of a prompt or of an answer to the person.
   */
  private async refusalMessage(response: Response, request: AiGenerateRequest): Promise<string> {
    const detail = redactKey(
      providerErrorDetail(await response.text().catch(() => '')),
      this.options.apiKey,
    );
    this.options.logger.error(`${this.dialect.label} request failed`, undefined, {
      status: response.status,
      correlationId: request.correlationId,
      detail,
    });
    const prefix = `${this.dialect.label} responded with ${response.status}`;
    return detail === '' ? prefix : `${prefix}: ${detail}`;
  }

  /** Tells the observer what a refusal means for the deployment (issue #385). Never throws. */
  private observeRefusal(
    request: AiGenerateRequest,
    code: string,
    status: number,
    message: string,
  ): void {
    const ops = this.options.ops;
    if (ops === undefined) return;
    const event = { provider: this.id, model: this.modelOf(request) };
    try {
      if (code === AI_NO_ELIGIBLE_PROVIDER) ops.modelUnavailable(event);
      else if (isPlanRefusal(status, message, this.dialect)) ops.modelNotCovered(event);
    } catch {
      // An observer that fails must not fail the request it observed.
    }
  }

  private observeAnswer(request: AiGenerateRequest): void {
    try {
      this.options.ops?.modelAnswered({ provider: this.id, model: this.modelOf(request) });
    } catch {
      // As above.
    }
  }

  async generate(request: AiGenerateRequest): Promise<AiGenerateResult> {
    this.assertConfigured();
    const startedAt = Date.now();
    const response = await this.postCompletions(request, false);

    if (!response.ok) {
      const message = await this.refusalMessage(response, request);
      const code = isRoutingRefusal(this.dialect, response.status, request, message)
        ? AI_NO_ELIGIBLE_PROVIDER
        : 'ai_provider_unavailable';
      this.observeRefusal(request, code, response.status, message);
      throw new AiProviderError(code, message, { status: response.status });
    }

    const payload = this.unwrap(await response.json());
    const message = payload.choices?.[0]?.message;
    const text = message?.content ?? '';
    const toolCalls: AiToolCall[] = (message?.tool_calls ?? [])
      .filter(
        (call): call is CompletionToolCall & { function: { name: string; arguments: string } } =>
          call.function?.name !== undefined && call.function.arguments !== undefined,
      )
      .map((call) => ({
        id: call.id,
        name: call.function.name,
        argumentsJson: call.function.arguments,
      }));

    this.observeAnswer(request);
    return {
      text,
      finishReason: mapFinishReason(payload.choices?.[0]?.finish_reason),
      usage: this.mapUsage(payload, request, Date.now() - startedAt),
      toolCalls,
    };
  }

  async *stream(request: AiGenerateRequest): AsyncIterable<AiStreamEvent> {
    this.assertConfigured();
    const startedAt = Date.now();
    yield { type: 'start', model: this.modelOf(request), provider: this.id };

    const response = await this.postCompletions(request, true);

    if (!response.ok || response.body === null) {
      const message = response.ok
        ? `${this.dialect.label} responded with ${response.status} and no body`
        : await this.refusalMessage(response, request);
      const code = isRoutingRefusal(this.dialect, response.status, request, message)
        ? AI_NO_ELIGIBLE_PROVIDER
        : 'ai_provider_unavailable';
      this.observeRefusal(request, code, response.status, message);
      yield { type: 'error', code, message, status: response.status };
      return;
    }

    const state: StreamState = {
      text: '',
      sequence: 0,
      usage: null,
      firstTokenAt: null,
      finishReason: 'stop',
      finished: false,
      /**
       * Tool calls arrive as fragments: the first chunk for an index carries
       * `id` and `function.name`, later chunks append to `function.arguments`.
       * Accumulating by index is the only correct way to reassemble them.
       */
      partialToolCalls: new Map<number, PartialToolCall>(),
    };

    for await (const chunk of this.readStreamChunks(response.body, request.correlationId)) {
      yield* this.consumeChunk(chunk, state, request, startedAt);
    }

    if (!state.finished) {
      // Whatever arrived is a fragment: half-assembled tool calls must not be
      // executed, and the text is passed on only as what was received.
      this.options.logger.warn(`${this.dialect.label} stream ended without a finish reason`, {
        correlationId: request.correlationId,
        textChars: state.text.length,
        partialToolCalls: state.partialToolCalls.size,
        usageReported: state.usage !== null,
      });
      if (state.usage !== null) yield { type: 'usage', usage: state.usage };
      yield {
        type: 'error',
        code: AI_STREAM_INTERRUPTED,
        message: `${this.dialect.label} closed the stream before the answer was finished`,
      };
      return;
    }

    let toolCalls: AiToolCall[] = [];
    if (state.partialToolCalls.size > 0) {
      toolCalls = [...state.partialToolCalls.entries()]
        .sort(([indexA], [indexB]) => indexA - indexB)
        .map(([, call]) => ({ id: call.id, name: call.name, argumentsJson: call.args }));
      yield { type: 'tool_calls', toolCalls };
    }

    if (state.usage !== null) yield { type: 'usage', usage: state.usage };
    this.observeAnswer(request);
    // 'length' must survive: a run that hit the output cap mid-arguments also
    // carries half-assembled tool calls, and reporting those as a clean
    // 'tool_calls' finish is exactly what made truncation invisible before.
    yield {
      type: 'done',
      text: state.text,
      finishReason:
        toolCalls.length > 0 && state.finishReason !== 'length' ? 'tool_calls' : state.finishReason,
    };
  }

  /**
   * Yields the parsed payload of every `data:` line in a server-sent event body.
   *
   * The network decides where a chunk ends, not the protocol, so a `data:` line
   * routinely arrives in pieces; only whole lines are handed on. A payload that
   * is not valid JSON is logged and skipped rather than ending the stream: one
   * broken frame must not cost the answer that came before it.
   */
  private async *readStreamChunks(
    body: ReadableStream<Uint8Array>,
    correlationId: string | undefined,
  ): AsyncGenerator<CompletionStreamChunk> {
    const decoder = new TextDecoder();
    const reader = body.getReader();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          yield JSON.parse(data) as CompletionStreamChunk;
        } catch (error) {
          this.options.logger.warn(`Skipping malformed ${this.dialect.label} stream chunk`, {
            correlationId,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  /** Folds one chunk into the running state and returns what to emit for it. */
  private consumeChunk(
    chunk: CompletionStreamChunk,
    state: StreamState,
    request: AiGenerateRequest,
    startedAt: number,
  ): AiStreamEvent[] {
    const events: AiStreamEvent[] = [];
    const choice = chunk.choices?.[0];
    const delta = choice?.delta;

    if (state.firstTokenAt === null && isFirstSign(delta)) state.firstTokenAt = Date.now();

    // Reasoning is passed on as its own event and never joins the answer,
    // which it would corrupt. Measured on 2026-10-14 (issue #195): OpenRouter
    // and Cline both stream it live in `delta.reasoning`, and repeat the same
    // text in `delta.reasoning_details[].text`, which is therefore not read.
    if (typeof delta?.reasoning === 'string' && delta.reasoning.length > 0) {
      events.push({ type: 'reasoning', text: delta.reasoning });
    }
    if (typeof delta?.content === 'string' && delta.content.length > 0) {
      state.text += delta.content;
      state.sequence += 1;
      events.push({ type: 'delta', text: delta.content, sequence: state.sequence });
    }
    if (delta?.tool_calls !== undefined) {
      const before = state.partialToolCalls.size;
      mergeToolCallDeltas(state.partialToolCalls, delta.tool_calls);
      if (before === 0 && state.partialToolCalls.size > 0) {
        events.push({ type: 'tool_call_started' });
      }
    }
    // Intermediate chunks carry `finish_reason: null`; only a string ends the answer.
    if (typeof choice?.finish_reason === 'string') {
      state.finishReason = mapFinishReason(choice.finish_reason);
      state.finished = true;
    }
    if (chunk.usage !== undefined) {
      state.usage = this.mapUsage(
        { usage: chunk.usage, model: chunk.model, provider: chunk.provider },
        request,
        Date.now() - startedAt,
        state.firstTokenAt === null ? null : state.firstTokenAt - startedAt,
      );
    }
    return events;
  }

  /**
   * The completion inside the dialect's envelope. Checked rather than cast: a
   * body without the envelope is taken as it is, because an endpoint that
   * stops wrapping must not turn every answer into an empty one.
   */
  private unwrap(body: unknown): Completion {
    const key = this.dialect.envelope;
    if (key !== null && typeof body === 'object' && body !== null && key in body) {
      return (body as Record<string, unknown>)[key] as Completion;
    }
    return body as Completion;
  }

  /** The registry slug for a model id the endpoint answered with. */
  private slugOf(model: string | undefined): string | undefined {
    if (model === undefined || this.dialect.wireModels === undefined) return model;
    const entry = Object.entries(this.dialect.wireModels).find(([, wire]) => wire === model);
    return entry === undefined ? model : entry[0];
  }

  private mapUsage(
    payload: { usage?: CompletionUsage; model?: string; provider?: string },
    request: AiGenerateRequest,
    durationMs: number,
    firstTokenMs: number | null = null,
  ): AiUsage {
    return {
      ...readCompletionTokens(payload.usage, this.dialect.reasoningTokens),
      provider: this.id,
      servedBy:
        typeof payload.provider === 'string' && payload.provider.length > 0
          ? payload.provider
          : null,
      model: this.slugOf(payload.model) ?? request.model ?? 'unknown',
      providerCostMicroUsd:
        payload.usage?.cost === undefined ? null : Math.round(payload.usage.cost * 1_000_000),
      durationMs,
      ...(firstTokenMs === null ? {} : { firstTokenMs }),
    };
  }
}

interface CompletionToolCall {
  id: string;
  type: string;
  function?: { name?: string; arguments?: string };
}

interface Completion {
  model?: string;
  /** The upstream provider that served the request, e.g. `DeepInfra`. */
  provider?: string;
  usage?: CompletionUsage;
  choices?: {
    message?: { content?: string; tool_calls?: CompletionToolCall[] };
    finish_reason?: string;
  }[];
}

interface CompletionStreamChunk {
  model?: string;
  provider?: string;
  usage?: CompletionUsage;
  choices?: {
    delta?: {
      content?: string;
      reasoning?: string;
      tool_calls?: CompletionToolCallDelta[];
    };
    finish_reason?: string | null;
  }[];
}

interface CompletionToolCallDelta {
  index: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

/** Everything a stream accumulates across chunks before it can report a result. */
interface StreamState {
  text: string;
  sequence: number;
  usage: AiUsage | null;
  /** `Date.now()` when the first content, reasoning or tool-call fragment arrived. */
  firstTokenAt: number | null;
  finishReason: AiGenerateResult['finishReason'];
  /** Whether the upstream named a finish reason at all; see `AI_STREAM_INTERRUPTED`. */
  finished: boolean;
  partialToolCalls: Map<number, PartialToolCall>;
}

/** One tool call under construction, assembled from the fragments of a stream. */
interface PartialToolCall {
  id: string;
  name: string;
  args: string;
}

/**
 * Whether a delta is the first sign of an answer, thinking included: what a
 * person waits through before anything moves, and the half of a slow provider
 * that the total duration hides (issue #187).
 */
function isFirstSign(
  delta: NonNullable<CompletionStreamChunk['choices']>[number]['delta'],
): boolean {
  if (delta === undefined) return false;
  return Boolean(delta.content) || Boolean(delta.reasoning) || delta.tool_calls !== undefined;
}

/**
 * Merges the tool-call fragments of a single stream chunk into the accumulator.
 *
 * The first chunk for an index carries `id` and `function.name`, later chunks
 * append to `function.arguments`, so accumulating by index is the only correct
 * way to reassemble them. Kept out of the stream loop because the merge is
 * three independent field updates and reads better without four levels of
 * surrounding control flow.
 */
function mergeToolCallDeltas(
  partialToolCalls: Map<number, PartialToolCall>,
  deltas: readonly CompletionToolCallDelta[],
): void {
  for (const delta of deltas) {
    const existing = partialToolCalls.get(delta.index) ?? { id: '', name: '', args: '' };
    if (delta.id !== undefined) existing.id = delta.id;
    if (delta.function?.name !== undefined) existing.name = delta.function.name;
    if (delta.function?.arguments !== undefined) existing.args += delta.function.arguments;
    partialToolCalls.set(delta.index, existing);
  }
}

/**
 * A refusal's text with the key taken out (issue #225). Some providers quote
 * the key they refused, whole or in part ("Incorrect API key provided:
 * sk-...1234"), and this text goes to the log and onto the run's error. The
 * key itself is replaced wherever it appears, and so is anything shaped like
 * a provider key, because a quoted fragment is not the key and still is not
 * the log's to keep.
 */
export function redactKey(text: string, apiKey: string): string {
  const withoutKey = apiKey.length >= 8 ? text.split(apiKey).join('[key]') : text;
  return withoutKey.replace(/\bsk-[\w*.-]{6,}/g, '[key]');
}

/** The provider's own reason for a refusal: `error.message` when it is JSON, else the text. */
export function providerErrorDetail(body: string): string {
  let detail = body.trim();
  try {
    const parsed: unknown = JSON.parse(detail);
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
      const error = (parsed as { error: unknown }).error;
      if (typeof error === 'string') detail = error;
      else if (typeof error === 'object' && error !== null && 'message' in error) {
        const message = (error as { message: unknown }).message;
        if (typeof message === 'string') detail = message;
      }
    }
  } catch {
    // Not JSON: the text is the reason.
  }
  return detail.replace(/\s+/g, ' ').slice(0, 200);
}
