import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { GUIDED_PAGE_TOOLS } from '@exocortex/contracts';
import { createLogger, type Logger } from '@exocortex/logger';
import { TOOL_DOMAINS, toolsFor } from '@exocortex/mcp-tools';

import { toolCallEvent } from './processors/ai-run/run-events';
import { WEB_REACH_TOOLS } from './tool-gate';
import { createToolRunner, type CreateToolRunnerInput, type ToolRunner } from './tool-runner';

/**
 * The trust boundary of the built-in tool loop (issue #56, ADR-030).
 *
 * No database and no API: a refused call is decided before the service token
 * is minted and before the client is built, which is exactly the property
 * worth testing -- a refusal that had to reach the network first would not be
 * a boundary.
 */

const logger: Logger = createLogger({ name: 'tool-runner-test', level: 'silent' });

function runnerWith(overrides: Partial<CreateToolRunnerInput> = {}) {
  return createToolRunner({
    apiUrl: 'http://127.0.0.1:1',
    serviceTokenSecret: randomBytes(32).toString('hex'),
    serviceTokenTtlSeconds: 60,
    userId: 'user-1',
    includeMutating: true,
    mutationPolicy: 'guarded',
    writeMode: 'direct',
    webFetchesPerRun: 8,
    taskText: 'Schreib etwas auf eine Seite.',
    requiredDomains: [],
    allowedDomains: null,
    confinedWorkspaceId: null,
    confinedPageRootId: null,
    externalTools: null,
    toolCallTimeoutMs: 1_000,
    agentSession: { externalId: 'ai-run-test', label: 'eXocortex KI' },
    runId: 'run-test',
    logger,
    ...overrides,
  });
}

/** A task whose words open the `web` domain (issue #121). */
const WEB_TASK = 'Recherchier im Internet, was das kostet.';

const A_WRITE = {
  name: 'exo_page_write',
  argumentsJson: JSON.stringify({ documentId: 'doc-1', markdown: 'hallo', mode: 'append' }),
  correlationId: 'corr-1',
};

describe('the tool runner as a trust boundary', () => {
  it('offers the mutating tools while the policy is guarded', () => {
    const names = runnerWith().definitions.map((definition) => definition.name);
    expect(names).toContain('exo_page_write');
  });

  it('never offers a mutating tool to a read-only run', () => {
    const names = runnerWith({ mutationPolicy: 'deny' }).definitions.map(
      (definition) => definition.name,
    );
    expect(names).not.toContain('exo_page_write');
    expect(names).toContain('exo_page_read');
  });

  it('refuses a mutating call in a read-only run even if the model asks anyway', async () => {
    const result = await runnerWith({ mutationPolicy: 'deny' }).run(A_WRITE);
    expect(result.refused).toBe(true);
    expect(result.isError).toBe(true);
  });

  it('refuses a mutating call once the run has read foreign content', async () => {
    const runner = runnerWith();
    runner.noteUntrustedContent('attachment');
    const result = await runner.run(A_WRITE);
    expect(result.refused).toBe(true);
    expect(result.text).toContain('hochgeladenen Dokument');
  });

  it('lets the declared exception write after foreign content', async () => {
    const runner = runnerWith({ mutationPolicy: 'allow' });
    runner.noteUntrustedContent('attachment');
    // Nothing listens on port 1, so the call fails at the network -- which is
    // the point: it got past the boundary and was actually attempted.
    const result = await runner.run(A_WRITE);
    expect(result.refused).toBe(false);
  });

  it('records each origin once, in the order it arrived', () => {
    const runner = runnerWith();
    runner.noteUntrustedContent('attachment');
    runner.noteUntrustedContent('web');
    runner.noteUntrustedContent('attachment');
    expect(runner.untrustedOrigins).toEqual(['attachment', 'web']);
  });

  it('leaves a read-only call alone after foreign content', async () => {
    const runner = runnerWith();
    runner.noteUntrustedContent('attachment');
    const result = await runner.run({
      name: 'exo_page_read',
      argumentsJson: JSON.stringify({ documentId: 'doc-1' }),
      correlationId: 'corr-1',
    });
    expect(result.refused).toBe(false);
  });

  it('refuses a tool that is a person’s, named though never offered, before anything is sent', async () => {
    // Deleting for good, changing a messenger link, compacting the run's own
    // chat: the catalogue keeps these off the built-in AI's surface, and
    // naming one is not a way around that. The API is never reached (port 1
    // would fail as `refused: false`).
    const runner = runnerWith();
    for (const name of [
      'exo_page_delete',
      'exo_telegram_unlink',
      'exo_chat_compact',
      'exo_attachment_download_url',
      'search',
      // An owner's or admin's tools (issue #425): who may reach what, the
      // deployment's limits and the standing automations are a person's.
      'exo_share_create',
      'exo_share_update',
      'exo_share_revoke',
      'exo_invitation_create',
      'exo_invitation_resend',
      'exo_invitation_revoke',
      'exo_user_set_disabled',
      'exo_account_deletion_cancel',
      'exo_storage_limit_set',
      'exo_automation_create',
      'exo_automation_update',
      'exo_automation_delete',
      'exo_automation_trigger',
      'exo_tool_routing_set',
      'exo_work_item_delete',
      // Promotion into a curated workspace stays a human act (issue #431,
      // ADR-021).
      'exo_memory_fact_promote',
    ]) {
      expect(runner.definitions.map((definition) => definition.name)).not.toContain(name);
      const result = await runner.run({
        name,
        argumentsJson: JSON.stringify({ changesetId: 'cs-1', documentId: 'doc-1' }),
        correlationId: 'corr-1',
      });
      expect(result, name).toMatchObject({
        isError: true,
        refused: true,
        failureCode: 'person_only',
      });
    }
  });

  it('reports an unknown tool without calling it a refusal', async () => {
    const result = await runnerWith().run({
      name: 'exo_does_not_exist',
      argumentsJson: '{}',
      correlationId: 'corr-1',
    });
    expect(result.isError).toBe(true);
    expect(result.refused).toBe(false);
    expect(result.failureCode).toBe('tool_unknown');
  });
});

/**
 * `ai.mutatingToolsEnabled` off. The offer leaves the writes out, and the
 * switch is enforced when a tool runs, so it holds however a call reaches
 * the runner: named without being offered, or after `exo_toolbox` listed a
 * domain's tools.
 */
