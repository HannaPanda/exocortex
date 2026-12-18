import {
  BellIcon,
  BrainIcon,
  CalendarIcon,
  DownloadIcon,
  EyeIcon,
  KeyIcon,
  KeyRoundIcon,
  LanguagesIcon,
  type LucideIcon,
  MessageSquareTextIcon,
  PenLineIcon,
  PlugIcon,
  SendIcon,
  Settings2Icon,
  ShieldIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  UsersIcon,
} from 'lucide-react';

import { type SettingsSectionId } from './sections';

/** The icon of each group, shared with the palette commands that open them. */
export const SETTINGS_SECTION_ICONS: Record<SettingsSectionId, LucideIcon> = {
  language: LanguagesIcon,
  editor: PenLineIcon,
  appearance: EyeIcon,
  chat: MessageSquareTextIcon,
  providers: KeyRoundIcon,
  notifications: BellIcon,
  calendars: CalendarIcon,
  telegram: SendIcon,
  connections: KeyIcon,
  data: DownloadIcon,
  workspace: Settings2Icon,
  members: UsersIcon,
  ai: SparklesIcon,
  tools: PlugIcon,
  memory: BrainIcon,
  overrides: SlidersHorizontalIcon,
  admin: ShieldIcon,
};
