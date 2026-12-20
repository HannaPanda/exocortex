import { describe, expect, it, vi } from 'vitest';

import {
  AiProviderError,
  type StealthWebFetcher,
  type StealthWebPage,
  type WebFetcher,
  type WebPage,
} from '@exocortex/ai';
import { type WorkspaceAccessService } from '@exocortex/auth';
import { type WebFetchRequest } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { runWithRequestContext } from '../common/correlation';
import { type SettingsService } from '../platform/settings.service';

import { ResearchService } from './research.service';

/**
 * The stealth browser as a second way to read a page (issue #407).
 *
 * Literal public addresses throughout, so the address check runs for real and
 * needs no resolver: whatever is refused here is refused by the same function
 * that guards Steel.
 */

const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
const PUBLIC = 'http://93.184.215.14/artikel';

const CHALLENGE: WebPage = {
  url: PUBLIC,
  title: 'Just a moment...',
  description: null,
  markdown: '',
  statusCode: 403,
  links: [],
};

const ARTICLE: StealthWebPage = {
  url: PUBLIC,
  title: 'Der Artikel',
  description: null,
  markdown: 'Der eigentliche Text.',
  statusCode: 200,
  links: [],
  blocked: false,
  refusedRequests: 0,
};

function serviceWith(input: {
  steel?: WebPage | Error;
  stealth?: StealthWebPage | Error | null;
  stealthEnabled?: boolean;
  researchEnabled?: boolean;
}) {
  const steel = {
    fetch: vi.fn(() =>
      input.steel instanceof Error
        ? Promise.reject(input.steel)
        : Promise.resolve(input.steel ?? CHALLENGE),
    ),
  } satisfies WebFetcher;
  const stealth =
    input.stealth === null
      ? null
      : ({
          fetch: vi.fn(() =>
            input.stealth instanceof Error
              ? Promise.reject(input.stealth)
              : Promise.resolve(input.stealth ?? ARTICLE),
          ),
        } satisfies StealthWebFetcher);
  const access = { findRole: () => Promise.resolve('OWNER') } as unknown as WorkspaceAccessService;
  const settings = {
    getForWorkspace: () =>
      Promise.resolve({
        'ai.enabled': true,
        'ai.webResearchEnabled': input.researchEnabled ?? true,
        'ai.webResearchMaxChars': 20_000,
        'ai.webSearchMaxResults': 8,
        'ai.webStealthFetchEnabled': input.stealthEnabled ?? true,
      }),
  } as unknown as SettingsService;
  const service = new ResearchService(logger, null, steel, stealth, access, settings);
  return { service, steel, stealth };
}

function fetchOf(request: Partial<WebFetchRequest> & { url?: string }) {
  return {
    workspaceId: 'ws',
    userId: 'user',
    request: { url: PUBLIC, includeLinks: false, ...request },
  };
}