describe('the tool runner with writing tools switched off', () => {
  const off = (overrides: Partial<CreateToolRunnerInput> = {}) =>
    runnerWith({ includeMutating: false, ...overrides });
  const call = (name: string, args: Record<string, unknown>) => ({
    name,
    argumentsJson: JSON.stringify(args),
    correlationId: 'corr-off',
  });

  it('offers no mutating tool', () => {
    const names = off().definitions.map((definition) => definition.name);
    expect(names).not.toContain('exo_page_write');
    expect(names).toContain('exo_page_read');
  });

  it('refuses a mutating call that was never offered, before anything is sent', async () => {
    for (const policy of ['guarded', 'allow'] as const) {
      const result = await off({ mutationPolicy: policy }).run(A_WRITE);
      expect(result).toMatchObject({
        refused: true,
        isError: true,
        failureCode: 'mutating_tools_off',
      });
      expect(result.text).toContain('Schreibende Werkzeuge erlauben');
    }
  });

  it('refuses a write from a domain the toolbox opened', async () => {
    const runner = off();
    const opened = await runner.run(call('exo_toolbox', { domain: 'databases' }));
    expect(opened).toMatchObject({ refused: false, isError: false, openedDomain: 'databases' });
    // The listing names the domain's writes, the offer still does not.
    expect(opened.text).toContain('exo_database_row_create');
    const names = runner.definitions.map((definition) => definition.name);
    expect(names).toContain('exo_database_query');
    expect(names).not.toContain('exo_database_row_create');

    const result = await runner.run(
      call('exo_database_row_create', { documentId: 'doc-1', title: 'Neu' }),
    );
    expect(result).toMatchObject({ refused: true, failureCode: 'mutating_tools_off' });
  });

  it('refuses reports and proposals as well, in every write mode', async () => {
    for (const writeMode of ['direct', 'propose', 'read_only'] as const) {
      const runner = off({ writeMode });
      const report = await runner.run(
        call('exo_work_item_update', { workItemId: 'wi_000001', result: 'x' }),
      );
      expect(report).toMatchObject({ refused: true, failureCode: 'mutating_tools_off' });
      const proposal = await runner.run(
        call('exo_changeset_propose', {
          workspaceId: 'ws-00000001',
          title: 'Vorschlag',
          change: { kind: 'create', title: 'Neu', markdown: 'x' },
        }),
      );
      expect(proposal).toMatchObject({ refused: true, failureCode: 'mutating_tools_off' });
    }
  });

  it('lets no grant outrank the switch', async () => {
    const runner = off({ writeMode: 'propose', autonomousPageIds: ['doc_granted_01'] });
    expect(runner.definitions.map((definition) => definition.name)).not.toContain('exo_page_write');
    const result = await runner.run(
      call('exo_page_write', { documentId: 'doc_granted_01', markdown: 'x' }),
    );
    expect(result).toMatchObject({ refused: true, failureCode: 'mutating_tools_off' });
  });

  it('leaves a read alone', async () => {
    const result = await off().run(call('exo_page_read', { documentId: 'doc-1' }));
    expect(result.refused).toBe(false);
  });
});

/** The write modes (issue #141, ADR-070). */
describe('the write mode of a run', () => {
  const PROPOSE_TASK = 'Schlag eine Änderung als Vorschlag vor.';
  const A_PROPOSAL = {
    name: 'exo_changeset_propose',
    argumentsJson: JSON.stringify({
      workspaceId: 'ws-00000001',
      title: 'Vorschlag',
      change: { kind: 'create', title: 'Neu', markdown: 'x' },
    }),
    correlationId: 'corr-1',
  };

  it('offers a proposing run the proposal tools and no page writes', () => {
    const names = runnerWith({ writeMode: 'propose', taskText: PROPOSE_TASK }).definitions.map(
      (definition) => definition.name,
    );
    expect(names).toContain('exo_changeset_propose');
    expect(names).toContain('exo_page_read');
    expect(names).not.toContain('exo_page_write');
    expect(names).not.toContain('exo_changeset_apply');
  });

  it('refuses a page write in the propose mode and names the way out', async () => {
    const result = await runnerWith({ writeMode: 'propose' }).run(A_WRITE);
    expect(result.refused).toBe(true);
    expect(result.text).toContain('exo_changeset_propose');
  });

  it('lets a proposing run propose, and a read-only run not', async () => {
    expect((await runnerWith({ writeMode: 'propose' }).run(A_PROPOSAL)).refused).toBe(false);
    expect((await runnerWith({ writeMode: 'read_only' }).run(A_PROPOSAL)).refused).toBe(true);
  });

  it('lets a proposal through after foreign content, and a page write not', async () => {
    const runner = runnerWith();
    runner.noteUntrustedContent('attachment');
    expect((await runner.run(A_PROPOSAL)).refused).toBe(false);
    expect((await runner.run(A_WRITE)).refused).toBe(true);
  });
});

/**
 * The per-run web budget (issue #26).
 *
 * The same shape as the trust boundary above and tested the same way: the
 * refusal happens before any client is built, so no network is involved and
 * "the budget held" is not a claim about how a request behaved.
 */
describe('scoped autonomy (issue #208, ADR-118)', () => {
  const GRANTED = 'doc_granted_01';
  const scoped = () => {
    const runner = runnerWith({ writeMode: 'propose', autonomousPageIds: [GRANTED] });
    // The run has read a page off the web: everything below happens after.
    runner.noteUntrustedContent('web');
    return runner;
  };
  const call = (name: string, args: Record<string, unknown>) => ({
    name,
    argumentsJson: JSON.stringify(args),
    correlationId: 'corr-scope',
  });

  it('offers the page writes to a proposing run with a grant', () => {
    const names = runnerWith({
      writeMode: 'propose',
      autonomousPageIds: [GRANTED],
    }).definitions.map((definition) => definition.name);
    expect(names).toContain('exo_page_write');
    expect(names).not.toContain('exo_page_archive');
  });

  it('lets the granted page be written after the web', async () => {
    for (const name of ['exo_page_write', 'exo_page_patch', 'exo_page_section_write']) {
      const result = await scoped().run(call(name, { documentId: GRANTED, markdown: 'x' }));
      expect(result.failureCode).not.toBe('outside_scope');
      expect(result.refused).toBe(false);
    }
  });

  it('refuses another page, and the granted page by any tool that does more than write text', async () => {
    const other = await scoped().run(
      call('exo_page_write', { documentId: 'doc_other_02', markdown: 'x' }),
    );
    expect(other).toMatchObject({ refused: true, failureCode: 'outside_scope' });
    for (const name of ['exo_page_archive', 'exo_page_rename', 'exo_page_move']) {
      const result = await scoped().run(call(name, { documentId: GRANTED, title: 'x' }));
      expect(result).toMatchObject({ refused: true, failureCode: 'outside_scope' });
    }
  });

  it('refuses a payload that names the granted page somewhere other than the target', async () => {
    const result = await scoped().run(
      call('exo_page_write', { documentId: 'doc_other_02', markdown: GRANTED, note: GRANTED }),
    );
    expect(result).toMatchObject({ refused: true, failureCode: 'outside_scope' });
  });

  it('keeps reporting open and delegation closed after foreign text', async () => {
    const report = await scoped().run(
      call('exo_work_item_update', { workItemId: 'wi_000001', result: 'x' }),
    );
    expect(report.refused).toBe(false);
    const delegate = await scoped().run(
      call('exo_work_item_delegate', { workItemId: 'wi_000001', title: 'x', goal: 'x' }),
    );
    expect(delegate).toMatchObject({ refused: true, failureCode: 'untrusted_context' });
  });

  it('gives a run without a grant nothing new', async () => {
    const runner = runnerWith({ writeMode: 'propose' });
    runner.noteUntrustedContent('web');
    const result = await runner.run(call('exo_page_write', { documentId: GRANTED, markdown: 'x' }));
    expect(result).toMatchObject({ refused: true, failureCode: 'write_mode' });
  });
});

