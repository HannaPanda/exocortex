import { describe, expect, it } from 'vitest';

import { normalizeChannelPairingCode } from '@exocortex/contracts';

import { parseChannelCommand, partsForDelivery, splitMessage, TELEGRAM_MAX_PARTS } from './text';

describe('splitMessage', () => {
  it('leaves a short text whole', () => {
    expect(splitMessage('  kurz  ', 100)).toEqual(['kurz']);
  });

  it('cuts at a blank line before a line break before a space', () => {
    const text = `${'a'.repeat(60)}\n\n${'b'.repeat(30)}\n${'c'.repeat(30)}`;
    expect(splitMessage(text, 100)).toEqual([
      'a'.repeat(60),
      `${'b'.repeat(30)}\n${'c'.repeat(30)}`,
    ]);
  });

  it('cuts hard where there is no place to cut, never inside a surrogate pair', () => {
    const text = `${'x'.repeat(9)}😀${'y'.repeat(20)}`;
    const parts = splitMessage(text, 10);
    expect(parts.join('')).toBe(text);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(10);
      expect(/[\uD800-\uDBFF]$/.test(part)).toBe(false);
    }
  });

  it('never makes a part longer than the limit', () => {
    const text = Array.from({ length: 500 }, (_, index) => `Wort${index}`).join(' ');
    for (const part of splitMessage(text, 120)) expect(part.length).toBeLessThanOrEqual(120);
  });
});

describe('partsForDelivery', () => {
  it('numbers the parts of a long answer and stays under Telegram’s limit', () => {
    const parts = partsForDelivery('Satz. '.repeat(1500), 'Rest im Browser');
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]?.startsWith(`(1/${parts.length})\n`)).toBe(true);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(4096);
  });

  it('stops after the last part it may send and points at the browser', () => {
    const parts = partsForDelivery('Satz. '.repeat(20_000), 'Rest im Browser');
    expect(parts).toHaveLength(TELEGRAM_MAX_PARTS);
    expect(parts.at(-1)?.endsWith('Rest im Browser')).toBe(true);
  });

  it('sends plain text unchanged: no markup to escape, nothing to inject', () => {
    expect(partsForDelivery('<b>fett</b> & *stern* _x_', '')).toEqual([
      '<b>fett</b> & *stern* _x_',
    ]);
  });
});

describe('parseChannelCommand', () => {
  it('reads the commands with and without the bot name', () => {
    expect(parseChannelCommand('/start ABCD-2345')).toEqual({
      name: 'start',
      argument: 'ABCD-2345',
    });
    expect(parseChannelCommand('/start')).toEqual({ name: 'start', argument: null });
    expect(parseChannelCommand('/status@eXocortex_bot')).toEqual({ name: 'status' });
    expect(parseChannelCommand('/cancel')).toEqual({ name: 'cancel' });
    expect(parseChannelCommand('/new')).toEqual({ name: 'new' });
    expect(parseChannelCommand('/HELP')).toEqual({ name: 'help' });
  });

  it('knows an unknown command from ordinary text', () => {
    expect(parseChannelCommand('/rm -rf')).toEqual({ name: 'unknown' });
    expect(parseChannelCommand('Hallo')).toBeNull();
  });
});

describe('normalizeChannelPairingCode', () => {
  it('reads a code the way a person types it back', () => {
    expect(normalizeChannelPairingCode('abcd-2345')).toBe('ABCD2345');
    expect(normalizeChannelPairingCode('ABCD 2345')).toBe('ABCD2345');
    expect(normalizeChannelPairingCode('OIL12345')).toBe('01112345');
  });

  it('refuses anything that cannot be a code', () => {
    expect(normalizeChannelPairingCode('ABC')).toBeNull();
    expect(normalizeChannelPairingCode('ABCDEFGHU')).toBeNull();
    expect(normalizeChannelPairingCode('ABCD234U')).toBeNull();
    expect(normalizeChannelPairingCode('ABCD234!')).toBeNull();
  });
});
