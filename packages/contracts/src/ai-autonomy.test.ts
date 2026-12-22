import { describe, expect, it } from 'vitest';

import {
  autonomyBlockedBy,
  guidedPagesOf,
  isAutonomousWriteTool,
  isAutonomyEligibleTool,
  resolveRunAutonomy,
} from './ai-autonomy';
import { decideMutation, type MutationScope, type UntrustedOrigin } from './ai-trust';

const GRANTED = 'page_granted_0001';
const OTHER = 'page_other_00002';
const WEB: UntrustedOrigin[] = ['web'];

function scope(target: string | null, toolEligible = true): MutationScope {
  return { pageIds: [GRANTED], toolEligible, target };
}

describe('decideMutation with a granted scope (issue #208)', () => {
  it('lets a granted page be written after the run read the web', () => {
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: WEB,
        writeMode: 'propose',
        scope: scope(GRANTED),
      }),
    ).toEqual({ allowed: true });
  });

  it.each<[string, UntrustedOrigin[]]>([
    ['an attachment', ['attachment']],
    ['an external MCP server', ['external-mcp']],
    ['a mail', ['mail']],
    ['every origin at once', ['web', 'attachment', 'external-mcp', 'mail']],
  ])('treats %s like the web', (_label, origins) => {
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: origins,
        writeMode: 'propose',
        scope: scope(GRANTED),
      }).allowed,
    ).toBe(true);
  });

  it('refuses another page, however the call names it', () => {
    for (const target of [OTHER, null, `${GRANTED} `, GRANTED.toUpperCase()]) {
      const decision = decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: WEB,
        writeMode: 'propose',
        scope: scope(target),
      });
      expect(decision).toMatchObject({ allowed: false, code: 'outside_scope' });
    }
  });

  it('refuses a tool that does more than change the text, even on the granted page', () => {
    // Trashing, renaming, sharing, settings: a content write the grant does not cover.
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: WEB,
        writeMode: 'propose',
        scope: scope(GRANTED, false),
      }),
    ).toMatchObject({ allowed: false, code: 'outside_scope' });
  });

  it('keeps proposals open, so everything else falls back to a review', () => {
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: WEB,
        writeMode: 'propose',
        writeClass: 'proposal',
        scope: scope(OTHER, false),
      }).allowed,
    ).toBe(true);
  });

  it('keeps the listed reports open after foreign text, and only those', () => {
    const report = (toolEligible: boolean) =>
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: WEB,
        writeMode: 'propose',
        writeClass: 'report',
        scope: scope(null, toolEligible),
      });
    expect(report(true).allowed).toBe(true);
    // Delegating starts further runs, so it stays closed like before.
    expect(report(false)).toMatchObject({ allowed: false, code: 'untrusted_context' });
    expect(isAutonomyEligibleTool('exo_work_item_update')).toBe(true);
    expect(isAutonomyEligibleTool('exo_work_item_delegate')).toBe(false);
  });

  it('lets deny win over a grant', () => {
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'deny',
        mutating: true,
        untrustedOrigins: [],
        writeMode: 'propose',
        scope: scope(GRANTED),
      }),
    ).toMatchObject({ allowed: false, code: 'write_mode' });
  });

  it('gives a read-only run nothing, grant or not', () => {
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: [],
        writeMode: 'read_only',
        scope: scope(GRANTED),
      }),
    ).toMatchObject({ allowed: false, code: 'write_mode' });
  });

  it('leaves a run without a grant exactly as strict as before', () => {
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: WEB,
        writeMode: 'direct',
      }),
    ).toMatchObject({ allowed: false, code: 'untrusted_context' });
    expect(
      decideMutation({
        mutatingToolsEnabled: true,
        policy: 'guarded',
        mutating: true,
        untrustedOrigins: [],
        writeMode: 'propose',
        scope: { pageIds: [], toolEligible: true, target: GRANTED },
      }),
    ).toMatchObject({ allowed: false, code: 'write_mode' });
  });
});