describe('granted subtrees (issue #397, ADR-121)', () => {
  const ROOT = 'doc_root_00001';
  const CHILD = 'doc_child_0001';
  const OUTSIDE = 'doc_outside_01';
  // The tree as the loop asks for it at each call.
  const tree: Record<string, string[]> = {
    [ROOT]: [ROOT],
    [CHILD]: [CHILD, ROOT],
    [OUTSIDE]: [OUTSIDE],
  };
  const scoped = () => {
    const runner = runnerWith({
      writeMode: 'propose',
      autonomousSubtreeIds: [ROOT],
      ancestorChain: (id) => Promise.resolve(tree[id] ?? []),
    });
    runner.noteUntrustedContent('web');
    return runner;
  };
  const call = (name: string, args: Record<string, unknown>) => ({
    name,
    argumentsJson: JSON.stringify(args),
    correlationId: 'corr-subtree',
  });

  it('offers page creation only to a run holding a subtree', () => {
    const names = (overrides: Partial<CreateToolRunnerInput>) =>
      runnerWith({
        writeMode: 'propose',
        taskText: 'Lege eine Seite an.',
        ...overrides,
      }).definitions.map((definition) => definition.name);
    expect(names({ autonomousSubtreeIds: [ROOT] })).toContain('exo_page_create');
    expect(names({ autonomousPageIds: [ROOT] })).not.toContain('exo_page_create');
    expect(names({ autonomousSubtreeIds: [ROOT] })).not.toContain('exo_page_move');
  });

  it('lets the root and every page under it be written, and nothing beside it', async () => {
    for (const documentId of [ROOT, CHILD]) {
      const result = await scoped().run(call('exo_page_patch', { documentId, markdown: 'x' }));
      expect(result.refused).toBe(false);
    }
    const outside = await scoped().run(
      call('exo_page_write', { documentId: OUTSIDE, markdown: 'x' }),
    );
    expect(outside).toMatchObject({ refused: true, failureCode: 'outside_scope' });
  });

  it('lets a page be created under the subtree, never at the top or beside it', async () => {
    const inside = await scoped().run(
      call('exo_page_create', { workspaceId: 'ws_1', parentId: CHILD, title: 'Neu' }),
    );
    expect(inside.refused).toBe(false);
    for (const parentId of [OUTSIDE, null, undefined]) {
      const result = await scoped().run(
        call('exo_page_create', { workspaceId: 'ws_1', parentId, title: 'Neu' }),
      );
      expect(result).toMatchObject({ refused: true, failureCode: 'outside_scope' });
    }
  });

  it('keeps moving, renaming and deleting inside the subtree closed', async () => {
    for (const name of ['exo_page_move', 'exo_page_rename', 'exo_page_archive']) {
      const result = await scoped().run(call(name, { documentId: CHILD, title: 'x' }));
      expect(result).toMatchObject({ refused: true, failureCode: 'outside_scope' });
    }
  });

  it('never writes a page inside the grant that acts on later runs (issue #425)', async () => {
    const RULE = 'doc_rule_00001';
    const runner = runnerWith({
      writeMode: 'propose',
      autonomousSubtreeIds: [ROOT],
      ancestorChain: (id) => Promise.resolve(id === RULE ? [RULE, ROOT] : (tree[id] ?? [])),
      guidesRuns: (id) => Promise.resolve(id === RULE),
    });
    runner.noteUntrustedContent('web');
    for (const name of ['exo_page_write', 'exo_page_patch', 'exo_page_section_write']) {
      const result = await runner.run(call(name, { documentId: RULE, markdown: 'x' }));
      expect(result, name).toMatchObject({ refused: true, failureCode: 'guides_runs' });
    }
    // Making a page one, or a template, is no grant's either: since issue
    // #431 no run's at all.
    for (const [name, args] of [
      ['exo_page_set_ai_rule', { documentId: CHILD, mode: 'always' }],
      ['exo_template_create', { workspaceId: 'ws_1', documentId: CHILD }],
    ] as const) {
      const result = await runner.run(call(name, args));
      expect(result, name).toMatchObject({ refused: true, failureCode: 'person_only' });
    }
    // A page under it is an ordinary page, and so is a new one.
    const beside = await runner.run(call('exo_page_patch', { documentId: CHILD, markdown: 'x' }));
    expect(beside.refused).toBe(false);
    const created = await runner.run(
      call('exo_page_create', { workspaceId: 'ws_1', parentId: RULE, title: 'Neu' }),
    );
    expect(created.refused).toBe(false);
  });

  it('does not create pages next to a page granted on its own', async () => {
    const runner = runnerWith({
      writeMode: 'propose',
      autonomousPageIds: [ROOT],
      ancestorChain: (id) => Promise.resolve(tree[id] ?? []),
    });
    const result = await runner.run(
      call('exo_page_create', { workspaceId: 'ws_1', parentId: ROOT, title: 'Neu' }),
    );
    expect(result).toMatchObject({ refused: true, failureCode: 'outside_scope' });
  });
});

