'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AiModel,
  aiModelVendorLabel,
  type AiReasoningLevel,
  groupAiModelsByVendor,
} from '@exocortex/contracts';
import {
  Badge,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@exocortex/ui';

import { useFormatter } from '@/lib/formatter';
import { formatMicroUsd } from '@/lib/money';

import { modelMenu } from './model-choice';

/** Sentinel for "no vision companion for this conversation" (request sends `'off'`). */
const OFF_COMPANION = 'off';
/** Sentinel for "use the admin-configured default companion" (request sends `null`). */
const AUTO_COMPANION = 'auto';
/**
 * The model menu's own entries (issue #271). A slug always holds a `/`, these
 * never do, so no model can be mistaken for one.
 */
const SHOW_ALL = '::show-all';
const SHOW_MINE = '::show-mine';
const EDIT_MENU = '::edit-menu';
const MENU_ACTIONS: ReadonlySet<string> = new Set([SHOW_ALL, SHOW_MINE, EDIT_MENU]);

/**
 * The model's name without the vendor said twice (issue #116).
 *
 * A registry entry may be called "OpenAI: GPT-5.6 Luna Pro", and in a 336-pixel
 * panel that is cut at "Luna" -- exactly where the difference between two
 * models sits. The vendor is already the group heading in the open list, and
 * the trigger's tooltip carries the whole slug, so dropping the prefix loses
 * nothing and buys back the part that identifies the model. Names that do not
 * start with their vendor are left exactly as they were entered.
 */
function modelLabel(model: AiModel): string {
  const prefix = `${aiModelVendorLabel(model.slug)}: `;
  return model.displayName.toLowerCase().startsWith(prefix.toLowerCase())
    ? model.displayName.slice(prefix.length)
    : model.displayName;
}

/** The model's facts in the reader's language, one per line: slug, context, vision, price. */
function useModelTooltip(): (model: AiModel) => string {
  const t = useTranslations('ai.models');
  const format = useFormatter();
  // Prices are stored in micro-dollars per million tokens and shown in dollars.
  const usd = (microUsdPerMillionTokens: number): string =>
    formatMicroUsd(format, microUsdPerMillionTokens, 'price');
  return (model) =>
    [
      model.slug,
      t('tooltipContext', { tokens: model.contextWindowTokens }),
      model.supportsVision
        ? t('tooltipVisionYes')
        : model.visionCompanionSlug === null
          ? t('tooltipVisionNo')
          : t('tooltipVisionCompanion', { slug: model.visionCompanionSlug }),
      t('tooltipPrice', {
        input: usd(model.inputMicroUsdPerMTok),
        output: usd(model.outputMicroUsdPerMTok),
      }),
    ].join('\n');
}

interface SelectChangeDetails {
  reason: string;
  cancel: () => void;
}

/**
 * The model menu's own entries at work (issue #271). Choosing one never
 * changes the model: "Alle Modelle anzeigen" and its way back keep the menu
 * open and only change what it lists, the third opens the settings.
 *
 * Base UI closes a select after every item press, right after it reported
 * the value; `keepOpen` carries the press from the one callback to the other
 * so that close can be called off and the list grows in place. Every opening
 * starts from the person's choice again.
 */
function useMenuActions(onModelChange: (slug: string) => void, onEditMenu?: () => void) {
  const [showAll, setShowAll] = React.useState(false);
  const keepOpen = React.useRef(false);

  const onValueChange = (next: string | null, details: SelectChangeDetails) => {
    if (next === null) return;
    if (!MENU_ACTIONS.has(next)) {
      onModelChange(next);
      return;
    }
    details.cancel();
    if (next === EDIT_MENU) {
      onEditMenu?.();
      return;
    }
    keepOpen.current = true;
    setShowAll(next === SHOW_ALL);
  };

  const onOpenChange = (open: boolean, details: SelectChangeDetails) => {
    if (!open && keepOpen.current && details.reason === 'item-press') {
      keepOpen.current = false;
      details.cancel();
      return;
    }
    keepOpen.current = false;
    if (open) setShowAll(false);
  };

  return { showAll, onValueChange, onOpenChange };
}

/** Below a rule at the menu's end: show all or only mine, and where the choice is made. */
function MenuActions({
  hiddenCount,
  showAll,
  editable,
}: {
  hiddenCount: number;
  showAll: boolean;
  editable: boolean;
}) {
  const t = useTranslations('ai.models');
  if (hiddenCount === 0 && !editable) return null;
  return (
    <SelectGroup className="mt-1 border-t border-border pt-1">
      {hiddenCount > 0 ? (
        <SelectItem value={showAll ? SHOW_MINE : SHOW_ALL} data-testid="ai-model-show-all">
          {showAll ? t('showMine') : t('showAll', { count: hiddenCount })}
        </SelectItem>
      ) : null}
      {editable ? (
        <SelectItem value={EDIT_MENU} data-testid="ai-model-edit-menu">
          {t('editMenu')}
        </SelectItem>
      ) : null}
    </SelectGroup>
  );
}

export interface ModelPickerProps {
  models: AiModel[];
  defaultModelSlug: string | null;
  modelSlug: string | null;
  reasoningLevel: AiReasoningLevel;
  /** `null` = admin default ("Automatisch"), `'off'` = disabled for this conversation. */
  visionCompanionSlug: string | null;
  /** The vision companion override needs an existing conversation (the create
   * request has no field for it); disabled with an explanatory tooltip until then. */
  visionCompanionEditable: boolean;
  /**
   * The account's `chatModels` (issue #271): which models the menu lists.
   * Empty, or naming only models that are gone, lists every model.
   */
  menuSlugs: readonly string[];
  /** Opens the settings where the menu's models are chosen; absent, no entry for it. */
  onEditMenu?: () => void;
  onModelChange: (slug: string) => void;
  onReasoningLevelChange: (level: AiReasoningLevel) => void;
  onVisionCompanionChange: (value: string | null) => void;
}

/**
 * Model, thinking-level and (conditionally) vision-companion pickers, all
 * compact because the side panel is narrow.
 */
export function ModelPicker({
  models,
  defaultModelSlug,
  modelSlug,
  reasoningLevel,
  visionCompanionSlug,
  visionCompanionEditable,
  menuSlugs,
  onEditMenu,
  onModelChange,
  onReasoningLevelChange,
  onVisionCompanionChange,
}: ModelPickerProps) {
  const t = useTranslations('ai.models');
  const modelTooltip = useModelTooltip();
  const selectedModel = models.find((model) => model.slug === modelSlug) ?? models[0];
  const { showAll, onValueChange, onOpenChange } = useMenuActions(onModelChange, onEditMenu);
  const menu = modelMenu({
    models,
    chosen: menuSlugs,
    selectedSlug: selectedModel?.slug ?? null,
    defaultModelSlug,
    showAll,
  });
  const reasoningLevels = selectedModel?.reasoningLevels ?? [];
  const reasoningDisabled = reasoningLevels.length <= 1;
  const visionCompanions = models.filter((model) => model.supportsVision);
  const showVisionCompanion = selectedModel !== undefined && !selectedModel.supportsVision;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        value={modelSlug ?? undefined}
        onValueChange={onValueChange}
        onOpenChange={onOpenChange}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <SelectTrigger
                size="sm"
                // Takes what the row has left rather than a fixed cap: it is
                // the one of the three whose value has no bounded length.
                className="min-w-0 flex-1 basis-40"
                // A combobox takes no name from its content, so the value it
                // shows names nothing; the label says what is being chosen.
                aria-label={t('pickerLabel')}
                data-testid="ai-model-picker"
              >
                <SelectValue>
                  {() => (selectedModel === undefined ? t('choose') : modelLabel(selectedModel))}
                </SelectValue>
              </SelectTrigger>
            }
          />
          {selectedModel !== undefined ? (
            <TooltipContent className="whitespace-pre-line">
              {modelTooltip(selectedModel)}
            </TooltipContent>
          ) : null}
        </Tooltip>
        <SelectContent>
          {groupAiModelsByVendor(menu.models).map((group) => (
            <SelectGroup key={group.vendor}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.models.map((model) => (
                <SelectItem
                  key={model.slug}
                  value={model.slug}
                  data-testid="ai-model-option"
                  data-slug={model.slug}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">{modelLabel(model)}</span>
                    {model.slug === defaultModelSlug ? (
                      <Badge variant="muted">{t('default')}</Badge>
                    ) : null}
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
          <MenuActions
            hiddenCount={menu.hiddenCount}
            showAll={showAll}
            editable={onEditMenu !== undefined}
          />
        </SelectContent>
      </Select>

      <Select
        value={reasoningLevel}
        disabled={reasoningDisabled}
        onValueChange={(next) => next !== null && onReasoningLevelChange(next as AiReasoningLevel)}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <SelectTrigger
                size="sm"
                className="min-w-0 max-w-[7rem]"
                aria-label={t('reasoningLabel')}
                data-testid="ai-reasoning-picker"
              >
                <SelectValue>{() => t(`reasoningLevels.${reasoningLevel}`)}</SelectValue>
              </SelectTrigger>
            }
          />
          {reasoningDisabled ? <TooltipContent>{t('noReasoning')}</TooltipContent> : null}
        </Tooltip>
        <SelectContent>
          {reasoningLevels.map((level) => (
            <SelectItem key={level} value={level}>
              {t(`reasoningLevels.${level}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {showVisionCompanion ? (
        <Select
          value={visionCompanionSlug === null ? AUTO_COMPANION : visionCompanionSlug}
          disabled={!visionCompanionEditable}
          onValueChange={(next) => {
            if (next === null) return;
            onVisionCompanionChange(next === AUTO_COMPANION ? null : next);
          }}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <SelectTrigger
                  size="sm"
                  className="min-w-0 max-w-[9rem]"
                  aria-label={t('companionLabel')}
                  data-testid="ai-vision-companion-picker"
                >
                  <SelectValue>
                    {(value: string) =>
                      value === OFF_COMPANION ? t('companionOff') : t('companionAuto')
                    }
                  </SelectValue>
                </SelectTrigger>
              }
            />
            <TooltipContent>
              {/* The trigger only ever shows "Automatisch"; the companion slug goes
                  into the tooltip and the dropdown list, where a whole model slug
                  actually fits. */}
              {!visionCompanionEditable
                ? t('companionUnavailable')
                : selectedModel.visionCompanionSlug === null
                  ? t('companionTooltipNone')
                  : t('companionTooltip', { slug: selectedModel.visionCompanionSlug })}
            </TooltipContent>
          </Tooltip>
          <SelectContent>
            <SelectItem value={AUTO_COMPANION}>
              {selectedModel.visionCompanionSlug === null
                ? t('companionAutoNone')
                : t('companionAutoWith', { slug: selectedModel.visionCompanionSlug })}
            </SelectItem>
            <SelectItem value={OFF_COMPANION}>{t('companionOff')}</SelectItem>
            {groupAiModelsByVendor(visionCompanions).map((group) => (
              <SelectGroup key={group.vendor}>
                <SelectLabel>{group.label}</SelectLabel>
                {group.models.map((model) => (
                  <SelectItem key={model.slug} value={model.slug}>
                    {model.displayName}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
