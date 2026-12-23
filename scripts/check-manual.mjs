#!/usr/bin/env node
/**
 * Gate: the user handbook (`docs/manual/`) covers every feature, says what the
 * application says, and no link in the documentation leads nowhere.
 *
 *   node scripts/check-manual.mjs           compares
 *   node scripts/check-manual.mjs --write   fills the chapters in again
 *
 * Issue #440. The words of a feature are written once, in the message
 * catalogue, and `/hilfe` shows them. The handbook quotes the English half
 * instead of describing the same thing a second time. A chapter is a Markdown
 * file somebody writes: its introduction, its steps, its order. Where features
 * belong it carries a marker with their ids, and the text between the two
 * markers is this script's:
 *
 *   <!-- features: suche grosse-suche -->
 *   …
 *   <!-- /features -->
 *
 * So the marker is the table of what stands where, and a feature in no chapter
 * is red the day it is registered.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { repoRoot } from './lib/api-surface.mjs';
import { collectRegistry } from './lib/feature-registry.mjs';
import { fail, info, ok, step } from './lib/gate-log.mjs';
import { readNamespace } from './lib/i18n-catalog.mjs';

const MANUAL = join(repoRoot, 'docs/manual');
const LOCALE = 'en';
const MARKER = /<!-- features: ([a-z0-9 -]+) -->\n[\s\S]*?<!-- \/features -->/g;
const write = process.argv.includes('--write');

const code = (values) => values.map((value) => `\`${value}\``).join(', ');

const escaped = (text) => text.replace(/([\\`*_[\]<>|])/g, '\\$1').replace(/^([#+-])/, '\\$1');

/**
 * A catalogue text as Markdown text. The catalogue is ICU message text without
 * markup: a quoted `'<id>'` loses its quotes, a tool's name becomes code, and
 * whatever else Markdown would read as markup is escaped.
 */
const plain = (text) =>
  text
    .replace(/'([<{][^']*)'/g, '$1')
    .split(/(\bexo_[a-z_]*[a-z]\b)/)
    .map((part, index) => (index % 2 === 1 ? `\`${part}\`` : escaped(part)))
    .join('');

/** The registry's shortcuts are partly German sentences; the plain keys are for everybody. */
const keysOf = (entry) =>
  entry.shortcuts
    .filter((keys) => /^(?:Strg|Umschalt|Alt)(?:\+\S+)+$/.test(keys))
    .map((keys) => keys.replaceAll('Strg', 'Ctrl').replaceAll('Umschalt', 'Shift'));

/** One feature: what it is for, how it works, and where to find it. */
function renderFeature(entry, words) {
  const paragraphs = [];
  for (let index = 1; typeof words.details?.[`p${index}`] === 'string'; index += 1) {
    paragraphs.push(plain(words.details[`p${index}`]));
  }
  const facts = [
    words.where === undefined ? null : `- **Where:** ${plain(words.where)}`,
    keysOf(entry).length === 0 ? null : `- **Keys:** ${code(keysOf(entry))}`,
    entry.settings.length === 0 ? null : `- **Settings:** ${code(entry.settings)}`,
    entry.tools.length === 0 ? null : `- **For agents:** ${code(entry.tools)}`,
  ].filter((line) => line !== null);
  return [
    `<a id="${entry.id}"></a>`,
    `### ${plain(words.title)}`,
    `**${plain(words.summary)}**`,
    ...paragraphs,
    ...(facts.length === 0 ? [] : [facts.join('\n')]),
  ].join('\n\n');
}

/** The addresses a Markdown file links to, without its code. */
function linksOf(source) {
  const text = source.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  return [...text.matchAll(/(?<!\\)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map(
    (match) => match[1],
  );
}

/** The anchors GitHub gives a Markdown file: its headings, and those written out. */
function anchorsOf(source) {
  const anchors = new Set([...source.matchAll(/<a id="([^"]+)"/g)].map((match) => match[1]));
  const seen = new Map();
  for (const [, heading] of source.replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} (.+)$/gm)) {
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '')
      .replaceAll(' ', '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return anchors;
}

function markdownBelow(directory) {
  return readdirSync(join(repoRoot, directory), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md'))
    .map((file) => join(directory, file));
}

/** Relative links that name no file, or no place in it. */
function deadLinks(files) {
  const read = new Map();
  const anchors = (file) => {
    if (!read.has(file)) read.set(file, anchorsOf(readFileSync(file, 'utf8')));
    return read.get(file);
  };
  const dead = [];
  for (const file of files) {
    const path = join(repoRoot, file);
    for (const link of linksOf(readFileSync(path, 'utf8'))) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith('/')) continue;
      const [target, fragment] = link.split('#');
      const place = target === '' ? path : join(dirname(path), decodeURIComponent(target));
      if (!existsSync(place)) dead.push(`${file}: ${link} names no file`);
      else if (fragment !== undefined && place.endsWith('.md') && !anchors(place).has(fragment)) {
        dead.push(`${file}: ${link} names no place in ${relative(repoRoot, place)}`);
      }
    }
  }
  return dead;
}

step('User handbook (every feature has its place, every link leads somewhere)');

const registry = new Map(collectRegistry().map((entry) => [entry.id, entry]));
const words = readNamespace(LOCALE, 'features') ?? {};
if (registry.size === 0) fail('No features found in packages/features', []);

const chapters = readdirSync(MANUAL).filter((file) => file.endsWith('.md'));
const index = readFileSync(join(MANUAL, 'README.md'), 'utf8');
const placed = new Map();
const findings = [];
const outdated = [];

for (const chapter of chapters) {
  const path = join(MANUAL, chapter);
  const source = readFileSync(path, 'utf8');
  if (chapter !== 'README.md' && !index.includes(`](${chapter})`)) {
    findings.push(`docs/manual/README.md does not link ${chapter}`);
  }
  const filled = source.replace(MARKER, (_, list) => {
    const texts = [];
    for (const id of list.trim().split(/\s+/)) {
      const entry = registry.get(id);
      if (entry === undefined || words[id] === undefined) {
        findings.push(`docs/manual/${chapter}: there is no feature "${id}"`);
        continue;
      }
      if (placed.has(id)) findings.push(`"${id}" stands in ${placed.get(id)} and in ${chapter}`);
      placed.set(id, chapter);
      texts.push(renderFeature(entry, words[id]));
    }
    return `<!-- features: ${list} -->\n\n${texts.join('\n\n')}\n\n<!-- /features -->`;
  });
  if (filled === source) continue;
  if (write) writeFileSync(path, filled);
  else outdated.push(`docs/manual/${chapter}`);
}

for (const id of registry.keys()) {
  if (!placed.has(id)) findings.push(`"${id}" stands in no chapter`);
}
const dead = deadLinks(['README.md', 'AGENTS.md', 'CLAUDE.md', ...markdownBelow('docs')]);

if (findings.length > 0) {
  fail(
    `The handbook and the feature registry disagree (${findings.length})`,
    findings,
    'Put the id into a `<!-- features: … -->` marker of the chapter where a reader looks for it, then run `node scripts/check-manual.mjs --write`. Recipe: docs/features.md.',
  );
}
if (outdated.length > 0) {
  fail(
    'The handbook does not say what the application says',
    outdated,
    'Run `node scripts/check-manual.mjs --write` and commit the result. The words themselves are changed in packages/i18n, never here.',
  );
}
if (dead.length > 0) {
  fail(`Links in the documentation lead nowhere (${dead.length})`, dead, 'Correct the address.');
}

info(`${placed.size} features in ${chapters.length} files.`);
ok(write ? 'The handbook is written.' : 'The handbook is complete and current.');
