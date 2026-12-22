import { type EmbeddingSpace } from './embedding-space';

/**
 * What an embedding model's slug says about it (issues #153 to #155, ADR-146).
 *
 * The slug is the one name an administrator types, and everything a writer and
 * a reader of the index have to agree on is derived from it here: who serves
 * the model, how long its vectors are, how a question and a page are worded for
 * it, and the key its vectors are stored under. Two processes that hold the
 * same slug can therefore not end up in two vector spaces.
 *
 * - `openai/text-embedding-3-small`: any slug without the prefix below is
 *   OpenRouter's, at 1536 dimensions, as it always was.
 * - `local/embeddinggemma-2:270m`: the deployment's own endpoint, under the
 *   name after the prefix. `@512` or `@256` at the end asks for shorter
 *   vectors.
 */
export const LOCAL_EMBEDDING_PREFIX = 'local/';

/** The lengths `document_embedding` has an index for; see the migration of ADR-146. */
export const EMBEDDING_INDEX_DIMENSIONS = [1536, 768, 512, 256] as const;
export type EmbeddingDimensions = (typeof EMBEDDING_INDEX_DIMENSIONS)[number];

const LOCAL_DIMENSIONS: readonly EmbeddingDimensions[] = [768, 512, 256];

/**
 * How text is worded for the model. Part of the index key, version included: a
 * reworded prefix is another space, and vectors of the old one are not reused.
 */
export type EmbeddingPrompts = 'plain' | 'gemma-v1';

export interface SimilarityFloors {
  /** A passage against a question. */
  passage: number;
  /** A page against a page, as "related". */
  related: number;
  /** A page against a page, strong enough for a line on the knowledge map. */
  map: number;
}

const HOSTED_FLOORS: SimilarityFloors = { passage: 0.35, related: 0.35, map: 0.55 };

export interface EmbeddingModel {
  slug: string;
  provider: 'openrouter' | 'local';
  /** What the serving side calls it. */
  name: string;
  dimensions: EmbeddingDimensions;
  prompts: EmbeddingPrompts;
  /** Most tokens one input may have. */
  maxInputTokens: number;
  /**
   * From which cosine similarity on two texts share a subject. Models differ
   * in how close they put unrelated texts, so a floor belongs to the model it
   * was measured on (`docs/spikes/local-embeddings-157.md`).
   */
  floors: SimilarityFloors;
  /** What `document_embedding.model` holds for its vectors. */
  indexKey: string;
}

/**
 * This model puts everything close together: a question about an apple cake
 * still reaches 0.63 against this product's own help texts, where a hosted
 * model stays at 0.31. Cutting a vector to 256 moves all of it up a little.
 */
const GEMMA_FLOORS: SimilarityFloors = { passage: 0.63, related: 0.72, map: 0.8 };
const GEMMA_FLOORS_256: SimilarityFloors = { passage: 0.66, related: 0.75, map: 0.83 };

const gemmaFloors = (dimensions: number): SimilarityFloors =>
  dimensions === 256 ? GEMMA_FLOORS_256 : GEMMA_FLOORS;

const LOCAL_SLUG = /^local\/([a-z0-9][a-z0-9._:/-]{0,90}?)(?:@(\d{2,4}))?$/iu;

/** Reads a slug; null when it names a local model in a form nobody can serve. */
export function parseEmbeddingModel(slug: string): EmbeddingModel | null {
  if (!slug.startsWith(LOCAL_EMBEDDING_PREFIX)) {
    if (slug.length === 0) return null;
    return {
      slug,
      provider: 'openrouter',
      name: slug,
      dimensions: 1536,
      prompts: 'plain',
      maxInputTokens: 8191,
      floors: HOSTED_FLOORS,
      // Exactly the slug, as before ADR-146: the vectors of every existing
      // deployment stay the ones they are.
      indexKey: slug,
    };
  }
  const match = LOCAL_SLUG.exec(slug);
  const name = match?.[1];
  if (name === undefined) return null;
  const dimensions = LOCAL_DIMENSIONS.find((entry) => entry === Number(match?.[2] ?? 768));
  if (dimensions === undefined) return null;
  const prompts: EmbeddingPrompts = name.startsWith('embeddinggemma') ? 'gemma-v1' : 'plain';
  return {
    slug,
    provider: 'local',
    name,
    dimensions,
    prompts,
    // On a CPU the cost of an input is its length: the vector of a whole page
    // is built from its beginning, and its passages reach the rest (ADR-034).
    maxInputTokens: 2048,
    floors: prompts === 'gemma-v1' ? gemmaFloors(dimensions) : HOSTED_FLOORS,
    indexKey: `${LOCAL_EMBEDDING_PREFIX}${name}@${String(dimensions)}+${prompts}`,
  };
}

export function isLocalEmbeddingModel(slug: string): boolean {
  return slug.startsWith(LOCAL_EMBEDDING_PREFIX);
}

/** The space of a model's vectors. Every client hands them over at unit length. */
export function embeddingModelSpace(model: EmbeddingModel): EmbeddingSpace {
  return { model: model.indexKey, dimensions: model.dimensions, normalization: 'unit' };
}

/** One text to embed, named by what it is, because a model words the two differently. */
export type EmbeddingInput =
  { kind: 'query'; text: string } | { kind: 'document'; title: string; text: string };

/**
 * The words the model gets. A question and a page carry different prefixes
 * for a model trained that way, and a page always carries its title.
 */
export function wordEmbeddingInput(input: EmbeddingInput, prompts: EmbeddingPrompts): string {
  if (prompts === 'gemma-v1') {
    if (input.kind === 'query') return `task: search result | query: ${input.text.trim()}`;
    const title = input.title.replace(/\s+/gu, ' ').trim();
    return `title: ${title.length === 0 ? 'none' : title} | text: ${input.text.trim()}`;
  }
  return input.kind === 'query' ? input.text : `${input.title}\n\n${input.text}`;
}
