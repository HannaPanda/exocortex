'use client';

import { type useTranslations } from 'next-intl';

import { type NotionImport } from '@exocortex/contracts';
import { Checkbox, Input, Label } from '@exocortex/ui';

import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';

type T = ReturnType<typeof useTranslations<'dialogs.notionImport'>>;

/** `''` is no limit, a positive number of megabytes a limit in bytes, anything else invalid. */
export function parseMegabytes(value: string): number | null | 'invalid' {
  const trimmed = value.trim().replace(',', '.');
  if (trimmed === '') return null;
  const megabytes = Number(trimmed);
  if (!Number.isFinite(megabytes) || megabytes <= 0) return 'invalid';
  return Math.max(1, Math.round(megabytes * 1_000_000));
}

/** Leaves files out by type or size, wherever they are in the export (stage 3). */
export function FileFilter({
  item,
  excludedTypes,
  onToggleType,
  maxFileMegabytes,
  onMaxFileMegabytes,
  t,
}: {
  item: NotionImport;
  excludedTypes: ReadonlySet<string>;
  onToggleType: (extension: string, include: boolean) => void;
  maxFileMegabytes: string;
  onMaxFileMegabytes: (value: string) => void;
  t: T;
}) {
  const format = useFormatter();
  const invalid = parseMegabytes(maxFileMegabytes) === 'invalid';
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="notion-import-file-filter">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">{t('files')}</h3>
        <p className="text-xs text-muted-foreground">{t('filesHint')}</p>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {item.fileTypes.map((type) => (
          <li key={type.extension}>
            <label className="flex min-h-8 items-center gap-2 text-sm">
              <Checkbox
                checked={!excludedTypes.has(type.extension)}
                data-testid="notion-import-file-type"
                onCheckedChange={(checked) => onToggleType(type.extension, checked)}
              />
              <span>{type.extension === '' ? t('noExtension') : type.extension.toUpperCase()}</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {t('fileType', { count: type.count, size: formatBytes(type.bytes, format) })}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="notion-import-max-file">{t('maxFile')}</Label>
        <Input
          id="notion-import-max-file"
          name="notion-import-max-file"
          inputMode="decimal"
          autoComplete="off"
          className="max-w-40"
          placeholder={t('maxFilePlaceholder')}
          value={maxFileMegabytes}
          aria-invalid={invalid}
          aria-describedby={invalid ? 'notion-import-max-file-error' : undefined}
          onChange={(event) => onMaxFileMegabytes(event.target.value)}
        />
        {invalid ? (
          <p id="notion-import-max-file-error" className="text-xs text-destructive">
            {t('maxFileInvalid')}
          </p>
        ) : null}
      </div>
    </section>
  );
}