describe('pages that act on later runs, in every write mode (issue #431)', () => {
  const RULE = 'doc_rule_00001';
  const PLAIN = 'doc_plain_0001';
  const guided = (overrides: Partial<CreateToolRunnerInput> = {}) =>
    runnerWith({
      writeMode: 'direct',
      mutationPolicy: 'allow',
      guidesRuns: (id) => Promise.resolve(id === RULE),
      ...overrides,
    });
  const call = (name: string, args: Record<string, unknown>) => ({
    name,
    argumentsJson: JSON.stringify(args),
    correlationId: 'corr-guided',
  });
  // Every way a run changes a page's text, title, place or whether it is in
  // force, with the argument that names the page.
  const writes: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ['exo_page_write', { documentId: RULE, markdown: 'x' }, { documentId: PLAIN, markdown: 'x' }],
    ['exo_page_patch', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_section_write', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_block_update', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_extract_section', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_rename', { documentId: RULE, title: 'x' }, { documentId: PLAIN, title: 'x' }],
    [
      'exo_page_description_set',
      { documentId: RULE, description: 'x' },
      { documentId: PLAIN, description: 'x' },
    ],
    ['exo_page_move', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_archive', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_restore', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_restore_snapshot', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_page_restore_blocks', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_attachment_embed_urls', { documentId: RULE }, { documentId: PLAIN }],
    ['exo_database_row_update', { rowId: RULE }, { rowId: PLAIN }],
    [
      'exo_database_rows_update',
      { documentId: 'doc_db_000001', rowIds: [PLAIN, RULE] },
      { documentId: 'doc_db_000001', rowIds: [PLAIN] },
    ],
    [
      'exo_database_rows_trash',
      { documentId: 'doc_db_000001', rowIds: [RULE] },
      { documentId: 'doc_db_000001', rowIds: [PLAIN] },
    ],
  ];

  it('names only writing tools of the built-in AI, by an argument they take', () => {
    const tools = new Map(toolsFor('ai').map((tool) => [tool.name, tool]));
    for (const [name, field] of Object.entries(GUIDED_PAGE_TOOLS)) {
      const tool = tools.get(name);
      expect(tool?.mutating, name).toBe(true);
      const schema = tool?.jsonSchema as { properties?: object } | undefined;
      expect(Object.keys(schema?.properties ?? {}), name).toContain(field);
    }
    // The test table above covers every one of them.
    expect(writes.map(([name]) => name).sort()).toEqual(Object.keys(GUIDED_PAGE_TOOLS).sort());
  });

  it('refuses a direct run every change of such a page and names the proposal', async () => {
    for (const [name, onRule] of writes) {
      const result = await guided().run(call(name, onRule));
      expect(result, name).toMatchObject({ refused: true, failureCode: 'guides_runs' });
      expect(result.text, name).toContain('exo_changeset_propose');
    }
  });

  it('writes an ordinary page as before, and proposes a change to a rule page', async () => {
    for (const [name, , onPlain] of writes) {
      expect((await guided().run(call(name, onPlain))).refused, name).toBe(false);
    }
    const proposal = await guided().run(
      call('exo_changeset_propose', {
        workspaceId: 'ws_1',
        change: { kind: 'page', documentId: RULE, mode: 'append', markdown: 'x' },
      }),
    );
    expect(proposal.refused).toBe(false);
    // A new page under a rule page is an ordinary page.
    const created = await guided().run(
      call('exo_page_create', { workspaceId: 'ws_1', parentId: RULE, title: 'Neu' }),
    );
    expect(created.refused).toBe(false);
  });

  it('refuses taking a rule out of force, or into another workspace, through its parent', async () => {
    // A parent with a rule page under it (review of the first slice): what
    // happens to the parent's standing happens to every page below.
    const PARENT = 'doc_parent_001';
    const runner = () =>
      guided({ subtreeGuidesRuns: (id) => Promise.resolve(id === PARENT || id === RULE) });
    for (const [name, args] of [
      ['exo_page_archive', { documentId: PARENT }],
      ['exo_page_restore', { documentId: PARENT }],
      ['exo_page_move', { documentId: PARENT, workspaceId: 'ws_2' }],
      ['exo_database_rows_trash', { documentId: 'doc_db_000001', rowIds: [PARENT] }],
    ] as const) {
      const result = await runner().run(call(name, args));
      expect(result, name).toMatchObject({ refused: true, failureCode: 'guides_runs' });
    }
    // Within its workspace a parent moves as before, and its text is its own.
    for (const [name, args] of [
      ['exo_page_move', { documentId: PARENT, parentId: PLAIN }],
      ['exo_page_write', { documentId: PARENT, markdown: 'x' }],
    ] as const) {
      expect((await runner().run(call(name, args))).refused, name).toBe(false);
    }
  });

  it('leaves making a page a rule or a template, or taking that away, to a person', async () => {
    for (const [name, args] of [
      ['exo_page_set_ai_rule', { documentId: PLAIN, aiRuleMode: 'always' }],
      ['exo_page_set_ai_rule', { documentId: RULE, aiRuleMode: 'off' }],
      ['exo_template_create', { workspaceId: 'ws_1', documentId: PLAIN }],
      ['exo_template_update', { documentId: RULE, description: 'x' }],
      ['exo_template_delete', { documentId: RULE }],
    ] as const) {
      const runner = guided();
      expect(runner.definitions.map((definition) => definition.name)).not.toContain(name);
      const result = await runner.run(call(name, args));
      expect(result, name).toMatchObject({ refused: true, failureCode: 'person_only' });
    }
    // Using a template stays open: the new page is an ordinary one.
    const used = await guided().run(call('exo_template_use', { documentId: RULE }));
    expect(used.refused).toBe(false);
  });
});

describe('the tool runner as a web-research budget', () => {
  const A_FETCH = {
    name: 'exo_web_fetch',
    argumentsJson: JSON.stringify({ workspaceId: 'ws-1', url: 'https://example.com' }),
    correlationId: 'corr-1',
  };

  it('does not offer the fetch tool when the budget is zero', () => {
    // A task that asks for the web, so the domain is offered and the budget
    // is the only thing that can take the tool away (issue #121).
    const names = runnerWith({ webFetchesPerRun: 0, taskText: WEB_TASK }).definitions.map(
      (definition) => definition.name,
    );
    expect(names).not.toContain('exo_web_fetch');
    // Searching stays: it costs nothing on this host and finding an address is
    // still useful when reading the page behind it is switched off.
    expect(names).toContain('exo_web_search');
  });

  it('offers the fetch tool while the budget is positive', () => {
    const names = runnerWith({ taskText: WEB_TASK }).definitions.map(
      (definition) => definition.name,
    );
    expect(names).toContain('exo_web_fetch');
  });

  it('refuses the fetch that would exceed the budget', async () => {
    const runner = runnerWith({ webFetchesPerRun: 1 });
    // The first call is allowed through the budget and then fails at the
    // network, which is the point: the budget is spent on the attempt.
    const first = await runner.run(A_FETCH);
    expect(first.refused).toBe(false);

    const second = await runner.run(A_FETCH);
    expect(second.refused).toBe(true);
    expect(second.text).toContain('Kontingent');
  });
});

/**
 * Every tool that makes this deployment request an address the run chose is
 * web research for the built-in AI (issue #425): offered only while the run
 * has budget, refused without one, and counted like a fetch.
 */
