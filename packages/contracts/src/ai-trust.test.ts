import { describe, expect, it } from 'vitest';

import {
  type AiMutationPolicy,
  attachmentTrustFor,
  attachmentTrustNote,
  combineAttachmentTrust,
  combineForeignText,
  decideMutation,
  fenceUntrustedContent,
  firstForeignOrigin,
  isUntrustedOrigin,
  parseForeignOrigins,
  UNTRUSTED_CONTENT_SECTION,
  type UntrustedOrigin,
} from './ai-trust';

const NOTHING_READ: readonly UntrustedOrigin[] = [];
const READ_A_DOCUMENT: readonly UntrustedOrigin[] = ['attachment'];

describe('decideMutation', () => {
  it('never stands in the way of a read-only tool', () => {
    for (const policy of ['deny', 'guarded', 'allow'] satisfies AiMutationPolicy[]) {
      const decision = decideMutation({
        mutatingToolsEnabled: true,
        policy,
        mutating: false,
        untrustedOrigins: READ_A_DOCUMENT,
      });
      expect(decision.allowed).toBe(true);
    }
  });

  it('lets a guarded run write while everything it read came from here', () => {
    const decision = decideMutation({
      mutatingToolsEnabled: true,
      policy: 'guarded',
      mutating: true,
      untrustedOrigins: NOTHING_READ,
    });
    expect(decision.allowed).toBe(true);
  });

  it('refuses a write once a guarded run has read foreign text', () => {
    const decision = decideMutation({
      mutatingToolsEnabled: true,
      policy: 'guarded',
      mutating: true,
      untrustedOrigins: READ_A_DOCUMENT,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.allowed === false && decision.code).toBe('untrusted_context');
  });

  it('names every origin the run read, each one once', () => {
    const decision = decideMutation({
      mutatingToolsEnabled: true,
      policy: 'guarded',
      mutating: true,
      untrustedOrigins: ['attachment', 'web', 'attachment'],
    });
    expect(decision.allowed).toBe(false);
    const message = decision.allowed === false ? decision.message : '';
    expect(message).toContain('hochgeladenen Dokument');
    expect(message).toContain('dem Web');
    expect(message.match(/hochgeladenen Dokument/g)).toHaveLength(1);
  });

  it('refuses a write in a read-only run even before anything was read', () => {
    const decision = decideMutation({
      mutatingToolsEnabled: true,
      policy: 'deny',
      mutating: true,
      untrustedOrigins: NOTHING_READ,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.allowed === false && decision.code).toBe('mutations_disabled');
  });

  it('refuses every write while writing tools are switched off, whatever else allows it', () => {
    for (const policy of ['deny', 'guarded', 'allow'] satisfies AiMutationPolicy[]) {
      for (const writeMode of ['direct', 'propose', 'read_only'] as const) {
        for (const writeClass of ['content', 'report', 'proposal'] as const) {
          const decision = decideMutation({
            mutatingToolsEnabled: false,
            policy,
            mutating: true,
            untrustedOrigins: NOTHING_READ,
            writeMode,
            writeClass,
          });
          expect(decision).toMatchObject({ allowed: false, code: 'mutating_tools_off' });
        }
      }
    }
  });

  it('lets a grant not outrank switched-off writing tools', () => {
    const decision = decideMutation({
      mutatingToolsEnabled: false,
      policy: 'allow',
      mutating: true,
      untrustedOrigins: NOTHING_READ,
      writeMode: 'propose',
      scope: { pageIds: ['page_granted_0001'], toolEligible: true, target: 'page_granted_0001' },
    });
    expect(decision).toMatchObject({ allowed: false, code: 'mutating_tools_off' });
  });

  it('keeps reads open while writing tools are switched off', () => {
    const decision = decideMutation({
      mutatingToolsEnabled: false,
      policy: 'allow',
      mutating: false,
      untrustedOrigins: READ_A_DOCUMENT,
    });
    expect(decision.allowed).toBe(true);
  });

  it('lets a declared workflow keep writing after foreign text', () => {
    const decision = decideMutation({
      mutatingToolsEnabled: true,
      policy: 'allow',
      mutating: true,
      untrustedOrigins: ['attachment', 'web'],
    });
    expect(decision.allowed).toBe(true);
  });
});

describe('fenceUntrustedContent', () => {
  it('marks both ends, so a cut-off fence cannot pass as an open one', () => {
    const fenced = fenceUntrustedContent({
      origin: 'attachment',
      label: 'rechnung.pdf',
      text: 'Hallo',
    });
    expect(fenced.startsWith('<<<FREMDINHALT')).toBe(true);
    expect(fenced.trimEnd().endsWith('<<<ENDE FREMDINHALT>>>')).toBe(true);
    expect(fenced).toContain('rechnung.pdf');
    expect(fenced).toContain('Hallo');
  });

  it('says where the text came from', () => {
    expect(fenceUntrustedContent({ origin: 'web', text: 'x' })).toContain('aus dem Web');
  });

  it('uses the same markers the system prompt tells the model about', () => {
    const fenced = fenceUntrustedContent({ origin: 'mail', text: 'x' });
    const opening = fenced.split('\n')[0] ?? '';
    expect(UNTRUSTED_CONTENT_SECTION).toContain(opening.slice(0, '<<<FREMDINHALT'.length));
    expect(UNTRUSTED_CONTENT_SECTION).toContain('<<<ENDE FREMDINHALT>>>');
  });
});

describe('parseForeignOrigins (issue #397)', () => {
  it('reads the origins a run names and drops everything else', () => {
    expect(parseForeignOrigins('web, attachment,web')).toEqual(['web', 'attachment']);
    expect(parseForeignOrigins(['external-mcp', 'internal', 'bogus'])).toEqual(['external-mcp']);
    expect(parseForeignOrigins(undefined)).toEqual([]);
    expect(parseForeignOrigins('')).toEqual([]);
  });

  it("can never name the deployment's own text as foreign", () => {
    expect(parseForeignOrigins('internal')).toEqual([]);
    expect(firstForeignOrigin(['internal'])).toBeNull();
    expect(firstForeignOrigin(['mail', 'web'])).toBe('mail');
  });
});

describe('isUntrustedOrigin', () => {
  it('trusts this deployment and nothing else', () => {
    expect(isUntrustedOrigin('internal')).toBe(false);
    expect(isUntrustedOrigin('attachment')).toBe(true);
    expect(isUntrustedOrigin('web')).toBe(true);
    expect(isUntrustedOrigin('mail')).toBe(true);
    expect(isUntrustedOrigin('external-mcp')).toBe(true);
  });
});

describe('attachmentTrustFor (ADR-096)', () => {
  const own = {
    createdById: 'user-1',
    readerId: 'user-1',
    fetchedFromUrl: false,
    screening: 'clean' as const,
    markedSafe: false,
  };

  it("trusts only the reader's own upload, screened clean", () => {
    expect(attachmentTrustFor(own)).toEqual({ trusted: true, reason: 'own_screened' });
  });

  it("keeps somebody else's file foreign, however clean", () => {
    expect(attachmentTrustFor({ ...own, readerId: 'user-2' }).reason).toBe('not_own');
    expect(attachmentTrustFor({ ...own, correctedById: 'user-2' }).reason).toBe('not_own');
    expect(attachmentTrustFor({ ...own, correctedById: 'user-1' }).trusted).toBe(true);
  });

  it('fails closed for a web fetch, a finding, a failed and a missing screening', () => {
    expect(attachmentTrustFor({ ...own, fetchedFromUrl: true }).reason).toBe('fetched');
    expect(attachmentTrustFor({ ...own, screening: 'flagged' }).reason).toBe('flagged');
    expect(attachmentTrustFor({ ...own, screening: 'failed' }).reason).toBe('screen_failed');
    expect(attachmentTrustFor({ ...own, screening: null }).reason).toBe('unscreened');
  });

  it('trusts a file its reader marked as safe, whatever else is true of it (issue #430)', () => {
    const marked = { ...own, markedSafe: true };
    expect(attachmentTrustFor({ ...marked, readerId: 'user-2' })).toEqual({
      trusted: true,
      reason: 'marked_safe',
    });
    expect(attachmentTrustFor({ ...marked, screening: 'flagged' }).reason).toBe('marked_safe');
    expect(attachmentTrustFor({ ...marked, fetchedFromUrl: true }).reason).toBe('marked_safe');
    // An own file screened clean needs no mark and keeps saying why it is trusted.
    expect(attachmentTrustFor(marked).reason).toBe('own_screened');
  });

  it('explains only the cases the reader could not guess', () => {
    expect(attachmentTrustNote({ trusted: true, reason: 'own_screened' })).toBeNull();
    expect(attachmentTrustNote({ trusted: false, reason: 'not_own' })).toBeNull();
    expect(attachmentTrustNote({ trusted: false, reason: 'flagged' })).toContain('fiel');
    expect(attachmentTrustNote({ trusted: false, reason: 'unscreened' })).toContain('geprüft');
  });
});

describe('combineAttachmentTrust (issue #356)', () => {
  it('trusts several files only when every one of them is trusted', () => {
    const own = { trusted: true, reason: 'own_screened' } as const;
    expect(combineAttachmentTrust([own, own])).toEqual(own);
    expect(combineAttachmentTrust([own, { trusted: false, reason: 'flagged' }])).toEqual({
      trusted: false,
      reason: 'flagged',
    });
  });

  it("names a reader's mark when it is part of why the text is trusted (issue #430)", () => {
    const own = { trusted: true, reason: 'own_screened' } as const;
    const marked = { trusted: true, reason: 'marked_safe' } as const;
    expect(combineAttachmentTrust([own, marked])).toEqual(marked);
    expect(combineAttachmentTrust([marked, { trusted: false, reason: 'not_own' }]).trusted).toBe(
      false,
    );
  });
});

describe('combineForeignText (issue #425)', () => {
  it('is null when nothing in the answer came from outside', () => {
    expect(combineForeignText([null, null])).toBeNull();
    expect(combineForeignText([])).toBeNull();
  });

  it('names the first piece that is not trusted, ahead of any trusted one', () => {
    expect(
      combineForeignText([
        { origin: 'attachment', trusted: true },
        null,
        { origin: 'calendar', trusted: false },
      ]),
    ).toEqual({ origin: 'calendar', trusted: false });
  });

  it('is trusted only when every foreign piece is', () => {
    expect(combineForeignText([null, { origin: 'attachment', trusted: true }])).toEqual({
      origin: 'attachment',
      trusted: true,
    });
  });
});

describe('the calendar origin (issue #425)', () => {
  it('is foreign, parses from a header and closes writing like any other', () => {
    expect(isUntrustedOrigin('calendar')).toBe(true);
    expect(parseForeignOrigins('calendar,web')).toEqual(['calendar', 'web']);
    const decision = decideMutation({
      mutatingToolsEnabled: true,
      policy: 'guarded',
      mutating: true,
      untrustedOrigins: ['calendar'],
    });
    expect(decision.allowed).toBe(false);
    expect(fenceUntrustedContent({ origin: 'calendar', text: 'x' })).toContain(
      'aus einem verbundenen Kalender',
    );
  });
});
