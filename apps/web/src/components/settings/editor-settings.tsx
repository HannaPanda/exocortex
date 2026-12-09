'use client';

import { useLocale, useTranslations } from 'next-intl';
import * as React from 'react';

import {
  ACTIVE_BLOCK_MARKER_SPANS,
  type ActiveBlockMarkerSpan,
  CODE_LINE_NUMBER_MODES,
  type CodeLineNumbers,
  isSpellcheckLanguage,
  OUTLINE_PINNED_MODES,
  OUTLINE_TRANSPARENCIES,
  type OutlinePinnedMode,
  type OutlineTransparency,
  SPELLCHECK_LANGUAGES,
  SYMBOL_SHORTCUTS,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  ErrorState,
  Label,
  LoadingState,
  SectionRule,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@exocortex/ui';

import {
  type OutlinePreferenceChange,
  type SpellcheckChange,
  useActiveBlockMarkerPreference,
  useCodeLineNumbersPreference,
  useOutlinePreferences,
  usePresenceDevicePreference,
  useSpellcheckPreference,
  useUserPreferences,
} from '@/lib/api/preferences-queries';
import { useSymbolShortcutsPreference } from '@/lib/api/symbol-shortcuts-preference';

/** The interface's own language, chosen by `null` in the select. */
const AUTO_LANGUAGE = 'auto';

/**
 * A language in its own words, the way the language picker beside this
 * group names them: "Deutsch (Schweiz)", "English (United Kingdom)". Not a
 * message, because the list has to be readable whatever the interface
 * speaks; `Intl` knows every tag on the list.
 */
function languageName(tag: string): string {
  try {
    // `standard` writes "Deutsch (Schweiz)" rather than "Schweizer
    // Hochdeutsch", so the variants of one language sit together; the first
    // letter is raised because a list item starts like a sentence, and
    // `Intl` writes "español" the way it stands inside one.
    const name =
      new Intl.DisplayNames([tag], { type: 'language', languageDisplay: 'standard' }).of(tag) ??
      tag;
    return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {
    return tag;
  }
}

function isOutlinePinnedMode(value: unknown): value is OutlinePinnedMode {
  return typeof value === 'string' && (OUTLINE_PINNED_MODES as readonly string[]).includes(value);
}

function isActiveBlockMarkerSpan(value: unknown): value is ActiveBlockMarkerSpan {
  return (
    typeof value === 'string' && (ACTIVE_BLOCK_MARKER_SPANS as readonly string[]).includes(value)
  );
}

function isCodeLineNumbers(value: unknown): value is CodeLineNumbers {
  return typeof value === 'string' && (CODE_LINE_NUMBER_MODES as readonly string[]).includes(value);
}

function isOutlineTransparency(value: unknown): value is OutlineTransparency {
  return typeof value === 'string' && (OUTLINE_TRANSPARENCIES as readonly string[]).includes(value);
}

/**
 * How pages behave for this account while it reads and writes (issue #283):
 * for now, how a pinned page outline sits beside the text, and whether a list
 * laid over the text steps aside for the line being written on, and whether
 * the scale opens its list on hover; and whether the block the caret is in is
 * marked in the left margin (issue #238); whether the others on a page see
 * the device type beside one's avatar (issue #297); and the browser's spell
 * check, on or off and in which language (issue #294); and whether code
 * blocks show line numbers (issue #321).
 *
 * Selects like the language and chat pages beside it, each with the chosen
 * option explained underneath, because "über dem Text liegen" only says what
 * happens once one has seen it. The transparency is only read for a list
 * laid over the text, and so is stepping aside, so both are disabled, and say
 * why, while the text moves aside. The pin itself stays in the outline: whether it is pinned is a
 * choice per browser, how it is pinned a choice per person.
 */
export function EditorSettings() {
  const t = useTranslations('settings.editor');
  const query = useUserPreferences();
  const outline = useOutlinePreferences();
  const activeBlock = useActiveBlockMarkerPreference();
  const presenceDevice = usePresenceDevicePreference();
  const symbolShortcuts = useSymbolShortcutsPreference();
  const [failed, setFailed] = React.useState(false);

  const change = (value: OutlinePreferenceChange) => {
    setFailed(false);
    outline.change(value, { onError: () => setFailed(true) });
  };

  const changeActiveBlock = (enabled: boolean) => {
    setFailed(false);
    activeBlock.change(enabled, { onError: () => setFailed(true) });
  };

  const changeActiveBlockSpan = (span: ActiveBlockMarkerSpan) => {
    setFailed(false);
    activeBlock.changeSpan(span, { onError: () => setFailed(true) });
  };
  const spanLabel = (span: ActiveBlockMarkerSpan) =>
    span === 'block' ? t('activeBlockSpanBlock') : t('activeBlockSpanLine');
  const spanHint = !activeBlock.enabled
    ? t('activeBlockSpanOffHint')
    : activeBlock.span === 'block'
      ? t('activeBlockSpanBlockHint')
      : t('activeBlockSpanLineHint');

  const changeSymbolShortcuts = (enabled: boolean) => {
    setFailed(false);
    symbolShortcuts.change(enabled, { onError: () => setFailed(true) });
  };

  const changePresenceDevice = (enabled: boolean) => {
    setFailed(false);
    presenceDevice.change(enabled, { onError: () => setFailed(true) });
  };

  const pinnedLabel = (mode: OutlinePinnedMode) =>
    mode === 'column' ? t('pinnedColumn') : t('pinnedOverlay');
  const transparencyLabel = (value: OutlineTransparency) =>
    value === 'none'
      ? t('transparencyNone')
      : value === 'light'
        ? t('transparencyLight')
        : t('transparencyStrong');
  const overlay = outline.pinned === 'overlay';
  const transparencyHint = !overlay
    ? t('transparencyColumnHint')
    : outline.transparency === 'none'
      ? t('transparencyNoneHint')
      : t('transparencyHint');

  return (
    <div className="flex flex-col gap-6">
      {failed ? (
        <Alert variant="destructive">
          <AlertDescription>{t('saveFailed')}</AlertDescription>
        </Alert>
      ) : null}

      {query.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={2} />
      ) : query.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void query.refetch()} />
      ) : (
        <section className="flex flex-col gap-5" aria-labelledby="editor-writing-heading">
          <SectionRule as="h2" id="editor-writing-heading">
            {t('writingHeading')}
          </SectionRule>
          <div className="flex items-start gap-3">
            <Switch
              id="active-block-marker"
              checked={activeBlock.enabled}
              onCheckedChange={changeActiveBlock}
              aria-describedby="active-block-marker-hint"
              data-testid="active-block-marker-setting"
              className="mt-0.5"
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="active-block-marker">{t('activeBlockLabel')}</Label>
              <p
                id="active-block-marker-hint"
                className="max-w-measure text-xs text-muted-foreground"
              >
                {t('activeBlockHint')}
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="active-block-marker-span">{t('activeBlockSpanLegend')}</Label>
            <Select
              value={activeBlock.span}
              disabled={!activeBlock.enabled}
              onValueChange={(value) => {
                if (isActiveBlockMarkerSpan(value)) changeActiveBlockSpan(value);
              }}
            >
              <SelectTrigger
                id="active-block-marker-span"
                className="w-full sm:w-72"
                data-testid="active-block-marker-span"
                aria-describedby="active-block-marker-span-hint"
              >
                <SelectValue>{() => spanLabel(activeBlock.span)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {ACTIVE_BLOCK_MARKER_SPANS.map((span) => (
                  <SelectItem key={span} value={span}>
                    {spanLabel(span)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p
              id="active-block-marker-span-hint"
              className="max-w-measure text-xs text-muted-foreground"
            >
              {spanHint}
            </p>
          </div>
          <div className="flex items-start gap-3">
            <Switch
              id="symbol-shortcuts"
              checked={symbolShortcuts.enabled}
              onCheckedChange={changeSymbolShortcuts}
              aria-describedby="symbol-shortcuts-hint symbol-shortcuts-list"
              data-testid="symbol-shortcuts-setting"
              className="mt-0.5"
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="symbol-shortcuts">{t('symbolShortcutsLabel')}</Label>
              <p id="symbol-shortcuts-hint" className="max-w-measure text-xs text-muted-foreground">
                {t('symbolShortcutsHint')}
              </p>
              <p
                id="symbol-shortcuts-list"
                className="max-w-measure text-xs text-muted-foreground"
                data-testid="symbol-shortcuts-list"
              >
                {SYMBOL_SHORTCUTS.map((entry) => `${entry.code} ${entry.symbol}`).join(' · ')}
              </p>
            </div>
          </div>
        </section>
      )}
      {query.isPending || query.isError ? null : (
        <CodeLineNumbersSetting
          onSaving={() => setFailed(false)}
          onFailed={() => setFailed(true)}
        />
      )}
      {query.isPending || query.isError ? null : (
        <section className="flex flex-col gap-5" aria-labelledby="editor-presence-heading">
          <SectionRule as="h2" id="editor-presence-heading">
            {t('presenceHeading')}
          </SectionRule>
          <div className="flex items-start gap-3">
            <Switch
              id="presence-device-type"
              checked={presenceDevice.enabled}
              onCheckedChange={changePresenceDevice}
              aria-describedby="presence-device-type-hint"
              data-testid="presence-device-type-setting"
              className="mt-0.5"
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="presence-device-type">{t('presenceDeviceLabel')}</Label>
              <p
                id="presence-device-type-hint"
                className="max-w-measure text-xs text-muted-foreground"
              >
                {t('presenceDeviceHint')}
              </p>
            </div>
          </div>
        </section>
      )}
      {query.isPending || query.isError ? null : <SpellcheckSection onFailed={setFailed} />}
      {query.isPending || query.isError ? null : (
        <section className="flex flex-col gap-5" aria-labelledby="editor-outline-heading">
          <div className="flex flex-col gap-1">
            <SectionRule as="h2" id="editor-outline-heading">
              {t('outlineHeading')}
            </SectionRule>
            <p className="max-w-measure text-sm text-muted-foreground">{t('outlineIntro')}</p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="outline-pinned">{t('pinnedLegend')}</Label>
            <Select
              value={outline.pinned}
              onValueChange={(value) => {
                if (isOutlinePinnedMode(value)) change({ outlinePinned: value });
              }}
            >
              <SelectTrigger
                id="outline-pinned"
                className="w-full sm:w-72"
                data-testid="outline-pinned"
              >
                <SelectValue>{() => pinnedLabel(outline.pinned)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {OUTLINE_PINNED_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {pinnedLabel(mode)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="max-w-measure text-xs text-muted-foreground">
              {overlay ? t('pinnedOverlayHint') : t('pinnedColumnHint')}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="outline-transparency">{t('transparencyLegend')}</Label>
            <Select
              value={outline.transparency}
              disabled={!overlay}
              onValueChange={(value) => {
                if (isOutlineTransparency(value)) change({ outlineTransparency: value });
              }}
            >
              <SelectTrigger
                id="outline-transparency"
                className="w-full sm:w-72"
                data-testid="outline-transparency"
                aria-describedby="outline-transparency-hint"
              >
                <SelectValue>{() => transparencyLabel(outline.transparency)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {OUTLINE_TRANSPARENCIES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {transparencyLabel(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p
              id="outline-transparency-hint"
              className="max-w-measure text-xs text-muted-foreground"
            >
              {transparencyHint}
            </p>
          </div>

          <div className="flex items-start gap-3">
            <Switch
              id="outline-dodge"
              checked={outline.dodge}
              disabled={!overlay}
              onCheckedChange={(checked) => change({ outlineDodge: checked })}
              aria-describedby="outline-dodge-hint"
              data-testid="outline-dodge"
              className="mt-0.5"
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="outline-dodge">{t('dodgeLabel')}</Label>
              <p id="outline-dodge-hint" className="max-w-measure text-xs text-muted-foreground">
                {overlay ? t('dodgeHint') : t('dodgeColumnHint')}
              </p>
            </div>
          </div>
        </section>
      )}
      {query.isPending || query.isError ? null : (
        <section className="flex flex-col gap-5" aria-labelledby="editor-scale-heading">
          <div className="flex flex-col gap-1">
            <SectionRule as="h2" id="editor-scale-heading">
              {t('scaleHeading')}
            </SectionRule>
            <p className="max-w-measure text-sm text-muted-foreground">{t('scaleIntro')}</p>
          </div>
          <div className="flex items-start gap-3">
            <Switch
              id="outline-hover-expand"
              checked={outline.hoverExpand}
              onCheckedChange={(checked) => change({ outlineHoverExpand: checked })}
              aria-describedby="outline-hover-expand-hint"
              data-testid="outline-hover-expand"
              className="mt-0.5"
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="outline-hover-expand">{t('hoverExpandLabel')}</Label>
              <p
                id="outline-hover-expand-hint"
                className="max-w-measure text-xs text-muted-foreground"
              >
                {t('hoverExpandHint')}
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Whether code blocks show line numbers: off, on hover or always (issue
 * #321). A select with the chosen mode explained underneath, like the
 * outline's place.
 */
function CodeLineNumbersSetting({
  onSaving,
  onFailed,
}: {
  onSaving: () => void;
  onFailed: () => void;
}) {
  const t = useTranslations('settings.editor');
  const codeLines = useCodeLineNumbersPreference();
  const changeCodeLines = (mode: CodeLineNumbers) => {
    onSaving();
    codeLines.change(mode, { onError: onFailed });
  };
  const codeLinesLabel = (mode: CodeLineNumbers) =>
    mode === 'off'
      ? t('codeLineNumbersOff')
      : mode === 'hover'
        ? t('codeLineNumbersHover')
        : t('codeLineNumbersAlways');
  const codeLinesHint =
    codeLines.mode === 'off'
      ? t('codeLineNumbersOffHint')
      : codeLines.mode === 'hover'
        ? t('codeLineNumbersHoverHint')
        : t('codeLineNumbersAlwaysHint');

  return (
    <section className="flex flex-col gap-5" aria-labelledby="editor-code-heading">
      <SectionRule as="h2" id="editor-code-heading">
        {t('codeHeading')}
      </SectionRule>
      <div className="flex flex-col gap-2">
        <Label htmlFor="code-line-numbers">{t('codeLineNumbersLegend')}</Label>
        <Select
          value={codeLines.mode}
          onValueChange={(value) => {
            if (isCodeLineNumbers(value)) changeCodeLines(value);
          }}
        >
          <SelectTrigger
            id="code-line-numbers"
            className="w-full sm:w-72"
            data-testid="code-line-numbers"
            aria-describedby="code-line-numbers-hint"
          >
            <SelectValue>{() => codeLinesLabel(codeLines.mode)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {CODE_LINE_NUMBER_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {codeLinesLabel(mode)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id="code-line-numbers-hint" className="max-w-measure text-xs text-muted-foreground">
          {codeLinesHint}
        </p>
      </div>
    </section>
  );
}

/**
 * The browser's spell check, on or off and in which language (issue #294),
 * with what Firefox decides about it itself (issue #364).
 */
function SpellcheckSection({ onFailed }: { onFailed: (failed: boolean) => void }) {
  const t = useTranslations('settings.editor');
  const spellcheck = useSpellcheckPreference();
  const interfaceLocale = useLocale();
  const changeSpellcheck = (value: SpellcheckChange) => {
    onFailed(false);
    spellcheck.change(value, { onError: () => onFailed(true) });
  };
  const spellcheckLanguageLabel = (value: string) =>
    value === AUTO_LANGUAGE
      ? t('spellcheckLanguageAuto', { language: languageName(interfaceLocale) })
      : languageName(value);

  return (
    <section className="flex flex-col gap-5" aria-labelledby="editor-spellcheck-heading">
      <div className="flex flex-col gap-1">
        <SectionRule as="h2" id="editor-spellcheck-heading">
          {t('spellcheckHeading')}
        </SectionRule>
        <p className="max-w-measure text-sm text-muted-foreground">{t('spellcheckIntro')}</p>
      </div>
      <div className="flex items-start gap-3">
        <Switch
          id="spellcheck"
          checked={spellcheck.enabled}
          onCheckedChange={(checked) => changeSpellcheck({ spellcheck: checked })}
          aria-describedby={
            spellcheck.enabled ? 'spellcheck-hint spellcheck-firefox-hint' : 'spellcheck-hint'
          }
          data-testid="spellcheck-setting"
          className="mt-0.5"
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor="spellcheck">{t('spellcheckLabel')}</Label>
          <p id="spellcheck-hint" className="max-w-measure text-xs text-muted-foreground">
            {t('spellcheckHint')}
          </p>
          {spellcheck.enabled ? (
            <p id="spellcheck-firefox-hint" className="max-w-measure text-xs text-muted-foreground">
              {t('spellcheckFirefoxHint')}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="spellcheck-language">{t('spellcheckLanguageLabel')}</Label>
        <Select
          value={spellcheck.language ?? AUTO_LANGUAGE}
          disabled={!spellcheck.enabled}
          onValueChange={(value) => {
            if (value === AUTO_LANGUAGE) changeSpellcheck({ spellcheckLanguage: null });
            else if (isSpellcheckLanguage(value)) {
              changeSpellcheck({ spellcheckLanguage: value });
            }
          }}
        >
          <SelectTrigger
            id="spellcheck-language"
            className="w-full sm:w-72"
            data-testid="spellcheck-language"
            aria-describedby="spellcheck-language-hint"
          >
            <SelectValue>
              {() => spellcheckLanguageLabel(spellcheck.language ?? AUTO_LANGUAGE)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTO_LANGUAGE}>{spellcheckLanguageLabel(AUTO_LANGUAGE)}</SelectItem>
            {SPELLCHECK_LANGUAGES.map((tag) => (
              <SelectItem key={tag} value={tag} lang={tag}>
                {languageName(tag)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id="spellcheck-language-hint" className="max-w-measure text-xs text-muted-foreground">
          {spellcheck.enabled ? t('spellcheckLanguageHint') : t('spellcheckOffHint')}
        </p>
      </div>
    </section>
  );
}