describe('the tool runner budgeting every tool that reaches the web', () => {
  const EVERY_DOMAIN = TOOL_DOMAINS.filter((domain) => domain !== 'external');
  const call = (name: string, args: Record<string, unknown>) => ({
    name,
    argumentsJson: JSON.stringify(args),
    correlationId: 'corr-1',
  });
  const LINK_TITLE = call('exo_link_title', {
    workspaceId: 'ws12345678',
    url: 'https://example.com/a',
  });
  const ALWAYS_REACHING = [
    'exo_web_fetch',
    'exo_link_title',
    'exo_attachment_upload_url',
    'exo_attachment_embed_urls',
    'exo_page_cover_from_url',
  ];

  it('offers none of them when the run may not reach the web', () => {
    const names = runnerWith({
      webFetchesPerRun: 0,
      offeredDomains: EVERY_DOMAIN,
    }).definitions.map((definition) => definition.name);
    for (const name of ALWAYS_REACHING) expect(names, name).not.toContain(name);
    // A clip that only writes the link down reaches nothing and stays.
    expect(names).toContain('exo_clip');
  });

  it('offers them while the run has budget', () => {
    const names = runnerWith({ offeredDomains: EVERY_DOMAIN }).definitions.map(
      (definition) => definition.name,
    );
    for (const name of ALWAYS_REACHING) expect(names, name).toContain(name);
  });

  it('refuses a link title named though never offered, before anything is sent', async () => {
    const result = await runnerWith({ webFetchesPerRun: 0 }).run(LINK_TITLE);
    expect(result).toMatchObject({ refused: true, failureCode: 'budget_exhausted' });
  });

  it('counts a link title against the same budget as a fetch', async () => {
    const runner = runnerWith({ webFetchesPerRun: 1 });
    const first = await runner.run(
      call('exo_web_fetch', { workspaceId: 'ws12345678', url: 'https://example.com' }),
    );
    expect(first.refused).toBe(false);
    const second = await runner.run(LINK_TITLE);
    expect(second).toMatchObject({ refused: true, failureCode: 'budget_exhausted' });
    expect(second.text).toContain('Kontingent');
  });

  it('counts every address of an image import, and refuses one that does not fit', async () => {
    const images = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        url: `https://example.com/${String(index)}.png`,
      }));
    const runner = runnerWith({ webFetchesPerRun: 3 });
    const tooMany = await runner.run(
      call('exo_attachment_embed_urls', {
        workspaceId: 'ws12345678',
        documentId: 'doc12345678',
        images: images(4),
      }),
    );
    expect(tooMany).toMatchObject({ refused: true, failureCode: 'budget_exhausted' });
    const fits = await runner.run(
      call('exo_attachment_embed_urls', {
        workspaceId: 'ws12345678',
        documentId: 'doc12345678',
        images: images(3),
      }),
    );
    expect(fits.refused).toBe(false);
    const after = await runner.run(LINK_TITLE);
    expect(after).toMatchObject({ refused: true, failureCode: 'budget_exhausted' });
  });

  it('refuses the file and cover imports without budget', async () => {
    const runner = runnerWith({ webFetchesPerRun: 0 });
    for (const attempt of [
      call('exo_attachment_upload_url', {
        workspaceId: 'ws12345678',
        url: 'https://example.com/a.pdf',
        documentId: 'doc12345678',
        filename: null,
        propertyId: null,
      }),
      call('exo_page_cover_from_url', {
        documentId: 'doc12345678',
        url: 'https://example.com/a.png',
      }),
    ]) {
      const result = await runner.run(attempt);
      expect(result, attempt.name).toMatchObject({
        refused: true,
        failureCode: 'budget_exhausted',
      });
    }
  });

  it('lets a clip write a link down without budget, and refuses fetching the article', async () => {
    const runner = runnerWith({ webFetchesPerRun: 0 });
    const plain = await runner.run(
      call('exo_clip', { workspaceId: 'ws12345678', url: 'https://example.com/a' }),
    );
    expect(plain.refused).toBe(false);
    const fetching = await runner.run(
      call('exo_clip', {
        workspaceId: 'ws12345678',
        url: 'https://example.com/a',
        fetchPage: true,
      }),
    );
    expect(fetching).toMatchObject({ refused: true, failureCode: 'budget_exhausted' });
  });

  it('knows every tool on its surface whose answer comes from the web', () => {
    // A new tool fenced as web content is a new way out of this deployment;
    // it has to say how many requests a call makes, or this goes red.
    // Searching asks this host's own search instance, not an address.
    const fenced = toolsFor('ai')
      .filter((tool) => tool.untrustedOutput === 'web' && tool.name !== 'exo_web_search')
      .map((tool) => tool.name)
      .sort();
    expect(Object.keys(WEB_REACH_TOOLS).sort()).toEqual(fenced);
  });
});

/**
 * The stealth browser's second attempt (issue #407): it counts against the
 * budget like a fetch of its own, and the last unit of budget renders one page.
 */
describe('the tool runner counting a second browser', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers
        .splice(0)
        .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  });

  async function fetchingRunner(webFetchesPerRun: number) {
    const modes: unknown[] = [];
    let served = 0;
    const server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      request.on('end', () => {
        const body = JSON.parse(raw) as { mode?: unknown; url: string };
        modes.push(body.mode);
        served += 1;
        const stealthy = body.mode !== 'standard';
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            requestedUrl: body.url,
            url: body.url,
            title: `Seite ${String(served)}`,
            description: null,
            statusCode: 200,
            markdown: `Text ${String(served)}`,
            truncated: false,
            links: [],
            tookMs: 5,
            mode: stealthy ? 'stealth' : 'standard',
            attempts: stealthy ? 2 : 1,
            challenge: false,
            stealth: stealthy ? 'used' : 'not_needed',
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const { port } = server.address() as AddressInfo;
    const runner = runnerWith({ apiUrl: `http://127.0.0.1:${String(port)}`, webFetchesPerRun });
    return { runner, modes };
  }

  const fetchOf = (url: string) => ({
    name: 'exo_web_fetch',
    argumentsJson: JSON.stringify({ workspaceId: 'ws12345678', url }),
    correlationId: 'corr-1',
  });

  it('counts both attempts and lets the last unit render only one page', async () => {
    const { runner, modes } = await fetchingRunner(3);

    const first = await runner.run(fetchOf('https://example.com/a'));
    expect(first.refused).toBe(false);
    expect(first.text).toContain('Tarnmodus');

    // Two of three are spent, so this one may not ask a second browser.
    const second = await runner.run(fetchOf('https://example.com/b'));
    expect(second.refused).toBe(false);

    const third = await runner.run(fetchOf('https://example.com/c'));
    expect(third.refused).toBe(true);
    expect(third.text).toContain('Kontingent');

    expect(modes).toEqual([undefined, 'standard']);
  });
});

/**
 * The duplicate guard (issue #118, ADR-059).
 *
 * This one does need a server, and that is the point: what is under test is
 * the comparison between one answer and the next, so both answers have to
 * exist. A stub client would prove the ledger works, which
 * `tool-ledger.test.ts` already does, and nothing about the runner.
 */
