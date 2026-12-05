import type {
  AdminOverviewResponse,
  DocumentTreeNode,
  SavedQueryHit,
  Settings,
} from '@exocortex/contracts';

import type { PresenceUser } from '@/components/shell/document-session';
import { presenceColor, SELF_PRESENCE_COLOR } from '@/components/shell/document-session';

/**
 * The styleguide's sample data. Local and deterministic: nothing here is read
 * from an account, a workspace or the API (issue #125), and every id is made
 * up, so a link that is followed lands nowhere real.
 *
 * Timestamps are an offset from the moment the module loads, not a fixed date.
 * The page is prerendered and hydrated later, and a hit shows its age as a
 * relative label: counted from a fixed date, the build would say "vor 4 Tagen"
 * and the browser a week later "vor 11 Tagen", which React reports as a
 * hydration mismatch. Counted from now, both say the same thing.
 */

/**
 * A fixed day for the date fields and the date experiment. Fixed rather than
 * relative: a date field shows the date itself, not an offset, so "today"
 * would change every screenshot at midnight.
 */
export const FIXTURE_DATE = '2026-10-05';
export const FIXTURE_DATE_TIME = `${FIXTURE_DATE}T09:30`;

export const FIXTURE_WORKSPACE_ID = 'dsworkspace000000000000';

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

const STAMP = ago(3 * 24 * 60);

function page(
  id: string,
  title: string,
  parentId: string | null,
  children: DocumentTreeNode[] = [],
  extra: Partial<DocumentTreeNode> = {},
): DocumentTreeNode {
  return {
    id,
    workspaceId: FIXTURE_WORKSPACE_ID,
    parentId,
    type: 'PAGE',
    title,
    icon: null,
    iconColor: null,
    layout: 'narrow',
    overviewMode: 'off',
    coverAttachmentId: null,
    coverPosition: 50,
    coverPreset: null,
    orderKey: id,
    createdById: 'dsuser',
    updatedById: 'dsuser',
    createdAt: STAMP,
    updatedAt: STAMP,
    archivedAt: null,
    children,
    ...extra,
  };
}

/** A small workspace: three levels, a database and a project, one long title. */
export const FIXTURE_TREE: DocumentTreeNode[] = [
  page('dsprojekte', 'Projekte', null, [
    page('dsdiss', 'Dissertation', 'dsprojekte', [
      page('dskap1', 'Kapitel 1: Einleitung', 'dsdiss'),
      page('dskap2', 'Kapitel 2: Methoden und Material der Voruntersuchung', 'dsdiss'),
      page('dslatex', 'Satz', 'dsdiss', [], { type: 'PROJECT' }),
    ]),
    page('dsumzug', 'Umzug', 'dsprojekte', [], { icon: '📦' }),
  ]),
  page('dsnotizen', 'Notizen', null, [], { icon: 'lucide:notebook-pen', iconColor: 'blue' }),
  page('dslesen', 'Leseliste', null, [], { type: 'COLLECTION' }),
];

export const FIXTURE_ACTIVE_ID = 'dskap2';

export const FIXTURE_PRESENCE: PresenceUser[] = [
  {
    clientId: 1,
    name: 'Du Selbst',
    color: SELF_PRESENCE_COLOR,
    self: true,
    ownOther: false,
    device: 'desktop',
  },
  {
    clientId: 2,
    name: 'Mira Albers',
    color: presenceColor('mira'),
    self: false,
    ownOther: false,
    device: 'mobile',
  },
  // Jonas has switched sharing his device type off (issue #297).
  {
    clientId: 3,
    name: 'Jonas Keller',
    color: presenceColor('jonas'),
    self: false,
    ownOther: false,
    device: null,
  },
];

/** You at the desk and on the phone at once (issue #297). */
export const FIXTURE_TWO_DEVICES: PresenceUser[] = [
  FIXTURE_PRESENCE[0]!,
  {
    clientId: 8,
    name: 'Du Selbst',
    color: SELF_PRESENCE_COLOR,
    self: false,
    ownOther: true,
    device: 'mobile',
  },
  FIXTURE_PRESENCE[1]!,
];

function guest(clientId: number, name: string, seed: string): PresenceUser {
  return { clientId, name, color: presenceColor(seed), self: false, ownOther: false, device: null };
}

export const FIXTURE_CROWD: PresenceUser[] = [
  ...FIXTURE_PRESENCE,
  guest(4, 'Aylin Demir', 'aylin'),
  guest(5, 'Ben Okafor', 'ben'),
  guest(6, 'Clara Weiß', 'clara'),
  guest(7, 'David Ruiz', 'david'),
];

function hit(
  documentId: string,
  title: string,
  path: string[],
  snippet: string,
  extra: Partial<SavedQueryHit> = {},
): SavedQueryHit {
  return {
    documentId,
    workspaceId: FIXTURE_WORKSPACE_ID,
    parentId: null,
    title,
    icon: null,
    iconColor: null,
    type: 'PAGE',
    path: path.map((entry, index) => ({ id: `dspath${index}`, title: entry })),
    snippet,
    snippetAttachmentTrust: null,
    rank: 1,
    archivedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

/**
 * Built when a component mounts, not when the module loads: the hits are
 * shown as "vor 2 Stunden", and a timestamp fixed at server start drifts from
 * the one the browser renders against until the two disagree and React
 * throws the server's page away (error #418). Mount it once with
 * `React.useState(fixtureHits)` so the server and the hydrating browser
 * measure from the same moment.
 */
export function fixtureHits(): SavedQueryHit[] {
  return [
    hit(
      'dshit1',
      'Kapitel 2: Methoden',
      ['Projekte', 'Dissertation'],
      'Die <mark>Messreihe</mark> wurde an drei Tagen wiederholt, jeweils zur selben Uhrzeit.',
      { updatedAt: ago(120) },
    ),
    hit(
      'dshit2',
      'Laborbuch März',
      ['Notizen'],
      'Zweite <mark>Messreihe</mark> verworfen: Temperatur im Raum zu hoch.',
      { icon: 'lucide:flask-conical', iconColor: 'green', updatedAt: ago(26 * 60) },
    ),
    hit('dshit3', 'Geräteliste', [], 'Waage, Thermometer, zwei Stative.', {
      type: 'COLLECTION',
      archivedAt: STAMP,
    }),
  ];
}

export const FIXTURE_OVERVIEW: AdminOverviewResponse = {
  userCount: 7,
  adminCount: 1,
  workspaceCount: 4,
  documentCount: 1284,
  attachmentCount: 312,
  aiRunsLast24h: 46,
  aiCostLast24hMicroUsd: 1_830_000,
  aiModelCount: 12,
  enabledAiModelCount: 5,
  apiTokenCount: 3,
};

/**
 * The settings the layout shows, one of each kind of control, in two groups.
 * None of them is a key the settings pattern uses: a row's input id is derived
 * from its key, and one page must not carry the same id twice.
 */
export const FIXTURE_SETTING_GROUPS = {
  ai: {
    'ai.enabled': true,
    'ai.defaultModelSlug': null,
    'ai.untrustedContentPolicy': 'guarded',
    'ai.timeoutMs': 180_000,
  },
  search: {
    'search.semanticEnabled': true,
    'search.semanticWeightPercent': 50,
  },
} satisfies Record<string, Partial<Settings>>;
