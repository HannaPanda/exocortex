import { describe, expect, it } from 'vitest';

import { toolsFor } from './catalog.js';
import {
  COMPACT_ENDPOINT_EXECUTABLE,
  COMPACT_RELEASED_OFF_AI,
  COMPACT_WITHHELD,
  compactEndpointListed,
  compactWithholding,
} from './compact-executable.js';
import {
  COMPACT_ENDPOINT_ALSO_LISTED,
  COMPACT_ENDPOINT_DOMAINS,
  COMPACT_ENDPOINT_EVERYDAY,
} from './domains.js';
import { createMcpRequestHandler } from './protocol.js';

/**
 * The criteria of `compact-executable.ts` against the whole catalogue
 * (issue #265). The allowlist is derived, so this file is where a widening
 * becomes visible: a new tool that passes every criterion turns the pinned
 * list red until somebody decided it belongs there, and a tool that should
 * never be reachable is named below by what it is.
 */

const full = toolsFor('mcp');
const byName = new Map(full.map((tool) => [tool.name, tool]));
const listed = new Set(compactEndpointListed().map((tool) => tool.name));
const executable = COMPACT_ENDPOINT_EXECUTABLE.map((name) => {
  const tool = byName.get(name);
  if (tool === undefined) throw new Error(`${name} is not on the mcp surface`);
  return tool;
});

/**
 * What the compact endpoint's dispatchers reach today. Adding a name here is
 * a decision about what a connector may do over OAuth with the person's whole
 * authority; read the criteria before you do.
 */
const PINNED = [
  'exo_account_export_get',
  'exo_account_export_list',
  'exo_account_export_start',
  'exo_agent_message_read',
  'exo_agent_message_send',
  'exo_agent_messages',
  'exo_agent_profile_get',
  'exo_agent_profile_list',
  'exo_agent_session_get',
  'exo_agent_session_list',
  'exo_ai_run_changes',
  'exo_attachment_copy',
  'exo_attachment_edit_image',
  'exo_attachment_large_upload_get',
  'exo_attachment_large_upload_list',
  'exo_attachment_read_image',
  'exo_attachment_read_text',
  'exo_attachment_restore',
  'exo_attachment_trash',
  'exo_attachment_upload',
  'exo_attention_get',
  'exo_attention_list',
  'exo_attention_request',
  'exo_attention_withdraw',
  'exo_automation_list',
  'exo_automation_runs',
  'exo_capture',
  'exo_changeset_get',
  'exo_changeset_list',
  'exo_changeset_propose',
  'exo_changeset_remove_change',
  'exo_changeset_submit',
  'exo_chat_context',
  'exo_chat_list',
  'exo_chat_read',
  'exo_chat_search',
  'exo_comment_create',
  'exo_comment_list',
  'exo_comment_resolve',
  'exo_context_compile',
  'exo_database_ai_fill_cancel',
  'exo_database_ai_fill_status',
  'exo_database_ai_fills',
  'exo_database_create',
  'exo_database_property_ai_remove',
  'exo_database_property_ai_set',
  'exo_database_property_reorder',
  'exo_database_reminder_remove',
  'exo_database_reminder_set',
  'exo_database_reminders',
  'exo_database_row_get',
  'exo_database_rows_duplicate',
  'exo_database_view_create',
  'exo_database_view_get',
  'exo_database_view_reorder',
  'exo_entity_candidate_confirm',
  'exo_entity_candidates',
  'exo_entity_create',
  'exo_entity_link_page',
  'exo_entity_list',
  'exo_entity_profile',
  'exo_eval_attempt_get',
  'exo_eval_case_get',
  'exo_eval_case_list',
  'exo_eval_compare',
  'exo_eval_run_get',
  'exo_eval_run_list',
  'exo_eval_suite_export',
  'exo_favorite_add',
  'exo_favorite_remove',
  'exo_favorite_reorder',
  'exo_favorites',
  'exo_features',
  'exo_figure_check',
  // The list of foreign text and withdrawing a mark (issue #430); setting one is no tool.
  'exo_foreign_content',
  'exo_foreign_mark_revoke',
  'exo_image_generate',
  'exo_inbox',
  'exo_knowledge_map',
  'exo_knowledge_map_activity',
  'exo_knowledge_map_appearance',
  'exo_knowledge_map_appearance_set',
  'exo_me_preferences',
  'exo_me_preferences_set',
  'exo_member_message_recipients',
  'exo_memory_facts',
  'exo_notification_preference_set',
  'exo_notification_preferences',
  'exo_notion_import_cancel',
  'exo_notion_import_create',
  'exo_notion_import_entries',
  'exo_notion_import_get',
  'exo_notion_import_list',
  'exo_notion_import_retry',
  'exo_notion_import_start',
  // The person's own start page (issue #432): a reference per box, read as
  // the person, nothing lost when one goes.
  'exo_overview_arrange',
  'exo_overview_layout',
  'exo_overview_pin',
  'exo_overview_unpin',
  'exo_page_activity',
  'exo_page_backlinks',
  'exo_page_generate_cover',
  'exo_page_history',
  'exo_page_icon_suggest',
  'exo_page_overview_read',
  'exo_page_overview_refresh',
  'exo_page_related',
  'exo_page_resolve_link',
  'exo_page_restore',
  'exo_page_set_ai_rule',
  'exo_page_set_cover',
  'exo_page_set_layout',
  'exo_page_set_overview',
  'exo_page_snapshot_diff',
  'exo_page_snapshot_read',
  'exo_page_snapshots',
  'exo_page_trash',
  'exo_project_add_asset',
  'exo_project_build',
  'exo_project_build_artifacts',
  'exo_project_build_cancel',
  'exo_project_build_diagnostics',
  'exo_project_build_log',
  'exo_project_build_position_of',
  'exo_project_build_source_at',
  'exo_project_build_status',
  'exo_project_builds',
  'exo_project_create',
  'exo_project_export',
  'exo_project_list',
  'exo_project_list_files',
  'exo_project_patch_file',
  'exo_project_read',
  'exo_project_read_file',
  'exo_project_update',
  'exo_push_device_update',
  'exo_push_devices',
  // A read of one's own message; sending it stays withheld (issue #211).
  'exo_push_send_status',
  'exo_render_artifact',
  'exo_render_cancel',
  'exo_render_jobs',
  'exo_render_log',
  'exo_render_start',
  'exo_render_status',
  'exo_render_template_create',
  'exo_render_template_list',
  'exo_render_template_read',
  'exo_render_template_update',
  'exo_rules_list',
  'exo_saved_query_create',
  'exo_saved_query_get',
  'exo_saved_query_list',
  'exo_saved_query_preview',
  'exo_saved_query_reorder',
  'exo_saved_query_run',
  'exo_saved_query_update',
  // Names a workspace and a date, never a Telegram id (issue #211).
  'exo_speech_status',
  'exo_speech_voices',
  'exo_telegram_status',
  'exo_template_create',
  'exo_template_delete',
  'exo_template_list',
  'exo_template_update',
  'exo_template_use',
  // Lengths, outcome codes and the terms of a consent, never what was said
  // (issue #211, ADR-136); consenting is the browser's alone.
  'exo_transcription_get',
  'exo_transcription_status',
  'exo_work_item_await_children',
  'exo_work_item_checkpoint',
  'exo_work_item_checkpoints',
  'exo_work_item_child_results',
  'exo_work_item_create',
  'exo_work_item_delegate',
  'exo_work_item_get',
  'exo_work_item_list',
  'exo_work_item_note',
  'exo_work_item_start_run',
  'exo_work_item_update',
  'exo_workflow_create',
  'exo_workflow_duplicate',
  'exo_workflow_get',
  'exo_workflow_list',
  'exo_workflow_run_get',
  'exo_workflow_runs',
  'exo_workflow_validate',
  'exo_workflow_version_get',
  'exo_workflow_versions',
  'exo_workspace_members',
  'exo_workspace_overview',
  'exo_workspace_reorder',
];

