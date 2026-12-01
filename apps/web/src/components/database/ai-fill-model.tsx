'use client';

import { type AiModel } from '@exocortex/contracts';
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@exocortex/ui';

import { modelMenu } from '@/components/ai/model-choice';
import { useAiModels } from '@/lib/api/ai-queries';
import { useChatModelsPreference } from '@/lib/api/preferences-queries';

/**
 * Which model fills an AI column (issue #331): the field in the column's
 * instruction and in the dialog before a batch, and the name a batch's model
 * is shown with.
 */

/** Stands for "no model named" in a Select, whose values are strings. */
const DEFAULT_MODEL = '::default';

/**
 * The enabled models of the registry, as the chat's model menu offers them to
 * this person (issue #271): their chosen ones, plus the one selected and the
 * deployment's default. The API refuses anything else (issue #331).
 */
function useOfferedModels(selectedSlug: string | null): {
  models: AiModel[];
  nameOf: (slug: string) => string;
} {
  const list = useAiModels();
  const chosen = useChatModelsPreference();
  const all = list.data?.models ?? [];
  const menu = modelMenu({
    models: all,
    chosen: chosen.slugs,
    selectedSlug,
    defaultModelSlug: list.data?.defaultModelSlug ?? null,
    showAll: false,
  });
  return {
    models: menu.models,
    nameOf: (slug) => all.find((model) => model.slug === slug)?.displayName ?? slug,
  };
}

/** The name of a model slug as the registry gives it, the slug while it loads or when it is gone. */
export function useAiModelName(): (slug: string) => string {
  return useOfferedModels(null).nameOf;
}

/**
 * Which model fills: a registry model, or (with `defaultLabel`) none named,
 * which is the workspace's default.
 */
export function AiModelField({
  id,
  label,
  hint,
  value,
  defaultLabel,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string | null;
  /** Offers "no model named" under this label; without it a model has to be chosen. */
  defaultLabel?: string;
  onChange: (value: string | null) => void;
}) {
  const offered = useOfferedModels(value);
  const current = value ?? DEFAULT_MODEL;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={current}
        onValueChange={(next) => onChange(next === DEFAULT_MODEL ? null : (next as string))}
      >
        <SelectTrigger id={id} data-testid={id}>
          <SelectValue>
            {() => (value === null ? (defaultLabel ?? '') : offered.nameOf(value))}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {defaultLabel === undefined ? null : (
            <SelectItem value={DEFAULT_MODEL} data-testid={`${id}-default`}>
              {defaultLabel}
            </SelectItem>
          )}
          {offered.models.map((model) => (
            <SelectItem key={model.slug} value={model.slug} data-testid={`${id}-${model.slug}`}>
              {model.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
