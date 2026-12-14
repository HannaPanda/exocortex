import { describe, expect, it } from 'vitest';

import { type PrismaClient } from '@exocortex/database';

import {
  detectMessageWriting,
  formatReplyLanguageSection,
  replyLanguageMessage,
} from './answer-rules';

describe('formatReplyLanguageSection', () => {
  it("lets the person's latest message decide, not the prompt's own language (issue #215)", () => {
    const section = formatReplyLanguageSection('de', null);

    expect(section).toContain('## Antwortsprache');
    expect(section).toContain('in der Sprache der letzten Nachricht der Person');
    expect(section).toContain('nicht in der Sprache dieser Anweisungen');
    expect(section).toContain('wechselt sie die Sprache, wechselst du mit');
  });

  it('puts an explicit request first', () => {
    expect(formatReplyLanguageSection('de', null)).toContain(
      'ausdrücklich um eine Sprache gebeten',
    );
  });

  it('names the interface language only as the fallback, as a word', () => {
    expect(formatReplyLanguageSection('fr', null)).toContain(
      'ihre Oberflächensprache: Französisch.',
    );
    expect(formatReplyLanguageSection('pt-BR', null)).toContain(
      'ihre Oberflächensprache: Portugiesisch (Brasilien).',
    );
  });

  it('keeps page writing out of the rule', () => {
    expect(formatReplyLanguageSection('de', null)).toContain('Das gilt für deine Antwort im Chat.');
  });

  it('names the language of a Japanese question about German pages', () => {
    const section = formatReplyLanguageSection(
      'de',
      '「Exocortex selbst hosten」と「Betriebsnotizen」のページには何が書いてありますか？',
    );

    expect(section).toContain(
      'Die letzte Nachricht der Person ist auf Japanisch geschrieben. Antworte auf Japanisch',
    );
    expect(section).toContain('außer sie bittet ausdrücklich um eine andere Sprache.');
  });

  it('adds nothing for a Latin-script message', () => {
    expect(formatReplyLanguageSection('de', 'Que montre le dessin ?')).not.toContain(
      'Die letzte Nachricht der Person ist',
    );
  });
});

describe('detectMessageWriting', () => {
  it('tells Japanese from Chinese by the kana', () => {
    expect(detectMessageWriting('この図に何が描かれていますか')).toEqual({
      kind: 'language',
      language: 'ja',
    });
    expect(detectMessageWriting('请描述这张图片')).toEqual({ kind: 'language', language: 'zh' });
  });

  it('names Korean, Greek, Thai and Hebrew', () => {
    expect(detectMessageWriting('이 페이지에 무엇이 있나요?')).toEqual({
      kind: 'language',
      language: 'ko',
    });
    expect(detectMessageWriting('Τι γράφει αυτή η σελίδα;')).toEqual({
      kind: 'language',
      language: 'el',
    });
    expect(detectMessageWriting('หน้านี้เขียนว่าอะไร')).toEqual({
      kind: 'language',
      language: 'th',
    });
    expect(detectMessageWriting('מה כתוב בדף הזה?')).toEqual({ kind: 'language', language: 'he' });
  });

  it('names only the script where it does not decide the language', () => {
    expect(detectMessageWriting('Что написано на этой странице?')).toEqual({
      kind: 'script',
      script: 'kyrillisch',
    });
    expect(detectMessageWriting('ماذا تقول هذه الصفحة؟')).toEqual({
      kind: 'script',
      script: 'arabisch',
    });
  });

  it('leaves Latin-script messages and quoted names to the model', () => {
    expect(detectMessageWriting('Was steht auf dieser Seite?')).toBeNull();
    expect(detectMessageWriting('Answer in English, please.')).toBeNull();
    expect(
      detectMessageWriting('Was bedeutet der Titel 「日本」 auf meiner Seite über Reisen?'),
    ).toBeNull();
  });

  it('does not count an address or a code span', () => {
    expect(detectMessageWriting('https://例え.jp/ページ')).toBeNull();
    expect(detectMessageWriting('Was macht `ファイル名` hier?')).toBeNull();
  });
});

describe('replyLanguageMessage', () => {
  function prismaWith(locale: string | null): PrismaClient {
    const user = { findUnique: () => Promise.resolve({ locale }) };
    return { user } as unknown as PrismaClient;
  }

  it('reads the latest message of the person, not an earlier one', async () => {
    const message = await replyLanguageMessage({
      prisma: prismaWith(null),
      userId: 'user_1',
      conversation: [
        { role: 'user', content: 'Was steht hier?' },
        { role: 'assistant', content: 'Eine Liste.' },
        { role: 'user', content: '请用中文总结一下' },
      ],
    });

    expect(message.role).toBe('system');
    expect(message.content).toContain('ist auf Chinesisch geschrieben');
    expect(message.content).toContain('ihre Oberflächensprache: Deutsch.');
  });

  it('takes the fallback from the account', async () => {
    const message = await replyLanguageMessage({
      prisma: prismaWith('en'),
      userId: 'user_1',
      conversation: [{ role: 'user', content: 'https://exocortex.app/x' }],
    });

    expect(message.content).toContain('ihre Oberflächensprache: Englisch.');
    expect(message.content).not.toContain('Die letzte Nachricht der Person ist');
  });
});
