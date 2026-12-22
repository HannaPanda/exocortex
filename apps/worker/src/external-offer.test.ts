import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createLogger, type Logger } from '@exocortex/logger';

import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';
import {
  EXTERNAL_UPFRONT_CHARS,
  externalOfferNote,
  externalSchemaChars,
  requestedExternalNames,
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
    confirmEachCall: false,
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

const toolbox = (domain: string, tools?: readonly string[]) => ({
  name: 'exo_toolbox',
  argumentsJson: JSON.stringify(tools === undefined ? { domain } : { domain, tools }),
  correlationId: 'corr-1',
});

describe('external tools on demand (issues #393 and #429, ADR-124)', () => {
  it('measures the fixture as large and its first two tools as small', () => {
    expect(externalSchemaChars(LARGE)).toBeGreaterThan(EXTERNAL_UPFRONT_CHARS);
    expect(externalSchemaChars(SMALL)).toBeLessThanOrEqual(EXTERNAL_UPFRONT_CHARS);
  });

  it('offers a small set from the start, as before', () => {
    expect(externalNames(runnerWith({ externalTools: source(SMALL) }))).toHaveLength(2);
  });

  it('names a large set in the prompt, by name and title, instead of sending its definitions', () => {
    const runner = runnerWith();
    expect(externalNames(runner)).toEqual([]);
    expect(runner.toolContext().domains).not.toContain('external');
    const note = externalOfferNote(runner.toolContext().closedExternal);
    expect(note).toContain(
      '- Health-App: tool_0 (Messwert 0 abrufen), tool_1 (Messwert 1 abrufen)',
    );
    expect(note).toContain('exo_toolbox (domain: external, tools: [Namen])');
    expect(note!.length).toBeLessThan(externalSchemaChars(LARGE) / 5);
  });

  it('opens what the toolbox names, by tool or function name, and nothing else', async () => {
    const runner = runnerWith();
    const opened = await runner.run(
      toolbox('external', ['tool_3', 'MCP_HEALTH__TOOL_7', 'tool_99']),
    );
    expect(opened).toMatchObject({ isError: false, refused: false, openedDomain: 'external' });
    expect(opened.text).toContain('mcp_health__tool_3: Messwert 3 abrufen');
    expect(opened.text).toContain(
      'Diese Namen gibt es unter den freigegebenen Werkzeugen nicht: tool_99',
    );
    expect(externalNames(runner)).toEqual(['mcp_health__tool_3', 'mcp_health__tool_7']);
    expect(runner.toolContext().domains).toContain('external');
    expect(runner.toolContext().closedExternal[0]!.tools).toHaveLength(28);

    const again = await runner.run(toolbox('external', ['tool_3']));
    expect(again.openedDomain).toBeUndefined();
    expect(again.text).toContain('schon freigeschaltet');
  });

  it('lists a large set back instead of opening all of it when no name is given', async () => {
    const runner = runnerWith();
    const listed = await runner.run(toolbox('external'));
    expect(listed).toMatchObject({ isError: false, refused: false });
    expect(listed.openedDomain).toBeUndefined();
    expect(listed.text).toContain('Nenne in tools');
    expect(listed.text).toContain('tool_29 (Messwert 29 abrufen)');
    expect(externalNames(runner)).toEqual([]);
  });

  it('opens the rest without names once the rest is small', async () => {
    const carried = LARGE.slice(0, 28).map((entry) => entry.functionName);
    const runner = runnerWith({ carriedExternalTools: carried });
    expect(externalNames(runner)).toHaveLength(28);
    const opened = await runner.run(toolbox('external'));
    expect(opened.openedDomain).toBe('external');
    expect(externalNames(runner)).toHaveLength(30);
    const nothing = await runner.run(toolbox('external'));
    expect(nothing.text).toContain('keine weiteren externen Werkzeuge');
  });

  it('does not call a tool that is not open yet, and says how to open it', async () => {
    const runner = runnerWith();
    const result = await runner.run({
      name: 'mcp_health__tool_1',
      argumentsJson: '{}',
      correlationId: 'corr-1',
    });
    expect(result.refused || result.isError).toBe(true);
    expect(result.text).toContain('tools: ["mcp_health__tool_1"]');
  });

  it('starts with the tools a conversation carried, not the whole server', () => {
    const carried = ['mcp_health__tool_2', 'mcp_health__tool_5', 'mcp_health__unknown'];
    const runner = runnerWith({
      offeredDomains: ['core', 'pages', 'external'],
      carriedExternalTools: carried,
    });
    expect(externalNames(runner)).toEqual(['mcp_health__tool_2', 'mcp_health__tool_5']);
    // Naming the server no longer opens all of it: that cost a turn's worth
    // of schema on every turn after it (issue #429).
    expect(externalNames(runnerWith({ taskText: 'Hol aus health meinen Puls.' }))).toEqual([]);
    expect(externalNames(runnerWith({ offeredDomains: ['core', 'pages', 'external'] }))).toEqual(
      [],
    );
  });

  it('opens a tool name two servers share on both, and a function name on one', async () => {
    const other: ExternalToolBinding = {
      ...binding(3),
      functionName: 'mcp_lab__tool_3',
      serverId: 'server-2',
      serverKey: 'lab',
      serverName: 'Labor',
      fingerprint: 'fp-lab-3',
    };
    const shared = runnerWith({ externalTools: source([...LARGE, other]) });
    await shared.run(toolbox('external', ['tool_3']));
    expect(externalNames(shared)).toEqual(['mcp_health__tool_3', 'mcp_lab__tool_3']);

    const exact = runnerWith({ externalTools: source([...LARGE, other]) });
    await exact.run(toolbox('external', ['mcp_lab__tool_3']));
    expect(externalNames(exact)).toEqual(['mcp_lab__tool_3']);
  });

  it('reads the names a toolbox call asked for', () => {
    expect(requestedExternalNames('{"domain":"external","tools":["a","",3,"b"]}')).toEqual([
      'a',
      'b',
    ]);
    expect(requestedExternalNames('{"domain":"external"}')).toBeNull();
    expect(requestedExternalNames('{"domain":"external","tools":[]}')).toBeNull();
    expect(requestedExternalNames('not json')).toBeNull();
  });

  it('opens nothing a profile without the domain forbids', async () => {
    const runner = runnerWith({ allowedDomains: ['core', 'pages'] });
    expect(runner.toolContext().closedExternal).toEqual([]);
    const result = await runner.run(toolbox('external', ['tool_1']));
    expect(result.openedDomain).toBeUndefined();
    expect(externalNames(runner)).toEqual([]);
  });
});
