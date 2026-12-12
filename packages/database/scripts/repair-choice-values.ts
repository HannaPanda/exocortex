/**
 * Finds SELECT and MULTI_SELECT values that name no option of their column,
 * and repairs the ones that can be repaired without guessing (issue #383).
 *
 *   pnpm db:repair-choice-values                       dry run: counts only
 *   pnpm db:repair-choice-values --apply               repair what is unambiguous
 *   pnpm db:repair-choice-values --workspace <id>      only this workspace
 *   pnpm db:repair-choice-values --exclude-workspace <id>   leave this one alone (repeatable)
 *   pnpm db:repair-choice-values --list                also name the cells (ids only)
 *
 * Until the write path resolved labels, a label written into a choice cell was
 * stored as text: the browser shows such a cell empty. An entry that reads as
 * exactly one option's label (`planChoiceRepair`, the same rule the API uses
 * for a write) becomes that option's id; an empty SELECT text becomes null.
 * Anything else -- a label several options share, a label no option has, a
 * deleted option's id -- is counted and left exactly as it is. Nothing is ever
 * deleted.
 *
 * Idempotent: a repaired value is valid, so a second run finds nothing to do.
 * Each update names the value it read, so a cell somebody changed in between
 * is skipped rather than overwritten. The report holds counts and, with
 * `--list`, ids; never the text of a cell.
 */
import { loadDotEnv } from '@exocortex/config';

import { planChoiceRepair, type RepairOption } from '../src/choice-value-repair';
import { createPrismaClient, type Prisma, type PrismaClient } from '../src/client';

loadDotEnv();

interface Arguments {
  apply: boolean;
  list: boolean;
  workspaceId: string | null;
  excluded: string[];
}

function parseArguments(argv: readonly string[]): Arguments {
  const result: Arguments = { apply: false, list: false, workspaceId: null, excluded: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--apply') result.apply = true;
    else if (flag === '--list') result.list = true;
    else if (flag === '--workspace') result.workspaceId = argv[++index] ?? null;
    else if (flag === '--exclude-workspace') {
      const id = argv[++index];
      if (id !== undefined) result.excluded.push(id);
    } else if (flag !== '--') throw new Error(`Unknown argument: ${flag}`);
  }
  return result;
}

interface Tally {
  workspace: string;
  values: number;
  repairable: number;
  partly: number;
  unresolvable: number;
  ambiguousEntries: number;
  unknownEntries: number;
  repaired: number;
  skippedExcluded: number;
}

async function run(prisma: PrismaClient, args: Arguments): Promise<Tally[]> {
  const properties = await prisma.databaseProperty.findMany({
    where: {
      type: { in: ['SELECT', 'MULTI_SELECT'] },
      ...(args.workspaceId === null ? {} : { document: { workspaceId: args.workspaceId } }),
    },
    select: {
      id: true,
      type: true,
      document: { select: { workspaceId: true, workspace: { select: { name: true } } } },
      options: { select: { id: true, label: true } },
    },
  });

  const tallies = new Map<string, Tally>();
  for (const property of properties) {
    const workspaceId = property.document.workspaceId;
    const excluded = args.excluded.includes(workspaceId);
    const options: RepairOption[] = property.options;
    const values = await prisma.documentPropertyValue.findMany({
      where: { propertyId: property.id },
      select: { id: true, documentId: true, textValue: true, jsonValue: true },
    });
    for (const value of values) {
      const plan = planChoiceRepair(
        {
          type: property.type as 'SELECT' | 'MULTI_SELECT',
          textValue: value.textValue,
          jsonValue: value.jsonValue,
        },
        options,
      );
      if (plan.status === 'valid') continue;

      const tally = tallies.get(workspaceId) ?? {
        workspace: `${property.document.workspace.name} (${workspaceId})${excluded ? ' [excluded]' : ''}`,
        values: 0,
        repairable: 0,
        partly: 0,
        unresolvable: 0,
        ambiguousEntries: 0,
        unknownEntries: 0,
        repaired: 0,
        skippedExcluded: 0,
      };
      tallies.set(workspaceId, tally);
      tally.values += 1;
      tally[plan.status] += 1;
      tally.ambiguousEntries += plan.ambiguous;
      tally.unknownEntries += plan.unknown;
      if (args.list) {
        console.log(
          `  ${plan.status}: row ${value.documentId}, column ${property.id} (${plan.resolved} resolvable, ${plan.ambiguous} ambiguous, ${plan.unknown} unknown)`,
        );
      }

      if (!args.apply || plan.next === null) continue;
      if (excluded) {
        tally.skippedExcluded += 1;
        continue;
      }
      // Conditional on the value read: a cell changed since is left alone.
      const updated =
        'textValue' in plan.next
          ? await prisma.documentPropertyValue.updateMany({
              where: { id: value.id, textValue: value.textValue },
              data: { textValue: plan.next.textValue },
            })
          : await prisma.documentPropertyValue.updateMany({
              where: {
                id: value.id,
                // A plan with a list to store only comes from a stored list.
                jsonValue: { equals: value.jsonValue as Prisma.InputJsonValue },
              },
              data: { jsonValue: plan.next.jsonValue },
            });
      tally.repaired += updated.count;
    }
  }
  return [...tallies.values()];
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  try {
    const tallies = await run(prisma, args);
    console.log(args.apply ? 'Repair run.' : 'Dry run: nothing is changed.');
    if (tallies.length === 0) {
      console.log('Every choice value names an option of its column.');
      return;
    }
    for (const tally of tallies) {
      console.log(
        [
          `${tally.workspace}:`,
          `  invalid values:            ${tally.values}`,
          `  repairable:                ${tally.repairable}`,
          `  partly repairable:         ${tally.partly}`,
          `  not repairable:            ${tally.unresolvable}`,
          `  entries ambiguous:         ${tally.ambiguousEntries}`,
          `  entries unknown:           ${tally.unknownEntries}`,
          ...(args.apply
            ? [
                `  repaired:                  ${tally.repaired}`,
                `  left alone (excluded):     ${tally.skippedExcluded}`,
              ]
            : []),
        ].join('\n'),
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
