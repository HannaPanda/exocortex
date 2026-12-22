import { randomBytes } from 'node:crypto';

import { type ToolDomain } from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';
import { toolOfferNote } from '@exocortex/mcp-tools';

import { type ExternalToolBinding, type ExternalToolSource } from './external-mcp-tools';
import { externalOfferNote } from './external-offer';
import { createToolRunner, type CreateToolRunnerInput, type ToolRunner } from './tool-runner';

/**
 * What the built-in AI is sent about its tools in the runs that make up its
 * day, measured from the code (issue #429).
 *
 * The tool definitions travel with every turn, so they are the part of the
 * input a short run pays for most: the Telegram meal entry that opened the
 * issue made two calls and carried 102 tools and 145,173 characters of
 * schema into each of its turns. This module builds the typical runs with
 * the real offer (`createToolRunner`, the same as a run) and weighs what each
 * turn's request and prompt note carry, so a change to a description, a
 * domain or the external offer shows up as a number before it ships:
 * `offer-measurement.test.ts` holds the ceilings, and
 * `node scripts/tool-offer-report.mjs --cases` prints the table.
 *
 * The external server is a fixture with the size profile of the first one in
 * real use (64 approved tools of a health app, 84,848 characters of
 * definitions in December 2026): each tool's description, title and schema
 * have the measured length, the text is filler. Which four of them a meal
 * entry calls is part of the profile, their names are not.
 */

/**
 * Per tool: description characters, schema characters (compact JSON with the
 * `$schema` line the server sends), title characters, and whether a meal
 * entry calls it. Largest first, as measured on 2026-12-21.
 */
const HEALTH_PROFILE: readonly (readonly [number, number, number, 0 | 1])[] = [
  [1676, 5407, 20, 1],
  [639, 5014, 17, 0],
  [762, 2890, 29, 1],
  [668, 2553, 27, 0],
  [182, 2524, 27, 0],
  [174, 2392, 28, 0],
  [1065, 1255, 23, 0],
  [2000, 261, 17, 0],
  [943, 1140, 14, 0],
  [907, 939, 23, 0],
  [865, 870, 23, 0],
  [930, 498, 17, 0],
  [715, 550, 17, 0],
  [206, 971, 25, 0],
  [733, 481, 19, 0],
  [922, 300, 17, 0],
  [853, 150, 21, 0],
  [698, 196, 19, 0],
  [397, 464, 36, 0],
  [230, 584, 16, 0],
  [532, 262, 15, 0],
  [449, 305, 19, 0],
  [256, 473, 23, 0],
  [269, 450, 15, 0],
  [352, 370, 27, 0],
  [140, 555, 14, 0],
  [399, 297, 20, 0],
  [399, 288, 27, 0],
  [172, 488, 24, 0],
  [459, 217, 30, 1],
  [159, 485, 22, 0],
  [297, 341, 23, 0],
  [436, 170, 14, 0],
  [520, 85, 28, 0],
  [427, 164, 22, 0],
  [94, 451, 17, 0],
  [368, 188, 22, 0],
  [333, 218, 21, 0],
  [427, 121, 27, 0],
  [283, 235, 19, 0],
  [105, 348, 11, 0],
  [207, 209, 14, 0],
  [245, 172, 16, 0],
  [332, 85, 14, 0],
  [245, 150, 29, 0],
  [150, 227, 13, 0],
  [93, 266, 21, 0],
  [143, 209, 15, 1],
  [255, 85, 21, 0],
  [115, 181, 13, 0],
  [215, 85, 22, 0],
  [104, 181, 25, 0],
  [32, 244, 12, 0],
  [90, 181, 23, 0],
  [59, 205, 22, 0],
  [150, 85, 16, 0],
  [144, 85, 19, 0],
  [94, 121, 28, 0],
  [33, 137, 20, 0],
  [88, 85, 21, 0],
  [69, 85, 22, 0],
  [59, 85, 21, 0],
  [35, 85, 15, 0],
  [23, 85, 25, 0],
];

const FILLER = 'Liefert und speichert Werte der Gesundheits-App für einen Tag oder Zeitraum. ';

function filler(length: number): string {
  return FILLER.repeat(Math.ceil(length / FILLER.length) + 1).slice(0, length);
}

/** A schema of the given compact JSON length, shaped like the server's. */
function schemaOfLength(length: number): Record<string, unknown> {
  const empty = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {},
  };
  const base = JSON.stringify(empty).length;
  if (length <= base) return empty;
  const shell = JSON.stringify({
    ...empty,
    properties: { value: { type: 'string', description: '' } },
  }).length;
  return {
    ...empty,
    properties: { value: { type: 'string', description: filler(Math.max(0, length - shell)) } },
  };
}

function healthBinding(
  index: number,
  profile: (typeof HEALTH_PROFILE)[number],
): ExternalToolBinding {
  const [descriptionChars, schemaChars, titleChars] = profile;
  const number = String(index + 1).padStart(2, '0');
  return {
    functionName: `mcp_health__tool_${number}`,
    toolId: `fixture-tool-${number}`,
    serverId: 'fixture-server',
    serverKey: 'health',
    serverName: 'Health-App',
    toolName: `tool_${number}`,
    title: `Werkzeug ${number} ${filler(titleChars)}`.slice(0, titleChars),
    description: filler(descriptionChars),
    inputSchema: schemaOfLength(schemaChars),
    access: 'write',
    confirmEachCall: false,
    fingerprint: `fixture-${number}`,
  };
}

