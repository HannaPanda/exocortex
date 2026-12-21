import { describe, expect, it } from 'vitest';

import {
  assertionsProblem,
  createEvalCaseRequestSchema,
  evalAssertionSchema,
  evalFixtureSchema,
  evalPatternProblem,
  evalReplayWriteMode,
  evalSuiteFileSchema,
  evalVariantLabel,
  evalVariantSchema,
  fixtureProblem,
  startEvalRunRequestSchema,
} from './evals';
import { firstPatternProblem } from './linear-pattern';

const fixture = evalFixtureSchema.parse({
  pages: [
    { key: 'root', title: 'Projekt', markdown: '# Projekt' },
    { key: 'notes', title: 'Notizen', markdown: 'Text', parentKey: 'root' },
  ],
  startKey: 'notes',
});

describe('eval replay modes', () => {
  it('hold each mode to the matching write mode', () => {
    expect(evalReplayWriteMode('read_only')).toBe('read_only');
    expect(evalReplayWriteMode('propose')).toBe('propose');
    expect(evalReplayWriteMode('fixture')).toBe('direct');
  });
});

describe('fixtureProblem', () => {
  it('accepts pages listed parent first', () => {
    expect(fixtureProblem(fixture)).toBeNull();
  });

  it('refuses a parent listed after its child, a duplicate key and an unknown start', () => {
    const child = { key: 'a', title: 'A', markdown: '', parentKey: 'b' };
    const parent = { key: 'b', title: 'B', markdown: '', parentKey: null };
    expect(fixtureProblem({ pages: [child, parent], startKey: null, history: [] })).toMatch(
      /parent/,
    );
    expect(fixtureProblem({ pages: [parent, parent], startKey: null, history: [] })).toMatch(
      /duplicate/,
    );
    expect(fixtureProblem({ pages: [parent], startKey: 'x', history: [] })).toMatch(/start page/);
  });
});

describe('assertionsProblem', () => {
  const parse = (value: unknown) => evalAssertionSchema.parse(value);

  it('refuses a fixture check outside the fixture mode', () => {
    expect(
      assertionsProblem({
        replayMode: 'read_only',
        fixture: null,
        assertions: [parse({ id: 'p', kind: 'page_contains', page: 'notes', text: 'x' })],
      }),
    ).toMatch(/fixture mode/);
  });

  it('refuses a page the fixture does not bring and a duplicate id', () => {
    expect(
      assertionsProblem({
        replayMode: 'fixture',
        fixture,
        assertions: [parse({ id: 'p', kind: 'page_contains', page: 'other', text: 'x' })],
      }),
    ).toMatch(/does not have/);
    expect(
      assertionsProblem({
        replayMode: 'read_only',
        fixture: null,
        assertions: [
          parse({ id: 'a', kind: 'no_changes' }),
          parse({ id: 'a', kind: 'max_tool_calls', max: 3 }),
        ],
      }),
    ).toMatch(/duplicate/);
  });

  it('names the first answer pattern that would be refused', () => {
    expect(
      evalPatternProblem([
        parse({ id: 'ok', kind: 'answer_matches', pattern: '\\d+' }),
        parse({ id: 'r', kind: 'answer_matches', pattern: '(' }),
        parse({ id: 's', kind: 'answer_matches', pattern: 'a(?=b)' }),
      ]),
    ).toEqual({ id: 'r', problem: 'unsupported' });
    expect(evalPatternProblem([parse({ id: 'ok', kind: 'answer_matches', pattern: 'x' })])).toBe(
      null,
    );
  });

  it('refuses max below min', () => {
    expect(
      assertionsProblem({
        replayMode: 'read_only',
        fixture: null,
        assertions: [parse({ id: 't', kind: 'tool_called', tool: 'exo_search', min: 3, max: 1 })],
      }),
    ).toMatch(/max below min/);
  });
});

