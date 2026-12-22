import { z } from 'zod';

import { idSchema } from '@exocortex/contracts';

import { type AnyToolDefinition, type ToolDomain, type ToolSurface } from './tool.js';
import { ACCOUNT_DELETION_TOOLS } from './tools/account-deletion.js';
import { ACCOUNT_EXPORT_TOOLS } from './tools/account-export.js';
import { AGENT_MESSAGE_TOOLS } from './tools/agent-messages.js';
import { AGENT_PROFILE_TOOLS } from './tools/agent-profiles.js';
import { AGENT_SESSION_TOOLS } from './tools/agent-sessions.js';
import { AI_CONNECTION_TOOLS } from './tools/ai-connections.js';
import { aiRunChangesTool } from './tools/ai-run-changes.js';
import { aiRunInspectTool } from './tools/ai-run-inspection.js';
import { AI_RUN_TOOLS } from './tools/ai-runs.js';
import { ATTACHMENT_TOOLS } from './tools/attachments.js';
import { ATTENTION_TOOLS } from './tools/attention.js';
import { AUTOMATION_TOOLS } from './tools/automations.js';
import { CALENDAR_ACCOUNT_TOOLS } from './tools/calendar-accounts.js';
import { CHANGESET_TOOLS } from './tools/changesets.js';
import { CHANNEL_TOOLS } from './tools/channels.js';
import { chatChecklistTool } from './tools/chat-checklist.js';
import { CHAT_QUESTION_TOOLS } from './tools/chat-questions.js';
import { CHAT_TOOLS } from './tools/chats.js';
import { CODE_TOOLS } from './tools/code.js';
import { COMMENT_TOOLS } from './tools/comments.js';
import { DATABASE_AI_FILL_TOOLS } from './tools/database-ai-fill.js';
import { DATABASE_REMINDER_TOOLS } from './tools/database-reminders.js';
import { DATABASE_ROW_BATCH_TOOLS } from './tools/database-rows-batch.js';
import { DATABASE_TOOLS } from './tools/databases.js';
import { DECISION_SHADOW_TOOLS } from './tools/decision-shadow-report.js';
import { EMBEDDING_INDEX_TOOLS } from './tools/embedding-indexes.js';
import { ENTITY_TOOLS } from './tools/entities.js';
import { EVAL_TOOLS } from './tools/evals.js';
import { FAVORITE_TOOLS } from './tools/favorites.js';
import { FEATURE_TOOLS } from './tools/features.js';
import { FIGURE_TOOLS } from './tools/figures.js';
import { FOREIGN_CONTENT_TOOLS } from './tools/foreign-content.js';
import { IMAGE_GENERATION_TOOLS } from './tools/image-generation.js';
import { INBOX_TOOLS } from './tools/inbox.js';
import { INVITATION_TOOLS } from './tools/invitations.js';
import { LARGE_UPLOAD_TOOLS } from './tools/large-uploads.js';
import { LINK_TOOLS } from './tools/links.js';
import { MEMBER_MESSAGE_TOOLS } from './tools/member-messages.js';
import { MEMORY_TOOLS } from './tools/memory.js';
import { MEMORY_FACT_TOOLS } from './tools/memory-facts.js';
import { NOTIFICATION_TOOLS } from './tools/notifications.js';
import { NOTION_IMPORT_TOOLS } from './tools/notion-import.js';
import { OPS_NOTICE_TOOLS } from './tools/ops-notices.js';
import { OVERVIEW_PIN_TOOLS } from './tools/overview-pins.js';
import { OVERVIEW_TOOLS } from './tools/overviews.js';
import { PAGE_HISTORY_TOOLS } from './tools/page-history.js';
import { PAGE_TOOLS } from './tools/pages.js';
import { PLACEMENT_TOOLS } from './tools/placement.js';
import { PREFERENCE_TOOLS } from './tools/preferences.js';
import { PROJECT_ARCHIVE_TOOLS } from './tools/project-archives.js';
import { PROJECT_TOOLS } from './tools/projects.js';
import { PUSH_TOOLS } from './tools/push.js';
import { RENDER_TOOLS } from './tools/render.js';
import { RESEARCH_TOOLS } from './tools/research.js';
import { RULES_TOOLS } from './tools/rules.js';
import { SAVED_QUERY_TOOLS } from './tools/saved-queries.js';
import { SEARCH_TOOLS } from './tools/search.js';
import { SHARE_TOOLS } from './tools/shares.js';
import { SPEECH_TOOLS } from './tools/speech.js';
import { STORAGE_USAGE_TOOLS } from './tools/storage-usage.js';
import { TEMPLATE_TOOLS } from './tools/templates.js';
import { TOOL_ROUTING_TOOLS } from './tools/tool-routing.js';
import { TOOL_USAGE_REPORT_TOOLS } from './tools/tool-usage-report.js';
import { createToolboxTool } from './tools/toolbox.js';
import { TRANSCLUSION_TOOLS } from './tools/transclusion.js';
import { TRANSCRIPTION_TOOLS } from './tools/transcription.js';
import { WEB_TOOLS } from './tools/web.js';
import { WORK_CHECKPOINT_TOOLS } from './tools/work-item-checkpoints.js';
import { WORK_ITEM_DELEGATION_TOOLS } from './tools/work-item-delegation.js';
import { WORK_ITEM_TOOLS } from './tools/work-items.js';
import { WORKFLOW_TOOLS } from './tools/workflows.js';
import { WORKSPACE_TOOLS } from './tools/workspaces.js';

