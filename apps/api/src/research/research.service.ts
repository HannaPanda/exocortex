import { Inject, Injectable } from '@nestjs/common';

import {
  AiProviderError,
  checkPublicAddress,
  looksLikeBotChallenge,
  readLinkTitle,
  type StealthWebFetcher,
  type StealthWebPage,
  type WebFetcher,
  type WebPage,
  type WebSearcher,
} from '@exocortex/ai';
import { assertPolicy, canReadWorkspace, WorkspaceAccessService } from '@exocortex/auth';
import {
  type LinkTitleRequest,
  type LinkTitleResponse,
  type WebFetchMode,
  type WebFetchRequest,
  type WebFetchResponse,
  type WebSearchRequest,
  type WebSearchResponse,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { LOGGER } from '../common/logger.provider';
import { SettingsService } from '../platform/settings.service';

import { STEALTH_WEB_FETCHER, WEB_FETCHER, WEB_SEARCHER } from './research-tokens';
import { assertRunMayReachTheWeb } from './web-reach';

/**
 * How long the stealth browser may take for one page. Longer than Steel's 45 s,
 * because getting past a bot check means waiting for it to let the browser in.
 */
const STEALTH_TIMEOUT_MS = 60_000;

type FetchOutcome = Pick<WebFetchResponse, 'mode' | 'attempts' | 'challenge' | 'stealth'>;

/**
 * Searching and reading the open web (issue #26).
 *
 * The service is thin on purpose: two back ends that already speak their own
 * protocols (`@exocortex/ai`'s SearXNG and Steel clients), and three decisions
 * that have to happen here rather than in either of them.
 *
 * 1. **Is this switched on.** `ai.webResearchEnabled` is workspace-scoped and
 *    defaults to off, so "not configured" and "not wanted" are one answer.
 * 2. **May this address be fetched.** `checkPublicAddress` runs before Steel
 *    sees the URL, and again on the address Steel says it ended up at. The
 *    browser sits inside this host's Docker network, so this is the only fence
 *    between a model's sentence and Grafana's admin page. The stealth browser
 *    (issue #407) gets the same two checks, and its own guard proxy plus the
 *    host firewall for everything in between.
 * 3. **How much text comes back.** `ai.webResearchMaxChars`, applied here and
 *    announced as `truncated`, because a silently shortened page is one a model
 *    will summarize as though it had read the end.
 *
 * What is deliberately *not* here: counting fetches per run. That is a property
 * of a run, and only the worker's tool loop knows what a run is
 * (`ai.webResearchMaxFetchesPerRun`, `apps/worker/src/tool-runner.ts`).
 */
@Injectable()
export class ResearchService {
  constructor(
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(WEB_SEARCHER) private readonly searcher: WebSearcher | null,
    @Inject(WEB_FETCHER) private readonly fetcher: WebFetcher | null,
    @Inject(STEALTH_WEB_FETCHER) private readonly stealth: StealthWebFetcher | null,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
  ) {}

  async search(input: {
    workspaceId: string;
    userId: string;
    request: WebSearchRequest;
  }): Promise<WebSearchResponse> {
    const settings = await this.authorize(input.workspaceId, input.userId);
    const searcher = this.searcher;
    if (searcher === null) {
      throw new AppError(
        'web_research_unavailable',
        'No search instance is configured (SEARXNG_BASE_URL)',
      );
    }

    const limit = Math.min(input.request.limit ?? settings.maxResults, settings.maxResults);
    const startedAt = Date.now();
    const answer = await asApiError(() =>
      searcher.search({
        query: input.request.query,
        limit,
        language: input.request.language,
        correlationId: currentCorrelationId(),
      }),
    );

    if (answer.unresponsiveEngines.length > 0) {
      this.logger.info('Some search engines did not answer', {
        workspaceId: input.workspaceId,
        engines: answer.unresponsiveEngines,
      });
    }

    return {
      query: answer.query,
      results: answer.results.map((result) => ({ ...result })),
      unresponsiveEngines: [...answer.unresponsiveEngines],
      tookMs: Date.now() - startedAt,
    };
  }

  async fetch(input: {
    workspaceId: string;
    userId: string;
    request: WebFetchRequest;
  }): Promise<WebFetchResponse> {
    const settings = await this.authorize(input.workspaceId, input.userId);
    const mode: WebFetchMode = input.request.mode ?? 'auto';
    const stealthState = this.stealthState(settings.stealthEnabled);

    const checked = await checkPublicAddress(input.request.url);
    if (!checked.allowed) throw refusedAddress(checked.reason, checked.detail);

    const startedAt = Date.now();
    const answer = (page: WebPage, outcome: FetchOutcome): WebFetchResponse => {
      const maxChars = Math.min(input.request.maxChars ?? settings.maxChars, settings.maxChars);
      const truncated = page.markdown.length > maxChars;
      return {
        requestedUrl: checked.url,
        url: page.url,
        title: page.title,
        description: page.description,
        statusCode: page.statusCode,
        markdown: truncated ? page.markdown.slice(0, maxChars) : page.markdown,
        truncated,
        links: input.request.includeLinks ? page.links.map((link) => ({ ...link })) : [],
        tookMs: Date.now() - startedAt,
        ...outcome,
      };
    };

    // The stealth browser alone: asked for by name, or the only browser there is.
    const steel = this.fetcher;
    if (mode === 'stealth' || (steel === null && mode === 'auto' && stealthState === 'ready')) {
      const page = await this.fetchStealthily(input.workspaceId, checked.url, stealthState);
      return answer(page, {
        mode: 'stealth',
        attempts: 1,
        challenge: page.blocked || looksLikeBotChallenge(page),
        stealth: 'used',
      });
    }
    if (steel === null) {
      throw new AppError('web_research_unavailable', 'No browser is configured (STEEL_BASE_URL)');
    }

    const page = await asApiError(() =>
      steel.fetch({ url: checked.url, correlationId: currentCorrelationId() }),
    );
    await this.checkLanding(input.workspaceId, checked.url, page.url);

    const challenge = looksLikeBotChallenge(page);
    if (mode === 'standard' || !challenge) {
      return answer(page, { mode: 'standard', attempts: 1, challenge, stealth: 'not_needed' });
    }
    if (stealthState !== 'ready') {
      return answer(page, { mode: 'standard', attempts: 1, challenge, stealth: stealthState });
    }

    // Steel got a bot check. The second attempt is the stealth browser, and it
    // counts as a fetch of its own (the worker reads `attempts`). When the
    // service fails, Steel's answer still goes back, saying why it is the
    // only one: a run must never hang on a second browser.
    let second: StealthWebPage;
    try {
      second = await this.fetchStealthily(input.workspaceId, checked.url, stealthState);
    } catch (error) {
      if (!(error instanceof AppError) || error.code === 'web_address_refused') throw error;
      const stealth = error.code === 'web_fetch_failed' ? 'failed' : 'unavailable';
      this.logger.warn('The stealth browser could not stand in for Steel', {
        workspaceId: input.workspaceId,
        host: hostOf(checked.url),
        outcome: stealth,
        reason: error.message,
      });
      return answer(page, { mode: 'standard', attempts: 2, challenge, stealth });
    }
    return answer(second, {
      mode: 'stealth',
      attempts: 2,
      challenge: second.blocked || looksLikeBotChallenge(second),
      stealth: 'used',
    });
  }

  /** Whether the stealth browser may be asked, as the outcome word when it may not. */
  private stealthState(enabled: boolean): 'ready' | 'switched_off' | 'not_configured' {
    if (!enabled) return 'switched_off';
    return this.stealth === null ? 'not_configured' : 'ready';
  }

  /**
   * One page through the stealth service (issue #407), with the same landing
   * check as Steel's. The service's own guard keeps the browser off private
   * addresses while the page loads; this is the check on where it ended up.
   */
  private async fetchStealthily(
    workspaceId: string,
    url: string,
    state: 'ready' | 'switched_off' | 'not_configured',
  ): Promise<StealthWebPage> {
    const stealth = this.stealth;
    if (state === 'switched_off' || stealth === null) {
      throw new AppError(
        'web_research_unavailable',
        state === 'switched_off'
          ? 'Fetching with the stealth browser is switched off (ai.webStealthFetchEnabled)'
          : 'No stealth browser is configured (STEALTH_FETCH_BASE_URL)',
      );
    }
    const page = await asApiError(() =>
      stealth.fetch({ url, timeoutMs: STEALTH_TIMEOUT_MS, correlationId: currentCorrelationId() }),
    );
    if (page.refusedRequests > 0) {
      this.logger.info('The stealth browser was kept off private addresses', {
        workspaceId,
        host: hostOf(url),
        refused: page.refusedRequests,
      });
    }
    await this.checkLanding(workspaceId, url, page.url);
    return page;
  }

  /**
   * The address the browser ended up at is checked too. A redirect is the
   * cheapest way past a check that only looks at what was typed, and the cost
   * of being wrong here is the whole point of the check.
   */
  private async checkLanding(
    workspaceId: string,
    requested: string,
    landed: string,
  ): Promise<void> {
    if (landed === requested) return;
    const afterRedirect = await checkPublicAddress(landed);
    if (afterRedirect.allowed) return;
    this.logger.info('A redirect left the public internet', {
      workspaceId,
      from: requested,
      reason: afterRedirect.reason,
    });
    throw refusedAddress(afterRedirect.reason, afterRedirect.detail);
  }

  /**
   * The title of a web page, for a link pasted into a page (issue #322).
   *
   * Membership, and for a person no AI switch: a person pasting an address
   * is not asking the AI anything. A run of the built-in AI is (issue #425):
   * for it the title is a request to an address it chose, so it follows the
   * web research switch (`assertRunMayReachTheWeb`) and the run's budget in
   * the worker. The read itself is `readLinkTitle`, which goes through
   * the guarded fetch (public addresses only, judged at the socket) and never
   * through Steel. The log names the host and the outcome, not the path, which
   * can carry somebody's query.
   */
  async linkTitle(input: {
    workspaceId: string;
    userId: string;
    request: LinkTitleRequest;
  }): Promise<LinkTitleResponse> {
    const role = await this.access.findRole(input.workspaceId, input.userId);
    assertPolicy(canReadWorkspace(role));
    await assertRunMayReachTheWeb(this.settings, input.workspaceId);
    const startedAt = Date.now();
    const result = await readLinkTitle(input.request.url);
    this.logger.info('Read a link title', {
      workspaceId: input.workspaceId,
      host: hostOf(result.url),
      outcome: result.outcome,
      tookMs: Date.now() - startedAt,
    });
    return result;
  }

  /**
   * Membership, then the switch.
   *
   * `canReadWorkspace` rather than something stricter: reading a public web
   * page changes nothing here, and a reader who may ask the AI a question may
   * ask it a question that needs the web.
   */
  private async authorize(
    workspaceId: string,
    userId: string,
  ): Promise<{ maxChars: number; maxResults: number; stealthEnabled: boolean }> {
    const role = await this.access.findRole(workspaceId, userId);
    assertPolicy(canReadWorkspace(role));

    const settings = await this.settings.getForWorkspace(workspaceId);
    if (!settings['ai.enabled'] || !settings['ai.webResearchEnabled']) {
      throw new AppError('web_research_unavailable', 'Web research is switched off');
    }
    return {
      maxChars: settings['ai.webResearchMaxChars'],
      maxResults: settings['ai.webSearchMaxResults'],
      stealthEnabled: settings['ai.webStealthFetchEnabled'],
    };
  }
}

function hostOf(address: string): string | null {
  try {
    return new URL(address).host;
  } catch {
    return null;
  }
}

/** One refusal shape for every reason the address check can give. */
function refusedAddress(reason: string, detail: string): AppError {
  return new AppError('web_address_refused', `Address refused (${reason}): ${detail}`);
}

/**
 * Turns the clients' `AiProviderError` into the API's own error shape.
 *
 * Both codes the clients raise are codes on the wire here, and the split is the
 * one that matters to a caller: `web_fetch_failed` means that page did not load
 * and another address is worth trying, `ai_provider_unavailable` means the
 * browser or the search instance is down and no address will work right now.
 * Without this translation both would arrive as an unexplained 500.
 */
async function asApiError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AiProviderError) {
      const code =
        error.code === 'web_fetch_failed' || error.code === 'web_address_refused'
          ? error.code
          : 'ai_provider_unavailable';
      throw new AppError(code, error.message);
    }
    throw error;
  }
}
