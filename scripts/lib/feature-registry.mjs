/**
 * The feature registry read as text, for the gates that count it and the script
 * that builds the handbook out of it.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readBlock, readStringLiteral, repoRoot } from './api-surface.mjs';

const REGISTRY_DIR = join(repoRoot, 'packages/features/src/features');

/**
 * Every `defineFeature({ … })` in the registry, read as text.
 *
 * Text and not an import, for the reason every gate here is: this has to run
 * with plain `node` before anything is built. The scan going quiet is what
 * `scripts/gates.test.ts` watches for, and the count below collapsing to zero
 * is what fails the run if it ever does.
 */
export function collectRegistry() {
  const entries = [];
  for (const file of readdirSync(REGISTRY_DIR).filter((name) => name.endsWith('.ts'))) {
    const rel = `packages/features/src/features/${file}`;
    const source = readFileSync(join(REGISTRY_DIR, file), 'utf8');
    const opener = /\bdefineFeature\s*\(\s*\{/g;
    let match;
    while ((match = opener.exec(source)) !== null) {
      const block = readBlock(source, opener.lastIndex - 1).text;
      const id = block.match(/\bid:\s*'([^']+)'/)?.[1];
      if (id === undefined) continue;
      entries.push({
        id,
        where: `${rel}:${source.slice(0, match.index).split('\n').length}`,
        hasUi: /\bui:\s*\{/.test(block),
        path: block.match(/\bpath:\s*'([^']+)'/)?.[1] ?? null,
        shortcuts: stringArray(block, 'shortcuts'),
        settings: stringArray(block, 'settings'),
        tools: stringArray(block, 'tools'),
        screens: stringArray(block, 'screens'),
        automationTriggers: stringArray(block, 'automationTriggers'),
        automationActions: stringArray(block, 'automationActions'),
      });
    }
  }
  return entries;
}

/**
 * The string literals of `key: [ … ]` inside a block, or none.
 *
 * `readStringLiteral` rather than a character class, so an apostrophe inside a
 * German summary a few lines above cannot end an entry early.
 */
function stringArray(block, key) {
  const start = block.search(new RegExp(`\\b${key}:\\s*\\[`));
  if (start === -1) return [];
  const open = block.indexOf('[', start);
  let depth = 1;
  let cursor = open + 1;
  const found = [];
  while (cursor < block.length && depth > 0) {
    const char = block[cursor];
    if (char === '[') depth += 1;
    else if (char === ']') depth -= 1;
    else if (char === "'" || char === '"' || char === '`') {
      const literal = readStringLiteral(block, cursor);
      if (literal !== null) {
        found.push(literal.text);
        cursor = literal.end;
        continue;
      }
    }
    cursor += 1;
  }
  return found;
}