/**
 * The catalogue, apart from the one tool that is made out of it.
 *
 * `exo_toolbox` lists and opens the domains of everything below, so it is
 * built from this list and put in front of it (issue #121). Splitting the
 * declaration in two is what keeps `toolbox.ts` and this file from importing
 * each other.
 */
const CATALOGUED_TOOLS: readonly AnyToolDefinition[] = [
  ...WORKSPACE_TOOLS,
  ...FEATURE_TOOLS,
  ...PAGE_TOOLS,
  ...PAGE_HISTORY_TOOLS,
  ...TRANSCLUSION_TOOLS,
  ...INBOX_TOOLS,
  ...TEMPLATE_TOOLS,
  ...PLACEMENT_TOOLS,
  ...OVERVIEW_TOOLS,
  ...LINK_TOOLS,
  ...COMMENT_TOOLS,
  ...SHARE_TOOLS,
  ...FAVORITE_TOOLS,
  ...OVERVIEW_PIN_TOOLS,
  ...SEARCH_TOOLS,
  ...SAVED_QUERY_TOOLS,
  ...WORK_ITEM_TOOLS,
  ...WORK_ITEM_DELEGATION_TOOLS,
  ...AGENT_PROFILE_TOOLS,
  ...WORK_CHECKPOINT_TOOLS,
  ...ATTENTION_TOOLS,
  ...CHANGESET_TOOLS,
  ...EVAL_TOOLS,
  ...WORKFLOW_TOOLS,
  ...WEB_TOOLS,
  ...DATABASE_TOOLS,
  ...DATABASE_ROW_BATCH_TOOLS,
  ...DATABASE_AI_FILL_TOOLS,
  ...DATABASE_REMINDER_TOOLS,
  ...ATTACHMENT_TOOLS,
  ...LARGE_UPLOAD_TOOLS,
  ...NOTION_IMPORT_TOOLS,
  ...RULES_TOOLS,
  ...AI_RUN_TOOLS,
  aiRunInspectTool,
  aiRunChangesTool,
  ...CHAT_TOOLS,
  ...CHAT_QUESTION_TOOLS,
  ...CODE_TOOLS,
  ...FIGURE_TOOLS,
  chatChecklistTool,
  ...IMAGE_GENERATION_TOOLS,
  ...RESEARCH_TOOLS,
  ...MEMORY_TOOLS,
  ...MEMORY_FACT_TOOLS,
  ...AGENT_MESSAGE_TOOLS,
  ...ENTITY_TOOLS,
  ...INVITATION_TOOLS,
  ...TOOL_ROUTING_TOOLS,
  ...OPS_NOTICE_TOOLS,
  ...EMBEDDING_INDEX_TOOLS,
  ...STORAGE_USAGE_TOOLS,
  ...TOOL_USAGE_REPORT_TOOLS,
  ...DECISION_SHADOW_TOOLS,
  ...AGENT_SESSION_TOOLS,
  ...AUTOMATION_TOOLS,
  ...PUSH_TOOLS,
  ...MEMBER_MESSAGE_TOOLS,
  ...NOTIFICATION_TOOLS,
  ...CALENDAR_ACCOUNT_TOOLS,
  ...CHANNEL_TOOLS,
  ...TRANSCRIPTION_TOOLS,
  ...SPEECH_TOOLS,
  ...AI_CONNECTION_TOOLS,
  ...PREFERENCE_TOOLS,
  ...ACCOUNT_EXPORT_TOOLS,
  ...ACCOUNT_DELETION_TOOLS,
  ...FOREIGN_CONTENT_TOOLS,
  ...RENDER_TOOLS,
  ...PROJECT_TOOLS,
  ...PROJECT_ARCHIVE_TOOLS,
];

