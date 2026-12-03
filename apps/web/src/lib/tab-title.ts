import { DOCUMENT_ICON_NAME_PREFIX } from '@exocortex/contracts';

/**
 * The browser tab's name for a screen that has one of its own (issue #343):
 * "Seitentitel · eXocortex", the same shape as the root layout's template, so a
 * page, a database, a project, a work item and a workflow can be told apart in
 * a row of tabs.
 */
export function tabTitle(name: string): string {
  return `${name} · eXocortex`;
}

/**
 * What stands before the suffix: the name, or the placeholder when it is
 * empty, with an emoji icon in front. A `lucide:` icon is a picture and has no
 * text form, so it is left out.
 */
export function tabTitleLabel(
  title: string,
  placeholder: string,
  icon: string | null = null,
): string {
  const name = title.trim().length > 0 ? title.trim() : placeholder;
  const emoji = icon !== null && !icon.startsWith(DOCUMENT_ICON_NAME_PREFIX) ? icon.trim() : '';
  return emoji.length > 0 ? `${emoji} ${name}` : name;
}
