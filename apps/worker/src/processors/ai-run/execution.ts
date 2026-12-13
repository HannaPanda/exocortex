import {
  AI_STREAM_INTERRUPTED,
  type AiRoutingRequirements,
  type AiToolCall,
  couldCompactionHelp,
  estimateConversationTokens,
  estimateMessageTokens,
  planRoute,
  type RoutePlan,
} from '@exocortex/ai';
import {
  type AiMessage,
  type AiRunDiagnosis,
  type AiRunIncompleteTurnArgs,
  aiRunRecipient,
  type AiUsage,
} from '@exocortex/contracts';
import { type Prisma } from '@exocortex/database';
import { withSpan } from '@exocortex/logger';

import { runTimeoutDiagnosis } from '../../run-timeout';
import { toolLoopDiagnosis } from '../../tool-ledger';

import { requestRouting } from './agent-profile';
import { describedAfterImageRefusal, imageInputCount, type RunPromptMessage } from './chat-images';
import { addUsage, type RunFailure, type TurnResult } from './contract';
import { persistCountedMessage, recordMeasuredInput } from './conversation-tally';
import { emptyTurnFailure, incompleteTurnDiagnosis, isEmptyTurn } from './empty-turn';
import { type RunExecutionInput, type RunOutcome } from './execution-types';
import { PhasePublisher, publishToolCallEvent, type ToolCallStatus } from './live-events';
import {
  MAX_EMPTY_TURN_RETRIES,
  MAX_TRUNCATION_RETRIES,
  PAUSED_CALL_TEXT,
  TRUNCATION_CONTINUE_PROMPT,
  TRUNCATION_TOOL_RETRY_PROMPT,
} from './loop-messages';
import { RunProvenance } from './provenance';
import { explainProviderRefusal, noEligibleProviderFailure, OwnKeyPayer } from './provider-refusal';
import { reasoningPublisher, ReasoningRelay } from './reasoning-relay';
import { toolCallEvent, turnEvent, turnPrompt } from './run-events';
import { abortFailure, type AbortReason, budgetFailure, runTimeoutFailure } from './run-failures';
import { REASONING_LEVEL_TO_LOWER, toolCallSubject, toolCallTarget, toWireToolCalls } from './wire';

/**
 * Runs the conversation with the provider until it produces an answer, fails,
 * or runs out of budget, and reports what happened.
 *
 * A class rather than a function because the loop carries a dozen pieces of
 * mutable state (the text so far, what earlier truncated turns carried over,
 * the running cost, the abort reason) that the heartbeat, the turn stream and
 * the tool loop all read and write. They used to be locals of one 626-line
 * closure, which is how one function ended up with 81 independent paths.
 */
class RunExecution {
  private readonly input: RunExecutionInput;
  private readonly runDeadline: number;
  private readonly runController = new AbortController();

  private providerMessages: RunPromptMessage[];
  private text = '';
  /** Text of earlier turns that were cut off at the output cap and picked up again. */
  private carriedText = '';
  /**
   * The answer as far as it has streamed, kept up to date so the heartbeat
   * can persist it. A client that noticed a gap in `ai.run.progress` reloads
   * the run and takes this instead of the text it stitched together from
   * deltas it can no longer trust (issue #6).
   */
  private liveText = '';
  private usage: AiUsage | null = null;
  /** Exchanges with the provider so far; names the turn spans (issue #57). */
  private turns = 0;
  private failure: RunFailure | null = null;
  /**
   * Set when a tool call raised a blocking human checkpoint (issue #140). The
   * run ends after the turn, as completed: it did what it could and now waits
   * on a person, and an answer starts the next run rather than this worker
   * staying open for it.
   */
  private paused = false;
  private toolIterations = 0;
  /** The foreign sources read so far and which of them each change followed (issue #397). */
  private readonly provenance = new RunProvenance();
  private spentMicroUsd = 0;
  private truncationRetries = 0;
  /** Turns that came back with nothing and were asked for again. */
  private emptyTurnRetries = 0;
  private sequence = 0;
  /** Why `runController` aborted; disambiguates the `catch` below (`null` until it fires). */
  private abortReason: AbortReason = null;
  /**
   * Who may serve the turn that is about to go out (ADR-032). Re-planned before
   * every turn, because a tool result can add fifty thousand tokens to the
   * prompt and put the request beyond the provider that took the last one.
   */
  private routing: AiRoutingRequirements | undefined;
  /** Providers the last plan allowed, for the inspector; null when the model has no snapshot. */
  private eligibleProviders: number | null = null;
  /** Whether an alias drift was already reported; once per run is enough. */
  private aliasDriftReported = false;
  /**
   * What the turn that is in flight has produced so far, for the timeout
   * diagnosis. A turn that streamed nothing at all and a turn that stopped
   * mid-sentence are two different failures, and only the first one is
   * answered by turning the thinking level down.
   */
  private turnChars = 0;
  private turnSawReasoning = false;
  /** Shows the person who asked what the model is thinking, live (ADR-087). */
  private readonly reasoning: ReasoningRelay;
  /** Names a phase that streams no text, throttled per phase. */
  private readonly phases: PhasePublisher;
  /** Whether the workspace's own key has paid for a turn of this run. */
  private readonly payer: OwnKeyPayer;
  /** Who answered the turn in flight (its `start`), so whose key a refusal hit (#225). */
  private turnProvider = '';