describe('the compact endpoint allowlist', () => {
  it('is exactly the pinned list, so nothing is released without a decision', () => {
    expect([...COMPACT_ENDPOINT_EXECUTABLE]).toEqual(PINNED);
  });

  it('names only tools the compact list leaves out', () => {
    for (const tool of executable) expect(listed.has(tool.name), tool.name).toBe(false);
  });

  it('never reaches a tool that destroys or cannot be undone', () => {
    for (const tool of executable) {
      expect(tool.destructive || tool.irreversible, tool.name).toBe(false);
    }
  });

  it('reaches only what the built-in AI may use as well, or a named exception', () => {
    for (const tool of executable) {
      if (Object.hasOwn(COMPACT_RELEASED_OFF_AI, tool.name)) continue;
      expect(tool.surfaces, tool.name).toContain('ai');
    }
  });

  it('keeps every exception off the built-in AI pointed at an mcp tool it still runs', () => {
    for (const name of Object.keys(COMPACT_RELEASED_OFF_AI)) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      expect(tool?.surfaces, name).toEqual(['mcp']);
      expect(COMPACT_ENDPOINT_EXECUTABLE, name).toContain(name);
    }
  });

  it('never reaches accounts, invitations, shares or deployment settings', () => {
    for (const tool of executable) {
      expect(['admin', 'shares'], tool.name).not.toContain(tool.domain);
    }
  });

  it('never writes an automation rule and never reaches the open web', () => {
    for (const tool of executable) {
      expect(tool.mutating && tool.domain === 'automations', tool.name).toBe(false);
      expect(tool.untrustedOutput, tool.name).not.toBe('web');
    }
  });

  it('withholds the decisions a person keeps', () => {
    for (const name of [
      'exo_workflow_run_start',
      'exo_workflow_run_cancel',
      'exo_agent_profile_create',
      'exo_agent_profile_update',
      'exo_attention_resolve',
      'exo_memory_fact_promote',
      'exo_eval_attempt_review',
      'exo_ai_run_cancel',
    ]) {
      expect(byName.has(name), name).toBe(true);
      expect(COMPACT_ENDPOINT_EXECUTABLE, name).not.toContain(name);
    }
  });

  it('withholds every tool about people, access and credentials', () => {
    const reached = full.filter(
      (tool) =>
        /^exo_(user|invitation|share|shared|workspace_rename|tool_routing|calendar)/u.test(
          tool.name,
        ) &&
        (COMPACT_ENDPOINT_EXECUTABLE.includes(tool.name) || listed.has(tool.name)),
    );
    expect(reached.map((tool) => tool.name)).toEqual([]);
  });

  it('lists the URL import directly, beside the everyday domains (issue #212)', () => {
    const domains = new Set(COMPACT_ENDPOINT_DOMAINS);
    const extra = [...listed].filter((name) => !domains.has(byName.get(name)?.domain ?? 'admin'));
    expect(extra.sort()).toEqual(Object.keys(COMPACT_ENDPOINT_ALSO_LISTED).sort());
    expect(listed.has('exo_attachment_upload_url')).toBe(true);
    expect(listed.has('exo_attachment_embed_urls')).toBe(true);
    // The dispatchers still never reach the open web; the listed tools carry
    // their own `openWorldHint`.
    expect(COMPACT_ENDPOINT_EXECUTABLE).not.toContain('exo_attachment_upload_url');
    expect(COMPACT_ENDPOINT_EXECUTABLE).not.toContain('exo_attachment_embed_urls');
  });

  it('names only tools of the mcp surface outside the listed domains beside them', () => {
    for (const name of Object.keys(COMPACT_ENDPOINT_ALSO_LISTED)) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      expect(COMPACT_ENDPOINT_DOMAINS, name).not.toContain(tool?.domain);
      expect(tool?.destructive || tool?.irreversible, name).toBe(false);
    }
  });

  it('keeps every named exception pointed at a tool that exists and would otherwise pass', () => {
    for (const name of Object.keys(COMPACT_WITHHELD)) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      if (tool === undefined) continue;
      expect(compactWithholding(tool), name).toBe('withheld');
    }
  });
});

