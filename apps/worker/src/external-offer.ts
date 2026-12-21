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
 *
 * Since issue #429 a large set is opened tool by tool. Opened whole, the same
 * server still came back into every turn of a conversation once one run had
 * used it: a Telegram meal entry carried 102 tools and 145,000 characters of
 * schema for two calls. Now the run names the tools it needs (`tools`), and
 * a conversation carries the tools its last runs called, not the server.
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

/**
 * The external tools a run starts with, by function name (issue #429).
 *
 * A small set goes whole, as before. A large one starts with the tools the
 * conversation's last runs called and nothing else: a meal entry by Telegram
 * after earlier meal entries needs the four tools those used, not the 64 of
 * the server, which carried 84,000 characters into every turn of every run
 * of the conversation once one had opened them. The rest stays named in the
 * prompt and is opened by name with `exo_toolbox`.
 */
export function externalOpenedUpFront(input: {
  bindings: readonly ExternalToolBinding[];
  carried: readonly string[];
}): Set<string> {
  const names = input.bindings.map((binding) => binding.functionName);
  if (externalSchemaChars(input.bindings) <= EXTERNAL_UPFRONT_CHARS) return new Set(names);
  const carried = new Set(input.carried);
  return new Set(names.filter((name) => carried.has(name)));
}

/**
 * The bindings `requested` names, by function name or by the server's own
 * tool name, and the names that matched none. Compared without case, because
 * a model retypes what the note listed. A tool name two servers share opens
 * both: the note lists tools by name per server, and picking one of them
 * would leave the other unreachable by that name.
 */
export function resolveExternalNames(
  bindings: readonly ExternalToolBinding[],
  requested: readonly string[],
): { found: ExternalToolBinding[]; unknown: string[] } {
  const found = new Map<string, ExternalToolBinding>();
  const unknown: string[] = [];
  for (const name of requested) {
    const wanted = name.trim().toLowerCase();
    const exact = bindings.filter((candidate) => candidate.functionName.toLowerCase() === wanted);
    const matches =
      exact.length > 0
        ? exact
        : bindings.filter((candidate) => candidate.toolName.toLowerCase() === wanted);
    if (matches.length === 0) unknown.push(name);
    for (const binding of matches) found.set(binding.functionName, binding);
  }
  return { found: [...found.values()], unknown };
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
    // The name opens it, the title says what it is (issue #429).
    server.tools.push(
      binding.title === null ? binding.toolName : `${binding.toolName} (${binding.title})`,
    );
    servers.set(binding.serverId, server);
  }
  return [...servers.values()];
}

/**
 * The prompt note naming the external tools the run can open: the server and
 * each tool's name and title, which is what a person would ask about, at a
 * few thousand characters instead of the definitions' eighty thousand. The
 * run opens the ones its task needs by name (issue #429).
 */
export function externalOfferNote(servers: readonly ClosedExternalServer[]): string | null {
  if (servers.length === 0) return null;
  return [
    '## Externe Werkzeuge',
    '',
    'Eine Besitzerin dieses Arbeitsbereichs hat Werkzeuge externer MCP-Server freigegeben. ' +
      'Diese liegen dir noch nicht vor; exo_toolbox (domain: external, tools: [Namen]) stellt ' +
      'die genannten ab dem nächsten Schritt zur Verfügung. Tu das, sobald die Aufgabe eines ' +
      'davon braucht, nenne alle, die du dafür absehbar brauchst, in einem Aufruf, und behaupte ' +
      'nie, du hättest keinen Zugriff darauf:',
    ...servers.map((server) => `- ${server.name}: ${server.tools.join(', ')}`),
  ].join('\n');
}

/** What `exo_toolbox` answers when it opened external tools. */
function externalToolboxAnswer(
  opened: readonly ExternalToolBinding[],
  unknown: readonly string[],
): string {
  const lines = opened.map(
    (binding) => `- ${binding.functionName}: ${binding.title ?? binding.toolName}`,
  );
  const missing =
    unknown.length === 0
      ? ''
      : `\n\nDiese Namen gibt es unter den freigegebenen Werkzeugen nicht: ${unknown.join(', ')}.`;
  return (
    `Externe Werkzeuge freigeschaltet (${String(opened.length)}). Ab dem nächsten Schritt ` +
    `kannst du sie aufrufen:\n\n${lines.join('\n')}${missing}\n\n` +
    'Beschreibung und Eingabeschema jedes Werkzeugs stehen ab dem nächsten Schritt in deinen ' +
    'Werkzeugdefinitionen; lies sie dort, bevor du sagst, was ein Werkzeug kann. Brauchst du ' +
    'später ein weiteres, schalte es genauso frei.'
  );
}

