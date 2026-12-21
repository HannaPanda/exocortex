import { describe, expect, it } from 'vitest';

import {
  buildRunInspection,
  parseEvents,
  referencedIds,
  type RunEventRow,
  targetDocumentId,
} from './run-inspection';
import { mapAiRunRow } from './run-mapper';

const t = (seconds: number): Date => new Date(Date.UTC(2026, 9, 11, 8, 0, seconds));

const run = mapAiRunRow({
  id: 'run-under-test',
  workspaceId: 'ws-1',
  documentId: 'page-open',
  status: 'COMPLETED',
  provider: 'openrouter',
  model: 'deepseek/v4.1-flash',
  createdById: 'user-1',
  createdAt: t(0),
  startedAt: t(1),
  heartbeatAt: t(9),
  finishedAt: t(10),
  usage: null,
  errorCode: null,
  errorDetail: null,
  errorDetailKey: null,
  errorDetailArgs: null,
  resultText: null,
  conversationId: 'conv-1',
  reasoningLevel: 'NONE',
  toolIterations: 1,
  toolCalls: 2,
  toolsOffered: 22,
  toolSchemaChars: 3600,
  toolDomains: ['core'],
  agentProfileSnapshot: null,
});

const row = {
  writeMode: 'PROPOSE' as const,
  autonomousPageIds: ['page_granted1'],
  autonomousSubtreeIds: [],
  autonomousPagesCreated: 0,
  createdAt: t(0),
  startedAt: t(1),
  finishedAt: t(10),
  correlationId: 'corr-1',
  traceId: null,
  inputTokens: 5000,
  outputTokens: 300,
  cachedInputTokens: 0,
  reasoningTokens: 240,
  providerCostMicroUsd: 83_000,
  estimatedCostMicroUsd: null,
  durationMs: 9000,
  provider: 'openrouter',
  connectionId: 'aic_system_openrouter',
  billingScope: 'SYSTEM' as const,
  routingReason: 'policy',
};

const source = {
  databaseViewId: null,
  savedQueryId: null,
  fullChars: null,
  truncated: false,
  origin: 'internal' as const,
};

const events: RunEventRow[] = [
  {
    sequence: 1,
    kind: 'context',
    at: t(1),
    durationMs: null,
    data: {
      sections: [
        {
          key: 'open_page',
          chars: 400,
          estimatedTokens: 112,
          items: 1,
          truncated: false,
          sources: [
            { ...source, kind: 'page', documentId: 'page-open', mode: 'pointer', chars: 400 },
          ],
        },
        {
          key: 'always_rules',
          chars: 600,
          estimatedTokens: 167,
          items: 1,
          truncated: false,
          sources: [{ ...source, kind: 'rule', documentId: 'page-secret', mode: null, chars: 600 }],
        },
      ],
    },
  },
  turnRow(2, 2, 'DeepInfra'),
  toolRow(3, 'exo_page_read', 'document:page-open', 'succeeded', null),
  toolRow(4, 'exo_web_fetch', null, 'failed', 'web'),
  turnRow(5, 8, 'Chutes'),
  { sequence: 6, kind: 'unknown_kind', at: t(8), durationMs: null, data: {} },
];

function turnRow(sequence: number, second: number, servedBy: string): RunEventRow {
  return {
    sequence,
    kind: 'turn',
    at: t(second),
    durationMs: 1500,
    data: {
      index: sequence,
      model: 'deepseek/v4.1-flash',
      servedBy,
      eligibleProviders: 3,
      finishReason: 'stop',
      inputTokens: 2500,
      outputTokens: 150,
      cachedInputTokens: 0,
      costMicroUsd: 41_000,
      toolCalls: 0,
      reasoned: false,
      outputChars: 420,
      failureCode: null,
    },
  };
}

function toolRow(
  sequence: number,
  toolName: string,
  target: string | null,
  status: string,
  untrustedOrigin: string | null,
): RunEventRow {
  return {
    sequence,
    kind: 'tool_call',
    at: t(sequence + 1),
    durationMs: 120,
    data: {
      iteration: 1,
      toolName,
      status,
      target,
      resultChars: 1000,
      resultTruncated: false,
      untrustedOrigin,
      repeated: false,
      pausedRun: false,
    },
  };
}