/**
 * The size of the compact list (issue #401). It grew from 77 tools and 85 KB
 * to 95 and 117 KB because whole domains came along; ChatGPT refused the full
 * catalogue at 309 KB and nobody knows where between the two its limit lies.
 * So the list is curated, and this is the gate that goes red when it grows:
 * raising a number here is a decision with a reason, never a way to get a
 * build green.
 */
const COMPACT_LIST_MAX_TOOLS = 48;
const COMPACT_LIST_MAX_BYTES = 74_000;

describe('the compact endpoint list (issue #401)', () => {
  it('stays inside its size budget, meta-tools included', async () => {
    const handle = createMcpRequestHandler({
      client: {
        request: () => Promise.reject(new Error('not called')),
        upload: () => Promise.reject(new Error('not called')),
      },
      tools: compactEndpointListed(),
      discovery: { catalogue: full, executable: COMPACT_ENDPOINT_EXECUTABLE },
    });
    const response = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = (response as { result: { tools: unknown[] } }).result.tools;
    const bytes = Buffer.byteLength(JSON.stringify({ tools }));
    expect(tools.length).toBeLessThanOrEqual(COMPACT_LIST_MAX_TOOLS);
    expect(bytes).toBeLessThanOrEqual(COMPACT_LIST_MAX_BYTES);
  });

  it('loses no capability: whatever the dispatchers cannot run in its domains is listed', () => {
    const domains = new Set(COMPACT_ENDPOINT_DOMAINS);
    for (const tool of full) {
      if (!domains.has(tool.domain)) continue;
      expect(
        listed.has(tool.name) || COMPACT_ENDPOINT_EXECUTABLE.includes(tool.name),
        tool.name,
      ).toBe(true);
    }
  });

  it('names only everyday tools of its own domains that the dispatchers could run', () => {
    for (const name of COMPACT_ENDPOINT_EVERYDAY) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      if (tool === undefined) continue;
      expect(COMPACT_ENDPOINT_DOMAINS, name).toContain(tool.domain);
      expect(compactWithholding(tool), name).toBeNull();
      expect(listed.has(name), name).toBe(true);
    }
  });

  it('lists no tool that takes a credential', () => {
    expect([...listed].filter((name) => name.startsWith('exo_calendar_'))).toEqual([]);
  });
});