/** What `exo_toolbox` answers when it was asked to open nothing it knows. */
function externalNamesNeeded(
  closed: readonly ExternalToolBinding[],
  unknown: readonly string[],
): string {
  const servers = closedExternalServers(closed);
  return [
    unknown.length === 0
      ? 'Es sind zu viele externe Werkzeuge, um sie alle freizuschalten. Nenne in tools die, ' +
        'die die Aufgabe braucht, und ruf exo_toolbox damit noch einmal auf:'
      : `Diese Namen gibt es unter den freigegebenen Werkzeugen nicht: ${unknown.join(', ')}. ` +
        'Nenne in tools Namen aus dieser Liste:',
    ...servers.map((server) => `- ${server.name}: ${server.tools.join(', ')}`),
  ].join('\n');
}

/** What `exo_toolbox` answers when there was nothing external to open. */
const NO_EXTERNAL_TOOLS =
  'Dieser Lauf hat keine weiteren externen Werkzeuge: entweder sind sie schon freigeschaltet ' +
  'und stehen in deinen Werkzeugdefinitionen, oder dieser Arbeitsbereich oder das ' +
  'Agentenprofil des Laufs gibt keine frei.';

/** What `exo_toolbox` answers when every tool it named was open already. */
const ALREADY_OPEN =
  'Die genannten externen Werkzeuge sind schon freigeschaltet und stehen in deinen ' +
  'Werkzeugdefinitionen.';

/** The names an `exo_toolbox` call asked for in `tools`, or null when it named none. */
export function requestedExternalNames(argumentsJson: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson) as unknown;
  } catch {
    return null;
  }
  const tools = (parsed as { tools?: unknown } | null)?.tools;
  if (!Array.isArray(tools)) return null;
  const names = tools.filter((name): name is string => typeof name === 'string' && name !== '');
  return names.length === 0 ? null : names;
}

/** The part of the offer `openExternalTools` works with. */
export interface ExternalOpening {
  external: () => readonly ExternalToolBinding[];
  closedExternal: () => readonly ExternalToolBinding[];
  /** Puts these into the next request; returns the ones that were not open before. */
  openExternal: (bindings: readonly ExternalToolBinding[]) => ExternalToolBinding[];
}

/**
 * `exo_toolbox` with `domain: "external"`, answered by the loop: the
 * catalogue's toolbox cannot know a workspace's servers. Opening is never an
 * error, and nothing to open is said plainly rather than refused.
 *
 * Since issue #429 it opens what `tools` names. Without names it opens the
 * rest only while the rest is small (`EXTERNAL_UPFRONT_CHARS`); a large set
 * is listed back instead, so the next call names what the task needs rather
 * than carrying all of it into every turn.
 */
export function openExternalTools(
  offer: ExternalOpening,
  argumentsJson: string,
  logger: Logger,
  correlationId: string,
): { text: string; isError: false; refused: false; openedDomain?: ToolDomain } {
  const closed = offer.closedExternal();
  if (closed.length === 0) return { text: NO_EXTERNAL_TOOLS, isError: false, refused: false };
  const requested = requestedExternalNames(argumentsJson);
  let wanted: ExternalToolBinding[];
  let unknown: string[] = [];
  if (requested === null) {
    if (externalSchemaChars(closed) > EXTERNAL_UPFRONT_CHARS) {
      return { text: externalNamesNeeded(closed, []), isError: false, refused: false };
    }
    wanted = [...closed];
  } else {
    ({ found: wanted, unknown } = resolveExternalNames(
      [...offer.external(), ...closed],
      requested,
    ));
  }
  const opened = offer.openExternal(wanted);
  if (opened.length === 0) {
    if (wanted.length > 0) return { text: ALREADY_OPEN, isError: false, refused: false };
    return { text: externalNamesNeeded(closed, unknown), isError: false, refused: false };
  }
  logger.info('Run opened external tools', {
    correlationId,
    opened: opened.length,
    offered: offer.external().length,
  });
  return {
    text: externalToolboxAnswer(opened, unknown),
    isError: false,
    refused: false,
    openedDomain: EXTERNAL_DOMAIN,
  };
}
