'use client';

import { SparklesIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  AI_AUTO_FILL,
  AI_FILL_MODES,
  type AiAutoFill,
  aiFillConfigProblems,
  type AiFillMode,
  type AiFillPreset,
  type AiFillStartResponse,
  type DatabaseProperty,
  isAiFillableType,
  presetsForType,
  type SetDatabasePropertyAiRequest,
} from '@exocortex/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '@exocortex/ui';

import {
  useRemovePropertyAi,
  useSetPropertyAi,
  useStartAiFill,
} from '@/lib/api/database-ai-fill-queries';

import { type FillCallbacks } from './ai-cell-mark';
import { AiModelField } from './ai-fill-model';

/**
 * The AI fill of database columns in the browser (issue #237, ADR-099): the
 * dialog that gives a column its instruction and the dialog that fills a
 * column or a selection. The mark a cell carries is `ai-cell-mark.tsx`, the
 * model field `ai-fill-model.tsx`, the strip that shows a batch working
 * `ai-fill-progress.tsx`. `useAiFillControls` holds the two dialogs, so the
 * column header, a cell, the selection bar and the palette all open the same
 * ones.
 */

export interface AiFillControls {
  /** Opens the instruction dialog for a column. */
  configure: (property: DatabaseProperty) => void;
  /** Opens the confirmation for filling a column, or the named rows of it. */
  fill: (property: DatabaseProperty, rowIds?: readonly string[]) => void;
  /**
   * Fills these cells straight away, keeping every value a person wrote.
   * `onStarted` hears what the request answered, `onError` why it was refused,
   * so the cell that asked can say so (issue #331).
   */
  fillCells: (
    property: DatabaseProperty,
    rowIds: readonly string[],
    callbacks?: FillCallbacks,
  ) => void;
  /** Whether this column may be given an instruction at all. */
  canConfigure: (property: DatabaseProperty) => boolean;
  dialogs: React.ReactNode;
}

export function useAiFillControls(documentId: string): AiFillControls {
  const [configuring, setConfiguring] = React.useState<DatabaseProperty | null>(null);
  const [filling, setFilling] = React.useState<{
    property: DatabaseProperty;
    rowIds?: readonly string[];
  } | null>(null);
  const start = useStartAiFill(documentId);

  return {
    configure: setConfiguring,
    fill: (property, rowIds) => setFilling({ property, rowIds }),
    fillCells: (property, rowIds, callbacks) =>
      start.mutate(
        { propertyId: property.id, rowIds: [...rowIds], mode: 'replace_ai' },
        { onSuccess: callbacks?.onStarted, onError: callbacks?.onError },
      ),
    canConfigure: (property) => isAiFillableType(property.type),
    dialogs: (
      <>
        {configuring === null ? null : (
          <AiConfigDialog
            documentId={documentId}
            property={configuring}
            onClose={() => setConfiguring(null)}
          />
        )}
        {filling === null ? null : (
          <AiFillDialog
            documentId={documentId}
            property={filling.property}
            rowIds={filling.rowIds}
            onClose={() => setFilling(null)}
          />
        )}
      </>
    ),
  };
}

// ---------------------------------------------------------------------------
// The instruction
// ---------------------------------------------------------------------------

interface AiConfigDraft {
  preset: AiFillPreset;
  instruction: string;
  targetLanguage: string;
  allowNewOptions: boolean;
  useContent: boolean;
  useProperties: boolean;
  useAttachments: boolean;
  autoFill: AiAutoFill;
  /** A registry slug, or null for the workspace's default model. */
  model: string | null;
}

function draftOf(property: DatabaseProperty): AiConfigDraft {
  const current = property.ai ?? null;
  if (current === null) {
    return {
      preset: presetsForType(property.type)[0] ?? 'custom',
      instruction: '',
      targetLanguage: '',
      allowNewOptions: false,
      useContent: true,
      useProperties: true,
      useAttachments: true,
      autoFill: 'off',
      model: null,
    };
  }
  return {
    preset: current.preset,
    instruction: current.instruction ?? '',
    targetLanguage: current.targetLanguage ?? '',
    allowNewOptions: current.allowNewOptions,
    useContent: current.useContent,
    useProperties: current.useProperties,
    useAttachments: current.useAttachments,
    autoFill: current.autoFill,
    model: current.model,
  };
}

/** The request a draft stands for: fields that do not apply to the column are cleared. */
function requestOf(draft: AiConfigDraft, isSelect: boolean): SetDatabasePropertyAiRequest {
  return {
    ...draft,
    instruction: draft.instruction.trim().length === 0 ? null : draft.instruction,
    targetLanguage: draft.preset === 'translate' ? draft.targetLanguage : null,
    allowNewOptions: isSelect && draft.allowNewOptions,
  };
}

