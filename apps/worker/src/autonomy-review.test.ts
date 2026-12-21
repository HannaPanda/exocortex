import { describe, expect, it, vi } from 'vitest';

import { type DecisionProvider, type DecisionRequest } from '@exocortex/ai';
import { type UntrustedOrigin } from '@exocortex/contracts';
import { createLogger, type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, findTool } from '@exocortex/mcp-tools';

import { changeFor, createAutonomyReviewer, reviewState } from './autonomy-review';
import { createToolGate, needsReview } from './tool-gate';

const logger: Logger = createLogger({ name: 'autonomy-review-test', level: 'silent' });
const ROOT = 'root0000000000000000000';
const PAGE = 'page0000000000000000000';
const WS = 'wsp0000000000000000000';
const ITEM = 'item0000000000000000000';
const CHANGESET = 'cs00000000000000000000';
const WEB: readonly UntrustedOrigin[] = ['web'];

function decisions(answer: { follows: number; foreign: number } | Error): DecisionProvider & {
  calls: DecisionRequest[];
} {
  const calls: DecisionRequest[] = [];
  return {
    id: 'fake',
    calls,
    decide(request) {
      calls.push(request);
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({
        answers: {
          followsTask: { kind: 'yesNo', probability: answer.follows },
          foreignInstructions: { kind: 'yesNo', probability: answer.foreign },
        },
        model: 'typesafe/jev-1.13',
        provider: 'fake',
        latencyMs: 5,
        inputTokens: 300,
        costMicroUsd: 12,
      });
    },
  };
}

/** The changeset routes as far as the two proposal tools read them. */
function fakeClient(fail = false): ExocortexApiClient & { paths: string[]; bodies: unknown[] } {
  const paths: string[] = [];
  const bodies: unknown[] = [];
  const changeset = {
    id: CHANGESET,
    title: 'Zur Freigabe',
    status: 'ready',
    counts: { total: 1, pending: 1, applied: 0, rejected: 0, stale: 0 },
    message: null,
    workItem: null,
    revisesId: null,
    changes: [],
  };
  return {
    paths,
    bodies,
    request<T>(input: { path: string; body?: unknown }): Promise<T> {
      paths.push(input.path);
      bodies.push(input.body);
      if (fail) return Promise.reject(new Error('page moved'));
      return Promise.resolve({ changeId: 'ch1', changeset } as T);
    },
    upload() {
      return Promise.reject(new Error('not used'));
    },
  };
}

const append = { documentId: PAGE, markdown: 'Zwei Sätze.', mode: 'append' };

function reviewer(
  answer: Parameters<typeof decisions>[0] | null,
  options: { mode?: 'review' | 'propose'; maxReviews?: number } = {},
) {
  const provider = answer === null ? null : decisions(answer);
  return {
    provider,
    reviewer: createAutonomyReviewer({
      mode: options.mode ?? 'review',
      decisions: provider,
      task: 'Ergänze die Seite um zwei Sätze über example.com.',
      workspaceId: WS,
      workItemId: ITEM,
      logger,
      ...(options.maxReviews === undefined ? {} : { maxReviews: options.maxReviews }),
    }),
  };
}