/** A recorded row with more facts on it than `toolRow` writes. */
function withFacts(event: RunEventRow, facts: Record<string, unknown>): RunEventRow {
  return { ...event, data: { ...(event.data as Record<string, unknown>), ...facts } };
}

const inspection = buildRunInspection({
  run,
  row,
  events,
  relations: {
    attention: [
      {
        id: 'att-1',
        kind: 'approval',
        status: 'resolved',
        title: 'Darf ich?',
        blocking: true,
        createdAt: t(7),
        settledAt: t(30),
        resumedRunId: 'run-next',
      },
    ],
    changesets: [],
    checkpoints: [],
    resumedFrom: [],
  },
  titles: {
    documents: new Map([['page-open', 'Offene Seite']]),
    savedQueries: new Map(),
  },
});

describe('the run inspection (issue #145)', () => {
  it('orders recorded steps and joined facts into one timeline', () => {
    expect(inspection.timeline.map((entry) => entry.kind)).toEqual([
      'created',
      'started',
      'context',
      'turn',
      'tool_call',
      'tool_call',
      'attention_raised',
      'turn',
      'finished',
      'attention_settled',
      'resumed_as',
    ]);
  });

  it('names the write mode and the granted pages the run held (issue #208)', () => {
    expect(inspection.policy).toEqual({
      writeMode: 'propose',
      // Not among the visible titles, so named by id only.
      autonomousPages: [{ id: 'page_granted1', title: null }],
      autonomousSubtrees: [],
      autonomousPagesCreated: 0,
    });
  });

  it('counts providers, switches and failed calls', () => {
    expect(inspection.summary).toMatchObject({
      turns: 2,
      toolCalls: 2,
      failedToolCalls: 1,
      providers: ['DeepInfra', 'Chutes'],
      providerSwitches: 1,
      durationMs: 9000,
      providerCostMicroUsd: 83_000,
    });
  });

  it("carries the run's reasoning figure as a part of its output (issue #392)", () => {
    expect(inspection.summary).toMatchObject({ outputTokens: 300, reasoningTokens: 240 });
    const unknown = buildRunInspection({
      run,
      row: { ...row, reasoningTokens: null },
      events: [],
      relations: { attention: [], changesets: [], checkpoints: [], resumedFrom: [] },
      titles: { documents: new Map(), savedQueries: new Map() },
    });
    expect(unknown.summary.reasoningTokens).toBeNull();
  });

  it('says where the input went over every turn that recorded it (issue #393)', () => {
    expect(inspection.summary.inputComposition).toBeNull();
    const prompt = (toolSchemaChars: number, external: number) => ({
      systemChars: 1000,
      conversationChars: 200,
      toolResultChars: 300,
      toolSchemaChars,
      toolsOffered: external === 0 ? 10 : 74,
      toolSchemaDomains: [
        ...(external === 0 ? [] : [{ domain: 'external', tools: 64, chars: external }]),
        { domain: 'core', tools: 10, chars: toolSchemaChars - external },
      ],
    });
    const measured = buildRunInspection({
      run,
      row,
      events: [
        withFacts(turnRow(1, 2, 'DeepInfra'), { prompt: prompt(5000, 0) }),
        withFacts(turnRow(2, 4, 'DeepInfra'), { prompt: prompt(90_000, 85_000) }),
        turnRow(3, 6, 'DeepInfra'),
      ],
      relations: { attention: [], changesets: [], checkpoints: [], resumedFrom: [] },
      titles: { documents: new Map(), savedQueries: new Map() },
    });
    expect(measured.summary.inputComposition).toEqual({
      turns: 2,
      systemChars: 2000,
      conversationChars: 400,
      toolResultChars: 600,
      toolSchemaChars: 95_000,
      toolSchemaDomains: [
        { domain: 'external', tools: 64, chars: 85_000 },
        { domain: 'core', tools: 10, chars: 10_000 },
      ],
      maxToolsOffered: 74,
      maxToolSchemaChars: 90_000,
    });
  });

  it('names only the pages the reader may see', () => {
    const sources = inspection.context?.sections.flatMap((section) => section.sources) ?? [];
    expect(sources.map((entry) => entry.title)).toEqual(['Offene Seite', null]);
    const read = inspection.timeline.find(
      (entry) => entry.kind === 'tool_call' && entry.toolName === 'exo_page_read',
    );
    expect(read).toMatchObject({ targetTitle: 'Offene Seite' });
  });

  it('adds up what tool answers brought in, by origin', () => {
    expect(inspection.toolResults).toEqual([
      { origin: 'internal', calls: 1, chars: 1000 },
      { origin: 'web', calls: 1, chars: 1000 },
    ]);
    expect(inspection.context).toMatchObject({ chars: 1000, estimatedTokens: 279 });
  });

  it('says whether anything was recorded at all', () => {
    expect(inspection.recorded).toBe(true);
    const old = buildRunInspection({
      run,
      row,
      events: [],
      relations: { attention: [], changesets: [], checkpoints: [], resumedFrom: [] },
      titles: { documents: new Map(), savedQueries: new Map() },
    });
    expect(old.recorded).toBe(false);
    expect(old.context).toBeNull();
    expect(old.timeline.map((entry) => entry.kind)).toEqual(['created', 'started', 'finished']);
  });
});