  constructor(input: RunExecutionInput) {
    this.input = input;
    this.payer = new OwnKeyPayer(input);
    this.providerMessages = [...input.messages];
    this.runDeadline = Date.now() + input.timeouts.runBudgetMs;
    this.reasoning = new ReasoningRelay(reasoningPublisher(input));
    this.phases = new PhasePublisher(input);
  }

  async execute(): Promise<RunOutcome> {
    const { timeouts, logger, run } = this.input;
    const runTimer = setTimeout(() => {
      this.abortReason ??= 'run_budget';
      this.runController.abort();
    }, timeouts.runBudgetMs);
    const heartbeat = setInterval(() => {
      void this.beat().catch((error: unknown) => {
        logger.warn('Heartbeat failed', {
          runId: run.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      });
    }, timeouts.heartbeatIntervalMs);

    try {
      await this.loop();
    } catch (error) {
      this.failure = abortFailure({
        reason: this.abortReason,
        error,
        timeouts: this.input.timeouts,
        describe: this.describeTimeout,
      });
    } finally {
      clearTimeout(runTimer);
      clearInterval(heartbeat);
    }

    return {
      text: this.text,
      usage: this.usage,
      failure: this.failure,
      toolIterations: this.toolIterations,
      toolCalls: this.input.runner?.callCount() ?? 0,
      // Read at the end rather than at the start: a run that opened a domain
      // through `exo_toolbox` was offered more in its last turn than in its
      // first, and the larger number is the one that was paid for.
      toolContext: this.input.runner?.toolContext() ?? null,
      imageInputs: imageInputCount(this.providerMessages),
    };
  }

  /** One exchange with the provider after another, until something ends the run. */
  private async loop(): Promise<void> {
    while (true) {
      if (Date.now() > this.runDeadline) {
        this.failure = runTimeoutFailure(this.input.timeouts, this.describeTimeout);
        return;
      }

      if (!(await this.prepareRoute())) return;

      const turn = await this.traceTurn();
      this.noteResolvedModel(turn.usage);
      if (turn.usage !== null) {
        this.usage = addUsage(this.usage, turn.usage);
        if (turn.usage.providerCostMicroUsd !== null) {
          this.spentMicroUsd += turn.usage.providerCostMicroUsd;
        }
      }

      if (isEmptyTurn(turn, this.carriedText)) {
        if (await this.retryEmptyTurn(turn)) continue;
        return;
      }

      if (turn.failure !== null) {
        const described = describedAfterImageRefusal(turn, this.providerMessages, this.input);
        if (described !== null) {
          this.providerMessages = described;
          continue;
        }
        this.failure =
          turn.failure.code === AI_STREAM_INTERRUPTED
            ? {
                ...turn.failure,
                diagnosis: incompleteTurnDiagnosis(this.incompleteTurnFacts(true)),
              }
            : explainProviderRefusal(turn.failure, this.input, this.turnProvider);
        if (turn.text.length > 0) this.text = this.carriedText + turn.text;
        return;
      }

      if (turn.finishReason === 'length') {
        if (await this.pickUpTruncatedTurn(turn)) continue;
        return;
      }

      this.text = this.carriedText + turn.text;
      if (turn.toolCalls.length === 0) return;
      if (!(await this.dispatchToolCalls(turn))) return;
    }
  }

  /**
   * Decides who may serve the turn that is about to go out, and says whether
   * the run can go on (ADR-032).
   *
   * The prompt grows between turns -- a tool result is part of the next one --
   * so this is asked again every time rather than once per run. When nothing
   * can serve the request, compaction is tried first, but only when making the
   * prompt smaller would actually put a provider back in reach: a request no
   * provider can serve because it needs tools, or because the answer is capped
   * too high, is not a size problem and summarising it away would cost a model
   * call and a piece of the transcript for nothing.
   */
  private async prepareRoute(): Promise<boolean> {
    const { routing, logger, run } = this.input;

    let plan = this.planFor(this.providerMessages);
    if (!plan.known || plan.allowedProviderKeys.length > 0) {
      this.applyPlan(plan);
      return true;
    }

    if (
      routing.compact !== null &&
      couldCompactionHelp({ plan, floorInputTokens: routing.floorInputTokens })
    ) {
      logger.info('No provider can serve this turn; compacting first', {
        runId: run.id,
        model: run.model,
        largestUsableInputTokens: plan.largestUsableInputTokens,
        floorInputTokens: routing.floorInputTokens,
      });
      this.providerMessages = await routing.compact(plan.largestUsableInputTokens);
      plan = this.planFor(this.providerMessages);
    }

    if (plan.allowedProviderKeys.length === 0) {
      // Refused here rather than upstream: the provider would answer 404 and
      // charge nothing, but it would also take a round trip to say what the
      // registry already knows.
      // Only ever a size problem by the time it gets here: a model whose
      // providers cannot do what the run needs answers `known: false` and goes
      // out unrestricted instead (see `planRoute`).
      this.failure = noEligibleProviderFailure(
        { cause: 'size', model: run.model, ownKey: this.payer.paid },
        'The request is larger than any provider of this model can serve',
      );
      logger.warn('No eligible provider for this run', {
        runId: run.id,
        model: run.model,
        knownEndpoints: routing.endpoints.length,
        capableEndpoints: plan.capableEndpoints,
        largestUsableInputTokens: plan.largestUsableInputTokens,
      });
      return false;
    }

    this.applyPlan(plan);
    return true;
  }

  private planFor(messages: readonly RunPromptMessage[]): RoutePlan {
    const { routing, maxOutputTokens } = this.input;
    return planRoute({
      endpoints: routing.endpoints,
      inputTokens: estimateConversationTokens(messages),
      reservedOutputTokens: maxOutputTokens,
      usableSharePercent: routing.usableSharePercent,
      requiresTools: routing.requiresTools,
      requiresReasoningEffort: routing.requiresReasoningEffort,
    });
  }

  /** Carries a plan into the next request, and records what it decided. Never content. */
  private applyPlan(plan: RoutePlan): void {
    this.routing = requestRouting(plan, this.input.maxOutputTokens, this.input.routing.preferences);
    this.eligibleProviders = plan.known ? plan.allowedProviderKeys.length : null;
    if (!plan.known) return;
    this.input.logger.debug('Route planned for turn', {
      runId: this.input.run.id,
      model: this.input.run.model,
      turn: this.turns + 1,
      knownEndpoints: this.input.routing.endpoints.length,
      capableEndpoints: plan.capableEndpoints,
      eligibleEndpoints: plan.allowedProviderKeys.length,
    });
  }

  /**
   * Notices that a `latest` alias now answers as a different model.
   *
   * The snapshot the route was planned from describes the old target, so the
   * refresh is asked for immediately rather than waited for: the plan stays
   * valid for this run either way, because both targets are served by
   * providers the allowlist named.
   */
  private noteResolvedModel(usage: AiUsage | null): void {
    const { routing, run, logger } = this.input;
    if (usage === null || routing.aliasTargetSlug === null || this.aliasDriftReported) return;
    if (usage.model === routing.aliasTargetSlug || usage.model === run.model) return;

    this.aliasDriftReported = true;
    logger.info('The alias resolved to a different model than the registry has', {
      runId: run.id,
      model: run.model,
      expected: routing.aliasTargetSlug,
      actual: usage.model,
    });
    routing.onAliasDrift?.(usage.model);
  }

  /**
   * One turn, with a span around it.
   *
   * The span is here rather than inside `streamOneTurn` because a turn is
   * exactly one exchange with the provider, and what is worth recording about
   * it -- how it ended, what it cost, whether it asked for tools -- is only
   * known once it has ended.
   */
  private async traceTurn(): Promise<TurnResult> {
    const { payload, run } = this.input;
    this.turns += 1;
    const index = this.turns;
    const at = new Date();
    const started = performance.now();
    return withSpan(
      'ai.turn',
      async (span) => {
        // Measured before the request goes out: a tool call the turn makes
        // can open a domain, and what this turn paid for is what it was sent.
        const prompt = turnPrompt(this.providerMessages, this.input.runner?.toolContext() ?? null);
        const turn = await this.streamOneTurn(this.providerMessages);
        await recordMeasuredInput(this.input, turn.usage);
        this.input.timeline.record(
          turnEvent({
            index,
            turn,
            runModel: run.model,
            eligibleProviders: this.eligibleProviders,
            reasoned: this.turnSawReasoning,
            prompt,
          }),
          { at, durationMs: performance.now() - started },
        );
        span.setAttributes({
          'ai.turn.finish_reason': turn.finishReason,
          'ai.turn.tool_calls': turn.toolCalls.length,
          'ai.usage.input_tokens': turn.usage?.inputTokens,
          'ai.usage.output_tokens': turn.usage?.outputTokens,
        });
        if (turn.failure !== null) span.setStatus('error', turn.failure.code);
        return turn;
      },
      {
        correlationId: payload.correlationId,
        attributes: { 'ai.model': run.model, 'ai.turn.index': index, 'ai.run.id': run.id },
      },
    );
  }

  /**
   * Streams one answer from the provider.
   *
   * Its own abort controller, chained to the run's: a turn that overruns
   * `turnTimeoutMs` aborts only itself, while an abort of the whole run
   * (budget, cancellation) still has to reach whichever turn is in flight.
   */
  private async streamOneTurn(messages: readonly RunPromptMessage[]): Promise<TurnResult> {
    const { provider, bus, run, payload, timeouts, runner, toolsEnabled } = this.input;
    let text = '';
    let toolCalls: AiToolCall[] = [];
    let usage: AiUsage | null = null;
    let failure: RunFailure | null = null;
    let finishReason: TurnResult['finishReason'] = 'stop';

    const turnController = new AbortController();
    const onRunAbort = (): void => turnController.abort();
    this.runController.signal.addEventListener('abort', onRunAbort, { once: true });
    const turnTimer = setTimeout(() => {
      this.abortReason ??= 'turn_timeout';
      turnController.abort();
    }, timeouts.turnTimeoutMs);

    // Ends whatever named silence came before it (a compaction, the
    // previous turn's thinking) and says a fresh answer is being asked for.
    await this.phases.publish('generating');
    // What the run's answer is worth right now: everything carried over
    // from a turn that was cut off at the output cap, and nothing else
    // until this turn produces its first delta.
    this.liveText = this.carriedText;
    this.turnChars = 0;
    this.turnSawReasoning = false;
    await this.reasoning.startTurn(this.turns);

    try {
      for await (const event of provider.stream({
        messages,
        model: run.model,
        correlationId: payload.correlationId,
        signal: turnController.signal,
        timeoutMs: timeouts.turnTimeoutMs,
        maxOutputTokens: this.input.maxOutputTokens,
        tools: runner?.definitions,
        toolChoice: toolsEnabled ? 'auto' : undefined,
        reasoning: { effort: REASONING_LEVEL_TO_LOWER[run.reasoningLevel] },
        routing: this.routing,
      })) {
        switch (event.type) {
          case 'delta': {
            // Whatever the model thought before this sentence arrives first.
            await this.reasoning.flush();
            text += event.text;
            this.liveText = this.carriedText + text;
            this.turnChars = text.length;
            this.sequence += 1;
            await bus.publish({
              type: 'ai.run.progress',
              workspaceId: run.workspaceId,
              correlationId: payload.correlationId,
              emittedAt: new Date().toISOString(),
              payload: {
                runId: run.id,
                status: 'running',
                delta: event.text,
                sequence: this.sequence,
                recipientUserId: aiRunRecipient(run),
              },
            });
            break;
          }
          case 'reasoning':
            // The workspace hears that the model is thinking; only the
            // person who asked hears what (ADR-087).
            this.turnSawReasoning = true;
            await this.phases.publish('reasoning');
            await this.reasoning.push(event.text);
            break;
          case 'tool_calls':
            toolCalls = [...event.toolCalls];
            break;
          case 'usage':
            usage = event.usage;
            break;
          case 'error':
            failure = { code: event.code, message: event.message, status: event.status };
            break;
          case 'done':
            finishReason = event.finishReason;
            break;
          case 'start':
            this.turnProvider = event.provider;
            await this.payer.note(event.provider);
            break;
          default:
            break;
        }
      }
    } finally {
      clearTimeout(turnTimer);
      this.runController.signal.removeEventListener('abort', onRunAbort);
      await this.reasoning.flush();
    }

    return { text, toolCalls, usage, failure, finishReason };
  }

  /**
   * Handles a turn the output cap ended, and says whether to try again.
   *
   * Nothing in such a turn is a finished answer: the text stops mid-sentence,
   * and a tool call stops mid-JSON and can never be executed. Treating this
   * like a normal turn is what let a run announce a write, write nothing and
   * still count as completed.
   */
  private async pickUpTruncatedTurn(turn: TurnResult): Promise<boolean> {
    const { logger, run, maxOutputTokens, budgetMicroUsd } = this.input;
    const truncatedToolCall = turn.toolCalls.length > 0;
    for (const call of turn.toolCalls) {
      await this.publishToolCall(call, 'failed', toolCallTarget(call.name, call.argumentsJson));
    }

    this.truncationRetries += 1;
    this.input.timeline.record({
      kind: 'truncation_retry',
      data: { attempt: this.truncationRetries, toolCall: truncatedToolCall },
    });
    if (this.truncationRetries > MAX_TRUNCATION_RETRIES) {
      this.failure = {
        code: 'ai_response_truncated',
        message: `The answer hit the output limit of ${maxOutputTokens} tokens more than ${MAX_TRUNCATION_RETRIES} times`,
      };
      this.text = this.carriedText + turn.text;
      return false;
    }
    if (this.spentMicroUsd >= budgetMicroUsd) {
      this.failure = budgetFailure(this.input.budgetMicroUsd);
      this.text = this.carriedText + turn.text;
      return false;
    }

    logger.info('Picking up an answer that hit the output limit', {
      runId: run.id,
      attempt: this.truncationRetries,
      maxOutputTokens,
      truncatedToolCall,
    });

    // The partial turn goes back into the context either way, so the
    // model can see where it stopped. Only a truncated *text* answer is
    // carried into the result, though: a retried tool call writes its
    // preamble again, and keeping both would duplicate it in the answer.
    this.providerMessages = [
      ...this.providerMessages,
      ...(turn.text.length > 0 ? [{ role: 'assistant' as const, content: turn.text }] : []),
      {
        role: 'user' as const,
        content: truncatedToolCall ? TRUNCATION_TOOL_RETRY_PROMPT : TRUNCATION_CONTINUE_PROMPT,
      },
    ];
    if (!truncatedToolCall) this.carriedText += turn.text;
    return true;
  }

  /**
   * Asks again for a turn that came back empty, and says whether to go on.
   * Safe to repeat: nothing of it was executed or shown, so the same prompt
   * goes out unchanged. Not silent: the panel gets a `retrying` phase, and the
   * run, once the retries are spent, a failure that says what happened.
   */
  private async retryEmptyTurn(turn: TurnResult): Promise<boolean> {
    const { logger, run, budgetMicroUsd } = this.input;
    const interrupted = turn.failure !== null;
    this.emptyTurnRetries += 1;
    logger.warn('A turn came back without text or tool calls', {
      runId: run.id,
      model: run.model,
      interrupted,
      sawReasoning: this.turnSawReasoning,
      attempt: this.emptyTurnRetries,
    });
    if (this.emptyTurnRetries > MAX_EMPTY_TURN_RETRIES) {
      this.failure = emptyTurnFailure(this.incompleteTurnFacts(interrupted));
      return false;
    }
    if (this.spentMicroUsd >= budgetMicroUsd) {
      this.failure = budgetFailure(budgetMicroUsd);
      return false;
    }
    await this.phases.publish('retrying');
    return true;
  }

  private incompleteTurnFacts(interrupted: boolean): AiRunIncompleteTurnArgs {
    const { run } = this.input;
    return {
      interrupted,
      model: run.model,
      effort: REASONING_LEVEL_TO_LOWER[run.reasoningLevel],
      attempts: Math.max(1, this.emptyTurnRetries),
      turnChars: this.turnChars,
      sawReasoning: this.turnSawReasoning,
      toolIterations: this.toolIterations,
    };
  }

  /** Runs the turn's tool calls; `false` when the run must stop afterwards. */
  private async dispatchToolCalls(turn: TurnResult): Promise<boolean> {
    const { prisma, run, maxToolIterations, budgetMicroUsd } = this.input;

    // A call the provider never finished assembling (no id, no name) cannot
    // be executed, and persisting it would produce an assistant message the
    // adapter has to drop again on the next request. Report it instead of
    // dropping it in silence.
    const runnable = turn.toolCalls.filter((call) => call.id.length > 0 && call.name.length > 0);
    await this.reportUndeliveredToolCalls(turn.toolCalls, runnable);
    if (runnable.length === 0) {
      this.failure = {
        code: 'ai_tool_call_invalid',
        message: 'The model requested a tool call the provider did not deliver completely',
      };
      return false;
    }

    this.toolIterations += 1;
    if (this.toolIterations > maxToolIterations) {
      this.failure = {
        code: 'ai_tool_limit_exceeded',
        message: `Reached the tool iteration limit of ${maxToolIterations}`,
        // The limit is the one fact the reader already had (issue #118). What
        // the run actually did with its calls is what decides whether the
        // answer is a higher limit or a different way in, so it is said here.
        diagnosis: toolLoopDiagnosis({
          limit: maxToolIterations,
          tallies: this.input.runner?.tallies() ?? [],
        }),
      };
      return false;
    }
    if (this.spentMicroUsd >= budgetMicroUsd) {
      this.failure = budgetFailure(this.input.budgetMicroUsd);
      return false;
    }

    const wireToolCalls = toWireToolCalls(runnable);
    // The transcript keeps the whole assistant turn including anything
    // carried over from a continued answer; the wire message repeats only
    // this turn's text, because the earlier part is already in the context.
    await persistCountedMessage(prisma, {
      conversationId: run.conversationId!,
      role: 'ASSISTANT',
      content: this.text,
      toolCalls: wireToolCalls as unknown as Prisma.InputJsonValue,
      runId: run.id,
      estimatedTokens: estimateMessageTokens({ role: 'assistant', content: this.text }),
    });
    this.carriedText = '';

    const toolMessages = await this.runToolCalls(runnable);
    if (this.failure !== null) return false;
    if (this.paused) {
      this.input.logger.info('Run paused on a human checkpoint', { runId: run.id });
      return false;
    }

    this.providerMessages = [
      ...this.providerMessages,
      { role: 'assistant', content: turn.text, toolCalls: wireToolCalls },
      ...toolMessages,
    ];
    return true;
  }

  /**
   * Executes the runnable calls one after another.
   *
   * Never in parallel: two mutating calls to the same document in flight at
   * once is exactly the race we do not want, and the ordering also keeps the
   * transcript readable.
   */
  private async runToolCalls(runnable: readonly AiToolCall[]): Promise<AiMessage[]> {
    const { prisma, run, payload, runner } = this.input;
    const messages: AiMessage[] = [];

    for (const call of runnable) {
      if (Date.now() > this.runDeadline) {
        this.failure = runTimeoutFailure(this.input.timeouts, this.describeTimeout);
        return messages;
      }
      // Computed once per call and reused for the `succeeded`/`failed`
      // event below: the arguments (and therefore the target) never
      // change between the two.
      const target = toolCallTarget(call.name, call.argumentsJson);
      await this.publishToolCall(call, 'started', target);
      const at = new Date();
      const started = performance.now();
      const skipped = this.paused;

      // Whatever the model meant to do after asking waits for the answer too:
      // a write queued behind a request for approval is exactly the write the
      // approval is about (issue #140). Every call still gets its tool
      // message, or the transcript would hold a call without a result.
      const result = this.paused
        ? { text: PAUSED_CALL_TEXT, isError: true, refused: true }
        : await runner!.run({
            name: call.name,
            argumentsJson: call.argumentsJson,
            correlationId: payload.correlationId,
          });
      if (result.pausesRun === true) this.paused = true;
      this.input.timeline.record(
        toolCallEvent({
          iteration: this.toolIterations,
          toolName: call.name,
          target,
          subject: toolCallSubject(call.name, call.argumentsJson),
          result,
          skipped,
          provenance: skipped ? {} : this.provenance.observe(call.name, result),
        }),
        { at, durationMs: skipped ? 0 : performance.now() - started },
      );

      await persistCountedMessage(prisma, {
        conversationId: run.conversationId!,
        role: 'TOOL',
        content: result.text,
        toolCallId: call.id,
        toolName: call.name,
        runId: run.id,
        // The answer stays in the conversation, so the next run reads it
        // too: it has to read it as foreign as well (issue #397).
        untrustedOrigin: result.untrustedOrigin ?? null,
        estimatedTokens: estimateMessageTokens({ role: 'tool', content: result.text }),
      });

      await this.publishToolCall(
        call,
        result.refused ? 'refused' : result.isError ? 'failed' : 'succeeded',
        target,
      );
      messages.push({
        role: 'tool',
        content: result.text,
        toolCallId: call.id,
        toolName: call.name,
      });
    }
    return messages;
  }

  private async reportUndeliveredToolCalls(
    all: readonly AiToolCall[],
    runnable: readonly AiToolCall[],
  ): Promise<void> {
    for (const call of all) {
      if (runnable.includes(call)) continue;
      this.input.timeline.record(
        toolCallEvent({
          iteration: this.toolIterations,
          toolName: call.name.length > 0 ? call.name : 'unbekannt',
          target: null,
          result: null,
          skipped: false,
        }),
      );
      await this.publishToolCall(call, 'failed', toolCallTarget(call.name, call.argumentsJson));
      this.input.logger.warn('Discarding a tool call the provider did not deliver completely', {
        runId: this.input.run.id,
        toolName: call.name,
      });
    }
  }

  private async publishToolCall(
    call: AiToolCall,
    status: ToolCallStatus,
    target: string | null,
  ): Promise<void> {
    await publishToolCallEvent(this.input, {
      iteration: this.toolIterations,
      call,
      status,
      target,
    });
  }

  /**
   * Renews the row's heartbeat, and notices when the run stopped being ours.
   *
   * A heartbeat write does two things at once: `count === 0` reports that the
   * row is no longer RUNNING -- cancelled through the API, or reaped by
   * maintenance -- which is how `POST /cancel` reaches this loop without a
   * second channel.
   */
  private async beat(): Promise<void> {
    const touched = await this.input.prisma.aiRun.updateMany({
      where: { id: this.input.run.id, status: 'RUNNING' },
      data: {
        heartbeatAt: new Date(),
        // Only ever grows while the run is in flight, and the terminal
        // writes overwrite it with the final text either way.
        ...(this.liveText.length > 0 ? { resultText: this.liveText } : {}),
      },
    });
    if (touched.count === 0) {
      this.abortReason ??= 'cancelled';
      this.runController.abort();
    }
  }

  /**
   * The same thing said to the person: which limit ran out, at which thinking
   * level, and whether any of the answer had arrived by then. Stored on the
   * run and shown in the panel instead of the canned sentence, the way
   * `ai_tool_limit_exceeded` already reads out its tally (ADR-059).
   */
  private readonly describeTimeout = (limit: 'turn' | 'run', limitMs: number): AiRunDiagnosis =>
    runTimeoutDiagnosis({
      limit,
      limitMs,
      model: this.input.run.model,
      effort: REASONING_LEVEL_TO_LOWER[this.input.run.reasoningLevel],
      turnChars: this.turnChars,
      sawReasoning: this.turnSawReasoning,
      toolIterations: this.toolIterations,
    });
}

/** Runs the conversation with the provider and reports what it produced. */
export async function executeRun(input: RunExecutionInput): Promise<RunOutcome> {
  return new RunExecution(input).execute();
}