function AiConfigDialog({
  documentId,
  property,
  onClose,
}: {
  documentId: string;
  property: DatabaseProperty;
  onClose: () => void;
}) {
  const t = useTranslations('database.aiFill');
  const [draft, setDraft] = React.useState(() => draftOf(property));
  const change = (patch: Partial<AiConfigDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const save = useSetPropertyAi(documentId);
  const remove = useRemovePropertyAi(documentId);

  const isSelect = property.type === 'SELECT' || property.type === 'MULTI_SELECT';
  const request = requestOf(draft, isSelect);
  const problems = aiFillConfigProblems(property.type, {
    ...draft,
    instruction: request.instruction,
    targetLanguage: request.targetLanguage,
    allowNewOptions: request.allowNewOptions,
  });
  const error = save.error ?? remove.error;
  const hasInstruction = property.ai !== null && property.ai !== undefined;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent data-testid="ai-config-dialog">
        <DialogHeader>
          <DialogTitle>{t('configTitle', { name: property.name })}</DialogTitle>
          <DialogDescription>{t('configDescription')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <AiInstructionFields property={property} draft={draft} change={change} />
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t('sources')}</legend>
            <SwitchRow
              label={t('useContent')}
              checked={draft.useContent}
              onChange={(useContent) => change({ useContent })}
            />
            <SwitchRow
              label={t('useProperties')}
              checked={draft.useProperties}
              onChange={(useProperties) => change({ useProperties })}
            />
            <SwitchRow
              label={t('useAttachments')}
              checked={draft.useAttachments}
              onChange={(useAttachments) => change({ useAttachments })}
            />
          </fieldset>
          {isSelect ? (
            <SwitchRow
              label={t('allowNewOptions')}
              hint={t('allowNewOptionsHint')}
              checked={draft.allowNewOptions}
              onChange={(allowNewOptions) => change({ allowNewOptions })}
            />
          ) : null}
          <AiAutoFillField value={draft.autoFill} onChange={(autoFill) => change({ autoFill })} />
          <AiModelField
            id="ai-config-model"
            label={t('model')}
            hint={t('modelHint')}
            value={draft.model}
            defaultLabel={t('modelDefault')}
            onChange={(model) => change({ model })}
          />
          {problems[0] === undefined ? null : (
            <p className="text-sm text-muted-foreground" data-testid="ai-config-problem">
              {t(`problems.${problems[0]}`)}
            </p>
          )}
          {error === null ? null : (
            <p className="text-sm text-destructive-text" role="alert">
              {error.message}
            </p>
          )}
        </div>
        <DialogFooter>
          {hasInstruction ? (
            <Button
              variant="ghost"
              className="mr-auto text-destructive-text hover:text-destructive-text"
              disabled={remove.isPending}
              data-testid="ai-config-remove"
              onClick={() => remove.mutate(property.id, { onSuccess: onClose })}
            >
              {t('remove')}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            data-testid="ai-config-save"
            disabled={problems.length > 0 || save.isPending}
            onClick={() =>
              save.mutate({ propertyId: property.id, request }, { onSuccess: onClose })
            }
          >
            {t('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The preset, the target language a translation needs, and the person's own words. */
function AiInstructionFields({
  property,
  draft,
  change,
}: {
  property: DatabaseProperty;
  draft: AiConfigDraft;
  change: (patch: Partial<AiConfigDraft>) => void;
}) {
  const t = useTranslations('database.aiFill');
  const presets = presetsForType(property.type);
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor="ai-preset">{t('preset')}</Label>
        <Select
          value={draft.preset}
          onValueChange={(value) => change({ preset: value as AiFillPreset })}
        >
          <SelectTrigger id="ai-preset" data-testid="ai-config-preset">
            <SelectValue>{() => t(`presets.${draft.preset}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {presets.map((entry) => (
              <SelectItem key={entry} value={entry} data-testid={`ai-config-preset-${entry}`}>
                {t(`presets.${entry}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {draft.preset === 'translate' ? (
        <div className="grid gap-1.5">
          <Label htmlFor="ai-language">{t('targetLanguage')}</Label>
          <Input
            id="ai-language"
            data-testid="ai-config-language"
            value={draft.targetLanguage}
            placeholder={t('targetLanguagePlaceholder')}
            onChange={(event) => change({ targetLanguage: event.target.value })}
          />
        </div>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor="ai-instruction">
          {draft.preset === 'custom' ? t('instruction') : t('instructionExtra')}
        </Label>
        <Textarea
          id="ai-instruction"
          data-testid="ai-config-instruction"
          value={draft.instruction}
          rows={3}
          placeholder={t('instructionPlaceholder')}
          onChange={(event) => change({ instruction: event.target.value })}
        />
      </div>
    </>
  );
}

/** When the column fills itself; off unless somebody decides otherwise. */
function AiAutoFillField({
  value,
  onChange,
}: {
  value: AiAutoFill;
  onChange: (value: AiAutoFill) => void;
}) {
  const t = useTranslations('database.aiFill');
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="ai-auto">{t('autoFill')}</Label>
      <Select value={value} onValueChange={(next) => onChange(next as AiAutoFill)}>
        <SelectTrigger id="ai-auto" data-testid="ai-config-auto">
          <SelectValue>{() => t(`auto.${value}`)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {AI_AUTO_FILL.map((entry) => (
            <SelectItem key={entry} value={entry} data-testid={`ai-config-auto-${entry}`}>
              {t(`auto.${entry}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{t('autoFillHint')}</p>
    </div>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = React.useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="grid gap-0.5">
        <Label htmlFor={id} className="font-normal">
          {label}
        </Label>
        {hint === undefined ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Filling a column or a selection
// ---------------------------------------------------------------------------

/**
 * Asks before a batch starts: how many cells it would fill, what it leaves
 * out, and whether values that are already there may be replaced. The count
 * is a dry run of the same request, so what the dialog says is what the
 * batch will do.
 */
function AiFillDialog({
  documentId,
  property,
  rowIds,
  onClose,
}: {
  documentId: string;
  property: DatabaseProperty;
  rowIds?: readonly string[];
  onClose: () => void;
}) {
  const t = useTranslations('database.aiFill');
  const [mode, setMode] = React.useState<AiFillMode>('empty_only');
  // Undefined until somebody picks one: then the column's model, or the
  // workspace's default, is what the count names (issue #331).
  const [model, setModel] = React.useState<string | undefined>(undefined);
  // The count belongs to the mode and model it was made for, so a change
  // shows "counting" until its own answer is in.
  const asked = `${mode}:${model ?? ''}`;
  const [counted, setCounted] = React.useState<{
    asked: string;
    result: AiFillStartResponse;
  } | null>(null);
  const preview = counted?.asked === asked ? counted.result : null;
  const dry = useStartAiFill(documentId);
  const start = useStartAiFill(documentId);
  const ids = React.useMemo(() => (rowIds === undefined ? undefined : [...rowIds]), [rowIds]);
  const { mutate: count } = dry;

  React.useEffect(() => {
    count(
      { propertyId: property.id, rowIds: ids, mode, model, dryRun: true },
      { onSuccess: (result) => setCounted({ asked, result }) },
    );
  }, [asked, count, ids, mode, model, property.id]);

  const error = start.error ?? dry.error;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent data-testid="ai-fill-dialog">
        <DialogHeader>
          <DialogTitle>{t('fillTitle', { name: property.name })}</DialogTitle>
          <DialogDescription>
            {ids === undefined
              ? t('fillDescriptionColumn')
              : t('fillDescriptionRows', { count: ids.length })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-fill-mode">{t('mode')}</Label>
          <Select value={mode} onValueChange={(value) => setMode(value as AiFillMode)}>
            <SelectTrigger id="ai-fill-mode" data-testid="ai-fill-mode">
              <SelectValue>{() => t(`modes.${mode}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {AI_FILL_MODES.map((entry) => (
                <SelectItem key={entry} value={entry} data-testid={`ai-fill-mode-${entry}`}>
                  {t(`modes.${entry}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t(`modeHints.${mode}`)}</p>
        </div>
        <AiModelField
          id="ai-fill-model"
          label={t('fillModel')}
          hint={t('fillModelHint')}
          value={model ?? preview?.model ?? property.ai?.model ?? null}
          defaultLabel={model === undefined && preview === null ? t('counting') : undefined}
          onChange={(next) => setModel(next ?? undefined)}
        />
        <p className="text-sm" aria-live="polite" data-testid="ai-fill-preview">
          {previewText(t, preview)}
        </p>
        <p className="text-xs text-muted-foreground">{t('costHint')}</p>
        {error === null ? null : (
          <p className="text-sm text-destructive-text" role="alert">
            {error.message}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            data-testid="ai-fill-start"
            variant={mode === 'replace_all' ? 'destructive' : 'default'}
            disabled={preview === null || preview.queued === 0 || start.isPending}
            onClick={() =>
              start.mutate(
                { propertyId: property.id, rowIds: ids, mode, model },
                { onSuccess: onClose },
              )
            }
          >
            <SparklesIcon /> {t('start', { count: preview?.queued ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type AiFillT = ReturnType<typeof useTranslations<'database.aiFill'>>;

/** What a dry run says the batch would do, in one sentence per fact. */
function previewText(t: AiFillT, preview: AiFillStartResponse | null): string {
  if (preview === null) return t('counting');
  return [
    t('preview', { count: preview.queued }),
    preview.remaining > 0
      ? t('previewRemaining', { count: preview.remaining, limit: preview.limit })
      : null,
    preview.skippedNotEmpty > 0 ? t('previewKept', { count: preview.skippedNotEmpty }) : null,
    preview.skippedForbidden > 0
      ? t('previewForbidden', { count: preview.skippedForbidden })
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' ');
}

/** The columns of a table that carry an instruction, for the selection bar and the palette. */
export function aiColumns(properties: readonly DatabaseProperty[]): DatabaseProperty[] {
  return properties.filter((property) => property.ai !== null && property.ai !== undefined);
}