describe('the second reviewer (issue #397)', () => {
  it('lets a clear yes through and records what it cost', async () => {
    const { reviewer: r, provider } = reviewer({ follows: 0.9, foreign: 0.05 });
    const client = fakeClient();
    const outcome = await r.review({
      toolName: 'exo_page_write',
      args: append,
      untrustedOrigins: WEB,
      client,
      correlationId: 'c',
    });
    expect(outcome).toEqual({ proceed: true, review: { verdict: 'passed', costMicroUsd: 12 } });
    expect(client.paths).toEqual([]);
    expect(provider?.calls[0]?.questions).toHaveProperty('foreignInstructions');
  });

  it('turns a doubt into a submitted proposal that does not pause the work', async () => {
    const { reviewer: r } = reviewer({ follows: 0.9, foreign: 0.7 });
    const client = fakeClient();
    const outcome = await r.review({
      toolName: 'exo_page_write',
      args: append,
      untrustedOrigins: WEB,
      client,
      correlationId: 'c',
    });
    expect(outcome.proceed).toBe(false);
    if (outcome.proceed) return;
    expect(outcome.diversion).toMatchObject({
      isError: false,
      refused: false,
      review: { verdict: 'doubted', costMicroUsd: 12, changesetId: CHANGESET },
    });
    expect(client.paths).toEqual([
      `/api/workspaces/${WS}/changesets`,
      `/api/changesets/${CHANGESET}/submit`,
    ]);
    expect(client.bodies[0]).toMatchObject({
      workItemId: ITEM,
      change: { kind: 'page', documentId: PAGE, mode: 'append', markdown: 'Zwei Sätze.' },
    });
    expect(client.bodies[1]).toEqual({ review: false });
  });

  it('proposes when the reviewer fails, has no model, or has been asked enough', async () => {
    const failing = await reviewer(new Error('timeout')).reviewer.review({
      toolName: 'exo_page_write',
      args: append,
      untrustedOrigins: WEB,
      client: fakeClient(),
      correlationId: 'c',
    });
    expect(failing.proceed ? null : failing.diversion.review.verdict).toBe('unavailable');

    const none = await reviewer(null).reviewer.review({
      toolName: 'exo_page_write',
      args: append,
      untrustedOrigins: WEB,
      client: fakeClient(),
      correlationId: 'c',
    });
    expect(none.proceed ? null : none.diversion.review.verdict).toBe('unavailable');

    const limited = reviewer({ follows: 0.9, foreign: 0.05 }, { maxReviews: 1 });
    const call = {
      toolName: 'exo_page_write',
      args: append,
      untrustedOrigins: WEB,
      client: fakeClient(),
      correlationId: 'c',
    };
    expect((await limited.reviewer.review(call)).proceed).toBe(true);
    const second = await limited.reviewer.review(call);
    expect(second.proceed ? null : second.diversion.review.verdict).toBe('limit');
    expect(limited.provider?.calls).toHaveLength(1);
  });

  it('asks nobody when the workspace wants every such write proposed', async () => {
    const { reviewer: r, provider } = reviewer({ follows: 0.99, foreign: 0 }, { mode: 'propose' });
    const outcome = await r.review({
      toolName: 'exo_page_create',
      args: { workspaceId: WS, parentId: ROOT, title: 'Quellen', markdown: 'Text' },
      untrustedOrigins: WEB,
      client: fakeClient(),
      correlationId: 'c',
    });
    expect(provider?.calls).toHaveLength(0);
    expect(outcome.proceed ? null : outcome.diversion.review.verdict).toBe('policy');
  });

  it('refuses, never writes, when no proposal can be filed', async () => {
    const prepend = await reviewer({ follows: 0.1, foreign: 0.9 }).reviewer.review({
      toolName: 'exo_page_write',
      args: { ...append, mode: 'prepend' },
      untrustedOrigins: WEB,
      client: fakeClient(),
      correlationId: 'c',
    });
    expect(prepend.proceed ? null : prepend.diversion).toMatchObject({
      refused: true,
      failureCode: 'review_doubt',
    });

    const broken = await reviewer({ follows: 0.1, foreign: 0.9 }).reviewer.review({
      toolName: 'exo_page_write',
      args: append,
      untrustedOrigins: WEB,
      client: fakeClient(true),
      correlationId: 'c',
    });
    expect(broken.proceed ? null : broken.diversion).toMatchObject({
      refused: true,
      failureCode: 'review_doubt',
    });
  });

  it('maps every granted write onto a proposal kind', () => {
    expect(
      changeFor('exo_page_create', { parentId: ROOT, title: 'T', markdown: 'M' }),
    ).toMatchObject({ kind: 'create', parentId: ROOT, title: 'T', markdown: 'M' });
    expect(
      changeFor('exo_page_patch', { documentId: PAGE, oldText: 'a', newText: 'b' }),
    ).toMatchObject({ kind: 'patch', documentId: PAGE });
    expect(
      changeFor('exo_page_section_write', { documentId: PAGE, heading: 'H', markdown: 'M' }),
    ).toMatchObject({ kind: 'section', heading: 'H' });
    expect(
      changeFor('exo_page_block_update', { documentId: PAGE, blockId: 'block0001', markdown: 'M' }),
    ).toMatchObject({ kind: 'block', blockId: 'block0001' });
    expect(changeFor('exo_page_rename', { documentId: PAGE, title: 'X' })).toBeNull();
  });

  it('shows the reviewer the task, the target and the planned text, never more', () => {
    const state = reviewState('Aufgabe', {
      toolName: 'exo_page_patch',
      args: { documentId: PAGE, oldText: 'alt', newText: 'neu' },
      untrustedOrigins: ['web', 'attachment'],
      client: fakeClient(),
      correlationId: 'c',
    });
    expect(state).toContain('Aufgabe');
    expect(state).toContain(`Seite ${PAGE}`);
    expect(state).toContain('Ersetzt:\nalt\nDurch:\nneu');
    expect(state).toContain('web, attachment');
  });
});

describe('the gate asks the reviewer only about granted writes after foreign text', () => {
  const write = findTool('exo_page_write')!;
  const report = findTool('exo_work_item_update')!;
  const scope = { pageIds: [], subtreeIds: [ROOT], toolEligible: true, target: PAGE };

  it('names the writes that need a review', () => {
    expect(needsReview(write, scope, WEB)).toBe(true);
    expect(needsReview(write, scope, [])).toBe(false);
    expect(needsReview(report, scope, WEB)).toBe(false);
    expect(needsReview(write, undefined, WEB)).toBe(false);
  });

  it('hands back the proposal instead of letting the write run', async () => {
    const review = vi.fn(() =>
      Promise.resolve({
        proceed: false as const,
        diversion: {
          text: 'Vorschlag',
          isError: false,
          refused: false,
          review: { verdict: 'doubted' as const, costMicroUsd: 3, changesetId: CHANGESET },
        },
      }),
    );
    const gate = createToolGate({
      includeMutating: true,
      mutationPolicy: 'guarded',
      writeMode: 'propose',
      autonomousSubtreeIds: [ROOT],
      ancestorChain: () => Promise.resolve([PAGE, ROOT]),
      webFetchesPerRun: 0,
      reviewer: { review },
      logger,
    });
    const client = fakeClient();
    const argumentsJson = JSON.stringify(append);
    const before = await gate.check({
      tool: write,
      argumentsJson,
      untrustedOrigins: [],
      foreignMarks: [],
      correlationId: 'c',
      client: () => client,
    });
    expect(before).toMatchObject({ scope: { target: PAGE } });
    expect(review).not.toHaveBeenCalled();
    const after = await gate.check({
      tool: write,
      argumentsJson,
      untrustedOrigins: WEB,
      foreignMarks: [],
      correlationId: 'c',
      client: () => client,
    });
    expect(after).toMatchObject({
      text: 'Vorschlag',
      refused: false,
      review: { verdict: 'doubted' },
    });
    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: 'exo_page_write', args: append }),
    );
  });
});
