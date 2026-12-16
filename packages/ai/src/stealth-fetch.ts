import { z } from 'zod';

import { type Logger } from '@exocortex/logger';

import { AiProviderError } from './provider';
import { type WebFetchInput, type WebPage } from './steel';

/**
 * A page the stealth service rendered (issue #407): a `WebPage` plus what only
 * that service can say about it.
 */
export interface StealthWebPage extends WebPage {
  /** The service still saw a bot check after it tried to get past it. */
  blocked: boolean;
  /** Connections the browser tried and the guard proxy refused (private targets). */
  refusedRequests: number;
}

export interface StealthWebFetcher {
  fetch(input: WebFetchInput): Promise<StealthWebPage>;
}

/** The answer of `POST /fetch` in `deploy/stealth-fetch/server.py`. */
const stealthAnswerSchema = z.object({
  status: z.number().int().nullable().default(null),
  finalUrl: z.string().min(1),
  title: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  markdown: z.string().default(''),
  links: z
    .array(z.object({ url: z.string(), text: z.string().default('') }))
    .default([])
    .transform((links) => links.slice(0, 50)),
  blocked: z.boolean().default(false),
  refusedRequests: z.number().int().nonnegative().default(0),
});

const stealthErrorSchema = z.object({ error: z.string(), detail: z.string().optional() });

export interface StealthWebFetcherOptions {
  /** Base URL of the service, e.g. `http://127.0.0.1:8092`. No trailing slash. */
  baseUrl: string;
  logger: Logger;
}

/**
 * The client of the stealth fetch service, the second way web research reads
 * a page (issue #407, deploy/stealth-fetch).
 *
 * The service answers with a word for every failure, and those words map onto
 * the same two codes Steel's client raises, so the API tells a caller the same
 * thing whichever browser failed: `web_fetch_failed` means this page did not
 * load, `ai_provider_unavailable` means the service is down or busy and no
 * address would work right now. A refusal by the service's own guard is
 * `web_address_refused`, which the API never has to translate.
 */
export function createStealthWebFetcher(options: StealthWebFetcherOptions): StealthWebFetcher {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');

  return {
    async fetch(input: WebFetchInput): Promise<StealthWebPage> {
      const timeoutMs = input.timeoutMs ?? 60_000;
      const controller = new AbortController();
      // The service kills its browser at the page timeout plus a grace period
      // for starting Chromium; this client waits a little longer than that so
      // the service's own `timeout` answer arrives instead of an abort.
      const timeout = setTimeout(() => controller.abort(), timeoutMs + 20_000);
      try {
        const response = await fetch(`${baseUrl}/fetch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: input.url, timeoutMs }),
          signal: controller.signal,
        });
        const body: unknown = await response.json().catch(() => null);

        if (!response.ok) {
          const failure = stealthErrorSchema.safeParse(body);
          const word = failure.success ? failure.data.error : `status_${response.status}`;
          options.logger.info('The stealth service could not fetch the page', {
            correlationId: input.correlationId,
            status: response.status,
            error: word,
          });
          if (word === 'address_refused') {
            throw new AiProviderError(
              'web_address_refused',
              'The stealth browser was refused a private address',
            );
          }
          throw new AiProviderError(
            word === 'fetch_failed' ? 'web_fetch_failed' : 'ai_provider_unavailable',
            `The stealth service answered ${response.status} (${word})`,
            { status: response.status },
          );
        }

        const parsed = stealthAnswerSchema.safeParse(body);
        if (!parsed.success) {
          throw new AiProviderError(
            'ai_provider_unavailable',
            `The stealth service returned an unexpected shape: ${parsed.error.message.slice(0, 200)}`,
          );
        }
        const page = parsed.data;
        return {
          url: page.finalUrl,
          title: page.title?.trim() || null,
          description: page.description?.trim() || null,
          markdown: page.markdown.trim(),
          statusCode: page.status,
          links: page.links,
          blocked: page.blocked,
          refusedRequests: page.refusedRequests,
        };
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        throw new AiProviderError(
          'ai_provider_unavailable',
          controller.signal.aborted
            ? `The stealth service did not answer within ${timeoutMs + 20_000}ms`
            : `The stealth service is unreachable: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

/** Null when no URL is configured: the deployment has no stealth browser, which is the default. */
export function createOptionalStealthWebFetcher(options: {
  baseUrl: string | undefined;
  logger: Logger;
}): StealthWebFetcher | null {
  if (options.baseUrl === undefined || options.baseUrl.length === 0) return null;
  return createStealthWebFetcher({ baseUrl: options.baseUrl, logger: options.logger });
}
