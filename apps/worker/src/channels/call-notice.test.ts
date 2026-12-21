import { describe, expect, it } from 'vitest';

import { type CallApprovalSubject } from '@exocortex/contracts';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { callNotice } from './call-notice';
import { noticeHtml } from './notices';

/**
 * A Telegram notice about an approval of a refused call (issue #427,
 * ADR-141): a button decides exactly the values, so the notice carries them
 * whole, as text, or offers no button.
 */

const t = serverTranslator('de', 'channels');

function subject(args: Record<string, unknown>): CallApprovalSubject {
  return {
    kind: 'call',
    tool: 'mcp_health__log_weight',
    arguments: JSON.stringify(args),
    hash: 'a'.repeat(64),
    call: 2,
    expiresAt: '2026-12-22T10:00:00.000Z',
    external: {
      serverId: 'server-1',
      serverName: 'Health-App',
      toolName: 'log_weight',
      toolTitle: 'Gewicht eintragen',
      fingerprint: 'fp',
    },
  };
}

describe('callNotice', () => {
  it('names the server and the tool, warns, and shows every value whole', () => {
    const notice = callNotice(subject({ kg: 72.4, note: '<a href="x">hier</a>' }), t);
    expect(notice?.complete).toBe(true);
    expect(notice?.lines).toEqual([
      'Werkzeug: Health-App: Gewicht eintragen',
      expect.stringContaining('fremde Inhalte') as string,
      'kg: 72.4',
      'note: <a href="x">hier</a>',
      expect.stringContaining('genau diesen Werten') as string,
    ]);
    // Text, never markup: the notice escapes what a value says.
    const html = noticeHtml({ title: 'Freigabe', lines: notice?.lines ?? [] });
    expect(html).toContain('note: &lt;a href="x"&gt;hier&lt;/a&gt;');
    expect(html).not.toContain('<a href');
  });

  it('offers no button for values it could not show whole', () => {
    const notice = callNotice(subject({ text: 'x'.repeat(600) }), t);
    expect(notice?.complete).toBe(false);
    expect(notice?.lines.join('\n')).not.toContain('xxxx');
    expect(notice?.lines.join('\n')).toContain('im Browser');
  });

  it('is nothing for a call that does not parse, which then takes no button', () => {
    // `noticeButtons` gives a `call` kind that does not parse no button at all.
    expect(callNotice({ kind: 'call', tool: 'x' }, t)).toBeNull();
  });

  it('is nothing for an approval that is no call', () => {
    expect(callNotice({ kind: 'pages', pages: [] }, t)).toBeNull();
    expect(callNotice(null, t)).toBeNull();
  });
});
