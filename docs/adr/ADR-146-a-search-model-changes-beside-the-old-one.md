# ADR-146: A search model changes beside the old one, and may be this host's own

- Status: accepted
- Date: 2026-12-22
- Issues: #153, #154, #155 (parent #152)
- Builds on: ADR-020 (semantic search beside full-text), ADR-034 (passages),
  ADR-058 (section of a hit), ADR-129 (connections and allowed providers)

## Context

Every vector came from a paid provider at 1536 dimensions, into a column that
could hold nothing else. A page's text therefore left the deployment for the
semantic half of search, and changing the model meant that every old vector
was deleted while the new ones were computed: hours with full text alone, and
no way back but to pay again.

## Decision

1. **The slug says everything.** `parseEmbeddingModel`
   (`packages/contracts/src/embedding-model.ts`) derives from the one name an
   administrator types who serves the model, how long its vectors are, how a
   question and a page are worded for it, where its similarity floors lie and
   the key its vectors are stored under. A writer and a reader holding the same
   slug cannot be in two vector spaces. A hosted slug is its own key, so the
   vectors that exist stay valid; a local one is `local/<name>@<dimensions>+<wording>`,
   so another length or a reworded prefix is another index.
2. **A local model is served by Ollama** at `EMBEDDING_LOCAL_BASE_URL`, over
   REST, in a container behind the compose profile `embeddings`. The slug
   chooses the provider and nothing steps in for it: vectors of another model
   would be compared with an index they have nothing to do with. If the server
   is gone, search answers from full text. A workspace's list of allowed
   providers does not apply, because no provider sees the text.
3. **A question and a page are worded apart** (`EmbeddingClient.prepare`). The
   adapter says which of the two it has, the client knows the model's prefixes
   and its limit. What is hashed is what is sent.
4. **One table, one HNSW index per length.** The column is `vector` without a
   length; each of 1536, 768, 512 and 256 has a partial index over the column
   cast to it. A query names the same cast and condition as constants
   (`cosineDistance`, `indexedAt`), or the planner would not use the index;
   both take a length from a closed list, never from a caller. The similarity
   floor is applied to the rows that came back, so no distance is asked of a
   row of another length.
5. **A second model is built beside the first**
   (`search.embeddingShadowModelSlug`). Indexing writes both, each in its own
   try, and `backfill-embeddings` gives each its own share of a run. Search
   reads the active one only. The change is an exchange of the two settings,
   the way back is the same exchange, and neither computes anything.
6. **Nothing deletes an index but a person.** A write no longer removes rows
   of other models. `GET /api/admin/embedding-indexes` says per index how many
   pages it has and how many are missing; `DELETE` refuses the active and the
   second one. The page is Verwaltung, KI-Modelle; the tools are
   `exo_embedding_indexes` and `exo_embedding_index_delete`.

7. **Nobody waits long for a vector** (issue #156). A question gets five
   seconds, a page sent to the hosted provider a minute. After three questions
   in a row without an answer the next ones are not asked for thirty seconds.
   The backfill has the queue `embedding-backfill`, because the maintenance
   queue does one thing at a time and dispatches the outbox.

## Alternatives

- **A table or a column per model.** Every query and every deletion rule
  would exist several times, for the sake of an index the partial ones give.
- **Padding short vectors to 1536.** Same answers at twice to six times the
  size, and an index that cannot tell two models apart.
- **An embedding library in the worker.** The model would live in a process
  that also runs everything else, twice (API and worker), and a native
  dependency would enter the build.
- **Falling back to the hosted model** when the local one is down. The text
  would leave the deployment exactly when somebody had decided it should not.

## Consequences

- Computing an index takes hours on a CPU. A page's own vector is built from
  its first 2048 tokens; its passages reach the rest, as before.
- Two indexes cost twice the writes and the storage while both are kept.
- A length outside the four needs a migration. 128 dimensions were left out:
  nobody needs them before 256 is too large.
- The knowledge map and "Verwandte Notizen" read the active model only, with
  that model's floors.
- The figures behind the floors and the choice of a length are in
  [`docs/spikes/local-embeddings-157.md`](../spikes/local-embeddings-157.md).
