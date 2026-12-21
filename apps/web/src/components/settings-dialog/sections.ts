/**
 * The groups of the settings dialog, and the address that opens one (issue #279).
 *
 * One list, read by everything that has to agree on it: the dialog draws its
 * navigation from it, the palette offers one command per entry, the redirects
 * of the old settings pages map onto it, and `check-palette-coverage.mjs`
 * reads the ids out of this file to demand a name and search words for each.
 * A new setting is placed in one of these groups, or a new group is added
 * here; it never gets a page of its own (docs/admin.md, "Where a new setting
 * goes").
 *
 * No `'use client'`: the redirect pages read these on the server, and a
 * constant exported from a client module arrives there as a reference rather
 * than the value.
 */

/** The query parameter the dialog opens from: `?einstellungen=language`. */
export const SETTINGS_PARAM = 'einstellungen';

export type SettingsArea = 'account' | 'workspace' | 'admin';

/**
 * Who sees a group. `everyone` and `admin` are the account's own role; the
 * workspace levels are the reader's role in the workspace the dialog shows,
 * the same bars the API holds the routes behind.
 */
export type SettingsAudience =
  'everyone' | 'workspaceMember' | 'workspaceAdmin' | 'workspaceOwner' | 'admin';

export interface SettingsSection {
  /**
   * English and stable, because it is an address: the same in every locale
   * (ADR-062), in bookmarks, in a link somebody pasted. It is also the key of
   * the group's words in the catalogue.
   */
  readonly id: string;
  readonly area: SettingsArea;
  readonly audience: SettingsAudience;
}

/** In the order the navigation shows them. */
export const SETTINGS_SECTIONS = [
  { id: 'language', area: 'account', audience: 'everyone' },
  { id: 'editor', area: 'account', audience: 'everyone' },
  { id: 'appearance', area: 'account', audience: 'everyone' },
  { id: 'chat', area: 'account', audience: 'everyone' },
  // What counts as foreign for one's own AI runs, and one's marks on it (issue #430):
  // a mark is a person's and spans every workspace, so it is not a workspace's group.
  { id: 'foreign', area: 'account', audience: 'everyone' },
  // One's own AI provider keys (issue #406): a key is a person's, not a workspace's.
  { id: 'providers', area: 'account', audience: 'everyone' },
  { id: 'notifications', area: 'account', audience: 'everyone' },
  // One's own CalDAV calendars (issue #379): a login is a person's, not a workspace's.
  { id: 'calendars', area: 'account', audience: 'everyone' },
  // One's own Telegram chat as a way into the chat (issue #211): a messenger account is a person's.
  { id: 'telegram', area: 'account', audience: 'everyone' },
  { id: 'connections', area: 'account', audience: 'everyone' },
  // What the deployment keeps about the account, and the export of it (issue #150).
  { id: 'data', area: 'account', audience: 'everyone' },
  // The bars the workspace settings' tabs had, and the API has behind them:
  // the member list and the invitations take an administrator, the foreign
  // MCP servers the owner (ADR-086); the rest is readable by every member.
  { id: 'workspace', area: 'workspace', audience: 'workspaceMember' },
  { id: 'members', area: 'workspace', audience: 'workspaceAdmin' },
  { id: 'ai', area: 'workspace', audience: 'workspaceMember' },
  { id: 'tools', area: 'workspace', audience: 'workspaceOwner' },
  { id: 'memory', area: 'workspace', audience: 'workspaceMember' },
  { id: 'overrides', area: 'workspace', audience: 'workspaceMember' },
  { id: 'admin', area: 'admin', audience: 'admin' },
] as const satisfies readonly SettingsSection[];

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id'];

/**
 * Which dialog group shows a group of the workspace's overridable settings
 * (issue #374). The settings used to sit in one group of their own, with a
 * row of tabs inside it, one of them called "KI" beside the dialog's own
 * "KI": a third level, and the assistant's terms in two places. Now the
 * assistant's settings stand in "KI" beside its key and its rule pages, the
 * memory's in "Gedächtnis" beside the switch that makes a workspace the
 * memory, and every other group of settings in "Weitere Einstellungen", one
 * heading each. A settings group nobody named here lands there too, so a new
 * one is never without a place.
 */