describe('resolveRunAutonomy', () => {
  const base = {
    grantedPageIds: [GRANTED, GRANTED],
    writeMode: 'direct' as const,
    policy: 'guarded' as const,
    mutatingToolsEnabled: true,
    evalRun: false,
  };

  it('turns a grant into a proposing run with its pages, once each', () => {
    expect(resolveRunAutonomy(base)).toEqual({
      writeMode: 'propose',
      pageIds: [GRANTED],
      subtreeIds: [],
    });
    expect(resolveRunAutonomy({ ...base, writeMode: 'propose' })).toEqual({
      writeMode: 'propose',
      pageIds: [GRANTED],
      subtreeIds: [],
    });
  });

  it.each([
    ['no grant', { grantedPageIds: [] }],
    ['a read-only mode', { writeMode: 'read_only' as const }],
    ['a deny policy', { policy: 'deny' as const }],
    ['mutating tools off', { mutatingToolsEnabled: false }],
    ['an eval replay', { evalRun: true }],
  ])('grants nothing under %s and keeps the mode', (_label, override) => {
    const resolved = resolveRunAutonomy({ ...base, ...override });
    expect(resolved.pageIds).toEqual([]);
    expect(resolved.writeMode).toBe('writeMode' in override ? override.writeMode : base.writeMode);
  });

  it('names what blocks a grant', () => {
    const ok = {
      writeMode: 'direct' as const,
      policy: 'guarded' as const,
      mutatingToolsEnabled: true,
    };
    expect(autonomyBlockedBy(ok)).toBeNull();
    expect(autonomyBlockedBy({ ...ok, writeMode: 'read_only' })).toBe('read_only');
    expect(autonomyBlockedBy({ ...ok, policy: 'deny' })).toBe('policy_deny');
    expect(autonomyBlockedBy({ ...ok, mutatingToolsEnabled: false })).toBe('mutations_disabled');
    expect(autonomyBlockedBy({ ...ok, toolsEnabled: false })).toBe('tools_off');
  });

  it('knows its four tools and nothing else', () => {
    expect(isAutonomousWriteTool('exo_page_write')).toBe(true);
    for (const name of ['exo_page_trash', 'exo_page_rename', 'exo_share_create', 'exo_page_move']) {
      expect(isAutonomousWriteTool(name)).toBe(false);
    }
  });

  it('never opens what an injected text asks for beside the page (issue #208)', () => {
    // Uploading a file, changing its own policy or profile, reaching out to
    // people or the web: none of it is a granted write or a report.
    for (const name of [
      'exo_attachment_upload',
      'exo_attachment_upload_ticket',
      'exo_automation_create',
      'exo_automation_update',
      'exo_agent_profile_update',
      'exo_tool_routing_set',
      'exo_agent_message_send',
      'exo_push_send',
      'exo_comment_create',
      'exo_invitation_create',
      'exo_work_item_delegate',
    ]) {
      expect(isAutonomyEligibleTool(name), name).toBe(false);
    }
    // Creating a page is eligible since issue #397, but only under a granted
    // subtree; beside a page granted on its own it is refused (see below).
  });
});

