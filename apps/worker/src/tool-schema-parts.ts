import { type AiToolDefinition } from '@exocortex/ai';
import { type AnyToolDefinition, type ToolDomain, toolSchemaChars } from '@exocortex/mcp-tools';

import { EXTERNAL_DOMAIN } from './external-tool-call';

/** One part of a turn's tool list: the tools of one domain and what they weigh. */
export interface ToolSchemaPart {
  domain: ToolDomain;
  tools: number;
  chars: number;
}

/** The offer's characters per domain, so a run can say which part of it was expensive (issue #393). */
export function schemaByDomain(
  tools: readonly AnyToolDefinition[],
  external: readonly AiToolDefinition[],
): ToolSchemaPart[] {
  const groups = new Map<ToolDomain, AnyToolDefinition[]>();
  for (const tool of tools) groups.set(tool.domain, [...(groups.get(tool.domain) ?? []), tool]);
  const parts = [...groups].map(([domain, group]) => ({
    domain,
    tools: group.length,
    chars: toolSchemaChars(group),
  }));
  if (external.length > 0) {
    parts.push({
      domain: EXTERNAL_DOMAIN,
      tools: external.length,
      chars: JSON.stringify(external).length,
    });
  }
  return parts.sort((a, b) => b.chars - a.chars);
}