/** The fixture server's approved tools. */
export const HEALTH_TOOLS: readonly ExternalToolBinding[] = HEALTH_PROFILE.map((profile, index) =>
  healthBinding(index, profile),
);

/** The four a meal entry calls: look up foods and meals, add a food, log the meal. */
export const MEAL_TOOLS: readonly string[] = HEALTH_TOOLS.filter(
  (_, index) => HEALTH_PROFILE[index]![3] === 1,
).map((binding) => binding.functionName);

const HEALTH_SOURCE: ExternalToolSource = {
  tools: HEALTH_TOOLS,
  call: () => Promise.resolve({ kind: 'answered', isError: false, text: '{}', trusted: false }),
};

/** What one turn's request and prompt carry about tools. */
export interface TurnMeasurement {
  /** Tools in the request. */
  tools: number;
  /** Characters of the tool list, as `ai_run.toolSchemaChars` records it. */
  schemaChars: number;
  /** The same by domain, largest first. */
  byDomain: { domain: ToolDomain; tools: number; chars: number }[];
  /** Characters of the `tool_offer` note in the prompt: closed domains and external tools. */
  noteChars: number;
}

export interface CaseMeasurement {
  key: string;
  label: string;
  turns: TurnMeasurement[];
}

function measureTurn(runner: ToolRunner): TurnMeasurement {
  const context = runner.toolContext();
  const note = [
    toolOfferNote({ offered: context.domains, closed: context.closedDomains }),
    externalOfferNote(context.closedExternal),
  ]
    .filter((part) => part !== null)
    .join('\n\n');
  return {
    tools: context.offered,
    schemaChars: context.schemaChars,
    byDomain: context.byDomain,
    noteChars: note.length,
  };
}

function runnerFor(overrides: Partial<CreateToolRunnerInput>): ToolRunner {
  return createToolRunner({
    apiUrl: 'http://127.0.0.1:1',
    serviceTokenSecret: randomBytes(32).toString('hex'),
    serviceTokenTtlSeconds: 60,
    userId: 'measurement-user',
    // A person's own chat with the workspace's defaults: writing tools on,
    // guarded against foreign text, direct writes, web research on.
    includeMutating: true,
    mutationPolicy: 'guarded',
    writeMode: 'direct',
    webFetchesPerRun: 5,
    taskText: '',
    requiredDomains: [],
    allowedDomains: null,
    confinedWorkspaceId: null,
    confinedPageRootId: null,
    externalTools: HEALTH_SOURCE,
    toolCallTimeoutMs: 1_000,
    agentSession: { externalId: 'ai-run-measurement', label: 'eXocortex KI' },
    runId: 'run-measurement',
    chatRun: true,
    logger: createLogger({ name: 'offer-measurement', level: 'silent' }),
    ...overrides,
  });
}

/**
 * The typical runs, in the workspace that has the health app approved.
 *
 * - `chat`: a chat without a page, or with an ordinary page open. The page
 *   adds nothing to the offer: Jev's most common answer is the two domains
 *   every run has.
 * - `database-view`: a page open that is a database view, which brings the
 *   database entries whatever the words say.
 * - `telegram-meal`: the issue's case. A meal sent by Telegram into a
 *   conversation whose last runs logged meals: Jev offers `databases`, and the
 *   conversation carries the health app.
 * - `telegram-first-meal`: the first meal of a new conversation, which has to
 *   open the health app with `exo_toolbox` and pays for it from the second
 *   turn on.
 */
export async function measureToolOfferCases(): Promise<CaseMeasurement[]> {
  const chat = runnerFor({ offeredDomains: ['core', 'pages'] });
  const view = runnerFor({ offeredDomains: ['core', 'pages', 'databases'] });
  const meal = runnerFor({
    offeredDomains: ['core', 'pages', 'databases', 'external'],
    carriedExternalTools: MEAL_TOOLS,
  });
  const first = runnerFor({ offeredDomains: ['core', 'pages', 'databases'] });
  const firstTurn = measureTurn(first);
  await first.run({
    name: 'exo_toolbox',
    argumentsJson: JSON.stringify({ domain: 'external', tools: MEAL_TOOLS }),
    correlationId: 'measurement',
  });
  return [
    {
      key: 'chat',
      label: 'Chat ohne Seite oder mit gewöhnlicher Seite',
      turns: [measureTurn(chat)],
    },
    { key: 'database-view', label: 'Seite offen: Datenbankansicht', turns: [measureTurn(view)] },
    {
      key: 'telegram-meal',
      label: 'Telegram: Mahlzeit eintragen, Gespräch nutzte die Health-App',
      turns: [measureTurn(meal)],
    },
    {
      key: 'telegram-first-meal',
      label: 'Telegram: erste Mahlzeit im neuen Gespräch (Zug 1, Zug 2 nach exo_toolbox)',
      turns: [firstTurn, measureTurn(first)],
    },
  ];
}
