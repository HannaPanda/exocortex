# EmbeddingGemma 2 on this host's CPU (issue #157)

Measured on 2026-12-22 with `embeddinggemma-2:270m` (Ollama 0.40.25, four CPUs,
2 GB, no GPU) on the shared deployment host.

**Result: keep the hosted model, offer the local one.** On the same questions
`openai/text-embedding-3-small` finds the right page among the first five in
92 % of the cases, the local model in 80 %, and it costs a fraction of a cent
for the whole corpus. Saving money is therefore no reason to change. The reason
is that no page text leaves the host, and whoever wants that pays with about
one miss more in eight questions. Full text, which answers beside either, was
not part of the comparison.

## What was asked

`evals/embeddings/v1.json`: 60 German questions written for this purpose, each
naming the entry of the feature catalogue it means and avoiding its words, and
ten questions about something else entirely. The corpus is the 221 entries of
that catalogue (77,922 tokens). No page and no question of a person is in it.
Only the vectors were compared, without the full-text half of the search.

```bash
node scripts/embedding-benchmark.mjs --url http://127.0.0.1:11434
OPENROUTER_API_KEY=... node scripts/embedding-benchmark.mjs --openrouter \
  --model openai/text-embedding-3-small --prompts plain
```

## Quality by length

| Model, dimensions            | First | Among five | Among ten | MRR   |
| ---------------------------- | ----- | ---------- | --------- | ----- |
| text-embedding-3-small, 1536 | 67 %  | 92 %       | 97 %      | 0.774 |
| EmbeddingGemma 2 270m, 768   | 50 %  | 80 %       | 85 %      | 0.649 |
| EmbeddingGemma 2 270m, 512   | 55 %  | 80 %       | 87 %      | 0.669 |
| EmbeddingGemma 2 270m, 256   | 50 %  | 78 %       | 83 %      | 0.615 |
| EmbeddingGemma 2 270m, 128   | 37 %  | 65 %       | 77 %      | 0.506 |

With 60 questions one of them is 1.7 points, so 768, 512 and 256 are not told
apart here; the seven questions between the two models are. 128 is clearly worse and is not offered. What it misses is mostly
a paraphrase with no shared word ("Eine neue Kollegin dazuholen" for
invitations).

## Similarity floors

| Cosine similarity               | 768 dimensions | 256 dimensions |
| ------------------------------- | -------------- | -------------- |
| question to its page, p5 / p50  | 0.636 / 0.722  | 0.664 / 0.742  |
| unrelated question, best page   | 0.548 to 0.627 | 0.585 to 0.656 |
| any two pages, p50 / p95        | 0.681 / 0.767  | 0.707 / 0.791  |
| a page to its nearest, p5 / p50 | 0.773 / 0.826  | 0.797 / 0.847  |

The hosted model's floors (0.35, 0.35, 0.55) would have let everything
through. In use are:

| Floor                         | 768 and 512 | 256  | Basis                                                        |
| ----------------------------- | ----------- | ---- | ------------------------------------------------------------ |
| passage (context compiler)    | 0.63        | 0.66 | above every unrelated question, below 95 % of the right ones |
| related ("Verwandte Notizen") | 0.72        | 0.75 | above three quarters of all pairs                            |
| map (lines nobody drew)       | 0.80        | 0.83 | above 95 % of all pairs                                      |

The hosted model's passage floor holds here as well: its unrelated questions
end at 0.316 and 95 % of the right pages lie above 0.425.

The last two are the less certain ones: every page of this corpus is about the
same product, so its pairs lie closer than those of a mixed workspace.

## Time and memory

- 86 tokens per second beside builds, 179 on a quieter host. An index of this
  deployment (5,374 pages, 7,794 vectors) takes about six hours at the latter.
- A question: 0.42 s (p50) and 0.56 s (p95) beside builds, 0.10 to 0.18 s on a
  quieter host. The hosted model: 0.33 s and 0.40 s.
- About 900 MB of memory with the model loaded.
- One vector is 6 KB at 1536 dimensions, 3 KB at 768 and 1 KB at 256.

## Not measured

- English texts and code
- the search as a whole, full text included
- several questions at once, and a question while a page is being computed
- the index of the running deployment

Before changing over: build the local index beside the active one and ask both
the questions that matter to the people who search.
