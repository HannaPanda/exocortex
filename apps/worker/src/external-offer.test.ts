import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createLogger, type Logger } from '@exocortex/logger';

import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';
import {
  EXTERNAL_UPFRONT_CHARS,
  externalOfferNote,
  externalSchemaChars,
  taskNamesServer,
} from './external-offer';
import { createToolRunner, type CreateToolRunnerInput } from './tool-runner';

/**
 * A large set of external tools is named first and opened on demand (issue
 * #393, ADR-124). The server that named it had 64 tools and 84,848
 * characters of definitions, sent with every turn of every run.
 */

const logger: Logger = createLogger({ name: 'external-offer-test', level: 'silent' });

function binding(index: number): ExternalToolBinding {
  return {
    functionName: `mcp_health__tool_${String(index)}`,
    toolId: `tool-${String(index)}`,
    serverId: 'server-1',
    serverKey: 'health',
    serverName: 'Health-App',
    toolName: `tool_${String(index)}`,
    title: `Messwert ${String(index)} abrufen`,
    description: 'Liefert Messwerte eines Zeitraums. '.repeat(20),
    inputSchema: { type: 'object', properties: { from: { type: 'string' } } },
    access: 'read',
    fingerprint: `fp-${String(index)}`,
  };
}

const LARGE = Array.from({ length: 30 }, (_, index) => binding(index));
const SMALL = LARGE.slice(0, 2);

function source(tools: readonly ExternalToolBinding[]): ExternalToolSource {
  return {
    tools,
    call: () => Promise.resolve({ kind: 'answered', isError: false, text: '72', trusted: false }),
  };
}

function runnerWith(overrides: Partial<CreateToolRunnerInput> = {}) {
  return createToolRunner({
    apiUrl: 'http://127.0.0.1:1',
    serviceTokenSecret: randomBytes(32).toString('hex'),
    serviceTokenTtlSeconds: 60,
    userId: 'user-1',
    includeMutating: true,
    mutationPolicy: 'guarded',
    writeMode: 'direct',
    webFetchesPerRun: 0,
    taskText: 'Fass meine Notizen zusammen.',
    requiredDomains: [],
    allowedDomains: null,
    confinedWorkspaceId: null,
    confinedPageRootId: null,
    externalTools: source(LARGE),
    toolCallTimeoutMs: 1_000,
    agentSession: { externalId: 'ai-run-test', label: 'eXocortex KI' },
    runId: 'run-test',
    logger,
    ...overrides,
  });
}

const externalNames = (runner: ReturnType<typeof runnerWith>) =>
  runner.definitions.map((definition) => definition.name).filter((name) => name.startsWith('mcp_'));

const toolbox = (domain: string) => ({
  name: 'exo_toolbox',
  argumentsJson: JSON.stringify({ domain }),
  correlationId: 'corr-1',
});

describe('external tools on demand (issue #393, ADR-124)', () => {
  it('measures the fixture as large and its first two tools as small', () => {
    expect(externalSchemaChars(LARGE)).toBeGreaterThan(EXTERNAL_UPFRONT_CHARS);
    expect(externalSchemaChars(SMALL)).toBeLessThanOrEqual(EXTERNAL_UPFRONT_CHARS);
  });

  it('offers a small set from the start, as before', () => {
    expect(externalNames(runnerWith({ externalTools: source(SMALL) }))).toHaveLength(2);
  });

  it('names a large set in the prompt instead of sending its definitions', () => {
    const runner = runnerWith();
    expect(externalNames(runner)).toEqual([]);
    expect(runner.toolContext().domains).not.toContain('external');
    const note = externalOfferNote(runner.toolContext().closedExternal);
    expect(note).toContain('- Health-App: Messwert 0 abrufen, Messwert 1 abrufen');
    expect(note).toContain('exo_toolbox (domain: external)');
    expect(note!.length).toBeLessThan(externalSchemaChars(LARGE) / 5);
  });

  it('opens them with exo_toolbox, once, and the next turn carries them', async () => {
    const runner = runnerWith();
    const opened = await runner.run(toolbox('external'));
    expect(opened).toMatchObject({ isError: false, refused: false, openedDomain: 'external' });
    expect(opened.text).toContain('mcp_health__tool_29: Messwert 29 abrufen');
    expect(externalNames(runner)).toHaveLength(30);
    expect(runner.toolContext().closedExternal).toEqual([]);

    const again = await runner.run(toolbox('external'));
    expect(again.openedDomain).toBeUndefined();
    expect(again.text).toContain('keine weiteren externen Werkzeuge');
  });

  it('does not call a tool that is not open yet', async () => {
    const runner = runnerWith();
    const result = await runner.run({
      name: 'mcp_health__tool_1',
      argumentsJson: '{}',
      correlationId: 'corr-1',
    });
    expect(result.refused || result.isError).toBe(true);
  });

  it('starts open when the task names the server or a conversation carried it', () => {
    expect(taskNamesServer('Was sagt die Health-App zu meinem Schlaf?', LARGE)).toBe(true);
    expect(taskNamesServer('Was habe ich gestern gegessen?', LARGE)).toBe(false);
    expect(externalNames(runnerWith({ taskText: 'Hol aus health meinen Puls.' }))).toHaveLength(30);
    expect(
      externalNames(runnerWith({ offeredDomains: ['core', 'pages', 'external'] })),
    ).toHaveLength(30);
  });

  it('opens nothing a profile without the domain forbids', async () => {
    const runner = runnerWith({ allowedDomains: ['core', 'pages'] });
    expect(runner.toolContext().closedExternal).toEqual([]);
    const result = await runner.run(toolbox('external'));
    expect(result.openedDomain).toBeUndefined();
    expect(externalNames(runner)).toEqual([]);
  });
});
