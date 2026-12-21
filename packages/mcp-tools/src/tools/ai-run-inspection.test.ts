import { describe, expect, it } from 'vitest';

import { type AiRunInspection } from '@exocortex/contracts';

import { type ExocortexApiClient } from '../client.js';

import { aiRunInspectTool, describeInputComposition, describeTokens } from './ai-run-inspection.js';

const inspection: AiRunInspection = {
  run: {
    id: 'run1234567',
    workspaceId: 'ws12345678',
    documentId: null,
    status: 'completed',
    provider: 'openrouter',
    model: 'deepseek/v4.1-flash',
    createdById: 'user123456',
    createdAt: '2026-10-11T08:00:00.000Z',
    startedAt: '2026-10-11T08:00:01.000Z',
    heartbeatAt: null,
    finishedAt: '2026-10-11T08:00:10.000Z',
    usage: null,
    errorCode: null,
    errorDetail: null,
    errorDetailKey: null,
    errorDetailArgs: null,
    resultText: null,
    conversationId: 'conv123456',
    reasoningLevel: 'none',
    toolCalls: 1,
    toolsOffered: 22,
    toolSchemaChars: 3600,
    toolDomains: ['core'],
    toolIterations: 1,
    agentProfile: null,
  },
  billing: {
    provider: 'openrouter',
    scope: 'USER',
    paidByReader: true,
    connectionId: 'conn-own',
    label: 'Mein OpenRouter',
    connectionProvider: 'openrouter',
    routingReason: 'explicit',
    fallbackSteps: 0,
    companion: null,
  },
  policy: {
    writeMode: 'propose',
    autonomousPages: [{ id: 'page_granted1', title: 'DeepSeek' }],
    autonomousSubtrees: [],
    autonomousPagesCreated: 0,
  },
  trace: { correlationId: 'corr-1', traceId: null },
  recorded: true,
  eventsCapped: false,
  summary: {
    durationMs: 9000,
    turns: 1,
    toolCalls: 1,
    failedToolCalls: 0,
    providers: ['DeepInfra'],
    providerSwitches: 0,
    inputTokens: 4200,
    outputTokens: 300,
    cachedInputTokens: 0,
    reasoningTokens: 240,
    providerCostMicroUsd: 83_000,
    estimatedCostMicroUsd: null,
    inputComposition: null,
  },
  context: {
    chars: 1000,
    estimatedTokens: 278,
    sections: [
      {
        key: 'open_page',
        chars: 1000,
        estimatedTokens: 278,
        items: 1,
        truncated: false,
        sources: [
          {
            kind: 'page',
            documentId: 'page123456',
            databaseViewId: null,
            savedQueryId: null,
            mode: 'pointer',
            chars: 1000,
            fullChars: null,
            truncated: false,
            origin: 'internal',
            title: 'Reiseplanung',
          },
        ],
      },
    ],
    carriedForeignOrigins: [],
  },
  toolResults: [{ origin: 'web', calls: 1, chars: 5000 }],
  timeline: [
    { at: '2026-10-11T08:00:00.000Z', durationMs: null, kind: 'created' },
    {
      at: '2026-10-11T08:00:03.000Z',
      durationMs: 840,
      kind: 'tool_call',
      iteration: 1,
      toolName: 'exo_web_fetch',
      status: 'succeeded',
      target: null,
      targetTitle: null,
      resultChars: 5000,
      resultTruncated: false,
      untrustedOrigin: 'web',
      repeated: false,
      pausedRun: false,
    },
  ],
};

