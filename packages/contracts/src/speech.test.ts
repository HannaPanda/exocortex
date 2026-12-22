import { describe, expect, it } from 'vitest';

import {
  connectionPurposesFor,
  INFERENCE_POLICIES,
  INFERENCE_PURPOSES,
  USER_CONNECTION_PURPOSES,
  WORKSPACE_CONNECTION_PURPOSES,
} from './inference-connections';
import { settingsSchema } from './settings';
import { speechConsentCovers, speechRequestSchema, type SpeechTerms } from './speech';
import { speakableText, splitSpeech } from './speech-text';

describe('speakableText', () => {
  it('leaves code out and keeps the words of links and emphasis', () => {
    expect(
      speakableText(
        '# Titel\n\nEin **fetter** Satz mit [Link](https://a.example/x) und `code`.\n\n```ts\nconst geheim = 1;\n```\n\nEnde',
      ),
    ).toBe('Titel.\nEin fetter Satz mit Link und code.\nEnde');
  });

  it('reads lists, tasks and quotes as sentences', () => {
    expect(speakableText('- [x] Milch\n2. Brot!\n\n> Zitat\n> weiter')).toBe(
      'Milch.\n2. Brot!\nZitat weiter',
    );
  });

  it('reads a table by its cells and skips the rule', () => {
    expect(speakableText('| Tag | Wer |\n| --- | :-: |\n| Mo | Ada |')).toBe('Tag, Wer.\nMo, Ada.');
  });

  it('keeps underscores inside words, arithmetic and page references', () => {
    expect(speakableText('snake_case_name, 2 * 3 * 4 und [[Seite|Name]] und [[Plan]]')).toBe(
      'snake_case_name, 2 * 3 * 4 und Name und Plan',
    );
  });

  it('answers nothing for text without a word', () => {
    expect(speakableText('```\nnur code\n```\n---\n🙂')).toBe('');
    // In a quote, under a list item, and as the item itself.
    expect(speakableText('> ```\n> geheim\n> ```\n> Zitat')).toBe('Zitat');
    expect(speakableText('- Punkt\n    - Tiefer\n      ```sh\n      geheim\n      ```\nEnde')).toBe(
      'Punkt.\nTiefer.\nEnde',
    );
    expect(speakableText('1. ```\n   geheim\n   ```\nEnde')).toBe('Ende');
    // Code in one line opens no block, and a block ends at its own marker.
    expect(speakableText('Vorher.\n```a = 1```\nDanach.')).toContain('Danach.');
    expect(speakableText('~~~\n```\nx\n~~~\nDanach.')).toBe('Danach.');
    expect(speakableText('````md\n```\nx\n```\n````\nDanach.')).toBe('Danach.');
  });

  it('reads an address by its host only', () => {
    expect(speakableText('Siehe https://www.example.org/pfad?x=1 bitte')).toBe(
      'Siehe example.org bitte',
    );
  });

  it('stays fast on hostile input', () => {
    const start = performance.now();
    speakableText('[['.repeat(50_000));
    speakableText('*a '.repeat(50_000));
    speakableText('![' + 'a'.repeat(100_000));
    speakableText('<'.repeat(100_000));
    speakableText(`|${'-'.repeat(50_000)}x`);
    speakableText('- '.repeat(50_000));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('splitSpeech', () => {
  it('cuts at sentences, the first piece short, and loses nothing', () => {
    const text = Array.from({ length: 60 }, (_, index) => `Das ist Satz ${String(index)}.`).join(
      ' ',
    );
    const parts = splitSpeech(text, 60, 200);
    expect(parts[0]?.length).toBeLessThanOrEqual(60);
    expect(parts.every((part) => part.length <= 200 && part.endsWith('.'))).toBe(true);
    expect(parts.join(' ')).toBe(text);
  });

  it('cuts a text without a break, and never inside a character', () => {
    const parts = splitSpeech('😀'.repeat(50), 9, 9);
    expect(parts.join('')).toBe('😀'.repeat(50));
    expect(parts.some((part) => /\p{Surrogate}/u.test(part))).toBe(false);
  });

  it('answers nothing for nothing', () => {
    expect(splitSpeech('  ', 10, 10)).toEqual([]);
  });
});

describe('the consent', () => {
  const own: SpeechTerms = { provider: 'elevenlabs', model: 'm', account: 'USER' };
  const server: SpeechTerms = { ...own, account: 'SYSTEM' };

  it('covers the account it named and no other', () => {
    expect(speechConsentCovers(server, own)).toBe(false);
    expect(speechConsentCovers(own, server)).toBe(false);
    expect(speechConsentCovers(own, own)).toBe(true);
    expect(speechConsentCovers(null, own)).toBe(false);
  });

  it('ends with another model', () => {
    expect(speechConsentCovers(server, { ...server, model: 'n' })).toBe(false);
  });
});

describe('who speaks', () => {
  it('ElevenLabs serves speech and nothing else, and nobody else serves it', () => {
    expect(connectionPurposesFor('elevenlabs')).toEqual(['speech']);
    for (const provider of ['openrouter', 'synthetic', 'cline']) {
      expect(connectionPurposesFor(provider)).toEqual(USER_CONNECTION_PURPOSES);
      expect(connectionPurposesFor(provider)).not.toContain('speech');
    }
    expect(WORKSPACE_CONNECTION_PURPOSES).not.toContain('speech');
    expect(INFERENCE_PURPOSES).toContain('speech');
    expect(INFERENCE_POLICIES.speech).toEqual(['USER', 'SYSTEM']);
  });

  it('is off until somebody switches it on', () => {
    expect(settingsSchema.parse({})['ai.speechAllowed']).toBe(false);
  });
});

describe('speechRequestSchema', () => {
  it('takes a run or a text, never both', () => {
    const runId = 'run0000000000000001';
    const workspaceId = 'ws00000000000000001';
    expect(speechRequestSchema.parse({ runId })).toEqual({ runId, part: 0 });
    expect(speechRequestSchema.safeParse({ workspaceId, text: 'Hallo' }).success).toBe(true);
    expect(speechRequestSchema.safeParse({ runId, workspaceId, text: 'Hallo' }).success).toBe(
      false,
    );
    expect(speechRequestSchema.safeParse({ text: 'Hallo' }).success).toBe(false);
    expect(speechRequestSchema.safeParse({ runId, voiceId: '../../x' }).success).toBe(false);
  });
});