describe('the tool runner as a duplicate guard', () => {
  function workspaceBody(name: string): string {
    return JSON.stringify({
      workspaces: [
        {
          id: 'ws12345678',
          name,
          slug: 'testbereich',
          createdAt: '2026-09-21T10:00:00.000Z',
          updatedAt: '2026-09-21T10:00:00.000Z',
          role: 'OWNER',
          memberCount: 1,
          isMemory: false,
        },
      ],
    });
  }

  /** A server answering the bodies in order, so a test can make it change its mind. */
  async function servingRunner(bodies: readonly string[]): Promise<ToolRunner> {
    let served = 0;
    const server = createServer((_request, response) => {
      const body = bodies[served] ?? bodies[bodies.length - 1] ?? '{}';
      served += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const { port } = server.address() as AddressInfo;
    return runnerWith({ apiUrl: `http://127.0.0.1:${String(port)}` });
  }

  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            server.close((error) => (error === undefined ? resolve() : reject(error)));
          }),
      ),
    );
  });

  const A_LIST = {
    name: 'exo_list_workspaces',
    argumentsJson: '{}',
    correlationId: 'corr-1',
  };

  it('answers a repeated call with a hint instead of the same text again', async () => {
    const runner = await servingRunner([workspaceBody('Testbereich')]);

    const first = await runner.run(A_LIST);
    const second = await runner.run(A_LIST);

    expect(first.text).toContain('Testbereich');
    expect(second.text).not.toContain('Testbereich');
    expect(second.text).toContain('Aufruf 1');
    expect(second.text).toContain('exo_page_block_read');
    // Not an error: nothing failed, and calling it one would invite exactly
    // the retry this replaces.
    expect(second.isError).toBe(false);
    expect(second.refused).toBe(false);
  });

  it('hands a changed answer through, so a run waiting for something still works', async () => {
    const runner = await servingRunner([
      workspaceBody('Vorher'),
      workspaceBody('Nachher'),
      workspaceBody('Nachher'),
    ]);

    const first = await runner.run(A_LIST);
    const second = await runner.run(A_LIST);
    const third = await runner.run(A_LIST);

    expect(first.text).toContain('Vorher');
    expect(second.text).toContain('Nachher');
    expect(third.text).toContain('Aufruf 2');
  });

  it('reports what the run spent its calls on', async () => {
    const runner = await servingRunner([workspaceBody('Testbereich')]);
    await runner.run(A_LIST);
    await runner.run(A_LIST);

    const tallies = runner.tallies();
    expect(tallies).toHaveLength(1);
    expect(tallies[0]?.name).toBe('exo_list_workspaces');
    expect(tallies[0]?.calls).toBe(2);
    expect(tallies[0]?.repeats).toBe(1);
    expect(tallies[0]?.chars).toBeGreaterThan(0);
  });

  /** The text read of a PDF, as the API answers it for the caller (ADR-096). */
  function textBody(trust: { trusted: boolean; reason: string }): string {
    return JSON.stringify({
      attachmentId: 'attachment1',
      filename: 'eigenes.pdf',
      mimeType: 'application/pdf',
      status: 'ready',
      text: 'Inhalt des Dokuments.',
      machineText: 'Inhalt des Dokuments.',
      correction: null,
      truncated: false,
      metadata: null,
      extractedAt: '2026-11-27T10:00:00.000Z',
      error: null,
      errorCode: null,
      trust,
    });
  }

  const A_TEXT_READ = {
    name: 'exo_attachment_read_text',
    argumentsJson: JSON.stringify({ attachmentId: 'attachment1' }),
    correlationId: 'corr-1',
  };

  it("fences the requester's own screened upload but leaves writing open (ADR-096)", async () => {
    const runner = await servingRunner([textBody({ trusted: true, reason: 'own_screened' })]);
    const read = await runner.run(A_TEXT_READ);

    expect(read.text).toContain('<<<FREMDINHALT');
    expect(read.ownScreenedSource).toBe(true);
    expect(read.untrustedOrigin).toBeUndefined();
    expect(runner.untrustedOrigins).toEqual([]);
    const write = await runner.run(A_WRITE);
    expect(write.refused).toBe(false);
  });

  it('still closes writing after a file the API did not vouch for', async () => {
    const runner = await servingRunner([textBody({ trusted: false, reason: 'flagged' })]);
    const read = await runner.run(A_TEXT_READ);

    expect(read.text).toContain('fiel diese Datei auf');
    expect(runner.untrustedOrigins).toEqual(['attachment']);
    const write = await runner.run(A_WRITE);
    expect(write.refused).toBe(true);
  });

  /** A search answer with one hit, as the API answers it for the caller (issue #356). */
  function searchBody(trust: { trusted: boolean; reason: string } | null): string {
    return JSON.stringify({
      query: 'Rechnung',
      adapter: 'postgres',
      tookMs: 3,
      results: [
        {
          documentId: 'doc1111111',
          workspaceId: 'ws11111111',
          title: 'Ablage',
          icon: null,
          iconColor: null,
          type: 'PAGE',
          path: [],
          snippet: 'Die <mark>Rechnung</mark> liegt bei.',
          snippetAttachmentTrust: trust,
          section: null,
          blockId: null,
          attachment: null,
          rank: 1,
          archivedAt: null,
          updatedAt: '2026-12-05T10:00:00.000Z',
        },
      ],
    });
  }

  const A_SEARCH = {
    name: 'exo_search',
    argumentsJson: JSON.stringify({ workspaceId: 'ws11111111', q: 'Rechnung' }),
    correlationId: 'corr-1',
  };

  it("leaves a search of the page's own text unfenced and writing open (issue #356)", async () => {
    const runner = await servingRunner([searchBody(null)]);
    const found = await runner.run(A_SEARCH);

    expect(found.text).not.toContain('<<<FREMDINHALT');
    expect(runner.untrustedOrigins).toEqual([]);
    expect((await runner.run(A_WRITE)).refused).toBe(false);
  });

  it('fences a snippet cut from a foreign file and closes writing (issue #356)', async () => {
    const runner = await servingRunner([searchBody({ trusted: false, reason: 'not_own' })]);
    const found = await runner.run(A_SEARCH);

    expect(found.text).toContain('<<<FREMDINHALT');
    expect(found.untrustedOrigin).toBe('attachment');
    expect(runner.untrustedOrigins).toEqual(['attachment']);
    expect((await runner.run(A_WRITE)).refused).toBe(true);
  });

  it('names the call of this run that locked writing, by number and tool (issue #428)', async () => {
    const runner = await servingRunner([
      searchBody(null),
      searchBody({ trusted: false, reason: 'not_own' }),
    ]);
    await runner.run(A_SEARCH);
    await runner.run(A_SEARCH);
    const write = await runner.run(A_WRITE);

    expect(write.refusal?.args).toEqual({
      tool: 'exo_page_write',
      sources: [{ via: 'tool_call', origin: 'attachment', tool: 'exo_search', call: 2, count: 1 }],
      moreSources: 0,
      // This run read it itself: a new conversation would read it again.
      ways: ['propose', 'do_it_yourself'],
      call: 3,
    });
    expect(write.text).toContain('Aus diesem Lauf: Aufruf 2 (exo_search)');
    expect(write.text).toContain('exo_changeset_propose');
  });

  it("fences a snippet out of the requester's own screened file but keeps writing open", async () => {
    const runner = await servingRunner([searchBody({ trusted: true, reason: 'own_screened' })]);
    const found = await runner.run(A_SEARCH);

    expect(found.text).toContain('<<<FREMDINHALT');
    expect(found.ownScreenedSource).toBe(true);
    expect(runner.untrustedOrigins).toEqual([]);
    expect((await runner.run(A_WRITE)).refused).toBe(false);
  });
});

