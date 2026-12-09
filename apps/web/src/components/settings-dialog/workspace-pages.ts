import {
  BotIcon,
  FlaskConicalIcon,
  LayoutTemplateIcon,
  type LucideIcon,
  Share2Icon,
  WaypointsIcon,
  WorkflowIcon,
} from 'lucide-react';

/** A page of its own that belongs to a workspace's settings by subject. */
export interface WorkspacePage {
  /** The key of its name under `settings.workspace.more`. */
  key: 'automations' | 'workflows' | 'agentProfiles' | 'evals' | 'templates' | 'shares';
  /** Below `/arbeitsbereich/:id/`. */
  path: string;
  icon: LucideIcon;
  testId?: string;
}

/**
 * The areas of a workspace that are pages rather than groups of the dialog.
 *
 * Each has a list, a log or an editor of its own: automations their run log
 * (issue #50), workflows a canvas (issue #198), a PDF template a LaTeX
 * preamble (issue #44), the shares a table of every grant. None of that fits
 * in a dialog over somebody's work, so they stay pages. The dialog's left
 * column names them under the workspace's groups (issue #374), one level
 * like everything else there, rather than as a list inside "Allgemein".
 */
export const WORKSPACE_PAGES: readonly WorkspacePage[] = [
  { key: 'automations', path: 'automationen', icon: WorkflowIcon },
  { key: 'workflows', path: 'workflows', icon: WaypointsIcon },
  { key: 'agentProfiles', path: 'agentenprofile', icon: BotIcon },
  { key: 'evals', path: 'evals', icon: FlaskConicalIcon },
  { key: 'templates', path: 'vorlagen', icon: LayoutTemplateIcon },
  { key: 'shares', path: 'freigaben', icon: Share2Icon, testId: 'open-workspace-shares' },
];
