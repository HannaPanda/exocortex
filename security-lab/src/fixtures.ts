/**
 * What the global setup made, handed to every spec through one file in the
 * runner's own tmpfs. It disappears with the runner container: the tokens and
 * cookies in it are synthetic, but nothing about them needs to outlive a run.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import type { LabUserKey } from './lab-http';

export const FIXTURES_PATH = '/tmp/security-lab-fixtures.json';

export interface LabToken {
  id: string;
  secret: string;
}

export interface LabFixtures {
  workspaces: { alpha: string; beta: string };
  /** Cookie headers, one signed-in session per account. */
  sessions: Record<LabUserKey, string>;
  pages: {
    /** Alpha: Root > Shared > Shared Child, Root > Private; Public on its own. */
    alphaRoot: string;
    alphaShared: string;
    alphaSharedChild: string;
    alphaPrivate: string;
    alphaPublic: string;
    betaPrivate: string;
  };
  database: { id: string; rowId: string };
  comment: { id: string; documentId: string };
  attachments: { text: string; svg: string; publicSvg: string };
  /** ownerA's chat and the run it started (ADR-108). */
  conversation: { id: string; runId: string };
  /** ownerA's personal data export (ADR-128). */
  accountExport: { id: string };
  /** ownerA's personal provider connection (ADR-129). */
  aiConnection: { id: string };
  shares: {
    /** Alpha Shared, SUBTREE, READ, to the guest. */
    guestShareId: string;
    /** Alpha Public, a public link. */
    publicToken: string;
  };
  /** ownerA's tokens: what each may do, and where. */
  tokens: {
    read: LabToken;
    propose: LabToken;
    write: LabToken;
    /** write, confined to the subtree under Alpha Shared. */
    confined: LabToken;
    /** write, used over MCP. */
    mcp: LabToken;
  };
}

export function writeFixtures(fixtures: LabFixtures): void {
  writeFileSync(FIXTURES_PATH, JSON.stringify(fixtures), { mode: 0o600 });
}

let cached: LabFixtures | null = null;

export function fixtures(): LabFixtures {
  cached ??= JSON.parse(readFileSync(FIXTURES_PATH, 'utf8')) as LabFixtures;
  return cached;
}
