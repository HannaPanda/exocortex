'use client';

import { type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type WorkspaceDetail } from '@exocortex/contracts';

import { AccountDeletionSettings } from '@/components/settings/account-deletion-settings';
import { AiProviderSettings } from '@/components/settings/ai-provider-settings';
import { AppearanceSettings } from '@/components/settings/appearance-settings';
import { CalendarSettings } from '@/components/settings/calendar-settings';
import { ChatSettings } from '@/components/settings/chat-settings';
import { ConnectionSettings } from '@/components/settings/connection-settings';
import { DataExportSettings } from '@/components/settings/data-export-settings';
import { EditorSettings } from '@/components/settings/editor-settings';
import { ForeignContentSettings } from '@/components/settings/foreign-content-settings';
import { LanguageSettings } from '@/components/settings/language-settings';
import { NotificationSettings } from '@/components/settings/notification-settings';
import { TelegramSettings } from '@/components/settings/telegram-settings';
import {
  WorkspaceAiSettings,
  WorkspaceGeneralSettings,
  WorkspaceMembersSettings,
  WorkspaceMemorySettings,
  WorkspaceOverridesSettings,
  WorkspaceToolsSettings,
} from '@/components/shell/workspace-settings';

import { AdminSettings } from './admin-settings';
import { SETTINGS_SECTION_ICONS } from './section-icons';
import {
  sectionReaches,
  SETTINGS_SECTIONS,
  type SettingsArea,
  type SettingsReader,
  type SettingsSectionId,
} from './sections';
import { useSettingsDialog } from './settings-dialog-context';

/** One group of the dialog, as the reader in front of it may see it. */
export interface SettingsEntry {
  id: SettingsSectionId;
  area: SettingsArea;
  label: string;
  intro: React.ReactNode;
  icon: LucideIcon;
  render: () => React.ReactNode;
}

/**
 * The panels each group shows. They are the components the old settings
 * pages rendered, without the page around them: one implementation, which
 * the dialog hangs in rather than copies (issue #279). A workspace group is
 * handed the workspace the dialog shows; it is only ever asked for once the
 * reader's role there is known, because `sectionReaches` needs it first.
 */
const RENDER: Record<SettingsSectionId, (workspace: WorkspaceDetail | null) => React.ReactNode> = {
  language: () => <LanguageSettings />,
  editor: () => <EditorSettings />,
  appearance: () => <AppearanceSettings />,
  chat: () => <ChatSettings />,
  foreign: () => <ForeignContentSettings />,
  providers: () => <AiProviderSettings />,
  notifications: () => <NotificationSettings />,
  calendars: () => <CalendarSettings />,
  telegram: () => <TelegramSettings />,
  connections: () => <ConnectionSettings />,
  data: () => (
    <div className="flex flex-col gap-10">
      <DataExportSettings />
      <AccountDeletionSettings />
    </div>
  ),
  workspace: (workspace) =>
    workspace === null ? null : <WorkspaceGeneralSettings workspace={workspace} />,
  members: (workspace) =>
    workspace === null ? null : <WorkspaceMembersSettings workspace={workspace} />,
  ai: (workspace) => (workspace === null ? null : <WorkspaceAiSettings workspace={workspace} />),
  tools: (workspace) =>
    workspace === null ? null : <WorkspaceToolsSettings workspace={workspace} />,
  memory: (workspace) =>
    workspace === null ? null : <WorkspaceMemorySettings workspace={workspace} />,
  overrides: (workspace) =>
    workspace === null ? null : <WorkspaceOverridesSettings workspace={workspace} />,
  admin: () => <AdminSettings />,
};

/**
 * The groups this reader may open, in the navigation's order. A group the
 * reader's role does not reach is left out rather than shown and refused,
 * the way the workspace settings left out a tab.
 */
export function useSettingsEntries({
  admin,
  workspace,
}: {
  admin: boolean;
  /** The workspace the dialog shows, once it has loaded. */
  workspace: WorkspaceDetail | null;
}): SettingsEntry[] {
  const t = useTranslations('settings.dialog.sections');
  const { href } = useSettingsDialog();
  const notificationsHref = href('notifications');

  return React.useMemo(() => {
    const reader: SettingsReader = { admin, workspaceRole: workspace?.role ?? null };
    return SETTINGS_SECTIONS.filter((section) => sectionReaches(section.audience, reader)).map(
      (section) => ({
        id: section.id,
        area: section.area,
        label: t(`${section.id}.label`),
        intro: t.rich(`${section.id}.intro`, {
          // Only "Verbindungen" points somewhere: to the group beside it, so
          // the link switches groups instead of leaving the dialog.
          link: (chunks) => (
            <Link href={notificationsHref} replace scroll={false} className="underline">
              {chunks}
            </Link>
          ),
        }),
        icon: SETTINGS_SECTION_ICONS[section.id],
        render: () => RENDER[section.id](workspace),
      }),
    );
  }, [admin, notificationsHref, t, workspace]);
}
