import { type AiMutationPolicy, type AiWriteMode, type ToolDomain } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';
import {
  EXTERNAL_DOMAIN,
  externalDomainAllowed,
  externalToolDefinition,
  offerExternalTool,
} from './external-tool-call';

/**
 * When a run hears about its workspace's external tools (issue #393,
 * ADR-124 on ADR-086).
 *
 * ADR-086 offered every approved external tool to every run. That was cheap
 * while a server had a handful of tools; the first one that came into real
 * use has 64 with 84,848 characters of schema, which was 63 % of the first
 * request of the runs that named issue #393, sent again with every turn,
 * and used in 4 of the 47 runs it was offered to. So a large set is opened
 * the way a catalogue domain is: the run is told in its prompt which servers
 * and tools exist, and `exo_toolbox` with `domain: "external"` puts their
 * definitions into the next turn. Nothing about who may call what changes:
 * the approval, the access class and the profile still decide every call.
 */

/**
 * Up to this many characters of schema the external tools are simply offered,
 * as before: a small server costs less than the turn it would take to open.
 */
export const EXTERNAL_UPFRONT_CHARS = 8_000;

/**
 * The approved external tools this run may use at all (issue #196): none when
 * the profile leaves out the domain, and only what the write mode and the
 * mutation policy allow. Whether they are in the request yet is the offer's.
 */
export function usableExternalTools(input: {
  externalTools: ExternalToolSource | null;
  allowedDomains: readonly ToolDomain[] | null;
  includeMutating: boolean;
  mutationPolicy: AiMutationPolicy;
  writeMode: AiWriteMode;
}): ExternalToolBinding[] {
  if (input.externalTools === null || !externalDomainAllowed(input.allowedDomains)) return [];
  return input.externalTools.tools.filter((binding) =>
    offerExternalTool(binding, {
      includeMutating: input.includeMutating,
      policy: input.mutationPolicy,
      writeMode: input.writeMode,
    }),
  );
}

/** Characters the serialized definitions of these tools weigh in a request. */
export function externalSchemaChars(bindings: readonly ExternalToolBinding[]): number {
  return bindings.length === 0 ? 0 : JSON.stringify(bindings.map(externalToolDefinition)).length;
}

/** Words in a server name that say nothing about which server it is. */
const GENERIC_NAME_WORDS = new Set(['server', 'mcp', 'app', 'tool', 'tools', 'api', 'dienst']);

function fold(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

/**
 * Whether the task's words name one of the servers, by its key or by a word
 * of its name ("Health-App" by "health"). A person who names the server wants
 * its tools, and should not pay a turn for them.
 */
export function taskNamesServer(
  taskText: string,
  bindings: readonly ExternalToolBinding[],
): boolean {
  const words = new Set(fold(taskText).split(/[^\p{L}\p{N}]+/u));
  return bindings.some((binding) =>
    [binding.serverKey, ...fold(binding.serverName).split(/[^\p{L}\p{N}]+/u)].some(
      (word) => word.length >= 4 && !GENERIC_NAME_WORDS.has(word) && words.has(fold(word)),
    ),
  );
}

/**
 * Whether the run starts with its external tools in the request: when they
 * are small, when the task names their server, or when an earlier run of the
 * conversation used or opened them (carried as the `external` domain).
 */
export function externalOfferedUpFront(input: {
  bindings: readonly ExternalToolBinding[];
  taskText: string;
  carriedDomains: readonly ToolDomain[];
}): boolean {
  if (input.bindings.length === 0) return false;
  return (
    input.carriedDomains.includes('external') ||
    externalSchemaChars(input.bindings) <= EXTERNAL_UPFRONT_CHARS ||
    taskNamesServer(input.taskText, input.bindings)
  );
}

/** One server's tools that are not in the request yet, for the prompt note. */
export interface ClosedExternalServer {
  name: string;
  tools: string[];
}

export function closedExternalServers(
  bindings: readonly ExternalToolBinding[],
): ClosedExternalServer[] {
  const servers = new Map<string, ClosedExternalServer>();
  for (const binding of bindings) {
    const server = servers.get(binding.serverId) ?? { name: binding.serverName, tools: [] };
    server.tools.push(binding.title ?? binding.toolName);
    servers.set(binding.serverId, server);
  }
  return [...servers.values()];
}

/**
 * The prompt note naming the external tools the run can open: the server and
 * each tool's title, which is what a person would ask about, at a few
 * thousand characters instead of the definitions' eighty thousand.
 */
export function externalOfferNote(servers: readonly ClosedExternalServer[]): string | null {
  if (servers.length === 0) return null;
  return [
    '## Externe Werkzeuge',
    '',
    'Eine Besitzerin dieses Arbeitsbereichs hat Werkzeuge externer MCP-Server freigegeben. ' +
      'Sie liegen dir noch nicht vor; exo_toolbox (domain: external) stellt sie dir ab dem ' +
      'nächsten Schritt zur Verfügung. Tu das, sobald die Aufgabe eines davon braucht, und ' +
      'behaupte nie, du hättest keinen Zugriff darauf:',
    ...servers.map((server) => `- ${server.name}: ${server.tools.join(', ')}`),
  ].join('\n');
}

/** What `exo_toolbox` answers when it opened the external tools. */
function externalToolboxAnswer(bindings: readonly ExternalToolBinding[]): string {
  const lines = bindings.map(
    (binding) => `- ${binding.functionName}: ${binding.title ?? binding.toolName}`,
  );
  return (
    `Die externen Werkzeuge sind freigeschaltet (${String(bindings.length)}). Ab dem nächsten ` +
    `Schritt kannst du sie aufrufen:\n\n${lines.join('\n')}\n\n` +
    'Beschreibung und Eingabeschema jedes Werkzeugs stehen ab dem nächsten Schritt in deinen ' +
    'Werkzeugdefinitionen; lies sie dort, bevor du sagst, was ein Werkzeug kann.'
  );
}

/** What `exo_toolbox` answers when there was nothing external to open. */
const NO_EXTERNAL_TOOLS =
  'Dieser Lauf hat keine weiteren externen Werkzeuge: entweder sind sie schon freigeschaltet ' +
  'und stehen in deinen Werkzeugdefinitionen, oder dieser Arbeitsbereich oder das ' +
  'Agentenprofil des Laufs gibt keine frei.';

/**
 * `exo_toolbox` with `domain: "external"`, answered by the loop: the
 * catalogue's toolbox cannot know a workspace's servers. Opening is never an
 * error, and nothing to open is said plainly rather than refused.
 */
export function openExternalTools(
  offer: { openExternal: () => boolean; external: () => readonly ExternalToolBinding[] },
  logger: Logger,
  correlationId: string,
): { text: string; isError: false; refused: false; openedDomain?: ToolDomain } {
  if (!offer.openExternal()) return { text: NO_EXTERNAL_TOOLS, isError: false, refused: false };
  const bindings = offer.external();
  logger.info('Run opened its external tools', { correlationId, offered: bindings.length });
  return {
    text: externalToolboxAnswer(bindings),
    isError: false,
    refused: false,
    openedDomain: EXTERNAL_DOMAIN,
  };
}
