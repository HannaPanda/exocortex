import { describe, expect, it } from 'vitest';

import { parseEmbeddingModel, wordEmbeddingInput } from './embedding-model';

describe('parseEmbeddingModel (ADR-146)', () => {
  it('leaves a hosted model exactly as it was stored before', () => {
    expect(parseEmbeddingModel('openai/text-embedding-3-small')).toMatchObject({
      provider: 'openrouter',
      dimensions: 1536,
      prompts: 'plain',
      indexKey: 'openai/text-embedding-3-small',
    });
    expect(parseEmbeddingModel('')).toBeNull();
  });

  it('reads a local model, its length and its wording into the key', () => {
    expect(parseEmbeddingModel('local/embeddinggemma-2:270m')).toMatchObject({
      provider: 'local',
      name: 'embeddinggemma-2:270m',
      dimensions: 768,
      indexKey: 'local/embeddinggemma-2:270m@768+gemma-v1',
    });
    expect(parseEmbeddingModel('local/embeddinggemma-2:270m@256')).toMatchObject({
      name: 'embeddinggemma-2:270m',
      dimensions: 256,
      indexKey: 'local/embeddinggemma-2:270m@256+gemma-v1',
    });
    expect(parseEmbeddingModel('local/nomic-embed')).toMatchObject({ prompts: 'plain' });
  });

  it('refuses a length no index exists for, and a name nobody can ask for', () => {
    expect(parseEmbeddingModel('local/embeddinggemma-2:270m@300')).toBeNull();
    expect(parseEmbeddingModel('local/')).toBeNull();
    expect(parseEmbeddingModel('local/a b')).toBeNull();
  });
});

describe('wordEmbeddingInput', () => {
  it('words a question and a page the way EmbeddingGemma was trained', () => {
    expect(wordEmbeddingInput({ kind: 'query', text: ' Backup? ' }, 'gemma-v1')).toBe(
      'task: search result | query: Backup?',
    );
    expect(
      wordEmbeddingInput({ kind: 'document', title: 'Server\nx', text: 'Text' }, 'gemma-v1'),
    ).toBe('title: Server x | text: Text');
    expect(wordEmbeddingInput({ kind: 'document', title: ' ', text: 'Text' }, 'gemma-v1')).toBe(
      'title: none | text: Text',
    );
  });

  it('changes nothing for the others', () => {
    expect(wordEmbeddingInput({ kind: 'query', text: 'a ' }, 'plain')).toBe('a ');
    expect(wordEmbeddingInput({ kind: 'document', title: 'T', text: 'x' }, 'plain')).toBe('T\n\nx');
  });
});