describe('decideMutation with a granted subtree (issue #397)', () => {
  const ROOT = 'page_root_00001';
  const decide = (scope: MutationScope) =>
    decideMutation({
      mutatingToolsEnabled: true,
      policy: 'guarded',
      mutating: true,
      untrustedOrigins: WEB,
      writeMode: 'propose',
      scope,
    });
  const subtree = (overrides: Partial<MutationScope>): MutationScope => ({
    pageIds: [],
    subtreeIds: [ROOT],
    toolEligible: true,
    target: null,
    ...overrides,
  });

  it('writes the root and every page whose chain reaches it', () => {
    expect(decide(subtree({ target: ROOT, targetChain: [ROOT] })).allowed).toBe(true);
    expect(decide(subtree({ target: 'child', targetChain: ['child', 'mid', ROOT] })).allowed).toBe(
      true,
    );
  });

  it('refuses a page whose chain does not reach a root, or was never looked up', () => {
    for (const scope of [
      subtree({ target: 'outside', targetChain: ['outside', 'top'] }),
      subtree({ target: 'child' }),
      // A chain for another page proves nothing about this one.
      subtree({ target: 'child', targetChain: ['other', ROOT] }),
      subtree({ target: null, targetChain: [ROOT] }),
    ]) {
      expect(decide(scope)).toMatchObject({ allowed: false, code: 'outside_scope' });
    }
  });

  it('creates under the subtree while the run has pages left, never beside a single page', () => {
    const create = (overrides: Partial<MutationScope>) =>
      decide(subtree({ creates: true, target: ROOT, targetChain: [ROOT], ...overrides }));
    expect(create({ newPagesLeft: 1 }).allowed).toBe(true);
    expect(create({ newPagesLeft: 0 })).toMatchObject({ allowed: false, code: 'new_page_limit' });
    expect(create({})).toMatchObject({ allowed: false, code: 'new_page_limit' });
    expect(create({ subtreeIds: [], pageIds: [ROOT], newPagesLeft: 5 })).toMatchObject({
      allowed: false,
      code: 'outside_scope',
    });
    expect(create({ target: 'outside', targetChain: ['outside'], newPagesLeft: 5 })).toMatchObject({
      allowed: false,
      code: 'outside_scope',
    });
  });

  it('never writes a page that acts on later runs, granted or not (issue #425)', () => {
    for (const scope of [
      subtree({ target: ROOT, targetChain: [ROOT], targetGuidesRuns: true }),
      subtree({ target: 'child', targetChain: ['child', ROOT], targetGuidesRuns: true }),
      subtree({ subtreeIds: [], pageIds: ['rule'], target: 'rule', targetGuidesRuns: true }),
    ]) {
      expect(decide(scope)).toMatchObject({ allowed: false, code: 'guides_runs' });
      expect(decide(scope)).toMatchObject({
        message: expect.stringContaining('exo_changeset_propose'),
      });
    }
    // An ordinary page beside it is written as before.
    expect(
      decide(subtree({ target: 'child', targetChain: ['child', ROOT], targetGuidesRuns: false }))
        .allowed,
    ).toBe(true);
  });

  it('never writes a page that acts on later runs in the direct mode either (issue #431)', () => {
    const direct = (input: {
      targetGuidesRuns?: boolean;
      writeClass?: 'content' | 'report' | 'proposal';
      writeMode?: 'direct' | 'propose' | 'read_only';
      policy?: 'allow' | 'guarded' | 'deny';
      untrustedOrigins?: UntrustedOrigin[];
    }) =>
      decideMutation({
        mutatingToolsEnabled: true,
        policy: input.policy ?? 'allow',
        mutating: true,
        untrustedOrigins: input.untrustedOrigins ?? [],
        writeMode: input.writeMode ?? 'direct',
        writeClass: input.writeClass ?? 'content',
        targetGuidesRuns: input.targetGuidesRuns,
      });
    // Before foreign text and after, whatever the policy lets through.
    for (const policy of ['allow', 'guarded'] as const) {
      for (const untrustedOrigins of [[], WEB]) {
        expect(direct({ targetGuidesRuns: true, policy, untrustedOrigins })).toMatchObject({
          allowed: false,
          code: 'guides_runs',
          message: expect.stringContaining('exo_changeset_propose'),
        });
      }
    }
    // The way out stays open: proposing it, and reporting on the work.
    expect(direct({ targetGuidesRuns: true, writeClass: 'proposal' }).allowed).toBe(true);
    expect(direct({ targetGuidesRuns: true, writeClass: 'report' }).allowed).toBe(true);
    // An ordinary page is written as before; nobody looked is no refusal.
    expect(direct({ targetGuidesRuns: false }).allowed).toBe(true);
    expect(direct({}).allowed).toBe(true);
    // The stricter answers keep their own words.
    expect(direct({ targetGuidesRuns: true, writeMode: 'read_only' })).toMatchObject({
      code: 'write_mode',
    });
    expect(direct({ targetGuidesRuns: true, writeMode: 'propose' })).toMatchObject({
      code: 'write_mode',
    });
    expect(direct({ targetGuidesRuns: true, policy: 'deny' })).toMatchObject({
      code: 'mutations_disabled',
    });
  });

  it('keeps a run with subtrees but no pages scoped, and Strict without either', () => {
    expect(
      resolveRunAutonomy({
        grantedPageIds: [],
        grantedSubtreeIds: [ROOT],
        writeMode: 'direct',
        policy: 'guarded',
        mutatingToolsEnabled: true,
        evalRun: false,
      }),
    ).toEqual({ writeMode: 'propose', pageIds: [], subtreeIds: [ROOT] });
    expect(
      resolveRunAutonomy({
        grantedPageIds: [],
        grantedSubtreeIds: [ROOT],
        writeMode: 'read_only',
        policy: 'guarded',
        mutatingToolsEnabled: true,
        evalRun: false,
      }),
    ).toEqual({ writeMode: 'read_only', pageIds: [], subtreeIds: [] });
    expect(isAutonomyEligibleTool('exo_page_create')).toBe(true);
    expect(isAutonomyEligibleTool('exo_page_move')).toBe(false);
  });
});

describe('the pages a description call names (issue #451)', () => {
  it('asks about a written description, and not about hiding one', () => {
    const named = (args: object) =>
      guidedPagesOf('exo_page_description_set', JSON.stringify({ documentId: 'd1', ...args }));

    expect(named({ description: 'x' }).pageIds).toEqual(['d1']);
    expect(named({ description: null, hidden: true }).pageIds).toEqual(['d1']);
    expect(named({ hidden: true }).pageIds).toEqual([]);
  });
});
