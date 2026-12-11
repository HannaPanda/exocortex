'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  limitedValueOf,
  SETTING_ZERO_MEANS,
  type SettingKey,
  type Settings,
} from '@exocortex/contracts';
import {
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@exocortex/ui';

import {
  amountInUnit,
  BYTE_UNITS,
  bytesFromAmount,
  type ByteUnit,
  preferredByteUnit,
} from '@/lib/byte-size';

/** What a byte field shows, and the byte count that text last stood for. */
interface ByteDraft {
  amount: string;
  unit: ByteUnit;
  bytes: number;
  inexact: boolean;
}

function byteDraftOf(bytes: number): ByteDraft {
  const unit = preferredByteUnit(bytes);
  return { amount: amountInUnit(bytes, unit), unit, bytes, inexact: false };
}

/**
 * A byte-valued setting, edited as an amount and a unit (issue #174).
 *
 * The stored value stays bytes; the field converts both ways without rounding
 * (`lib/byte-size.ts`). An amount that names no whole number of bytes does not
 * reach the draft, the field says so, and the draft keeps the last value that
 * was exact. Changing the unit keeps the number and changes what it means,
 * which is what somebody who typed "500" and then picked MB intended.
 */
export function ByteSettingField({
  settingKey,
  value,
  onChange,
  described,
  id,
  disabled = false,
}: {
  settingKey: SettingKey;
  value: number;
  onChange: (value: Settings[SettingKey]) => void;
  described: { 'aria-describedby': string; 'aria-invalid': boolean };
  id: string;
  /** Set while a switch beside the field says there is no limit. */
  disabled?: boolean;
}) {
  const t = useTranslations('settings.row');
  const [draft, setDraft] = React.useState(() => byteDraftOf(value));
  // A value that changed from outside (a discarded draft, a reload) replaces
  // the text; one this field emitted itself is already what it shows.
  if (draft.bytes !== value) setDraft(byteDraftOf(value));
  const inexactId = `${id}-bytes-inexact`;

  function update(amount: string, unit: ByteUnit): void {
    const bytes = bytesFromAmount(amount, unit);
    if (bytes === null) {
      setDraft({ amount, unit, bytes: draft.bytes, inexact: true });
      return;
    }
    setDraft({ amount, unit, bytes, inexact: false });
    onChange(bytes);
  }

  return (
    <>
      <div className="flex gap-2">
        <Input
          id={id}
          name={settingKey}
          type="number"
          inputMode="decimal"
          autoComplete="off"
          min={0}
          step="any"
          className="min-w-0 flex-1"
          disabled={disabled}
          value={draft.amount}
          {...described}
          aria-invalid={described['aria-invalid'] || draft.inexact}
          aria-describedby={
            draft.inexact
              ? `${described['aria-describedby']} ${inexactId}`
              : described['aria-describedby']
          }
          onChange={(event) => update(event.target.value, draft.unit)}
        />
        <Select
          value={draft.unit}
          disabled={disabled}
          onValueChange={(next) => {
            const unit = BYTE_UNITS.find((candidate) => candidate === next);
            if (unit !== undefined) update(draft.amount, unit);
          }}
        >
          <SelectTrigger
            className="w-24 shrink-0"
            aria-label={t('byteUnit')}
            data-testid={`${id}-unit`}
          >
            <SelectValue>{() => t(`byteUnits.${draft.unit}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {BYTE_UNITS.map((unit) => (
              <SelectItem key={unit} value={unit}>
                {t(`byteUnits.${unit}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {draft.inexact ? (
        <p id={inexactId} className="text-xs text-destructive-text" data-testid={inexactId}>
          {t('bytesInexact')}
        </p>
      ) : null}
    </>
  );
}

/**
 * A byte count where 0 means "no limit" (the storage limit per workspace,
 * issue #272): the amount and unit of `ByteSettingField` with the switch of
 * `ZeroMeansSettingField` beside it. Typing 0 bytes is never how the limit
 * goes away; the switch stores the 0, and switching it off restores
 * `limitedValueOf`, which the disabled field shows meanwhile.
 */
export function ZeroMeansByteField({
  settingKey,
  value,
  onChange,
  described,
  id,
  disabled = false,
}: {
  settingKey: SettingKey;
  value: number;
  onChange: (value: Settings[SettingKey]) => void;
  described: { 'aria-describedby': string; 'aria-invalid': boolean };
  id: string;
  disabled?: boolean;
}) {
  const t = useTranslations('settings.row.zeroMeans');
  const unlimited = value === 0;
  const switchId = `${id}-zero`;
  return (
    <div className="flex flex-col gap-2">
      <ByteSettingField
        settingKey={settingKey}
        value={unlimited ? limitedValueOf(settingKey) : value}
        onChange={(next) => {
          // An amount of 0 would read as "no limit"; only the switch says that.
          if (next !== 0) onChange(next);
        }}
        described={described}
        id={id}
        disabled={disabled || unlimited}
      />
      <Label htmlFor={switchId} className="gap-2 font-normal">
        <Switch
          id={switchId}
          checked={unlimited}
          disabled={disabled}
          aria-labelledby={`${switchId}-label`}
          aria-describedby={described['aria-describedby']}
          data-testid={switchId}
          onCheckedChange={(checked) => onChange(checked ? 0 : limitedValueOf(settingKey))}
        />
        <span id={`${switchId}-label`}>{t(SETTING_ZERO_MEANS[settingKey] ?? 'unlimited')}</span>
      </Label>
    </div>
  );
}