describe('createEvalCaseRequestSchema', () => {
  it('needs pages in the fixture mode and refuses them elsewhere', () => {
    const base = { name: 'Fall', prompt: 'Tu etwas' };
    expect(createEvalCaseRequestSchema.safeParse({ ...base, replayMode: 'fixture' }).success).toBe(
      false,
    );
    expect(
      createEvalCaseRequestSchema.safeParse({ ...base, replayMode: 'read_only', fixture }).success,
    ).toBe(false);
    expect(
      createEvalCaseRequestSchema.safeParse({ ...base, replayMode: 'fixture', fixture }).success,
    ).toBe(true);
  });
});

describe('startEvalRunRequestSchema', () => {
  it('takes cases or a suite, never both', () => {
    const variants = [{ modelSlug: 'deepseek/deepseek-v4.1-flash' }];
    expect(startEvalRunRequestSchema.safeParse({ variants }).success).toBe(false);
    expect(
      startEvalRunRequestSchema.safeParse({
        variants,
        suite: 'regression',
        caseIds: ['x'.repeat(10)],
      }).success,
    ).toBe(false);
    expect(startEvalRunRequestSchema.safeParse({ variants, suite: 'regression' }).success).toBe(
      true,
    );
  });
});

describe('evalVariantLabel', () => {
  it('names the model, the reasoning level and the providers it is held to', () => {
    expect(evalVariantLabel(evalVariantSchema.parse({ modelSlug: 'a/b' }))).toBe('a/b');
    expect(
      evalVariantLabel(
        evalVariantSchema.parse({
          modelSlug: 'a/b',
          reasoningLevel: 'high',
          providerRouting: { only: ['deepinfra'] },
        }),
      ),
    ).toBe('a/b · high @ deepinfra');
    expect(evalVariantLabel(evalVariantSchema.parse({ modelSlug: 'a/b', label: 'Cline' }))).toBe(
      'Cline',
    );
  });
});

describe('the regression set in the repository', () => {
  it('is a suite file whose every case could be written', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    // Vitest runs from the package directory; the set lives at the repository root.
    const path = resolve(process.cwd(), '../../evals/regression.json');
    const file = evalSuiteFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    expect(file.cases.length).toBeGreaterThan(0);
    for (const entry of file.cases) {
      const parsed = createEvalCaseRequestSchema.safeParse(entry);
      expect(parsed.success, `${entry.name}: ${parsed.error?.issues[0]?.message ?? ''}`).toBe(true);
      expect(entry.replayMode).toBe('fixture');
    }
  });

  it('holds every answer pattern in every file under evals/ to the linear bounds', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join, relative, resolve } = await import('node:path');
    // A pattern the API would refuse with `eval_pattern_unsupported` (#428)
    // goes red here, in the build, instead of when somebody imports the set.
    const root = resolve(process.cwd(), '../../evals');
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.json'))
      .map((name) => join(root, name));
    const patterns: { id: string; pattern: string; flags: string }[] = [];
    const collect = (value: unknown, where: string): void => {
      if (Array.isArray(value)) {
        value.forEach((item, index) => collect(item, `${where}[${index}]`));
        return;
      }
      if (typeof value !== 'object' || value === null) return;
      const record = value as Record<string, unknown>;
      if (record.kind === 'answer_matches' && typeof record.pattern === 'string') {
        const id = typeof record.id === 'string' ? record.id : '?';
        patterns.push({
          id: `${where} ${id}`,
          pattern: record.pattern,
          flags: typeof record.flags === 'string' ? record.flags : '',
        });
      }
      for (const [key, child] of Object.entries(record)) collect(child, `${where}.${key}`);
    };
    for (const file of files) {
      collect(JSON.parse(readFileSync(file, 'utf8')) as unknown, relative(root, file));
    }
    expect(patterns.length).toBeGreaterThan(0);
    expect(firstPatternProblem(patterns)).toBeNull();
  });
});
