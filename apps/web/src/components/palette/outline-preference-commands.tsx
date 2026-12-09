'use client';

import {
  Columns2Icon,
  LayersIcon,
  ListOrderedIcon,
  MonitorSmartphoneIcon,
  MousePointerClickIcon,
  PilcrowIcon,
  PointerIcon,
  SmileIcon,
  SpellCheckIcon,
  TextCursorIcon,
  TextCursorInputIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { CODE_LINE_NUMBER_MODES } from '@exocortex/contracts';

import {
  useActiveBlockMarkerPreference,
  useCodeLineNumbersPreference,
  useOutlinePreferences,
  usePresenceDevicePreference,
  useSpellcheckPreference,
} from '@/lib/api/preferences-queries';
import { useSymbolShortcutsPreference } from '@/lib/api/symbol-shortcuts-preference';

import { useLatest } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';

/**
 * Switching where a pinned page outline sits (issue #283): in a column of its
 * own with the text moved aside, or over the text.
 *
 * One command named by what the press does, like the chat's scrolling:
 * "über dem Text liegen" while the text moves aside, "Text ausweichen
 * lassen" while the list lies over it. Offered everywhere, because the
 * choice is the person's and not the open page's. Opening the scale on hover
 * is a toggle of the same kind, and so is the line in the left margin beside
 * the caret's block (issue #238) and whether it marks only the caret's line
 * (issue #370), and so is the browser's spell check (issue
 * #294), and so are the short codes that become symbols while typing
 * (issue #380), and so is showing the device type beside one's avatar (issue #297).
 * A code block's line numbers have three modes (issue #321), so the palette
 * offers the two that are not the current one. The transparency and stepping aside are
 * finer choices and live on the settings page the palette also opens.
 */
export function useOutlinePreferenceCommands(): PaletteCommand[] {
  const t = useTranslations('shell.paletteCommands.outlinePinned');
  const tHover = useTranslations('shell.paletteCommands.outlineHoverExpand');
  const preferences = useOutlinePreferences();
  const latest = useLatest(preferences);
  const pinned = preferences.pinned;
  const hoverExpand = preferences.hoverExpand;
  const tMarker = useTranslations('shell.paletteCommands.activeBlockMarker');
  const marker = useActiveBlockMarkerPreference();
  const latestMarker = useLatest(marker);
  const markerOn = marker.enabled;
  const markerSpan = marker.span;
  const tSpan = useTranslations('shell.paletteCommands.activeBlockMarkerSpan');
  const tSpellcheck = useTranslations('shell.paletteCommands.spellcheck');
  const spellcheck = useSpellcheckPreference();
  const latestSpellcheck = useLatest(spellcheck);
  const spellcheckOn = spellcheck.enabled;
  const tSymbols = useTranslations('shell.paletteCommands.symbolShortcuts');
  const symbols = useSymbolShortcutsPreference();
  const latestSymbols = useLatest(symbols);
  const symbolsOn = symbols.enabled;
  const tDevice = useTranslations('shell.paletteCommands.presenceDeviceType');
  const device = usePresenceDevicePreference();
  const latestDevice = useLatest(device);
  const deviceOn = device.enabled;
  const tLines = useTranslations('shell.paletteCommands.codeLineNumbers');
  const lines = useCodeLineNumbersPreference();
  const latestLines = useLatest(lines);
  const linesMode = lines.mode;

  return React.useMemo(() => {
    const next = pinned === 'column' ? 'overlay' : 'column';
    return [
      {
        id: 'command-outline-pinned',
        group: 'settings',
        label: next === 'overlay' ? t('overlay') : t('column'),
        hint: t('hint'),
        icon:
          next === 'overlay' ? <LayersIcon className={ICON} /> : <Columns2Icon className={ICON} />,
        keywords: keywordsOf(t('keywords')),
        run: () => latest.current.change({ outlinePinned: next }),
      },
      {
        id: 'command-outline-hover-expand',
        group: 'settings',
        label: hoverExpand ? tHover('off') : tHover('on'),
        hint: tHover('hint'),
        icon: hoverExpand ? (
          <MousePointerClickIcon className={ICON} />
        ) : (
          <PointerIcon className={ICON} />
        ),
        keywords: keywordsOf(tHover('keywords')),
        run: () => latest.current.change({ outlineHoverExpand: !hoverExpand }),
      },
      {
        id: 'command-active-block-marker',
        group: 'settings',
        label: markerOn ? tMarker('off') : tMarker('on'),
        hint: tMarker('hint'),
        icon: <TextCursorIcon className={ICON} />,
        keywords: keywordsOf(tMarker('keywords')),
        run: () => latestMarker.current.change(!markerOn),
      },
      // Only while the line is there: its height is a question about a line
      // one can see (issue #370).
      ...(markerOn
        ? [
            {
              id: 'command-active-block-marker-span',
              group: 'settings' as const,
              label: markerSpan === 'block' ? tSpan('line') : tSpan('block'),
              hint: tSpan('hint'),
              icon:
                markerSpan === 'block' ? (
                  <TextCursorInputIcon className={ICON} />
                ) : (
                  <PilcrowIcon className={ICON} />
                ),
              keywords: keywordsOf(tSpan('keywords')),
              run: () => latestMarker.current.changeSpan(markerSpan === 'block' ? 'line' : 'block'),
            } satisfies PaletteCommand,
          ]
        : []),
      {
        id: 'command-spellcheck',
        group: 'settings',
        label: spellcheckOn ? tSpellcheck('off') : tSpellcheck('on'),
        hint: tSpellcheck('hint'),
        icon: <SpellCheckIcon className={ICON} />,
        keywords: keywordsOf(tSpellcheck('keywords')),
        run: () => latestSpellcheck.current.change({ spellcheck: !spellcheckOn }),
      },
      {
        id: 'command-symbol-shortcuts',
        group: 'settings',
        label: symbolsOn ? tSymbols('off') : tSymbols('on'),
        hint: tSymbols('hint'),
        icon: <SmileIcon className={ICON} />,
        keywords: keywordsOf(tSymbols('keywords')),
        run: () => latestSymbols.current.change(!symbolsOn),
      },
      {
        id: 'command-presence-device-type',
        group: 'settings',
        label: deviceOn ? tDevice('off') : tDevice('on'),
        hint: tDevice('hint'),
        icon: <MonitorSmartphoneIcon className={ICON} />,
        keywords: keywordsOf(tDevice('keywords')),
        run: () => latestDevice.current.change(!deviceOn),
      },
      ...CODE_LINE_NUMBER_MODES.filter((mode) => mode !== linesMode).map(
        (mode): PaletteCommand => ({
          id: `command-code-line-numbers-${mode}`,
          group: 'settings',
          label: tLines(mode),
          hint: tLines('hint'),
          icon: <ListOrderedIcon className={ICON} />,
          keywords: keywordsOf(tLines('keywords')),
          run: () => latestLines.current.change(mode),
        }),
      ),
    ];
  }, [
    linesMode,
    tLines,
    latestLines,
    pinned,
    hoverExpand,
    markerOn,
    markerSpan,
    tSpan,
    spellcheckOn,
    symbolsOn,
    tSymbols,
    latestSymbols,
    deviceOn,
    t,
    tHover,
    tMarker,
    tSpellcheck,
    latest,
    latestMarker,
    latestSpellcheck,
    tDevice,
    latestDevice,
  ]);
}