describe('aiRunInspectTool (issue #145)', () => {
  it('reads the inspection and says what the run did, without any text of it', async () => {
    const paths: string[] = [];
    const client: ExocortexApiClient = {
      async request(input) {
        paths.push(input.path);
        return input.responseSchema.parse(inspection);
      },
      async upload() {
        throw new Error('not used');
      },
    };
    const result = await aiRunInspectTool.run(client, { runId: 'run1234567' });

    expect(paths).toEqual(['/api/ai/runs/run1234567/inspection']);
    expect(result.text).toContain('Anbieter: DeepInfra');
    expect(result.text).toContain('Geöffnete Seite: 1000 Zeichen (Reiseplanung)');
    expect(result.text).toContain(
      '+3.0 s exo_web_fetch succeeded, 5000 Zeichen, Fremdinhalt (web) (0.8 s)',
    );
    expect(result.text).toContain('Korrelations-ID: corr-1');
    // Who paid (issue #406, stage 4): facts, the reader's own connection by name.
    expect(result.text).toContain(
      'Bezahlt von: du, über deine eigene Verbindung, Verbindung „Mein OpenRouter“ (conn-own)',
    );
  });

  it('says where the input went over all turns, and nothing for a run that did not record it (issue #393)', () => {
    expect(describeInputComposition(null, 3)).toBeNull();
    const text = describeInputComposition(
      {
        turns: 2,
        systemChars: 2000,
        conversationChars: 1000,
        toolResultChars: 2000,
        toolSchemaChars: 15_000,
        toolSchemaDomains: [
          { domain: 'external', tools: 64, chars: 12_000 },
          { domain: 'core', tools: 15, chars: 3000 },
        ],
        maxToolsOffered: 79,
        maxToolSchemaChars: 7500,
      },
      2,
    );
    expect(text).toContain('Eingabe über 2 von 2 Modellrunden: 20000 Zeichen');
    expect(text).toContain('- Werkzeugbeschreibungen: 15000 Zeichen (75 %)');
    expect(text).toContain('external 80 % (64 Werkzeuge), core 20 % (15 Werkzeuge)');
  });

  it('says the thinking inside the output and leaves an unreported figure unknown (issue #392)', async () => {
    expect(
      describeTokens({
        inputTokens: 4200,
        cachedInputTokens: 0,
        outputTokens: 300,
        reasoningTokens: 240,
      }),
    ).toBe(
      '4200 Tokens hinein (davon 0 aus dem Cache), 300 hinaus (davon 240 Reasoning, 60 übrige Ausgabe)',
    );
    expect(
      describeTokens({
        inputTokens: 4200,
        cachedInputTokens: 0,
        outputTokens: 300,
        reasoningTokens: null,
      }),
    ).toContain('300 hinaus (Reasoning nicht gemeldet)');
    expect(
      describeTokens({ inputTokens: 4200, cachedInputTokens: 0, outputTokens: 300 }),
    ).not.toContain('Reasoning 0');
  });

  it('names foreign text a run inherited from its conversation (issue #397)', async () => {
    const carried = {
      ...inspection,
      context: { ...inspection.context, carriedForeignOrigins: ['attachment'] },
    };
    const client: ExocortexApiClient = {
      async request(input) {
        return input.responseSchema.parse(carried);
      },
      async upload() {
        throw new Error('not used');
      },
    };
    const result = await aiRunInspectTool.run(client, { runId: 'run1234567' });
    expect(result.text).toContain('Fremdinhalt aus früheren Läufen dieses Chats (attachment)');
  });

  it('says which source a change followed (issue #397)', async () => {
    const withSources = {
      ...inspection,
      timeline: [
        ...inspection.timeline,
        {
          at: '2026-10-11T08:00:05.000Z',
          durationMs: 300,
          kind: 'tool_call',
          iteration: 2,
          toolName: 'exo_attachment_read_text',
          status: 'succeeded',
          target: null,
          targetTitle: null,
          resultChars: 900,
          resultTruncated: false,
          untrustedOrigin: 'attachment',
          repeated: false,
          pausedRun: false,
          source: {
            index: 2,
            origin: 'attachment',
            attachmentId: 'file123456',
            fromPage: 2,
            toPage: 3,
          },
          sourceFilename: 'notiz.pdf',
        },
        {
          at: '2026-10-11T08:00:06.000Z',
          durationMs: 200,
          kind: 'tool_call',
          iteration: 3,
          toolName: 'exo_page_write',
          status: 'succeeded',
          target: 'document:page123456',
          targetTitle: 'Reiseplanung',
          resultChars: 40,
          resultTruncated: false,
          untrustedOrigin: null,
          repeated: false,
          pausedRun: false,
          afterSources: [1, 2],
          review: { verdict: 'doubted', costMicroUsd: 4, changesetId: 'cs12345678' },
        },
      ],
    };
    const client: ExocortexApiClient = {
      async request(input) {
        return input.responseSchema.parse(withSources);
      },
      async upload() {
        throw new Error('not used');
      },
    };
    const result = await aiRunInspectTool.run(client, { runId: 'run1234567' });
    expect(result.text).toContain('Quelle 2: Datei notiz.pdf, Seiten 2–3');
    expect(result.text).toContain(
      '→ Reiseplanung, 40 Zeichen, nach Quelle 1, 2, zweite Prüfung: Zweifel, als Vorschlag ' +
        'cs12345678 vorgelegt',
    );
  });

  it('says why a write was refused, in the words the API rendered (issue #428)', async () => {
    const refusal = {
      key: 'untrustedContext',
      args: {
        tool: 'exo_page_write',
        sources: [{ via: 'tool_call', origin: 'web', tool: 'exo_web_fetch', call: 1, count: 1 }],
        moreSources: 0,
        ways: ['propose', 'do_it_yourself'],
      },
    };
    const refused = {
      ...inspection,
      timeline: [
        ...inspection.timeline,
        {
          at: '2026-10-11T08:00:06.000Z',
          durationMs: 2,
          kind: 'tool_call',
          iteration: 2,
          toolName: 'exo_page_write',
          status: 'refused',
          target: 'document:page123456',
          targetTitle: 'Reiseplanung',
          resultChars: 600,
          resultTruncated: false,
          untrustedOrigin: null,
          repeated: false,
          pausedRun: false,
          failureCode: 'untrusted_context',
          refusal,
          refusalText: 'Woher die Sperre kommt:\n- Aus diesem Lauf: Aufruf 1 (exo_web_fetch)',
        },
      ],
    };
    const client: ExocortexApiClient = {
      async request(input) {
        return input.responseSchema.parse(refused);
      },
      async upload() {
        throw new Error('not used');
      },
    };
    const result = await aiRunInspectTool.run(client, { runId: 'run1234567' });
    expect(result.text).toContain('    - Aus diesem Lauf: Aufruf 1 (exo_web_fetch)');
    expect(result.data).toMatchObject({
      timeline: expect.arrayContaining([expect.objectContaining({ refusal })]),
    });
  });

  it('is offered to external agents only', () => {
    expect(aiRunInspectTool.surfaces).toEqual(['mcp']);
    expect(aiRunInspectTool.mutating).toBe(false);
  });
});