describe('provenance in the inspection (issue #397)', () => {
  it('names the file a source read and keeps which sources a change followed', () => {
    const readFile = withFacts(
      toolRow(1, 'exo_attachment_read_text', null, 'succeeded', 'attachment'),
      { source: { index: 1, origin: 'attachment', attachmentId: 'file123456', fromPage: 2 } },
    );
    const write = withFacts(toolRow(2, 'exo_page_write', 'document:page-open', 'succeeded', null), {
      afterSources: [1],
    });
    const withProvenance = buildRunInspection({
      run,
      row,
      events: [readFile, write],
      relations: { attention: [], changesets: [], checkpoints: [], resumedFrom: [] },
      titles: {
        documents: new Map([['page-open', 'Offene Seite']]),
        savedQueries: new Map(),
        attachments: new Map([['file123456', 'notiz.pdf']]),
      },
    });
    const calls = withProvenance.timeline.filter((entry) => entry.kind === 'tool_call');
    expect(calls[0]).toMatchObject({ source: { index: 1 }, sourceFilename: 'notiz.pdf' });
    expect(calls[1]).toMatchObject({ afterSources: [1], targetTitle: 'Offene Seite' });
    expect(referencedIds(parseEvents([readFile])).attachmentIds).toEqual(['file123456']);
  });
});

describe('a refused write in the inspection (issue #428)', () => {
  const refusal = {
    key: 'untrustedContext',
    args: {
      tool: 'exo_page_write',
      sources: [
        {
          via: 'conversation',
          origin: 'web',
          message: 'tool_answer',
          tool: 'exo_web_fetch',
          at: '2026-12-20T09:14:00.000Z',
          count: 1,
        },
      ],
      moreSources: 0,
      ways: ['propose', 'new_conversation', 'do_it_yourself'],
    },
  };
  const inspect = (stored: unknown) =>
    buildRunInspection({
      run,
      row,
      events: [
        withFacts(toolRow(1, 'exo_page_write', 'document:page-open', 'refused', null), {
          failureCode: 'untrusted_context',
          refusal: stored,
        }),
      ],
      relations: { attention: [], changesets: [], checkpoints: [], resumedFrom: [] },
      titles: { documents: new Map(), savedQueries: new Map() },
      describeRefusal: (value) =>
        typeof value === 'object' &&
        value !== null &&
        'key' in value &&
        value.key === 'untrustedContext'
          ? 'Abgelehnt: Fremdinhalt aus dem Verlauf'
          : null,
    }).timeline.find((entry) => entry.kind === 'tool_call');

  it('keeps the facts and adds them in the reader words', () => {
    expect(inspect(refusal)).toMatchObject({
      failureCode: 'untrusted_context',
      refusal,
      refusalText: 'Abgelehnt: Fremdinhalt aus dem Verlauf',
    });
  });

  it('keeps a row with a key this reader does not know, without words for it', () => {
    const entry = inspect({ key: 'approveCall', args: {} });
    expect(entry).toMatchObject({ refusal: { key: 'approveCall' } });
    expect(entry).not.toHaveProperty('refusalText');
  });
});

describe('targetDocumentId', () => {
  it('reads a page out of a document or page target and nothing else', () => {
    expect(targetDocumentId('document:abc')).toBe('abc');
    expect(targetDocumentId('page:abc')).toBe('abc');
    expect(targetDocumentId('workspace:abc')).toBeNull();
    expect(targetDocumentId(null)).toBeNull();
  });
});