export const EXOCORTEX_TOOLS: readonly AnyToolDefinition[] = [
  createToolboxTool(CATALOGUED_TOOLS),
  ...CATALOGUED_TOOLS,
];

/**
 * Tools offered on a given surface.
 *
 * `domains` narrows the answer to a subset of the catalogue and is what the
 * built-in loop passes (issue #121); every other caller leaves it out and gets
 * the surface whole, which is what an MCP handshake is. Narrowing is a
 * description of what a model is told about, never of what it is allowed to
 * do: the authorization is the service token and `decideMutation`, and both
 * run whatever this returned.
 */
export function toolsFor(
  surface: ToolSurface,
  options?: {
    includeMutating?: boolean;
    domains?: readonly ToolDomain[];
  },
): readonly AnyToolDefinition[] {
  const includeMutating = options?.includeMutating ?? true;
  const domains = options?.domains === undefined ? null : new Set(options.domains);
  return EXOCORTEX_TOOLS.filter(
    (tool) =>
      tool.surfaces.includes(surface) &&
      (includeMutating || !tool.mutating) &&
      (domains === null || domains.has(tool.domain)),
  );
}

/**
 * Characters of JSON the tool list weighs on the wire.
 *
 * The number issue #121 is about, measured rather than estimated: it is what
 * `toOpenAiToolList` serializes to, which is what the provider is sent on
 * every single turn. Recorded per run so a change here is visible as money
 * rather than as an intention.
 */
export function toolSchemaChars(tools: readonly AnyToolDefinition[]): number {
  return JSON.stringify(toOpenAiToolList(tools)).length;
}

/**
 * How an identifier argument is spelled in a converted schema: what
 * `idSchema` turns into, read from the conversion rather than copied, so a
 * change to the identifier rule is followed here without anybody noticing.
 */
const ID_JSON_SCHEMA = z.toJSONSchema(idSchema, { target: 'draft-2020-12', io: 'input' }) as {
  type?: unknown;
  minLength?: unknown;
  maxLength?: unknown;
  pattern?: unknown;
};

function isIdentifierSchema(node: Record<string, unknown>): boolean {
  return (
    node.type === 'string' &&
    node.pattern === ID_JSON_SCHEMA.pattern &&
    node.minLength === ID_JSON_SCHEMA.minLength &&
    node.maxLength === ID_JSON_SCHEMA.maxLength
  );
}

function compactSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(compactSchemaNode);
  if (node === null || typeof node !== 'object') return node;
  const record = node as Record<string, unknown>;
  const identifier = isIdentifierSchema(record);
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (identifier && (key === 'pattern' || key === 'minLength' || key === 'maxLength')) continue;
    result[key] = compactSchemaNode(value);
  }
  return result;
}

/**
 * The input schema as the built-in AI's provider request carries it (issue
 * #429): the tool's own schema without what tells a model nothing.
 *
 * Two things go. The `$schema` line names the JSON Schema dialect, which the
 * provider does not read; at 54 characters on every tool it was 5 % of the
 * whole catalogue. And an identifier argument loses its length bounds and
 * its one-path-segment pattern: a model copies an id from an answer and
 * never composes one, so the 70 characters it carried 368 times in the
 * catalogue guided nothing. Everything that describes a value stays: a
 * description, an enum, a date or time pattern, a numeric bound.
 *
 * This is what the model is *told*, never what is checked. The tool still
 * parses its arguments with its own zod schema (`defineTool`), and the API
 * validates behind that, so a malformed id gets the same readable refusal it
 * always did. The MCP surfaces keep the full schema: their clients validate
 * with it, and a changed `tools/list` is a change for every connected client.
 */
export function modelToolParameters(schema: unknown): unknown {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  return compactSchemaNode(
    Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$schema')),
  );
}

export function findTool(name: string): AnyToolDefinition | null {
  return EXOCORTEX_TOOLS.find((tool) => tool.name === name) ?? null;
}

/** OpenAI/OpenRouter `tools` array shape. */
export function toOpenAiToolList(
  tools: readonly AnyToolDefinition[],
): { type: 'function'; function: { name: string; description: string; parameters: unknown } }[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: modelToolParameters(tool.jsonSchema),
    },
  }));
}
