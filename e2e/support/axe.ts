import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/**
 * The one axe scan of the repository, shared by the styleguide gate
 * (`styleguide/a11y.spec.ts`, issue #127) and the scan of the real screens
 * (`tests/accessibility.spec.ts`, issue #151), so both judge by the same tags
 * and the same written exceptions.
 *
 * axe covers what a machine can decide: names, roles, ARIA, label association,
 * contrast, landmarks and headings, against WCAG 2.2 A and AA. It cannot decide
 * whether a keyboard path makes sense or what a screen reader says; the
 * keyboard tests and the manual checklist in `docs/ui-system.md` do that.
 */
export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * The known exceptions: a rule, the elements it skips, and why. Keep it short.
 * An entry here is a finding somebody decided to live with, not one that went
 * away, and the rule still runs everywhere else.
 */
export const EXCEPTIONS: readonly { rule: string; exclude: string; reason: string }[] = [
  {
    rule: 'scrollable-region-focusable',
    exclude: '[data-slot="app-page"]',
    // The page scroller. Chromium (since 130) and Firefox make a scroller
    // without focusable content keyboard-focusable on their own; a tabIndex on
    // AppPage would add a tab stop and a ring around the whole page on every
    // screen, for browsers that already do it. Safari is the gap this accepts.
    reason: 'page scroller, focusable by the browser',
  },
  {
    rule: 'color-contrast',
    exclude: '[data-transparency]',
    // A pinned outline laid over the text and let through (issue #283) is a
    // reader's own choice in their settings, off by default, and comes back
    // to full contrast under the pointer and with the keyboard focus in it.
    // Lowering it is what the setting is for.
    reason: 'translucent outline over the text, chosen by the reader',
  },
];

export interface Finding {
  rule: string;
  impact: string | null | undefined;
  help: string;
  nodes: string[];
}

async function findings(builder: AxeBuilder): Promise<Finding[]> {
  const result = await builder.analyze();
  return result.violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    help: violation.help,
    // Enough to find the element, not a page of markup.
    nodes: violation.nodes
      .slice(0, 5)
      .map(
        (node) =>
          `${node.target.join(' ')} ${node.html.slice(0, 200)}: ${node.failureSummary ?? ''}`,
      ),
  }));
}

/**
 * Every WCAG rule, then each excepted rule once more with its exclusion.
 * `include` narrows the scan to one part of the page (an open dialog, say).
 */
export async function scan(page: Page, include?: string): Promise<void> {
  const narrowed = (builder: AxeBuilder): AxeBuilder =>
    include === undefined ? builder : builder.include(include);
  const excepted = EXCEPTIONS.map((exception) => exception.rule);
  const all = await findings(
    narrowed(new AxeBuilder({ page }).withTags(WCAG_TAGS).disableRules(excepted)),
  );
  for (const exception of EXCEPTIONS) {
    all.push(
      ...(await findings(
        narrowed(new AxeBuilder({ page }).withRules([exception.rule]).exclude(exception.exclude)),
      )),
    );
  }
  expect(all).toEqual([]);
}