describe('ResearchService.fetch with a stealth browser (issue #407)', () => {
  it('asks the stealth browser a second time when Steel got a bot check', async () => {
    const { service, stealth } = serviceWith({});
    const answer = await service.fetch(fetchOf({}));
    expect(stealth?.fetch).toHaveBeenCalledOnce();
    expect(answer).toMatchObject({
      mode: 'stealth',
      attempts: 2,
      challenge: false,
      stealth: 'used',
      markdown: 'Der eigentliche Text.',
    });
  });

  it('keeps Steel’s answer and asks nobody else when it was the page', async () => {
    const page = { ...CHALLENGE, title: 'Seite', markdown: 'Text', statusCode: 200 };
    const { service, stealth } = serviceWith({ steel: page });
    const answer = await service.fetch(fetchOf({}));
    expect(stealth?.fetch).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ mode: 'standard', attempts: 1, stealth: 'not_needed' });
  });

  it('never tries a second browser in standard mode', async () => {
    const { service, stealth } = serviceWith({});
    const answer = await service.fetch(fetchOf({ mode: 'standard' }));
    expect(stealth?.fetch).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ mode: 'standard', challenge: true, stealth: 'not_needed' });
  });

  it('says so when the setting is off, and does not ask', async () => {
    const { service, stealth } = serviceWith({ stealthEnabled: false });
    const answer = await service.fetch(fetchOf({}));
    expect(stealth?.fetch).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ attempts: 1, challenge: true, stealth: 'switched_off' });
    await expect(service.fetch(fetchOf({ mode: 'stealth' }))).rejects.toMatchObject({
      code: 'web_research_unavailable',
    });
  });

  it('says so when no service is configured', async () => {
    const { service } = serviceWith({ stealth: null });
    const answer = await service.fetch(fetchOf({}));
    expect(answer).toMatchObject({ mode: 'standard', challenge: true, stealth: 'not_configured' });
  });

  it('keeps Steel’s answer when the service is down, with a word for why', async () => {
    const { service } = serviceWith({
      stealth: new AiProviderError('ai_provider_unavailable', 'connection refused'),
    });
    const answer = await service.fetch(fetchOf({}));
    expect(answer).toMatchObject({
      mode: 'standard',
      attempts: 2,
      challenge: true,
      stealth: 'unavailable',
    });
  });

  it('refuses a private address before either browser sees it', async () => {
    const { service, steel, stealth } = serviceWith({});
    for (const url of ['http://127.0.0.1:8080/', 'http://10.0.0.5/', 'http://169.254.169.254/']) {
      await expect(service.fetch(fetchOf({ url, mode: 'stealth' }))).rejects.toMatchObject({
        code: 'web_address_refused',
      });
    }
    expect(steel.fetch).not.toHaveBeenCalled();
    expect(stealth?.fetch).not.toHaveBeenCalled();
  });

  it('refuses a page the stealth browser was redirected into the private network', async () => {
    const { service } = serviceWith({ stealth: { ...ARTICLE, url: 'http://192.168.1.1/admin' } });
    await expect(service.fetch(fetchOf({ mode: 'stealth' }))).rejects.toMatchObject({
      code: 'web_address_refused',
    });
  });

  it('passes the service’s own refusal on as a refusal', async () => {
    const { service } = serviceWith({
      stealth: new AiProviderError('web_address_refused', 'refused by the guard'),
    });
    await expect(service.fetch(fetchOf({}))).rejects.toMatchObject({
      code: 'web_address_refused',
    });
  });
});

/**
 * The title of a pasted link (issue #322) asked by a run of the built-in AI
 * (issue #425): for the run it is a request to an address it chose, so it
 * follows the web research switch; a person pasting a link does not.
 */
describe('ResearchService.linkTitle and the web research switch', () => {
  // Not an http(s) address: refused before any socket opens, so reaching the
  // answer proves the switch let the call through without the network.
  const request = { url: 'ftp://example.com/datei' };
  const asRun = <T>(operation: () => Promise<T>) =>
    runWithRequestContext({ correlationId: 'corr', aiRunId: 'run-1' }, operation);

  it('refuses a run while web research is off', async () => {
    const { service } = serviceWith({ researchEnabled: false });
    await expect(
      asRun(() => service.linkTitle({ workspaceId: 'ws', userId: 'user', request })),
    ).rejects.toMatchObject({ code: 'web_research_unavailable' });
  });

  it('answers a run while web research is on', async () => {
    const { service } = serviceWith({});
    await expect(
      asRun(() => service.linkTitle({ workspaceId: 'ws', userId: 'user', request })),
    ).resolves.toMatchObject({ outcome: 'refused' });
  });

  it('answers a person whatever the switch says', async () => {
    const { service } = serviceWith({ researchEnabled: false });
    await expect(
      service.linkTitle({ workspaceId: 'ws', userId: 'user', request }),
    ).resolves.toMatchObject({ outcome: 'refused' });
  });
});