/**
 * Which part of the catalogue a run is told about (issue #121, ADR-060).
 *
 * The line this suite has to hold is the one the design rests on: the offer is
 * an efficiency, never a permission. A tool that was not offered must still
 * run when the model names it anyway, or "tool selection is not a security
 * mechanism" is a sentence in a document and nothing else.
 */
describe('the tool runner as a tool-context budget', () => {
  it('offers a fraction of the catalogue, and still a whole agent', () => {
    const runner = runnerWith({
      taskText: 'Verschiebe den Abschnitt „Standort Halle 4“ auf eine eigene Unterseite.',
    });
    const names = runner.definitions.map((definition) => definition.name);

    expect(names).toContain('exo_page_read');
    expect(names).toContain('exo_page_extract_section');
    expect(names).toContain('exo_toolbox');
    // The specialisms the task never mentioned stay out of the request.
    expect(names).not.toContain('exo_project_build');
    expect(names).not.toContain('exo_database_query');

    const context = runner.toolContext();
    expect(context.domains).toEqual(['core', 'pages']);
    expect(context.offered).toBe(names.length);
    expect(context.schemaChars).toBeGreaterThan(0);
  });

  it('takes the domain a task names', () => {
    const runner = runnerWith({ taskText: 'Leg in der Datenbank ToDos eine Zeile an.' });
    expect(runner.definitions.map((definition) => definition.name)).toContain('exo_database_query');
    expect(runner.toolContext().domains).toContain('databases');
  });

  it('opens the entries of a database with its structure, unless a profile forbids them (#401)', async () => {
    const call = (name: string, args: Record<string, unknown>) => ({
      name,
      argumentsJson: JSON.stringify(args),
      correlationId: 'corr-companion',
    });
    const runner = runnerWith({ taskText: 'Schreib einen Satz auf die Seite.' });
    const opened = await runner.run(call('exo_toolbox', { domain: 'databaseStructure' }));
    expect(opened).toMatchObject({ openedDomain: 'databaseStructure' });
    expect(opened.text).toContain('zusammen mit databases');
    expect(runner.toolContext().domains).toEqual(
      expect.arrayContaining(['databases', 'databaseStructure']),
    );

    const narrow = runnerWith({
      taskText: 'Schreib einen Satz auf die Seite.',
      allowedDomains: ['core', 'pages', 'databaseStructure'],
    });
    await narrow.run(call('exo_toolbox', { domain: 'databaseStructure' }));
    expect(narrow.toolContext().domains).toContain('databaseStructure');
    expect(narrow.toolContext().domains).not.toContain('databases');
  });

  it('takes a domain the caller knows about although the words do not', () => {
    const runner = runnerWith({ taskText: 'Was steht hier drin?', requiredDomains: ['databases'] });
    expect(runner.toolContext().domains).toContain('databases');
  });

  it('runs a tool it never offered, because the offer is not the authorization', async () => {
    const runner = runnerWith({ taskText: 'Schreib einen Satz auf die Seite.' });
    expect(runner.definitions.map((definition) => definition.name)).not.toContain(
      'exo_database_query',
    );

    const result = await runner.run({
      name: 'exo_database_query',
      argumentsJson: JSON.stringify({ documentId: 'doc-1' }),
      correlationId: 'corr-1',
    });

    // Nothing listens on port 1, so it fails at the network -- which is the
    // proof: it was executed rather than refused or reported unknown.
    expect(result.refused).toBe(false);
    expect(result.text).not.toContain('Unbekanntes Werkzeug');
  });

  it('opens a domain when the run asks for one, and the next turn carries it', async () => {
    const runner = runnerWith({ taskText: 'Schreib einen Satz auf die Seite.' });
    const before = runner.definitions.length;
    expect(runner.definitions.map((definition) => definition.name)).not.toContain(
      'exo_render_start',
    );

    const result = await runner.run({
      name: 'exo_toolbox',
      argumentsJson: JSON.stringify({ domain: 'render' }),
      correlationId: 'corr-1',
    });

    expect(result.isError).toBe(false);
    expect(runner.definitions.length).toBeGreaterThan(before);
    expect(runner.definitions.map((definition) => definition.name)).toContain('exo_render_start');
    expect(runner.toolContext().domains).toContain('render');
    expect(runner.toolContext().closedDomains).not.toContain('render');
  });

  it('names what is still closed, without external or what the profile forbids (issue #206)', () => {
    const open = runnerWith({ taskText: 'Schreib einen Satz auf die Seite.' }).toolContext();
    expect(open.closedDomains).toContain('lifecycle');
    expect(open.closedDomains).not.toContain('pages');
    expect(open.closedDomains).not.toContain('external');

    const confined = runnerWith({
      taskText: 'Schreib einen Satz auf die Seite.',
      allowedDomains: ['core', 'pages', 'lifecycle'],
    }).toolContext();
    expect(confined.closedDomains).toEqual(['lifecycle']);
  });

  it('counts the calls it made, whatever they were', async () => {
    const runner = runnerWith({ taskText: 'Schreib einen Satz auf die Seite.' });
    expect(runner.callCount()).toBe(0);
    await runner.run({ name: 'exo_toolbox', argumentsJson: '{}', correlationId: 'corr-1' });
    expect(runner.callCount()).toBe(1);
  });
});

describe('the agent profile as a limit (issue #143)', () => {
  it('offers only the allowed domains, whatever the words ask for', () => {
    const runner = runnerWith({ taskText: WEB_TASK, allowedDomains: ['core', 'pages'] });
    const names = runner.definitions.map((definition) => definition.name);
    expect(names).toContain('exo_page_read');
    expect(names).not.toContain('exo_web_search');
    expect(runner.toolContext().domains).not.toContain('web');
  });

  it('refuses a call outside the profile before anything is executed', async () => {
    const runner = runnerWith({ allowedDomains: ['core'] });
    const outcome = await runner.run(A_WRITE);
    expect(outcome).toMatchObject({ isError: true, refused: true });
    expect(outcome.text).toContain('Agentenprofil');
  });

  it('keeps a domain the profile forbids shut, and says so, when the toolbox asks', async () => {
    const runner = runnerWith({ allowedDomains: ['core', 'pages'] });
    const outcome = await runner.run({
      name: 'exo_toolbox',
      argumentsJson: JSON.stringify({ domain: 'web' }),
      correlationId: 'corr-1',
    });
    expect(outcome).toMatchObject({ isError: true, refused: true });
    expect(runner.toolContext().domains).not.toContain('web');
  });
});

