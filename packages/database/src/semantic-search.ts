import { createHash } from 'node:crypto';

import {
  type EmbeddingInput,
  type EmbeddingSpace,
  parseEmbeddingModel,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { chunkBlockId, chunkPlainText } from './chunking';
import { Prisma, type PrismaClient } from './client';
import {
  cosineDistance,
  EmbeddingSpaceGuard,
  embeddingSpaceOf,
  indexedAt,
} from './embedding-space-guard';
import {
  type IndexDocumentInput,
  type SearchAdapter,
  type SearchHit,
  type SearchQuery,
  textWithoutDescription,
} from './search';
import { isLocated } from './search-block-map';

/**
 * Semantic search over the `document_embedding` table (issue #34, AP4).
 *
 * Full-text search answers "I know roughly which word was in it". It cannot
 * answer "I only know what it was about", because a `tsvector` has no idea that
 * a note about `Termine` is the answer to a question about `Verabredungen`.
 * That second question is exactly what an agent's `recall` asks, which is why
 * this exists.
 *
 * The vectors are produced outside this package. `packages/database` must not
 * depend on `@exocortex/ai` (see `scripts/dependency-graph.mjs`), so the
 * embedding model reaches the adapter as the small port below, injected by
 * whichever composition root builds the adapter.
 */

export interface EmbeddingClient {
  /**
   * The words the model gets for a question or a page (issue #155), cut to
   * what it will take (issue #329): the client knows how its model was
   * trained and what it counts, the adapter does not. Must be deterministic,
   * since the adapter hashes what comes back to decide whether a row is
   * current.
   */
  prepare(input: EmbeddingInput, model: string): string;
  /** One unit vector per text, in the same order, at the length the slug names. */
  embed(input: {
    texts: readonly string[];
    model: string;
    correlationId: string;
    purpose?: 'query' | 'document';
    /** Whose content or question the texts are; decides whose key pays (issue #418). */
    workspaceId: string;
  }): Promise<readonly (readonly number[])[]>;
}

export interface SemanticOptions {
  /** Slug of the model that answers; its vectors are stored under its index key. */
  model: string;
  /** A second model whose index is written beside it and never read (ADR-146). */
  shadowModel?: string | null;
  /**
   * How much the semantic list counts against the full-text list, between 0 and
   * 1. `0.5` weighs them equally.
   */
  weight: number;
}

/**
 * Nearest neighbours pulled before fusion, relative to what the caller asked
 * for. Fusion can only reorder what it is given, so the vector list has to be
 * longer than the answer; four times with a floor is enough for a page that no
 * keyword matches to still climb into a short result list.
 */
function candidateCount(limit: number): number {
  return Math.max(limit * 4, 20);
}

/**
 * How many nearest rows are read before they are folded down to one per page.
 *
 * Since issue #36 a long page has several vectors, and a page that really is
 * the answer tends to own several of the nearest rows with them. Reading only
 * as many rows as pages are wanted would let one thorough page crowd the others
 * out of the list; three times over is enough that the fold still has that many
 * distinct pages to hand back, and the index does the work either way.
 */
const CHUNK_OVERSAMPLE = 3;

/**
 * Rank-fusion constant. 60 is the value the original reciprocal-rank-fusion
 * paper uses and what OpenSearch and Elasticsearch default to: large enough
 * that the top few ranks of a list are close together, small enough that being
 * first still means something.
 */
const RRF_K = 60;

/** Hash of the text an embedding was built from, so an unchanged page is not re-embedded. */
export function embeddingTextHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

/** Words a page's text for one model; see `EmbeddingClient.prepare`. */
export type PrepareDocument = (input: { title: string; text: string }) => string;

/** The text a document is embedded as: its title carries meaning the body may not repeat. */
export function embeddingInputFor(
  input: { title: string; plainText: string },
  prepare: PrepareDocument,
): string {
  // Asked before the wording, which may put words of its own around nothing.
  if (input.title.trim().length === 0 && input.plainText.trim().length === 0) return '';
  return prepare({ title: input.title, text: input.plainText }).trim();
}

/**
 * Longest list of texts handed to the model in one request.
 *
 * Sized for a backfill batch of pages that are each cut into passages, not for
 * a single page: the provider bills per token either way, but one request that
 * carries several hundred texts is one request that can time out and lose all
 * of them.
 */
const EMBEDDING_REQUEST_TEXTS = 64;

/**
 * One row of `document_embedding` as it should be after this write.
 *
 * A page contributes its whole-document row and, when it is long enough to be
 * worth cutting up, one row per passage (issue #36). The whole-document row
 * stays because it is what `findRelated` compares pages with, and because a
 * page is more than the sum of its paragraphs.
 */
export interface EmbeddingTarget {
  documentId: string;
  /** `null` for the whole page; `chunk:0000`, `chunk:0001`, ... for a passage. */
  blockId: string | null;
  /** What the model is asked to embed: the page title in front of the text. */
  text: string;
  /** The passage itself, stored so a hit can show it. `null` on a whole-document row. */
  chunkText: string | null;
  /**
   * The heading this passage sits under, so a hit can be opened rather than
   * only named (issue #118). `null` on a whole-document row and whenever the
   * caller handed no headings over; `[]` means the passage really sits under
   * none, which is why the two are not the same value.
   */
  headingBlockId: string | null;
  headingPath: readonly string[] | null;
  hash: string;
}

/** A row as it is now, for deciding what this write still owes it. */
interface StoredEmbeddingRow {
  documentId: string;
  blockId: string | null;
  textHash: string | null;
  headingBlockId: string | null;
  /** `jsonb`, so it arrives as whatever was written: an array, or `null`. */
  headingPath: unknown;
}

/** `jsonb` rather than a bound array, which Postgres would take for `text[]`. */
function headingPathValue(target: EmbeddingTarget): Prisma.Sql {
  return target.headingPath === null
    ? Prisma.sql`NULL::jsonb`
    : Prisma.sql`${JSON.stringify(target.headingPath)}::jsonb`;
}

/**
 * Whether this write has a heading to say about a row whose text is unchanged.
 *
 * A target that carries none says nothing: an indexer without the page's
 * structure must not erase what an earlier one worked out.
 */
function anchorDiffers(row: StoredEmbeddingRow, target: EmbeddingTarget): boolean {
  const wanted = target.headingPath;
  if (wanted === null) return false;
  if (row.headingBlockId !== target.headingBlockId) return true;
  const path: unknown = row.headingPath;
  if (!Array.isArray(path) || path.length !== wanted.length) return true;
  return path.some((entry, index) => entry !== wanted[index]);
}

/** Key of a stored row, so the two halves of a comparison can be looked up. */
function embeddingRowKey(documentId: string, blockId: string | null): string {
  return `${documentId}\0${blockId ?? ''}`;
}

/**
 * The rows one document should have.
 *
 * Every passage carries the page title as well. A paragraph that says "danach
 * das Zertifikat erneuern" is about the subject of the page it sits on, and a
 * vector built from the paragraph alone has no way of knowing which one that
 * is.
 */
export function embeddingTargetsFor(
  input: IndexDocumentInput,
  prepare: PrepareDocument,
  /** The key the vectors are stored under, which is part of every hash. */
  model: string,
): EmbeddingTarget[] {
  const pageText = textWithoutDescription(input.plainText, input.description);
  // The description leads the whole page's vector, so a long page that says
  // what it is for is not cut off before it says so (issue #451).
  const whole = embeddingInputFor(
    {
      title: input.title,
      plainText: [input.description ?? '', pageText].filter((part) => part.length > 0).join('\n\n'),
    },
    prepare,
  );
  // Nothing to embed. An empty page keeps its old vector rather than getting a
  // meaningless one: it is about to be filled in.
  if (whole.length === 0) return [];
  // A database row that is only its title: the title is a cell, and full-text
  // search already finds it (issue #221).
  if (input.isDatabaseRow === true && input.plainText.trim().length === 0) return [];

  const targets: EmbeddingTarget[] = [
    {
      documentId: input.documentId,
      blockId: null,
      text: whole,
      chunkText: null,
      headingBlockId: null,
      headingPath: null,
      hash: embeddingTextHash(`${model}:${whole}`),
    },
  ];
  for (const chunk of chunkPlainText(pageText, { anchors: input.headingAnchors })) {
    // A passage is a fifth of what one input may hold, but a passage of
    // symbols or a script outside ASCII costs more per character, and it goes
    // through the same budget as the page rather than trusting its length.
    const text = embeddingInputFor({ title: input.title, plainText: chunk.text }, prepare);
    targets.push({
      documentId: input.documentId,
      blockId: chunkBlockId(chunk.ordinal),
      text,
      chunkText: chunk.text,
      headingBlockId: chunk.anchor?.blockId ?? null,
      // The anchor is not part of what is embedded, so it is deliberately not
      // in the hash: a page whose headings were computed after its vectors
      // must get them without paying the model for the same vector again.
      headingPath: input.headingAnchors === undefined ? null : (chunk.anchor?.path ?? []),
      hash: embeddingTextHash(`${model}:${text}`),
    });
  }
  return targets;
}

/**
 * pgvector wants `'[1,2,3]'`. Built as a bound parameter, never interpolated:
 * the numbers come from a provider response, and a string built by hand is how
 * an injection gets in.
 */
function toVectorLiteral(vector: readonly number[]): string {
  return `[${vector.join(',')}]`;
}

interface VectorRow {
  documentId: string;
  workspaceId: string;
  title: string;
  icon: string | null;
  iconColor: SearchHit['iconColor'];
  type: 'PAGE' | 'COLLECTION' | 'PROJECT';
  snippet: string;
  similarity: number;
  archivedAt: Date | null;
  updatedAt: Date;
  /** Only a passage row has one; `findRelated` reads whole pages and has none. */
  headingBlockId?: string | null;
  headingPath?: unknown;
}

export interface RelatedQuery {
  documentId: string;
  workspaceId: string;
  limit: number;
  /**
   * Floor on cosine similarity. Without one the answer is always full: the
   * nearest neighbours of a page exist even when the whole workspace is about
   * something else, and a list of confident-looking unrelated pages is worse
   * than an empty one.
   */
  /** Floor on the similarity; absent takes the model's own (`floors.related`). */
  minSimilarity?: number;
  includeArchived: boolean;
}

/**
 * `hits` carries `rank` as the cosine similarity, between 0 and 1.
 *
 * `state` says why the list can be empty. `pending` means this page has no
 * vector yet, which is a different sentence to a reader than "nothing
 * resembles it" and cannot be told apart from the list alone.
 */
export interface RelatedResult {
  state: 'ready' | 'pending' | 'disabled';
  hits: SearchHit[];
}

/**
 * The part of an adapter that can answer "what resembles this page".
 *
 * Kept separate from `SearchAdapter` because it is not something every engine
 * can do: it needs stored vectors. An adapter without them is not broken, it
 * simply never reports `ready`, and `supportsRelatedDocuments` is how a caller
 * finds out without knowing which class it holds.
 */
export interface RelatedDocumentsPort {
  findRelated(query: RelatedQuery): Promise<RelatedResult>;
}

export function supportsRelatedDocuments(
  adapter: SearchAdapter,
): adapter is SearchAdapter & RelatedDocumentsPort {
  return typeof (adapter as Partial<RelatedDocumentsPort>).findRelated === 'function';
}

export interface HybridSearchAdapterOptions {
  prisma: PrismaClient;
  /** The full-text half. Every call is delegated to it first. */
  keyword: SearchAdapter;
  /** `null` disables the semantic half for that call, without an error. */
  embeddings: EmbeddingClient | null;
  /**
   * Read per call, not per process: an admin turns semantic search on in the
   * running deployment (ADR-013). `null` means "off".
   */
  options: () => Promise<SemanticOptions | null>;
  logger: Logger;
  /** See `EmbeddingWorkspacePort`. */
  embeddingWorkspace?: EmbeddingWorkspacePort;
}

/**
 * Which of the workspaces a call carries it is made for, or `null` when it
 * may not be made: one of them does not allow the embedding provider to see
 * its content (issue #406, stage 4), or nobody may pay for it (issue #418).
 * Asked before every query embedding and every write; a workspace that is
 * refused is answered from full text and gets no vectors, exactly as a
 * deployment without semantic search. Absent allows every workspace.
 */
export type EmbeddingWorkspacePort = (
  workspaceIds: readonly string[],
  model: string,
) => Promise<string | null>;

/**
 * Asks the port. A failing check counts as a refusal: nothing is sent that
 * might not have been allowed.
 */
export async function askEmbeddingWorkspace(
  port: EmbeddingWorkspacePort | undefined,
  workspaceIds: readonly string[],
  model: string,
  logger: Logger,
): Promise<string | null> {
  if (port === undefined) return workspaceIds[0] ?? null;
  try {
    return await port(workspaceIds, model);
  } catch (error) {
    logger.warn('Could not read whether a workspace may be embedded; not embedding', {
      workspaceIds: [...workspaceIds],
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Full-text and vector search, fused.
 *
 * Degrades in one direction only. Whenever the semantic half is off,
 * unconfigured or broken, the answer is the plain full-text answer and the
 * search box keeps working; the reverse never happens, because a vector hit
 * without a keyword hit is still a real hit and is merged in.
 */
export class HybridSearchAdapter implements SearchAdapter, RelatedDocumentsPort {
  public readonly id = 'postgres+pgvector';

  /** Holds every index to the space it was written in (issue #406, stage 3). */
  private readonly spaces: EmbeddingSpaceGuard;

  constructor(private readonly deps: HybridSearchAdapterOptions) {
    this.spaces = new EmbeddingSpaceGuard(deps.prisma);
  }

  async search(query: SearchQuery): Promise<SearchHit[]> {
    const keywordHits = await this.deps.keyword.search(query);
    const semantic = await this.resolveOptions();
    if (semantic === null || query.query.trim().length === 0) return keywordHits;
    // The workspace does not allow the embedding provider, or nobody may pay:
    // full text alone.
    const allowed = await askEmbeddingWorkspace(
      this.deps.embeddingWorkspace,
      [query.workspaceId],
      semantic.model,
      this.deps.logger,
    );
    if (allowed === null) return keywordHits;

    let vectorHits: SearchHit[];
    try {
      vectorHits = await this.vectorSearch(query, semantic);
    } catch (error) {
      // A missing key, an exhausted account or a slow model must not take the
      // search box down with it. The keyword answer is a correct answer.
      this.deps.logger.warn('Semantic search failed, answering from full-text only', {
        workspaceId: query.workspaceId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return keywordHits;
    }

    return fuse(keywordHits, vectorHits, semantic.weight).slice(0, query.limit);
  }

  /**
   * Keeps both projections in sync.
   *
   * The full-text row is written first and its success is what the caller sees:
   * a document that could not be embedded is still findable, so an embedding
   * failure is logged and swallowed rather than failing the indexing job into a
   * retry loop. `backfill-embeddings` picks the page up later.
   */
  async index(input: IndexDocumentInput): Promise<void> {
    await this.deps.keyword.index(input);

    const semantic = await this.resolveOptions();
    if (semantic === null) return;
    await this.indexUnder(input, semantic.model);
    // One index failing says nothing about the other, so each has its own try.
    if (semantic.shadowModel != null) await this.indexUnder(input, semantic.shadowModel);
  }

  private async indexUnder(input: IndexDocumentInput, model: string): Promise<void> {
    try {
      await this.writeEmbedding(input, model);
    } catch (error) {
      // A page deleted while its vectors were being computed refuses the row
      // by its foreign key. That is a page that needs no vectors, not a
      // failure, and it was most of what this warning ever said (issue #386).
      const deleted =
        (await this.deps.prisma.document.findUnique({
          where: { id: input.documentId },
          select: { id: true },
        })) === null;
      if (deleted) {
        this.deps.logger.info('Document deleted before it was embedded; nothing to embed', {
          documentId: input.documentId,
        });
        return;
      }
      this.deps.logger.warn('Could not embed a document', {
        documentId: input.documentId,
        model,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async remove(documentId: string): Promise<void> {
    await this.deps.keyword.remove(documentId);
    await this.deps.prisma.$executeRaw`
      DELETE FROM "document_embedding" WHERE "documentId" = ${documentId}
    `;
  }

  async healthCheck(): Promise<boolean> {
    return this.deps.keyword.healthCheck();
  }

  /** Whether this deployment has any model to ask; without one no page is owed a vector. */
  get canEmbed(): boolean {
    return this.deps.embeddings !== null;
  }

  /**
   * Writes the vectors of one document, or does nothing when the text they
   * would be built from has not changed. Editing a page re-runs indexing on
   * every materialization, and paying a model for a vector that is already
   * stored is the one avoidable cost in this feature. Since the text is hashed
   * per row, an edit to a long page pays for the passages it touched rather
   * than for the page.
   *
   * Returns whether it called the model, which is what the backfill counts.
   */
  async writeEmbedding(input: IndexDocumentInput, model: string): Promise<boolean> {
    return (await this.writeEmbeddings([input], model)) > 0;
  }

  /**
   * The same for a batch, in as few requests to the model as it takes.
   *
   * What the backfill uses. One page per request spends its time waiting: a
   * round trip to the provider costs about as much for thirty texts as for one,
   * and a first fill of a workspace is thousands of pages. Returns how many
   * vectors were actually written, counting a long page's passages
   * individually.
   */
  async writeEmbeddings(inputs: readonly IndexDocumentInput[], model: string): Promise<number> {
    const client = this.deps.embeddings;
    if (client === null || inputs.length === 0) return 0;
    const space = embeddingSpaceOf(model);
    const key = space.model;

    // Only pages of workspaces that allow the embedding provider and have
    // somebody to pay are sent to it (issues #406, #418); the others keep
    // their full-text row alone.
    const allowed = await this.embeddable(inputs, model);
    if (allowed.length === 0) return 0;

    const targets = allowed.flatMap((input) =>
      embeddingTargetsFor(
        input,
        (page) => client.prepare({ kind: 'document', ...page }, model),
        key,
      ),
    );
    if (targets.length === 0) return 0;
    // Before anything is paid for: vectors of another space under the same
    // model would be stored beside the old ones and compared with them.
    await this.spaces.assertWritable(space);

    const documentIds = [...new Set(targets.map((target) => target.documentId))];
    const existing = await this.deps.prisma.$queryRaw<StoredEmbeddingRow[]>(Prisma.sql`
      SELECT "documentId", "blockId", "textHash", "headingBlockId", "headingPath"
      FROM "document_embedding"
      WHERE "model" = ${key}
        AND "documentId" IN (${Prisma.join(documentIds)})
    `);
    const stored = new Map(
      existing.map((row) => [embeddingRowKey(row.documentId, row.blockId), row]),
    );
    const wanted = new Set(
      targets.map((target) => embeddingRowKey(target.documentId, target.blockId)),
    );

    const pending = targets.filter(
      (target) =>
        stored.get(embeddingRowKey(target.documentId, target.blockId))?.textHash !== target.hash,
    );
    // Rows whose text is unchanged but whose heading is new or different
    // (issue #118). They cost a statement and no model call, which is the
    // point: the passages written before headings were carried are brought up
    // to date by an ordinary re-index rather than by re-embedding the page.
    await this.writeAnchors(
      targets.filter((target) => {
        const row = stored.get(embeddingRowKey(target.documentId, target.blockId));
        return row !== undefined && row.textHash === target.hash && anchorDiffers(row, target);
      }),
      key,
    );
    // Passages a page no longer has: it was shortened, or the packing moved a
    // boundary. Left behind they would go on being found, and the passage they
    // show would be a paragraph that is not on the page any more.
    const stale = existing.filter(
      (row) => row.blockId !== null && !wanted.has(embeddingRowKey(row.documentId, row.blockId)),
    );
    if (pending.length === 0 && stale.length === 0) return 0;

    if (stale.length > 0) {
      await this.deps.prisma.$executeRaw(Prisma.sql`
        DELETE FROM "document_embedding"
        WHERE "model" = ${key}
          AND ("documentId", "blockId") IN (${Prisma.join(
            stale.map((row) => Prisma.sql`(${row.documentId}, ${row.blockId})`),
          )})
      `);
    }
    if (pending.length === 0) return 0;

    const vectors = await this.embedPerWorkspace(client, pending, allowed, model);
    const byDocument = new Map<string, { target: EmbeddingTarget; vector: readonly number[] }[]>();
    for (const target of pending) {
      const vector = vectors.get(target);
      if (vector === undefined) continue;
      if (vector.length !== space.dimensions) {
        throw new Error(
          `Embedding model returned ${vector.length} dimensions, its index holds ${space.dimensions}`,
        );
      }
      const entries = byDocument.get(target.documentId) ?? [];
      entries.push({ target, vector });
      byDocument.set(target.documentId, entries);
    }

    let written = 0;
    for (const [documentId, entries] of byDocument) {
      // Another model's rows stay: every read names its model, and an index
      // that was just left is the way back until somebody deletes it (ADR-146).
      await this.deps.prisma.$transaction(
        entries.map(
          ({ target, vector }) => this.deps.prisma.$executeRaw`
            INSERT INTO "document_embedding" ("id", "documentId", "blockId", "model", "embedding", "textHash", "chunkText", "headingBlockId", "headingPath", "createdAt")
            VALUES (gen_random_uuid()::text, ${documentId}, ${target.blockId}, ${key}, ${toVectorLiteral(vector)}::vector, ${target.hash}, ${target.chunkText}, ${target.headingBlockId}, ${headingPathValue(target)}, now())
            ON CONFLICT ("documentId", "blockId", "model")
            DO UPDATE SET "embedding" = EXCLUDED."embedding", "textHash" = EXCLUDED."textHash", "chunkText" = EXCLUDED."chunkText", "headingBlockId" = EXCLUDED."headingBlockId", "headingPath" = EXCLUDED."headingPath", "createdAt" = now()
          `,
        ),
      );
      written += entries.length;
    }
    return written;
  }

  /** The pages whose workspace may have them embedded (`embeddingWorkspace`). */
  private async embeddable(
    inputs: readonly IndexDocumentInput[],
    model: string,
  ): Promise<IndexDocumentInput[]> {
    const { embeddingWorkspace, logger } = this.deps;
    const allowed = new Set<string>();
    for (const id of new Set(inputs.map((input) => input.workspaceId))) {
      const answer = await askEmbeddingWorkspace(embeddingWorkspace, [id], model, logger);
      if (answer !== null) allowed.add(id);
    }
    return inputs.filter((input) => allowed.has(input.workspaceId));
  }

  /**
   * The vector of each target. A request carries one workspace's pages,
   * because that workspace decides whose key pays for it (issue #418).
   */
  private async embedPerWorkspace(
    client: EmbeddingClient,
    targets: readonly EmbeddingTarget[],
    inputs: readonly IndexDocumentInput[],
    model: string,
  ): Promise<Map<EmbeddingTarget, readonly number[] | undefined>> {
    const vectors = new Map<EmbeddingTarget, readonly number[] | undefined>();
    for (const workspaceId of new Set(inputs.map((input) => input.workspaceId))) {
      const pages = new Set(
        inputs.flatMap((input) => (input.workspaceId === workspaceId ? [input.documentId] : [])),
      );
      const own = targets.filter((target) => pages.has(target.documentId));
      if (own.length === 0) continue;
      const texts = own.map((target) => target.text);
      const label = `index-${own[0]?.documentId ?? 'batch'}`;
      const answer = await this.embedAll(client, texts, model, workspaceId, label);
      for (const [position, target] of own.entries()) vectors.set(target, answer[position]);
    }
    return vectors;
  }

  /**
   * The heading of rows whose text has not changed (issue #118).
   *
   * Its own statement rather than part of the upsert above, because it must
   * not touch the vector: the whole reason a passage can gain a heading for
   * free is that nothing about what was embedded has changed.
   */
  private async writeAnchors(targets: readonly EmbeddingTarget[], model: string): Promise<void> {
    if (targets.length === 0) return;
    await this.deps.prisma.$transaction(
      targets.map((target) =>
        this.deps.prisma.$executeRaw(Prisma.sql`
          UPDATE "document_embedding"
          SET "headingBlockId" = ${target.headingBlockId},
              "headingPath" = ${headingPathValue(target)}
          WHERE "model" = ${model}
            AND "documentId" = ${target.documentId}
            AND "blockId" = ${target.blockId}
        `),
      ),
    );
  }

  /**
   * One embedding request per bounded slice of texts.
   *
   * A batch of pages is now a batch of passages, and a single long page can
   * contribute sixty four of them on its own. Handing a provider a list of
   * several hundred texts is how a backfill run turns into one request that
   * times out and loses everything in it.
   */
  private async embedAll(
    client: EmbeddingClient,
    texts: readonly string[],
    model: string,
    workspaceId: string,
    correlationId: string,
  ): Promise<readonly (readonly number[] | undefined)[]> {
    const vectors: (readonly number[] | undefined)[] = [];
    for (let start = 0; start < texts.length; start += EMBEDDING_REQUEST_TEXTS) {
      const slice = texts.slice(start, start + EMBEDDING_REQUEST_TEXTS);
      const answer = await client.embed({ texts: slice, model, correlationId, workspaceId });
      for (let index = 0; index < slice.length; index += 1) vectors.push(answer[index]);
    }
    return vectors;
  }

  /**
   * Pages that resemble one page, without anyone having linked them (issue #33).
   *
   * Costs nothing at the model: the page's own vector is already stored, so
   * this is a nearest-neighbour read and not an embedding call. That is what
   * makes it affordable to answer every time a panel opens, and it is also why
   * ADR-015 does not apply — no page text reaches a prompt here, the comparison
   * happens entirely in the database.
   *
   * The page itself is excluded, and so is every other vector of the same page:
   * only whole-document rows (`blockId IS NULL`) take part. That is also why
   * the whole-document vector survived chunking (issue #36) -- "what resembles
   * this page" is a question about pages, and answering it from passages would
   * fill the list with one page's own paragraphs.
   */
  async findRelated(query: RelatedQuery): Promise<RelatedResult> {
    const semantic = await this.resolveOptions();
    if (semantic === null) return { state: 'disabled', hits: [] };
    const space = await this.readable(semantic.model);
    if (space === null) return { state: 'disabled', hits: [] };
    const distance = cosineDistance(space.dimensions);

    // Read as text rather than joining against the row in place: pgvector uses
    // the HNSW index for a bound literal, but not for a vector it has to fetch
    // from another row in the same statement.
    const source = await this.deps.prisma.$queryRaw<{ embedding: string }[]>(Prisma.sql`
      SELECT "embedding"::text AS "embedding"
      FROM "document_embedding"
      WHERE "documentId" = ${query.documentId}
        AND "blockId" IS NULL
        AND "model" = ${space.model}
      LIMIT 1
    `);
    const literal = source[0]?.embedding;
    if (literal === undefined) return { state: 'pending', hits: [] };

    const rows = await this.deps.prisma.$queryRaw<VectorRow[]>(Prisma.sql`
      SELECT
        embedding."documentId"                     AS "documentId",
        index."workspaceId"                        AS "workspaceId",
        document."title"                           AS "title",
        document."icon"                            AS "icon",
        document."iconColor"                       AS "iconColor",
        document."type"                            AS "type",
        left(index."plainText", 200)               AS "snippet",
        1 - ${distance(literal)}                   AS "similarity",
        index."archivedAt"                         AS "archivedAt",
        index."updatedAt"                          AS "updatedAt"
      FROM "document_embedding" AS embedding
      JOIN "document_search_index" AS index ON index."documentId" = embedding."documentId"
      JOIN "document" AS document ON document."id" = embedding."documentId"
      WHERE index."workspaceId" = ${query.workspaceId}
        AND embedding."model" = ${space.model}
        AND ${indexedAt(space.dimensions)}
        AND embedding."blockId" IS NULL
        AND embedding."documentId" <> ${query.documentId}
        AND (${query.includeArchived} OR index."archivedAt" IS NULL)
      ORDER BY ${distance(literal)}
      LIMIT ${query.limit}
    `);

    // Nearest first, so what is below the floor is the end of the list. Here
    // rather than in the WHERE, where nothing promises that a row of another
    // length is dismissed before its distance is asked for.
    const floor = query.minSimilarity ?? parseEmbeddingModel(semantic.model)?.floors.related ?? 1;
    const near = rows.filter((row) => Number(row.similarity) >= floor);
    return { state: 'ready', hits: near.map(toSearchHit) };
  }

  private async resolveOptions(): Promise<SemanticOptions | null> {
    if (this.deps.embeddings === null) return null;
    return this.deps.options();
  }

  /** The space of the stored vectors of `model`, null when they are in another; logs it. */
  private async readable(model: string): Promise<EmbeddingSpace | null> {
    try {
      const space = embeddingSpaceOf(model);
      await this.spaces.assertReadable(space);
      return space;
    } catch (error) {
      this.deps.logger.warn('The embedding index is in another space; answering without it', {
        model,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async vectorSearch(query: SearchQuery, semantic: SemanticOptions): Promise<SearchHit[]> {
    const client = this.deps.embeddings;
    if (client === null) return [];
    // A query in another space than the index finds neighbours that mean
    // nothing; the caller answers from full text instead (ADR-020).
    const space = embeddingSpaceOf(semantic.model);
    await this.spaces.assertReadable(space);

    const [vector] = await client.embed({
      texts: [client.prepare({ kind: 'query', text: query.query }, semantic.model)],
      model: semantic.model,
      correlationId: `search-${query.workspaceId}`,
      purpose: 'query',
      workspaceId: query.workspaceId,
    });
    if (vector === undefined || vector.length !== space.dimensions) return [];
    const distance = cosineDistance(space.dimensions);

    const literal = toVectorLiteral(vector);
    const limit = candidateCount(query.limit);
    const rows = await this.deps.prisma.$queryRaw<VectorRow[]>(Prisma.sql`
      WITH nearest AS (
        SELECT
          embedding."documentId"                             AS "documentId",
          embedding."chunkText"                              AS "chunkText",
          embedding."headingBlockId"                         AS "headingBlockId",
          embedding."headingPath"                            AS "headingPath",
          1 - ${distance(literal)}                            AS "similarity"
        FROM "document_embedding" AS embedding
        JOIN "document_search_index" AS index ON index."documentId" = embedding."documentId"
        WHERE index."workspaceId" = ${query.workspaceId}
          AND embedding."model" = ${space.model}
          AND ${indexedAt(space.dimensions)}
          AND (${query.includeArchived} OR index."archivedAt" IS NULL)
        ORDER BY ${distance(literal)}
        LIMIT ${limit * CHUNK_OVERSAMPLE}
      ),
      best AS (
        SELECT DISTINCT ON ("documentId")
          "documentId", "chunkText", "headingBlockId", "headingPath", "similarity"
        FROM nearest
        ORDER BY "documentId", "similarity" DESC
      )
      SELECT
        best."documentId"                          AS "documentId",
        index."workspaceId"                        AS "workspaceId",
        document."title"                           AS "title",
        document."icon"                            AS "icon",
        document."iconColor"                       AS "iconColor",
        document."type"                            AS "type",
        COALESCE(left(best."chunkText", 400), left(index."plainText", 200)) AS "snippet",
        best."headingBlockId"                      AS "headingBlockId",
        best."headingPath"                         AS "headingPath",
        best."similarity"                          AS "similarity",
        index."archivedAt"                         AS "archivedAt",
        index."updatedAt"                          AS "updatedAt"
      FROM best
      JOIN "document_search_index" AS index ON index."documentId" = best."documentId"
      JOIN "document" AS document ON document."id" = best."documentId"
      ORDER BY best."similarity" DESC
      LIMIT ${limit}
    `);

    return rows.map(toSearchHit);
  }
}

/** One vector row as a hit. `rank` carries the cosine similarity. */
function toSearchHit(row: VectorRow): SearchHit {
  return {
    documentId: row.documentId,
    workspaceId: row.workspaceId,
    title: row.title,
    icon: row.icon,
    iconColor: row.iconColor,
    type: row.type,
    snippet: row.snippet.replace(/\s+/g, ' ').trim(),
    section: sectionOf(row),
    // A passage spans several blocks; naming one of them would be a guess.
    blockId: null,
    attachment: null,
    rank: Number(row.similarity),
    archivedAt: row.archivedAt === null ? null : row.archivedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Where the winning passage sits, when it sits under a heading.
 *
 * A page whose whole-document row won carries none, and so does a page that
 * was indexed before headings travelled with a passage. Both answer `null`,
 * which the contract reads as "this hit is not located" rather than as "it is
 * at the top of the page".
 */
function sectionOf(row: VectorRow): SearchHit['section'] {
  const path: unknown = row.headingPath;
  if (!Array.isArray(path) || path.length === 0) return null;
  return {
    blockId: row.headingBlockId ?? null,
    path: path.filter((entry): entry is string => typeof entry === 'string'),
  };
}

/**
 * Reciprocal rank fusion of two result lists.
 *
 * Positions are compared, not scores: `ts_rank_cd` and cosine similarity are
 * different units, and normalising them against each other would invent a
 * common scale that neither has. Being third in one list means the same thing
 * as being third in the other, which is the whole point of the method.
 *
 * Exported because the interesting cases (a hit in one list only, a hit in
 * both, the weight at its extremes) are unit tests, not database round trips.
 */
export function fuse(
  keywordHits: readonly SearchHit[],
  vectorHits: readonly SearchHit[],
  weight: number,
): SearchHit[] {
  const clamped = Math.min(Math.max(weight, 0), 1);
  const scores = new Map<string, number>();
  const hits = new Map<string, SearchHit>();

  const add = (list: readonly SearchHit[], listWeight: number): void => {
    list.forEach((hit, position) => {
      scores.set(
        hit.documentId,
        (scores.get(hit.documentId) ?? 0) + listWeight / (RRF_K + position + 1),
      );
      // The keyword list is added first and its snippet wins: it carries the
      // highlighted `<mark>` fragment around the words the user typed, which is
      // more use to a reader than the first 200 characters of the page.
      const kept = hits.get(hit.documentId);
      if (kept === undefined) {
        hits.set(hit.documentId, hit);
        // ... and so does its location, which is where that snippet's first
        // highlighted word stands (issue #280). Only a keyword hit that could
        // not be located borrows the semantic half's section (issue #118):
        // a page both halves found would otherwise lose an address it has,
        // and a located hit must never be shown with a section out of a
        // different passage than its snippet.
      } else if (!isLocated(kept) && hit.section !== null) {
        hits.set(hit.documentId, { ...kept, section: hit.section });
      }
    });
  };

  add(keywordHits, 1 - clamped);
  add(vectorHits, clamped);

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([documentId, score]) => {
      const hit = hits.get(documentId);
      if (hit === undefined) throw new Error(`Unknown hit ${documentId}`);
      return { ...hit, rank: score };
    });
}