const SETTING_GROUP_SECTIONS: Readonly<Record<string, SettingsSectionId>> = {
  ai: 'ai',
  memory: 'memory',
};

/** The dialog group that shows the workspace settings of `group` (`ai.*` is `ai`). */
export function settingsSectionOfGroup(group: string): SettingsSectionId {
  return SETTING_GROUP_SECTIONS[group] ?? 'overrides';
}

export const SETTINGS_AREAS: readonly SettingsArea[] = ['account', 'workspace', 'admin'];

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

/** What decides which groups somebody sees. */
export interface SettingsReader {
  /** Whether the account administers the deployment. */
  admin: boolean;
  /** The reader's role in the workspace the dialog shows, `null` for none. */
  workspaceRole: string | null;
}

const WORKSPACE_ADMIN_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN']);

/** Whether `reader` may see a group meant for `audience`. */
export function sectionReaches(audience: SettingsAudience, reader: SettingsReader): boolean {
  switch (audience) {
    case 'everyone':
      return true;
    case 'admin':
      return reader.admin;
    case 'workspaceMember':
      return reader.workspaceRole !== null;
    case 'workspaceAdmin':
      return reader.workspaceRole !== null && WORKSPACE_ADMIN_ROLES.has(reader.workspaceRole);
    case 'workspaceOwner':
      return reader.workspaceRole === 'OWNER';
  }
}

/**
 * What the dialog was asked to show: a group, the open dialog with none
 * chosen yet (`?einstellungen=`, the phone's list), or nothing.
 */
export type SettingsRequest = { open: false } | { open: true; section: SettingsSectionId | null };

export function settingsRequestOf(search: {
  get: (name: string) => string | null;
}): SettingsRequest {
  const value = search.get(SETTINGS_PARAM);
  if (value === null) return { open: false };
  return { open: true, section: isSettingsSectionId(value) ? value : null };
}

/**
 * `location` with the dialog at `section`, or without it for `null`; every
 * other parameter and the fragment stay. An empty string opens the dialog
 * with no group chosen.
 */
export function settingsAddress(
  location: { pathname: string; search: string; hash?: string },
  section: SettingsSectionId | '' | null,
): string {
  const params = new URLSearchParams(location.search);
  if (section === null) params.delete(SETTINGS_PARAM);
  else params.set(SETTINGS_PARAM, section);
  const query = params.toString();
  return `${location.pathname}${query === '' ? '' : `?${query}`}${location.hash ?? ''}`;
}

/**
 * Where the old settings pages send a browser that still knows them. They
 * are not inside a workspace, so they land on `/arbeitsbereich`, which opens
 * the first one and carries the parameter along.
 */
export function accountSettingsRedirect(section: SettingsSectionId): string {
  return `/arbeitsbereich?${SETTINGS_PARAM}=${section}`;
}

/**
 * The groups the five tabs of the old workspace settings page became, by the
 * tab's `?tab=` value. Only "general" was renamed: it is "workspace" now,
 * because "general" means nothing in a list that also holds the account.
 */
const WORKSPACE_TAB_SECTIONS: Readonly<Record<string, SettingsSectionId>> = {
  general: 'workspace',
  members: 'members',
  ai: 'ai',
  tools: 'tools',
  overrides: 'overrides',
};

/**
 * Where `/arbeitsbereich/:x/einstellungen` sends a browser that still knows
 * it: the workspace's own start page with the dialog open at the group the
 * tab became, or at "Allgemein" for no tab or one that never existed.
 */
export function workspaceSettingsRedirect(workspaceId: string, tab: string | null): string {
  const section = (tab === null ? undefined : WORKSPACE_TAB_SECTIONS[tab]) ?? 'workspace';
  return `/arbeitsbereich/${encodeURIComponent(workspaceId)}?${SETTINGS_PARAM}=${section}`;
}
