#!/usr/bin/env node
/**
 * Measures an embedding model on the feature catalogue or on this
 * repository's source files (issue #157): does the entry somebody means stand among the first, how far apart
 * do related and unrelated texts lie, and how long does it take.
 *
 *   node scripts/embedding-benchmark.mjs --url http://127.0.0.1:11434 \
 *     --model embeddinggemma-2:270m
 *   OPENROUTER_API_KEY=... node scripts/embedding-benchmark.mjs \
 *     --openrouter --model openai/text-embedding-3-small --prompts plain
 *   ... --gold v1-en | v1-code     the English and the source code questions
 *   ... --load                     how long questions take side by side,
 *                                  and while pages are being computed
 *
 * Synthetic questions and this repository's own texts only, and nothing goes
 * anywhere but to the address given. The shorter lengths are cut from the
 * full vectors, which is what the server does for them. Needs `pnpm build` of
 * `@exocortex/contracts`, whose wording of a question and a page it measures.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { wordEmbeddingInput } from '../packages/contracts/dist/embedding-model.js';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:11434' },
    model: { type: 'string', default: 'embeddinggemma-2:270m' },
    prompts: { type: 'string', default: 'gemma-v1' },
    openrouter: { type: 'boolean', default: false },
    gold: { type: 'string', default: 'v1' },
    load: { type: 'boolean', default: false },
    batch: { type: 'string', default: '1' },
  },
});

const root = new URL('..', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const gold = read(`evals/embeddings/${values.gold}.json`);

/** Source files as pages: the name is not the title, or it would answer the question. */
function sourceFiles({ files, maxChars }) {
  return files.flatMap((workspace) => {
    const directory = new URL(`packages/${workspace}/src/`, root);
    return readdirSync(directory)
      .filter((name) => /^(?!index\.)[^.]+\.ts$/u.test(name))
      .map((name) => {
        const code = readFileSync(new URL(name, directory), 'utf8')
          .replace(/\/\*[\s\S]*?\*\//gu, '')
          .replace(/^\s*\/\/.*$/gmu, '')
          .replace(/^import [\s\S]*?;$/gmu, '')
          .replace(/\n{2,}/gu, '\n');
        return [
          `${workspace}/${name.replace(/\.ts$/u, '')}`,
          { title: '', summary: code.slice(0, maxChars) },
        ];
      });
  });
}

const catalogue =
  typeof gold.corpus === 'string'
    ? Object.entries(read(gold.corpus)).filter(([, entry]) => entry.title)
    : sourceFiles(gold.corpus);
const asPage = ([, entry]) =>
  wordEmbeddingInput(
    {
      kind: 'document',
      title: entry.title,
      text: [entry.summary, ...Object.values(entry.details ?? {})].join('\n\n'),
    },
    values.prompts,
  );

async function embed(input) {
  if (values.openrouter) {
    const response = await fetch('https://openrouter.ai/api/v1/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      },
      body: JSON.stringify({ model: values.model, input, dimensions: 1536 }),
    });
    if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
    const { data, usage } = await response.json();
    return {
      embeddings: data.sort((a, b) => a.index - b.index).map((entry) => entry.embedding),
      prompt_eval_count: usage?.prompt_tokens,
    };
  }
  const response = await fetch(`${values.url}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: values.model, input, truncate: false }),
  });
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
  return response.json();
}

const unit = (vector, dimensions) => {
  const cut = vector.slice(0, dimensions);
  const length = Math.hypot(...cut);
  return cut.map((value) => value / length);
};
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const percentile = (sorted, share) =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
const spread = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  return [0.05, 0.25, 0.5, 0.75, 0.95, 0.99]
    .map((share) => `p${share * 100} ${percentile(sorted, share).toFixed(3)}`)
    .join('  ');
};

/**
 * Questions side by side for fifteen seconds each, alone and beside an index
 * being built: one request of `--batch` pages after the other, the way the
 * worker sends them. A search gives up after five seconds.
 */
async function measureLoad() {
  const questions = gold.questions.map(({ question }) =>
    wordEmbeddingInput({ kind: 'query', text: question }, values.prompts),
  );
  const batch = Number(values.batch);
  await embed([questions[0]]);
  for (const indexing of [false, true]) {
    for (const parallel of [1, 5, 10]) {
      let running = true;
      let computed = 0;
      const build = async () => {
        for (let index = 0; indexing && running; index = (index + batch) % catalogue.length) {
          const answer = await embed(catalogue.slice(index, index + batch).map(asPage));
          computed += answer.prompt_eval_count ?? 0;
        }
      };
      const building = build();
      const from = performance.now();
      const taken = [];
      let next = 0;
      const person = async () => {
        while (performance.now() - from < 15_000) {
          const question = questions[next % questions.length];
          next += 1;
          const asked = performance.now();
          await embed([question]);
          taken.push((performance.now() - asked) / 1000);
        }
      };
      await Promise.all(Array.from({ length: parallel }, person));
      const seconds = (performance.now() - from) / 1000;
      running = false;
      await building;
      const sorted = taken.sort((a, b) => a - b);
      const at = (share) => percentile(sorted, share).toFixed(2);
      console.log(
        `${String(parallel).padStart(2)} at once${indexing ? ', index being built' : ''}: ` +
          `p50 ${at(0.5)} s, p95 ${at(0.95)} s, slowest ${at(1)} s, ` +
          `${sorted.filter((time) => time > 5).length} of ${sorted.length} over 5 s, ` +
          `${(taken.length / seconds).toFixed(1)} questions/s` +
          (indexing ? `, about ${(computed / seconds).toFixed(0)} page tokens/s` : ''),
      );
    }
  }
}

if (values.load) {
  await measureLoad();
  process.exit(0);
}

const started = performance.now();
let tokens = 0;
const pages = [];
for (let index = 0; index < catalogue.length; index += 4) {
  const answer = await embed(catalogue.slice(index, index + 4).map(asPage));
  pages.push(...answer.embeddings);
  tokens += answer.prompt_eval_count ?? 0;
}
const seconds = (performance.now() - started) / 1000;

const times = [];
const ask = async (question) => {
  const from = performance.now();
  const answer = await embed([
    wordEmbeddingInput({ kind: 'query', text: question }, values.prompts),
  ]);
  times.push(performance.now() - from);
  return answer.embeddings[0];
};
const questions = [];
for (const { id, question } of gold.questions) {
  questions.push({ id, question, vector: await ask(question) });
}
const unrelated = [];
for (const question of gold.unrelated) unrelated.push(await ask(question));

console.log(
  `${pages.length} pages, ${tokens} tokens in ${seconds.toFixed(0)} s ` +
    `(${(tokens / seconds).toFixed(0)} tokens/s); question ${spread(times.map((time) => time / 1000))} s`,
);
for (const dimensions of values.openrouter ? [pages[0].length] : [pages[0].length, 512, 256, 128]) {
  const cut = pages.map((page) => unit(page, dimensions));
  const wanted = [];
  const missed = [];
  let first = 0;
  let five = 0;
  let ten = 0;
  let reciprocal = 0;
  for (const { id, question, vector } of questions) {
    const query = unit(vector, dimensions);
    const ranked = cut
      .map((page, index) => ({ id: catalogue[index][0], similarity: dot(query, page) }))
      .sort((a, b) => b.similarity - a.similarity);
    const rank = ranked.findIndex((entry) => entry.id === id) + 1;
    wanted.push(ranked[rank - 1].similarity);
    if (rank === 1) first += 1;
    if (rank <= 5) five += 1;
    if (rank <= 10) ten += 1;
    reciprocal += 1 / rank;
    if (rank > 5) missed.push(`${id} (${rank}): ${question}`);
  }
  const count = questions.length;
  const share = (value) => `${((value / count) * 100).toFixed(0)}%`;
  const nearestUnrelated = unrelated.map((vector) =>
    Math.max(...cut.map((page) => dot(unit(vector, dimensions), page))),
  );
  const between = [];
  const nearest = [];
  for (const [index, page] of cut.entries()) {
    let best = -1;
    for (const [other, candidate] of cut.entries()) {
      if (other === index) continue;
      const similarity = dot(page, candidate);
      if (other > index) between.push(similarity);
      best = Math.max(best, similarity);
    }
    nearest.push(best);
  }
  console.log(`\n${dimensions} dimensions`);
  console.log(
    `  first ${share(first)}, among five ${share(five)}, among ten ${share(ten)}, MRR ${(reciprocal / count).toFixed(3)}`,
  );
  console.log(`  question to its page      ${spread(wanted)}`);
  console.log(`  unrelated question's best ${spread(nearestUnrelated)}`);
  console.log(`  any two pages             ${spread(between)}`);
  console.log(`  a page to its nearest     ${spread(nearest)}`);
  for (const line of missed) console.log(`    missed ${line}`);
}