/**
 * A refusal after foreign text names its real source and only the ways out
 * that exist for this call (issue #428): no network, the marks are set the
 * way the run sets them before its first turn.
 */
describe('the refusal after foreign text', () => {
  const EARLIER = '2026-12-20T09:14:00.000Z';
  const fromHistory = {
    via: 'conversation',
    message: 'tool_answer',
    tool: 'exo_web_fetch',
    at: EARLIER,
  } as const;
  const write = (name: string, args: Record<string, unknown>) => ({
    name,
    argumentsJson: JSON.stringify(args),
    correlationId: 'corr-428',
  });

  it("names the chat's earlier message and offers a new conversation", async () => {
    const runner = runnerWith({ chatRun: true });
    runner.noteUntrustedContent('web', fromHistory);
    const result = await runner.run(A_WRITE);

    expect(result.failureCode).toBe('untrusted_context');
    expect(result.refusal).toEqual({
      key: 'untrustedContext',
      args: {
        tool: 'exo_page_write',
        sources: [{ ...fromHistory, origin: 'web', count: 1 }],
        moreSources: 0,
        ways: ['propose', 'new_conversation', 'do_it_yourself'],
        call: 1,
      },
    });
    expect(result.text).toContain('Aus dem Verlauf dieser Unterhaltung');
    expect(result.text).toContain('Eine neue Unterhaltung beginnen');
    expect(result.text).toContain('in diese Unterhaltung tippt, hebt die Sperre nicht auf');
  });

  it('offers no new conversation once this run has read foreign text itself', async () => {
    const runner = runnerWith({ chatRun: true });
    runner.noteUntrustedContent('web', fromHistory);
    runner.noteUntrustedContent('attachment', { via: 'context', part: 'page_images' });
    const result = await runner.run(A_WRITE);

    expect(result.refusal?.args.ways).toEqual(['propose', 'do_it_yourself']);
    expect(result.refusal?.args.sources.map((source) => source.via)).toEqual([
      'conversation',
      'context',
    ]);
    expect(result.text).toContain('die Bilder und Dateien der geöffneten Seite');
  });

  it("names a work item's hand-over and offers no new conversation for it", async () => {
    const runner = runnerWith({ chatRun: false });
    runner.noteUntrustedContent('web', { via: 'work_item', at: EARLIER });
    const result = await runner.run(A_WRITE);

    expect(result.refusal?.args.sources).toEqual([
      { via: 'work_item', origin: 'web', at: EARLIER, count: 1 },
    ]);
    expect(result.refusal?.args.ways).toEqual(['propose', 'do_it_yourself']);
    expect(result.text).toContain('Aus dem Auftrag');
  });

  it('offers a proposal only for a page write a proposal can carry', async () => {
    const runner = runnerWith({ chatRun: true });
    runner.noteUntrustedContent('web', fromHistory);
    const rename = await runner.run(
      write('exo_page_rename', { documentId: 'doc-1', title: 'Neuer Titel' }),
    );
    expect(rename.failureCode).toBe('untrusted_context');
    expect(rename.refusal?.args.ways).toEqual(['new_conversation', 'do_it_yourself']);
    expect(rename.text).not.toContain('exo_changeset_propose');
    expect(rename.text).not.toContain('Als Vorschlag');

    const create = await runner.run(
      write('exo_page_create', { workspaceId: 'ws-1', title: 'Neu' }),
    );
    expect(create.refusal?.args.ways).toContain('propose');
  });

  it('offers no proposal to a run whose profile keeps the proposal tool out', async () => {
    const runner = runnerWith({ chatRun: true, allowedDomains: ['core', 'pages'] });
    runner.noteUntrustedContent('web', fromHistory);
    const result = await runner.run(A_WRITE);
    expect(result.refusal?.args.ways).toEqual(['new_conversation', 'do_it_yourself']);
  });

  it('keeps the refusal on the timeline as facts', async () => {
    const runner = runnerWith({ chatRun: true });
    runner.noteUntrustedContent('web', fromHistory);
    const result = await runner.run(A_WRITE);
    const event = toolCallEvent({
      iteration: 1,
      toolName: 'exo_page_write',
      target: 'document:doc-1',
      result,
      skipped: false,
    });
    expect(event.kind === 'tool_call' ? event.data.refusal : undefined).toEqual(result.refusal);
  });
});

describe('running Python (issue #209, ADR-144)', () => {
  const CALL = {
    name: 'exo_code_execute',
    argumentsJson: JSON.stringify({ code: 'print(1)' }),
    correlationId: 'corr-1',
  };
  const execution = {
    execute: () => Promise.resolve({ text: '1', isError: false, refused: false }),
  };
  const offers = (runner: ToolRunner) =>
    runner.definitions.some((definition) => definition.name === 'exo_code_execute');

  it('does not exist for a run while it is switched off', async () => {
    const runner = runnerWith();
    expect(offers(runner)).toBe(false);
    expect(runner.toolContext().closedDomains).not.toContain('code');
    expect(await runner.run(CALL)).toMatchObject({ refused: true, failureCode: 'code_off' });
    const toolbox = await runner.run({
      name: 'exo_toolbox',
      argumentsJson: JSON.stringify({ domain: 'code' }),
      correlationId: 'corr-1',
    });
    expect(toolbox).toMatchObject({ refused: true, failureCode: 'code_off' });
  });

  it('is offered from the start where it is on, in every write mode', async () => {
    for (const writeMode of ['direct', 'propose', 'read_only'] as const) {
      const runner = runnerWith({ codeExecution: execution, writeMode });
      expect(offers(runner), writeMode).toBe(true);
      expect(await runner.run(CALL)).toMatchObject({ text: '1', isError: false });
    }
  });

  it('stays closed to a profile that does not name it', async () => {
    const runner = runnerWith({ codeExecution: execution, allowedDomains: ['core', 'pages'] });
    expect(offers(runner)).toBe(false);
    expect(await runner.run(CALL)).toMatchObject({ refused: true, failureCode: 'profile_domain' });
  });

  it('opens no writing that foreign text has closed', async () => {
    const runner = runnerWith({ codeExecution: execution });
    runner.noteUntrustedContent('web');
    await runner.run(CALL);
    expect(await runner.run(A_WRITE)).toMatchObject({ refused: true });
  });
});
